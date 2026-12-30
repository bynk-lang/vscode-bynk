// #225: a handler whose calls sit inside a fold, map, loop or recursion may make many
// subrequests. The fact comes from `bynk/sequenceModel`: a message the server marks
// `repeated` (bynk-lang/bynk#3791). A call the server does not mark gets no hint, and
// neither does a model whose messages carry no marking (a server that does not provide it).
//
// The count is never guessed: the hint says "may", names the collection as written, and
// cites the plan's limit from the one limits table (`platformLimitsCore.ts`).
//
// Which limit applies depends on what is called. An agent is a Durable Object, which has the
// higher limit for Cloudflare's own services (the server only marks an agent of the caller's own
// context, called directly); a consumed context is another Worker, which has the lower one.
// A capability may be either (`Kv` or `Fetch`), and the model does not say, so its hint gives both.

import { isPos } from "./payloadHintsCore";
import { within } from "./producerHintsCore";
import { formatLimit, planName, type Plan } from "./platformLimitsCore";

export type RepeatKind = "fold" | "map" | "loop" | "recursion";

const KINDS: readonly RepeatKind[] = ["fold", "map", "loop", "recursion"];

interface Pos {
  line: number;
  character: number;
}
export interface RangeLike {
  start: Pos;
  end: Pos;
}

/** The parts of a sequence message the hints read; `repeated` comes off the wire. */
export interface MessageLike {
  kind: string;
  /** The id of the participant called. */
  to: number;
  range: RangeLike;
  repeated?: unknown;
}

/** The parts of a participant the hints read. */
export interface ParticipantLike {
  id: number;
  kind: string;
  name: string;
}

export interface Repetition {
  kind: RepeatKind;
  /** The collection as written (`targets()`), or the helper's name for a recursion. */
  over: string;
  /** The traversal call (for a recursion, the call that re-enters the helper). */
  range: RangeLike;
}

export interface SubrequestHint extends Repetition {
  /** How many calls sit in this traversal. */
  calls: number;
  /** One sentence, phrased as "may", for the diagnostic. */
  message: string;
  /** Short text for the code lens. */
  lens: string;
}

/** The marking, if the server gave a well-formed one; anything else is no fact. */
export function parseRepetition(value: unknown): Repetition | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const r = value as Record<string, unknown>;
  const range = r.range as RangeLike | undefined;
  if (typeof r.kind !== "string" || !KINDS.includes(r.kind as RepeatKind)) return undefined;
  if (typeof r.over !== "string" || r.over.trim() === "") return undefined;
  if (!range || !isPos(range.start) || !isPos(range.end)) return undefined;
  return { kind: r.kind as RepeatKind, over: r.over, range };
}

/** The toolchain's capabilities whose Cloudflare provider never leaves the Worker, as `unit.Name`:
 *  a log line, the clock, Web Crypto, or a binding read from `env`. */
const REQUEST_FREE: ReadonlySet<string> = new Set([
  "bynk.Clock",
  "bynk.Locale",
  "bynk.Logger",
  "bynk.Random",
  "bynk.Secrets",
  "bynk.cloudflare.Version",
  "bynk.crypto.Crypto",
]);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** The capabilities that the handler in `range` of `uri` uses and that make no request, from
 *  `bynk/architectureModel`, which says which unit declares each one. A name alone settles
 *  nothing, since a project may declare its own `Logger`. The unit does: Bynk accepts a provider
 *  only for a capability of the same unit (`bynk.provider.unknown_capability`), so nothing in the
 *  project can replace the toolchain's. Anything the model does not settle counts. */
