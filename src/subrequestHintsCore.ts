// #225: a handler whose calls sit inside a fold, map, loop or recursion may make many
// subrequests. The fact comes from `bynk/sequenceModel`: a message the server marks
// `repeated` (bynk-lang/bynk#3791). A call the server does not mark gets no hint, and
// neither does a model whose messages carry no marking (a server that does not provide it).
//
// The count is never guessed: the hint says "may", names the collection as written, and
// cites the plan's limit from the one limits table (`platformLimitsCore.ts`).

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
  range: RangeLike;
  repeated?: unknown;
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

function isPos(v: unknown): v is Pos {
  return typeof v === "object" && v !== null && Number.isInteger((v as Pos).line) && Number.isInteger((v as Pos).character);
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

function sentence(r: Repetition, calls: number, plan: Plan): string {
  const limit = `Workers allow ${formatLimit("subrequests", plan)} per request on the ${planName(plan)}`;
  const what = calls === 1 ? "a call" : `${calls} calls`;
  if (r.kind === "recursion") {
    return `This handler may make a subrequest on every recursion of \`${r.over}\`: ${what} sit in a function that calls itself. ${limit}.`;
  }
  const verb = r.kind === "fold" ? "fold" : r.kind === "map" ? "traversal" : "loop";
  return `This handler may make one subrequest per item of \`${r.over}\`: ${what} sit in a ${verb} over it. ${limit}.`;
}

function lensText(r: Repetition, plan: Plan): string {
  const limit = formatLimit("subrequests", plan);
  return r.kind === "recursion"
    ? `may make a subrequest per recursion of ${r.over} (limit ${limit})`
    : `may make one subrequest per item of ${r.over} (limit ${limit})`;
}

/** The hints for one handler's sequence model: one per distinct traversal, in source order.
 *  Only a `Call` or `Send` the server marked `repeated` counts; a `Return` or a state write
 *  is not a subrequest. */
export function subrequestHints(messages: readonly MessageLike[], plan: Plan): SubrequestHint[] {
  const groups = new Map<string, { rep: Repetition; calls: number }>();
  for (const m of messages) {
    if (m.kind !== "Call" && m.kind !== "Send") continue;
    const rep = parseRepetition(m.repeated);
    if (!rep) continue;
    const key = `${rep.kind}\0${rep.over}\0${rep.range.start.line}:${rep.range.start.character}`;
    const found = groups.get(key);
    if (found) found.calls++;
    else groups.set(key, { rep, calls: 1 });
  }
  return [...groups.values()]
    .map(({ rep, calls }) => ({ ...rep, calls, message: sentence(rep, calls, plan), lens: lensText(rep, plan) }))
    .sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
}
