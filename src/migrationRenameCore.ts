// Writing the migration step, slice 4 (#228; docs/design/migration-step.md, 4.5 and
// Q7): **Rename with replaces** on `bynk.agent.non_additive_state_change`. The
// compiler's `data` on that diagnostic (bynk-lang/bynk#4983) names the removed
// fields and the one rename it infers; this module reads it strictly, decides
// whether the cheaper fix (` replaces old` on the renamed `store` field) may be
// offered, and finds where it goes. Pure: no `vscode` import, no Node import.
// Anything not certain is refused, and a refusal is the step alone (Q7(b)): the
// message text is never parsed.

import { fieldReplacesInsertion, type FieldInsertion } from "./fieldReplacesInsertCore";
import { blankNonCode, findAgentName } from "./migrationStepCore";
import { fieldReplacesAvailable } from "./renameContractCore";

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The diagnostic's `data` (`non_additive_state_data`, `bynk-check/src/schema_registry.rs`
 *  at v0.902.18), reduced to what the extension uses. */
export interface NonAdditiveData {
  /** `unit.Agent`, the lock's key. */
  agent: string;
  lockedVersion: number;
  removed: { name: string }[];
  retyped: { name: string }[];
  rekinded: { name: string }[];
  /** `{ from, to }` pairs: the compiler infers none, or exactly one. */
  renameHints: { from: string; to: string }[];
  /** Several removed and added fields share a shape: the compiler does not guess. */
  renameAmbiguous: boolean;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function names(raw: unknown): { name: string }[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: { name: string }[] = [];
  for (const e of raw) {
    if (!isObject(e) || typeof e.name !== "string" || e.name === "") return undefined;
    out.push({ name: e.name });
  }
  return out;
}

/** Read the diagnostic's `data` strictly. A value of any other shape (an older
 *  server sends none, a newer one may add fields it keeps compatible, but a wrong
 *  type is not ours to interpret) is `undefined`, never a partial answer. */
export function readNonAdditiveData(raw: unknown): NonAdditiveData | undefined {
  if (!isObject(raw)) return undefined;
  if (typeof raw.agent !== "string" || raw.agent === "") return undefined;
  if (typeof raw.lockedVersion !== "number" || !Number.isInteger(raw.lockedVersion) || raw.lockedVersion < 0) return undefined;
  if (typeof raw.renameAmbiguous !== "boolean") return undefined;
  const removed = names(raw.removed);
  const retyped = names(raw.retyped);
  const rekinded = names(raw.rekinded);
  if (!removed || !retyped || !rekinded) return undefined;
  if (!Array.isArray(raw.renameHints)) return undefined;
  const renameHints: { from: string; to: string }[] = [];
  for (const h of raw.renameHints) {
    if (!isObject(h) || typeof h.from !== "string" || typeof h.to !== "string") return undefined;
    renameHints.push({ from: h.from, to: h.to });
  }
  return { agent: raw.agent, lockedVersion: raw.lockedVersion, removed, retyped, rekinded, renameHints, renameAmbiguous: raw.renameAmbiguous };
}

export type RenameOffer = { ok: true; from: string; to: string } | { ok: false; reason: string };

/** Whether **Rename with replaces** is offered for `cls` (`unit.Agent`). Offered only
 *  when the compiler's data names exactly one rename (not ambiguous), the old name is
 *  one of the fields the lock recorded and the new one is not, and the server parses a
 *  field `replaces` clause. Every refusal says why, for the log and the tests. */
export function renameOffer(data: NonAdditiveData | undefined, cls: string, flag: boolean | undefined, serverVersion: string | undefined): RenameOffer {
  if (!data) return { ok: false, reason: "the diagnostic carries no data" };
  if (data.agent !== cls) return { ok: false, reason: "the data is for another class" };
  if (data.renameAmbiguous) return { ok: false, reason: "the rename is ambiguous" };
  if (data.renameHints.length !== 1) return { ok: false, reason: "the compiler infers no single rename" };
  const { from, to } = data.renameHints[0];
  if (!IDENT.test(from) || !IDENT.test(to) || from === to) return { ok: false, reason: "the names are not distinct identifiers" };
  if (!data.removed.some((r) => r.name === from)) return { ok: false, reason: "the old name is not a removed field" };
  if (data.removed.some((r) => r.name === to)) return { ok: false, reason: "the new name is also removed" };
  if (!fieldReplacesAvailable(flag, serverVersion)) return { ok: false, reason: "the server does not parse a field replaces clause" };
  return { ok: true, from, to };
}

/** The offset where the name of `store <field>:` starts inside `agent <agent> {…}`,
 *  found lexically (the file may not parse). `undefined` when the agent, its body or
 *  the field is not found, or the field is declared more than once. */
export function findStoreField(text: string, agent: string, field: string): number | undefined {
  const at = findAgentName(text, agent);
  if (!at) return undefined;
  const code = blankNonCode(text);
  const open = code.indexOf("{", at.end);
  if (open < 0) return undefined;
  let depth = 0;
  let close = -1;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) {
      close = i;
      break;
    }
  }
  if (close < 0) return undefined;
  const body = code.slice(open, close);
  const re = /(^|[^A-Za-z0-9_])store(\s+)([A-Za-z_][A-Za-z0-9_]*)\s*:/g;
  const found: number[] = [];
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (m[3] === field) found.push(open + m.index + m[1].length + "store".length + m[2].length);
  }
  return found.length === 1 ? found[0] : undefined;
}

/** The insertion for the rename: ` replaces from` after the type of the renamed
 *  `store` field, via the rename work's own scan (#227), which refuses a shape it is
 *  not sure of and a clause already there. */
export function renameInsertion(text: string, offer: { from: string; to: string }, agent: string): FieldInsertion {
  const start = findStoreField(text, agent, offer.to);
  if (start === undefined) return { ok: false, reason: `the \`store ${offer.to}\` field was not found in \`agent ${agent}\`.` };
  // A `store` field's annotations (`@ttl`, `@indexed`) can start the next line: the scan
  // refuses what it cannot tell (`store: true`).
  return fieldReplacesInsertion(text, start, offer.from, { store: true });
}

export const RENAME_PICK = "Rename with replaces";
export const STEP_PICK = "Write migration step instead";
export const COMPARE_PICK = "Compare Stored Shape…";

/** The choices of the quick pick, in order: the cheaper fix first (Q7(a)), the step
 *  second, and the shape comparison last when the server can answer it. */
export function renamePickItems(from: string, to: string, compare = false): { label: string; detail: string }[] {
  const items = [
    { label: RENAME_PICK, detail: `"${to}" looks like "${from}" renamed: add "replaces ${from}" to keep the stored data. No step is needed.` },
    { label: STEP_PICK, detail: "Also transforms the stored value. Writes a \"migrate from\" step with holes to fill." },
  ];
  if (compare) items.push({ label: COMPARE_PICK, detail: "Open the stored shape beside the declared shape." });
  return items;
}
