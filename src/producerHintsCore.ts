// #225: a KV put or a queue send may carry a value larger than the platform allows. The fact comes
// from `bynk/architectureModel` (bynk-lang/bynk#3804): a handler's `writes` name the kind
// (`kv.put`, `queue.send`) and the type of the value (`valueType`, a type as source text).
//
// The model gives a name, not a shape, so a type is only judged where its text settles it:
// `Bytes`, a `List[…]` or a `Map[…]` (also inside `Option[…]`), or a named type found in the type
// table of the same handler's `bynk/wireContract` when the caller has one. A name nothing resolves
// gets no hint. An `emit` is not flagged: its transport is not in the model.

import { formatLimit, planName, type LimitId, type Plan } from "./platformLimitsCore";
import { MAX_SHOWN, unboundedIn, type TypeTable, type Unbounded } from "./payloadHintsCore";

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

/** Split `Name[a, b]` into its name and top-level arguments; `undefined` for a malformed text. */
function parseType(text: string): { name: string; args: string[] } | undefined {
  const t = text.trim();
  const open = t.indexOf("[");
  if (open < 0) return /^[A-Za-z_][\w.]*$/.test(t) ? { name: t, args: [] } : undefined;
  if (!t.endsWith("]")) return undefined;
  const name = t.slice(0, open).trim();
  if (!/^[A-Za-z_][\w.]*$/.test(name)) return undefined;
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = open + 1; i < t.length - 1; i++) {
    const c = t[i];
    if (c === "[") depth++;
    else if (c === "]") depth--;
    else if (c === "," && depth === 0) {
      args.push(t.slice(start, i).trim());
      start = i + 1;
    }
    if (depth < 0) return undefined;
  }
  if (depth !== 0) return undefined;
  args.push(t.slice(start, t.length - 1).trim());
  return args.every((a) => a !== "") ? { name, args } : undefined;
}

/** The places in a value of type `text` that have no size bound, as far as the text and the
 *  optional type table settle it. */
export function unboundedInType(text: string, table?: TypeTable): Unbounded[] {
  const parsed = parseType(text);
  if (!parsed) return [];
  const { name, args } = parsed;
  if (name === "Bytes" && args.length === 0) return [{ path: "", kind: "Bytes", type: "Bytes" }];
  if (name === "List" && args.length === 1) return [{ path: "", kind: "List", type: text.trim() }];
  if (name === "Map" && args.length === 2) return [{ path: "", kind: "Map", type: text.trim() }];
  if (name === "Option" && args.length === 1) return unboundedInType(args[0], table);
  if (args.length === 0 && table && table.types.some((t) => t.name === name)) {
    return unboundedIn({ kind: "Named", name } as never, "", table);
  }
  return [];
}

function describe(found: Unbounded[]): string {
  const shown = found.slice(0, MAX_SHOWN).map((u) => (u.path === "" ? `a \`${u.type}\`` : `\`${u.path}\` (\`${u.type}\`)`));
  const more = found.length - shown.length;
  return shown.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

function isPos(v: unknown): v is Pos {
  return typeof v === "object" && v !== null && Number.isInteger((v as Pos).line) && Number.isInteger((v as Pos).character);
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
