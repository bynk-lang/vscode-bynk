// Writing the migration step, slice 4 (#228; docs/design/migration-step.md, 4.8):
// the side-by-side of the shape the lock recorded and the shape the source declares,
// from the compiler's `bynk/agentShape` (bynk-lang/bynk#4984). Both halves come from
// the compiler in one form (`agent_snapshot`), so a record or sum, recorded with its
// names erased, compares like for like; the extension never derives either itself.
// Pure: no `vscode` import, no Node import. The answer is read strictly: any other
// shape is no answer, and the command then does nothing.

import type { NonAdditiveData } from "./migrationRenameCore";

export interface ShapePath {
  path: string;
  type: string;
}

export interface ShapeField {
  name: string;
  kind: string;
  type: string;
  refinement: string;
  renamedFrom: string[];
  paths: ShapePath[];
}

export interface AgentShape {
  agent: string;
  lock: "read" | "absent" | "unreadable";
  declared: ShapeField[];
  locked?: { version: number; floor: number; fields: ShapeField[] };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function readField(raw: unknown): ShapeField | undefined {
  if (!isObject(raw)) return undefined;
  if (typeof raw.name !== "string" || raw.name === "") return undefined;
  if (typeof raw.kind !== "string" || typeof raw.type !== "string" || typeof raw.refinement !== "string") return undefined;
  if (!Array.isArray(raw.renamedFrom) || !raw.renamedFrom.every((n) => typeof n === "string")) return undefined;
  if (!Array.isArray(raw.paths)) return undefined;
  const paths: ShapePath[] = [];
  for (const p of raw.paths) {
    if (!isObject(p) || typeof p.path !== "string" || typeof p.type !== "string") return undefined;
    paths.push({ path: p.path, type: p.type });
  }
  return { name: raw.name, kind: raw.kind, type: raw.type, refinement: raw.refinement, renamedFrom: raw.renamedFrom as string[], paths };
}

function readFields(raw: unknown): ShapeField[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: ShapeField[] = [];
  for (const f of raw) {
    const field = readField(f);
    if (!field) return undefined;
    out.push(field);
  }
  return out;
}

/** Read a `bynk/agentShape` answer strictly. `null` (an agent the request does not
 *  find) and every other shape are `undefined`. */
export function readAgentShape(raw: unknown): AgentShape | undefined {
  if (!isObject(raw)) return undefined;
  if (typeof raw.agent !== "string" || raw.agent === "") return undefined;
  if (raw.lock !== "read" && raw.lock !== "absent" && raw.lock !== "unreadable") return undefined;
  const declared = readFields(raw.declared);
  if (!declared) return undefined;
  if (raw.locked === undefined || raw.locked === null) return { agent: raw.agent, lock: raw.lock, declared };
  const l = raw.locked;
  if (!isObject(l) || typeof l.version !== "number" || !Number.isInteger(l.version) || typeof l.floor !== "number" || !Number.isInteger(l.floor)) return undefined;
  const fields = readFields(l.fields);
  if (!fields) return undefined;
  return { agent: raw.agent, lock: raw.lock, declared, locked: { version: l.version, floor: l.floor, fields } };
}

/** What there is to compare, or why there is not. */
export type Comparable = { ok: true; version: number; locked: ShapeField[]; declared: ShapeField[] } | { ok: false; reason: string };

export function comparable(shape: AgentShape | undefined, cls: string): Comparable {
  if (!shape) return { ok: false, reason: "The language server did not answer with a shape for this class." };
  if (shape.agent !== cls) return { ok: false, reason: "The language server answered for another class." };
  if (shape.lock === "absent") return { ok: false, reason: "There is no bynk.schema.lock, so there is no stored shape to compare." };
  if (shape.lock === "unreadable") return { ok: false, reason: "bynk.schema.lock cannot be read, so there is no stored shape to compare." };
  if (!shape.locked) return { ok: false, reason: `bynk.schema.lock records no class ${cls}, so there is no stored shape to compare.` };
  return { ok: true, version: shape.locked.version, locked: shape.locked.fields, declared: shape.declared };
}

/** One field as the documents list it, the same way on both sides: `name: Kind[Type]`,
 *  ` (was a, b)` for a recorded rename, a `where` line when the refinement differs
 *  from the type, and a line for each position beneath the field. */
export function shapeFieldLines(f: ShapeField): string[] {
  const lines = [`${f.name}: ${f.kind}[${f.type}]${f.renamedFrom.length > 0 ? ` (was ${f.renamedFrom.join(", ")})` : ""}`];
  if (f.refinement !== "" && f.refinement !== f.type) lines.push(`  refined: ${f.refinement}`);
  for (const p of f.paths) if (p.path !== f.name) lines.push(`  ${p.path}: ${p.type}`);
  return lines;
}

/** The diagnostic's own account of what changed, from its data (never its message). */
export function changeLines(data: NonAdditiveData): string[] {
  const out: string[] = [];
  if (data.removed.length > 0) out.push(`removed: ${data.removed.map((r) => r.name).join(", ")}`);
  if (data.retyped.length > 0) out.push(`retyped: ${data.retyped.map((r) => r.name).join(", ")}`);
  if (data.rekinded.length > 0) out.push(`changed storage kind: ${data.rekinded.map((r) => r.name).join(", ")}`);
  if (data.renameHints.length === 1) out.push(`looks like a rename: ${data.renameHints[0].from} -> ${data.renameHints[0].to}`);
  return out;
}

/** The text of one side. Both sides open with the same heading lines, so the diff
 *  shows the shapes and not the header. */
export function shapeDocument(side: "locked" | "declared", cls: string, version: number, fields: ShapeField[], data: NonAdditiveData): string {
  const head = [`${cls}: the stored shape against the declared shape`, "What the compiler says changed:", ...changeLines(data).map((l) => `  ${l}`), ""];
  head.push(side === "locked" ? `Stored as version ${version} (bynk.schema.lock):` : "Declared in the source (as the lock would record it now):");
  const body = fields.length === 0 ? ["  (no stored fields)"] : fields.flatMap(shapeFieldLines).map((l) => `  ${l}`);
  return [...head, ...body, ""].join("\n");
}

export const NEEDS_NEWER = "Compare Stored Shape needs a newer bynk: this language server does not answer bynk/agentShape, or the diagnostic carries no data.";
