// #225: an agent `store` write may store a value larger than a Durable Object allows. The fact
// comes from `bynk/agentStateModel` (bynk-lang/bynk#3803): each write names the type it stores
// (`valueType`) and, where the type has a wire shape, a reference (`valueRef`) into the model's
// own type table. A write with no `valueRef` (a `remove`, a type with no shape) gets no hint.
//
// Only a type with no bound in its own shape is flagged: a `Bytes` (unless a named type bounds it
// with a predicate), a `List` or a `Map`. A bare `String` is not (see `payloadHintsCore.ts`).
//
// The model does not say whether a deployed class is SQLite-backed (8 MB per value) or a legacy
// key-value-backed one (128 KiB), so the message names both limits and does not assume either.

import { formatLimit, type Plan } from "./platformLimitsCore";
import { MAX_SHOWN, unboundedIn, type TypeTable, type Unbounded } from "./payloadHintsCore";
import type { WcRef } from "./webview/wireContractTypes";

interface Pos {
  line: number;
  character: number;
}

/** The parts of a state-model write the hints read (`valueRef` comes off the wire). */
export interface WriteLike {
  field: string;
  op: string;
  range: { start: Pos; end: Pos };
  valueType?: unknown;
  valueRef?: unknown;
}

export interface StoreHint {
  field: string;
  op: string;
  range: { start: Pos; end: Pos };
  unbounded: Unbounded[];
  message: string;
}

const REF_KINDS = new Set(["Base", "Bytes", "Named", "Inst"]);

function asRef(v: unknown): WcRef | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const kind = (v as { kind?: unknown }).kind;
  return typeof kind === "string" && REF_KINDS.has(kind) ? (v as WcRef) : undefined;
}

function describe(found: Unbounded[]): string {
  const shown = found.slice(0, MAX_SHOWN).map((u) => (u.path === "" ? `a \`${u.type}\`` : `\`${u.path}\` (\`${u.type}\`)`));
  const more = found.length - shown.length;
  return shown.join(", ") + (more > 0 ? ` and ${more} more` : "");
}

/** The hints for one agent: its writes (every handler's) against its type table. The plan only
 *  chooses the figures; both Durable Object limits are the same on both plans today. */
export function storeHints(writes: readonly WriteLike[], table: TypeTable, plan: Plan): StoreHint[] {
  const out: StoreHint[] = [];
  const limits = `${formatLimit("durableObjectValue", plan)} on a SQLite-backed class and ${formatLimit("durableObjectLegacyValue", plan)} on a legacy key-value-backed one; the model does not say which this is`;
  for (const w of writes) {
    const ref = asRef(w.valueRef);
    if (!ref) continue;
    const found = unboundedIn(ref, "", table);
    if (found.length === 0) continue;
    const stored = typeof w.valueType === "string" && w.valueType !== "" ? ` \`${w.valueType}\`` : "";
    out.push({
      field: w.field,
      op: w.op,
      range: w.range,
      unbounded: found.slice(0, MAX_SHOWN),
      message: `This write to \`${w.field}\` may exceed a Durable Object value limit: it stores${stored} holding ${describe(found)}, which the type does not bound. The limit is ${limits}.`,
    });
  }
  return out;
}
