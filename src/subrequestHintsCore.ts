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

/** The toolchain's capabilities whose Cloudflare provider never leaves the Worker, by the unit that
 *  declares them: a log line, the clock, Web Crypto, or a binding read from `env`. */
const REQUEST_FREE: Readonly<Record<string, readonly string[]>> = {
  bynk: ["Clock", "Locale", "Logger", "Random", "Secrets"],
  "bynk.cloudflare": ["Version"],
  "bynk.crypto": ["Crypto"],
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** The capabilities that the handler in `range` of `uri` uses and that make no request, from
 *  `bynk/architectureModel`, which says which unit declares each one. A name alone settles
 *  nothing, since a project may declare its own `Logger`; nor does the toolchain's `Logger` in a
 *  unit that provides it itself. Anything the model does not settle is left out, so it counts. */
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
    const provided = (Array.isArray(node.providers) ? node.providers : []).map((p) => (isObject(p) ? p.capability : undefined));
    for (const entry of node.uses) {
      if (!isObject(entry) || !isObject(entry.member) || !Array.isArray(entry.uses)) continue;
      const loc = entry.member.loc;
      if (!isObject(loc) || typeof loc.uri !== "string" || normalise(loc.uri) !== want) continue;
      const at = isObject(loc.range) ? loc.range.start : undefined;
      if (!isPos(at) || !within(range, at)) continue;
      for (const use of entry.uses) {
        if (!isObject(use) || typeof use.capability !== "string") continue;
        const known = typeof use.from === "string" && Object.hasOwn(REQUEST_FREE, use.from) ? REQUEST_FREE[use.from] : [];
        (known.includes(use.capability) && !provided.includes(use.capability) ? free : counted).add(use.capability);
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

function limitSentence(reach: Reach, plan: Plan): string {
  const lower = formatLimit("subrequests", plan);
  const internal = formatLimit("internalSubrequests", plan);
  const on = `per request on the ${planName(plan)}`;
  if (reach === "agents") return `Workers allow ${internal} calls to agents (Durable Objects) ${on}`;
  if (reach === "capabilities" && lower !== internal) {
    return `Workers allow ${lower} ${on}, or ${internal} to Cloudflare's own services such as KV`;
  }
  return `Workers allow ${lower} ${on}`;
}

function sentence(r: Repetition, calls: number, reach: Reach, plan: Plan): string {
  const limit = limitSentence(reach, plan);
  const what = calls === 1 ? "a call sits" : `${calls} calls sit`;
  if (r.kind === "recursion") {
    return `This handler may make a subrequest on every recursion of \`${r.over}\`: ${what} in a function that calls itself. ${limit}.`;
  }
  const verb = r.kind === "fold" ? "fold" : r.kind === "map" ? "traversal" : "loop";
  return `This handler may make one subrequest per item of \`${r.over}\`: ${what} in a ${verb} over it. ${limit}.`;
}

function lensText(r: Repetition, reach: Reach, plan: Plan): string {
  const lower = formatLimit("subrequests", plan);
  const internal = formatLimit("internalSubrequests", plan);
  const limit = reach === "agents" ? internal : reach === "capabilities" && lower !== internal ? `${lower} or ${internal}` : lower;
  return r.kind === "recursion"
    ? `may make a subrequest per recursion of ${r.over} (limit ${limit})`
    : `may make one subrequest per item of ${r.over} (limit ${limit})`;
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
    .map(({ rep, calls, kinds }) => {
      const reach = reachOf(kinds);
      return { ...rep, calls, message: sentence(rep, calls, reach, plan), lens: lensText(rep, reach, plan) };
    })
    .sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}
