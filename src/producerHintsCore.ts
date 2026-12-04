// #225: a KV put or a queue send may carry a value larger than the platform allows. The fact comes
// from `bynk/architectureModel` (bynk-lang/bynk#3804): a handler's `writes` name the kind
// (`kv.put`, `queue.send`) and the type of the value (`valueType`, a type as source text).
//
// The model gives a name, not a shape, so a type is only judged where its text settles it:
// `Bytes`, a `List[…]` or a `Map[…]` (also inside `Option[…]`), or a named type found in the type
// table of the same handler's `bynk/wireContract` when the caller has one. A name nothing resolves
// gets no hint. An `emit` is not flagged: its transport is not in the model.

import { formatLimit, planName, type LimitId, type Plan } from "./platformLimitsCore";
import { describe, isPos, MAX_SHOWN, unboundedIn, type TypeTable, type Unbounded } from "./payloadHintsCore";

interface Pos {
  line: number;
  character: number;
}

/** The parts of an architecture write the hints read; the strings come off the wire. */
export interface ArchWriteLike {
  kind: string;
  capability?: unknown;
  queue?: unknown;
  valueType?: unknown;
  loc: { uri: string; range: { start: Pos; end: Pos } };
}

export interface ProducerHint {
  limit: LimitId;
  kind: "kv.put" | "queue.send";
  /** The KV capability or the queue's name. */
  target: string;
  loc: ArchWriteLike["loc"];
  unbounded: Unbounded[];
  message: string;
}

/** The places in a value of type `text` that have no size bound, as far as the text and the
 *  optional type table settle it. */
export function unboundedInType(text: string, table?: TypeTable): Unbounded[] {
  const t = text.trim();
  // `Name` or `Name[args]`, with the brackets balanced; anything else is no fact.
  const m = /^([A-Za-z_][\w.]*)(?:\[(.+)\])?$/.exec(t);
  let depth = 0;
  for (const c of t) if ((c === "[" ? ++depth : c === "]" ? --depth : 0) < 0) return [];
  if (!m || depth !== 0) return [];
  const [, name, inner] = m;
  if (inner !== undefined) {
    if (name === "Option") return unboundedInType(inner, table);
    return name === "List" || name === "Map" ? [{ path: "", kind: name, type: t }] : [];
  }
  if (name === "Bytes") return [{ path: "", kind: "Bytes", type: "Bytes" }];
  return table?.types.some((x) => x.name === name) ? unboundedIn({ kind: "Named", name } as never, "", table) : [];
}

function isArchWrite(v: unknown): v is ArchWriteLike {
  if (typeof v !== "object" || v === null) return false;
  const w = v as ArchWriteLike;
  return typeof w.kind === "string" && typeof w.loc === "object" && w.loc !== null && typeof w.loc.uri === "string" && typeof w.loc.range === "object" && w.loc.range !== null && isPos(w.loc.range.start) && isPos(w.loc.range.end);
}

/** Whether `pos` lies in `range`, ends included. */
export function within(range: { start: Pos; end: Pos }, pos: Pos): boolean {
  const after = (a: Pos, b: Pos): boolean => a.line > b.line || (a.line === b.line && a.character >= b.character);
  return after(pos, range.start) && after(range.end, pos);
}

/** The writes of an architecture model that sit in `range` of the document `uri`. The server's URI
 *  and the editor's can spell one file differently (a Windows drive letter, say), so both go through
 *  `normalise` before they are compared; a malformed node, use or write is dropped. */
export function writesIn(arch: { nodes?: unknown } | null | undefined, uri: string, range: { start: Pos; end: Pos }, normalise: (uri: string) => string): ArchWriteLike[] {
  if (!arch || !Array.isArray(arch.nodes)) return [];
  const want = normalise(uri);
  const out: ArchWriteLike[] = [];
  for (const node of arch.nodes as { uses?: unknown }[]) {
    if (typeof node !== "object" || node === null || !Array.isArray(node.uses)) continue;
    for (const use of node.uses as { writes?: unknown }[]) {
      if (typeof use !== "object" || use === null || !Array.isArray(use.writes)) continue;
      for (const w of use.writes) {
        if (isArchWrite(w) && normalise(w.loc.uri) === want && within(range, w.loc.range.start)) out.push(w);
      }
    }
  }
  return out;
}

/** The hints for a handler's writes on `plan`. `table` is the handler's wire-contract type table,
 *  when the caller has one; without it only `Bytes`, `List` and `Map` are judged. */
export function producerHints(writes: readonly ArchWriteLike[], plan: Plan, table?: TypeTable): ProducerHint[] {
  const out: ProducerHint[] = [];
  for (const w of writes) {
    if (w.kind !== "kv.put" && w.kind !== "queue.send") continue;
    if (typeof w.valueType !== "string") continue;
    const found = unboundedInType(w.valueType, table);
    if (found.length === 0) continue;
    const kv = w.kind === "kv.put";
    const limit: LimitId = kv ? "kvValue" : "queueMessage";
    const raw = kv ? w.capability : w.queue;
    const target = typeof raw === "string" ? raw : "";
    const where = kv ? `a KV value${target ? ` (\`${target}\`)` : ""}` : `a queue message${target ? ` (\`${target}\`)` : ""}`;
    const noun = kv ? "KV limits a value" : "Cloudflare Queues limit a message";
    out.push({
      limit,
      kind: w.kind,
      target,
      loc: w.loc,
      unbounded: found.slice(0, MAX_SHOWN),
      message: `This write may be larger than ${where} allows: it holds ${describe(found)}, which the type does not bound. ${noun} to ${formatLimit(limit, plan)} on the ${planName(plan)}.`,
    });
  }
  return out;
}