export function requestFreeCapabilities(
  arch: { nodes?: unknown } | null | undefined,
  uri: string,
  range: RangeLike,
  normalise: (uri: string) => string,
): ReadonlySet<string> {
  const free = new Set<string>();
  const counted = new Set<string>();
  const want = normalise(uri);
  for (const node of Array.isArray(arch?.nodes) ? arch.nodes : []) {
    if (!isObject(node) || !Array.isArray(node.uses)) continue;
    for (const entry of node.uses) {
      if (!isObject(entry) || !isObject(entry.member) || !Array.isArray(entry.uses)) continue;
      const loc = entry.member.loc;
      if (!isObject(loc) || typeof loc.uri !== "string" || normalise(loc.uri) !== want) continue;
      const at = isObject(loc.range) ? loc.range.start : undefined;
      if (!isPos(at) || !within(range, at)) continue;
      for (const use of entry.uses) {
        if (!isObject(use) || typeof use.capability !== "string") continue;
        (REQUEST_FREE.has(`${use.from}.${use.capability}`) ? free : counted).add(use.capability);
      }
    }
  }
  for (const name of counted) free.delete(name);
  return free;
}

/** What a traversal's calls reach, which decides the limit: only agents, only agents and
 *  capabilities, or anything else (the lower limit holds). */
type Reach = "agents" | "capabilities" | "other";

function reachOf(kinds: ReadonlySet<string | undefined>): Reach {
  if ([...kinds].every((k) => k === "Agent")) return "agents";
  return [...kinds].every((k) => k === "Agent" || k === "Capability") ? "capabilities" : "other";
}

/** The diagnostic's sentence and the code lens for one traversal. */
function texts(r: Repetition, calls: number, reach: Reach, plan: Plan): { message: string; lens: string } {
  const lower = formatLimit("subrequests", plan);
  const internal = formatLimit("internalSubrequests", plan);
  const on = `per request on the ${planName(plan)}`;
  let limit = lower;
  let allowed = `${lower} ${on}`;
  if (reach === "agents") {
    limit = internal;
    allowed = `${internal} calls to agents (Durable Objects) ${on}`;
  } else if (reach === "capabilities" && lower !== internal) {
    limit += ` or ${internal}`;
    allowed += `, or ${internal} to Cloudflare's own services such as KV`;
  }
  const what = calls === 1 ? "a call sits" : `${calls} calls sit`;
  const recursion = r.kind === "recursion";
  const place = recursion ? "function that calls itself" : `${r.kind === "map" ? "traversal" : r.kind} over it`;
  return {
    message: `This handler may make ${recursion ? "a subrequest on every recursion" : "one subrequest per item"} of \`${r.over}\`: ${what} in a ${place}. Workers allow ${allowed}.`,
    lens: `may make ${recursion ? "a subrequest per recursion" : "one subrequest per item"} of ${r.over} (limit ${limit})`,
  };
}

/** The hints for one handler's sequence model: one per distinct traversal, in source order.
 *  Only a `Call` or `Send` the server marked `repeated` counts; a `Return` or a state write
 *  is not a subrequest, and neither is a call to a capability in `requestFree`. */
export function subrequestHints(
  messages: readonly MessageLike[],
  participants: readonly ParticipantLike[],
  plan: Plan,
  requestFree: ReadonlySet<string> = new Set(),
): SubrequestHint[] {
  const byId = new Map(participants.map((p) => [p.id, p]));
  const groups = new Map<string, { rep: Repetition; calls: number; kinds: Set<string | undefined> }>();
  for (const m of messages) {
    if (m.kind !== "Call" && m.kind !== "Send") continue;
    const rep = parseRepetition(m.repeated);
    if (!rep) continue;
    const callee = byId.get(m.to);
    if (callee?.kind === "Capability" && requestFree.has(callee.name)) continue;
    const key = `${rep.kind}\0${rep.over}\0${rep.range.start.line}:${rep.range.start.character}`;
    const found = groups.get(key);
    if (found) {
      found.calls++;
      found.kinds.add(callee?.kind);
    } else groups.set(key, { rep, calls: 1, kinds: new Set([callee?.kind]) });
  }
  return [...groups.values()]
    .map(({ rep, calls, kinds }) => ({ ...rep, calls, ...texts(rep, calls, reachOf(kinds), plan) }))
    .sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}
