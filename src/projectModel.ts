// #2097: the project sidebar's model — the `vscode`-free half of
// `projectTree.ts`, so the unit tests build the tree from a pinned
// architecture-model fixture without a live server.
//
// DECISION A: structure comes from `bynk/architectureModel` (contexts,
// adapters and `consumes` edges) plus a cheap header scan of the project's
// `.bynk` files, which also finds the commons and test units the architecture
// model does not cover. Declarations are not here: the tree fetches them
// lazily from document symbols when a unit is expanded.

import type { ArchLoc, ArchNode } from "./webview/architectureTypes";

export type UnitKind = "context" | "commons" | "adapter" | "test";

/** A unit header found at the top of a `.bynk` file. */
export interface UnitHeader {
  kind: UnitKind;
  name: string;
  uri: string;
  /** Where the unit's name is, for click-to-source. */
  line: number;
  character: number;
}

const HEADER = /^(\s*)(context|commons|adapter|suite)\s+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)/;
const FENCE = /^\s*-{3,}\s*$/;

/**
 * Find a file's unit header: the first `context`/`commons`/`adapter`/`suite`
 * line outside a `--- … ---` doc block. A `suite` (a test file) is reported
 * as kind `test`, named after the unit it tests. `undefined` when the file
 * has no recognisable header (a parse error, an empty file).
 */
export function parseUnitHeader(text: string): Omit<UnitHeader, "uri"> | undefined {
  const lines = text.split(/\r?\n/);
  let inDoc = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      inDoc = !inDoc;
      continue;
    }
    if (inDoc) continue;
    const m = HEADER.exec(line);
    if (!m) continue;
    const keyword = m[2];
    const kind: UnitKind = keyword === "suite" ? "test" : (keyword as UnitKind);
    // The name ends the match, so it starts where the match ends minus its length.
    return { kind, name: m[3], line: i, character: m[0].length - m[3].length };
  }
  return undefined;
}

/** One end of a `consumes` edge, seen from a unit. */
export interface EdgeRef {
  /** The unit at the other end. */
  unit: string;
  /** The braced capability selection; empty for a whole-unit `consumes`. */
  capabilities: string[];
  /** The `consumes` clause (in the consuming unit's file). */
  loc: ArchLoc;
}

export interface ProjectUnit {
  kind: UnitKind;
  name: string;
  /** The unit's files (a multi-file unit has several), sorted. */
  files: string[];
  /** The header to open on click: the architecture node's location when the
   *  model has one, else the first file's header. */
  loc: ArchLoc | undefined;
  /** The architecture node, for contexts and adapters the model covers. */
  arch: ArchNode | undefined;
  consumes: EdgeRef[];
  consumedBy: EdgeRef[];
}

export interface UnitGroup {
  kind: UnitKind;
  label: string;
  units: ProjectUnit[];
}
