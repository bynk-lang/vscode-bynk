// The handler half of "Bynk: Compare Model with…": whose sequence diagram differs
// between two revisions, and how, in a line. The wire contract says what a handler's
// callers see and nothing of what it does inside, and an agent's handler has none.
// The page draws each diagram before and after (`diagram/sequence/diff.ts`). Pure.

import type { DiffEntry } from "./modelDiffCore";
import type { ArchLoc, ArchModel } from "./webview/architectureTypes";
import { sameFile } from "./webview/sequence-model";
import type { SequenceModel } from "./webview/types";

/** Printed with the section. */
export const SEQUENCES_NOTE = "Handlers in both revisions whose sequence diagram differs. Open one to see it before and after.";

/** One handler's sequence model in one revision. */
export interface HandlerSequence {
  model: SequenceModel;
  /** The handler's name in its file. */
  loc: ArchLoc;
}

/** A handler both revisions have whose diagram differs. */
export interface SequencePair {
  key: string;
  before: SequenceModel;
  after: SequenceModel;
  entry: DiffEntry;
}

/** What a handler is known by across revisions: its unit, its service or agent, and its route
 *  (an HTTP handler's method and path) or else its symbol's name. Not read from its wire
 *  contract, which an agent's handler has none of. */
export function sequenceKey(arch: ArchModel, uri: string, owner: string, symbolName: string, model: SequenceModel): string {
  const unit = arch.nodes.find((n) => [...n.services, ...n.agents].some((m) => m.name === owner && sameFile(m.loc.uri, uri)));
  const what = model.trigger?.kind === "Request" ? model.trigger.label : symbolName;
  return `${unit ? `${unit.name}.` : ""}${owner}: ${what}`;
}

/** What the handler does, in order (`calls`, replies left out), and everything the diagram says
 *  (`all`). Ids, ranges and files are left out: they move when nothing else does. */
function facts(m: SequenceModel): { calls: string[]; all: string } {
  const who = new Map(m.participants.map((p) => [p.id, p]));
  const name = (id: number): string => who.get(id)?.name ?? "";
  const calls = m.messages
    // The inbound request is the handler's own route, and a reply is not something it calls.
    .filter((x) => x.kind !== "Return" && who.get(x.from)?.kind !== "Actor")
    .map((x) => (x.kind === "StateWrite" ? x.label : `${name(x.to)}.${typeof x.head === "string" ? x.head : x.label}`).replace(/\s+/g, " "));
  const messages = m.messages.map((x) => [x.kind, name(x.from), name(x.to), x.label, x.block, x.repeated ? 1 : 0]);
  const blocks = m.blocks.map((b) => [b.kind, b.parent, b.parentBranch, b.helper?.name, b.branches.map((r) => [r.label, r.reply])]);
  return { calls, all: JSON.stringify([m.trigger?.label, messages, blocks]) };
}

/** `a` without `b`, counting repeats. */
function less(a: readonly string[], b: readonly string[]): string[] {
  const left = [...b];
  return a.filter((x) => {
    const i = left.indexOf(x);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
}

const SHOWN = 4;

function listed(sign: string, calls: readonly string[]): string[] {
  const names = [...new Set(calls)];
  const more = names.length - SHOWN;
  return [...names.slice(0, SHOWN).map((c) => `${sign}${c}`), ...(more > 0 ? [`${sign}${more} more`] : [])];
}

/** The handlers both revisions have whose diagram differs: those that call something else, or in
 *  another order, before those that make the same calls. An added or removed handler is left
 *  to the sections that list it already. */
export function diffSequences(before: Record<string, HandlerSequence>, after: Record<string, HandlerSequence>): SequencePair[] {
  const moved: SequencePair[] = [];
  const same: SequencePair[] = [];
  for (const [key, a] of Object.entries(after)) {
    const b = before[key];
    if (!b) continue;
    const [fb, fa] = [facts(b.model), facts(a.model)];
    if (fb.all === fa.all) continue;
    const delta = [...listed("+", less(fa.calls, fb.calls)), ...listed("−", less(fb.calls, fa.calls))].join(", ");
    const sameCalls = delta === "" && fa.calls.join("\0") === fb.calls.join("\0");
    const detail = delta || (sameCalls ? "the same calls in the same order; branches, arguments or replies differ" : "the same calls in another order");
    const entry: DiffEntry = { change: "changed", element: "handler", name: key, detail, loc: a.loc };
    (sameCalls ? same : moved).push({ key, before: b.model, after: a.model, entry });
  }
  return [...moved, ...same];
}

/** An agent's stored fields as `bynk/agentShape` declares them: the storage kind, and the type at
 *  each position inside. */
export type StoredFields = Record<string, { kind: string; paths: Record<string, string> }>;

/** Read the declared half of a `bynk/agentShape` answer. `undefined` for any other shape, and
 *  for an agent whose file does not parse, whose fields are not known rather than none. */
export function readStoredFields(raw: unknown): StoredFields | undefined {
  const r = raw as { declared?: unknown; declaredStatus?: unknown } | null | undefined;
  if (!Array.isArray(r?.declared) || r.declaredStatus === "unknown") return undefined;
  const out: StoredFields = {};
  for (const f of r.declared) {
    if (typeof f?.name !== "string" || typeof f.kind !== "string" || !Array.isArray(f.paths)) return undefined;
    const paths: Record<string, string> = { [f.name]: String(f.refinement || f.type) };
    for (const p of f.paths) paths[String(p?.path)] = String(p?.refinement || p?.type);
    out[f.name] = { kind: f.kind, paths };
  }
  return out;
}

/** One agent's stored fields added, removed, or stored in another shape. */
export function diffStored(key: string, before: StoredFields, after: StoredFields, loc: ArchLoc | null): DiffEntry[] {
  const out: DiffEntry[] = [];
  const add = (change: DiffEntry["change"], name: string, detail: string): void => {
    out.push({ change, element: "stored field", name: `${key}: ${name}`, detail, loc: change === "removed" ? null : loc });
  };
  for (const [name, a] of Object.entries(after)) {
    const b = before[name];
    if (!b) add("added", name, a.kind);
    else if (b.kind !== a.kind) add("changed", name, `${b.kind} → ${a.kind}`);
    else {
      const at = [...new Set([...Object.keys(a.paths), ...Object.keys(b.paths)])].filter((p) => a.paths[p] !== b.paths[p]);
      if (at.length === 0) continue;
      // The field's own type holds every type inside it: a position inside says more. The server
      // writes one as `seats#1.standard?.level` or `state|Open.by`; its outermost part is enough.
      const inside = [...new Set(at.map((p) => p.replace(/#\d+|\?/g, "").replace(/\|/g, ".")))].filter((p) => p !== name);
      const outer = inside.filter((p) => !inside.some((q) => p.startsWith(`${q}.`)));
      const where = outer.slice(0, 3).join(", ") + (outer.length > 3 ? ` and ${outer.length - 3} more` : "");
      add("changed", name, where ? `stored differently at ${where}` : `${b.paths[name]} → ${a.paths[name]}`);
    }
  }
  for (const [name, b] of Object.entries(before)) if (!after[name]) add("removed", name, b.kind);
  return out;
}
