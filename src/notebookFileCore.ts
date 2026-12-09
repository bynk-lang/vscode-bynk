// #151, #333: the notebook file: its type, its shape, reading and writing it. This is the part the core keeps, since the
// serializer VS Code asks for at the first `.bynknb` it opens reads it; the rest of the notebook's pure logic is in
// `notebookCore.ts`, which only the notebook body (`features/notebook.js`) and Generate Edge Cases use. No `vscode`
// import. See `notebookCore.ts` for the file's format.

export const NOTEBOOK_TYPE = "bynk-notebook";
export const NOTEBOOK_VERSION = 1;

// ---------------------------------------------------------------------------
// The file

export interface NbCell {
  kind: "markdown" | "code";
  source: string;
}

export interface Notebook {
  /** The unit a cell without its own `// @unit` runs in. */
  unit?: string;
  cells: NbCell[];
}

const UNIT_NAME = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

export function isUnitName(s: string): boolean {
  return UNIT_NAME.test(s);
}

/** Read a `.bynknb` file. An empty file is an empty notebook; anything else
 *  that isn't a notebook is an error to show, never a crash. */
export function parseNotebook(text: string): { notebook: Notebook } | { error: string } {
  if (text.trim() === "") return { notebook: { cells: [] } };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { error: `Not a Bynk notebook: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { error: "Not a Bynk notebook: expected a JSON object." };
  const o = raw as Record<string, unknown>;
  if (typeof o.version === "number" && o.version > NOTEBOOK_VERSION) {
    return { error: `This notebook is version ${o.version}; this extension reads up to version ${NOTEBOOK_VERSION}. Update the Bynk extension.` };
  }
  if (!Array.isArray(o.cells)) return { error: 'Not a Bynk notebook: it has no "cells" array.' };
  const cells: NbCell[] = [];
  for (const [i, c] of o.cells.entries()) {
    if (c === null || typeof c !== "object") return { error: `Cell ${i + 1} is not an object.` };
    const cell = c as Record<string, unknown>;
    const kind = cell.kind === "markdown" ? "markdown" : cell.kind === "code" ? "code" : undefined;
    if (!kind) return { error: `Cell ${i + 1} has kind ${JSON.stringify(cell.kind) ?? "nothing"}; it must be "markdown" or "code".` };
    const src = cell.source;
    const source = typeof src === "string" ? src : Array.isArray(src) && src.every((l) => typeof l === "string") ? (src as string[]).join("\n") : undefined;
    if (source === undefined) return { error: `Cell ${i + 1}'s source must be a string or an array of lines.` };
    cells.push({ kind, source });
  }
  const unit = typeof o.unit === "string" && isUnitName(o.unit) ? o.unit : undefined;
  return { notebook: { unit, cells } };
}

/** A notebook as the text of its file. */
export function serializeNotebook(nb: Notebook): string {
  const doc: Record<string, unknown> = { version: NOTEBOOK_VERSION };
  if (nb.unit) doc.unit = nb.unit;
  doc.cells = nb.cells.map((c) => ({ kind: c.kind, source: c.source === "" ? [] : c.source.split("\n") }));
  return JSON.stringify(doc, null, 2) + "\n";
}
