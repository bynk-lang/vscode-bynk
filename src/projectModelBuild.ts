// #333, slice 8: the architecture model of a project built from its unit headers, the part of
// `projectModel.ts` that only the Project view body (`projectTree.ts`) uses. `projectModel.ts` keeps the
// header reader the core calls (`parseUnitHeader`); this module is bundled into `out/features/projectTree.js`
// alone, so it stays out of `extension.js`. No `vscode` import.

import type { ArchLoc, ArchModel } from "./webview/architectureTypes";
import { type UnitKind, type UnitHeader, type ProjectUnit, type UnitGroup } from "./projectModel";

const GROUPS: { kind: UnitKind; label: string }[] = [
  { kind: "context", label: "Contexts" },
  { kind: "commons", label: "Commons" },
  { kind: "adapter", label: "Adapters" },
  { kind: "test", label: "Tests" },
];

function headerLoc(h: UnitHeader): ArchLoc {
  const start = { line: h.line, character: h.character };
  return { uri: h.uri, range: { start, end: { line: h.line, character: h.character + h.name.length } } };
}

/**
 * Join the header scan and the architecture model into the sidebar's unit
 * groups, each unit carrying its `consumes` edges in both directions
 * (DECISION C). Units the model knows but no scanned file declares (a
 * platform adapter such as `bynk.cloudflare`) are kept, at the model's
 * location. Empty groups are dropped; units sort by name.
 */
export function buildProjectModel(headers: readonly UnitHeader[], arch: ArchModel | null): UnitGroup[] {
  const units = new Map<string, ProjectUnit>();
  const key = (kind: UnitKind, name: string) => `${kind}:${name}`;

  for (const h of headers) {
    const k = key(h.kind, h.name);
    const u = units.get(k);
    if (u) {
      u.files.push(h.uri);
      continue;
    }
    units.set(k, {
      kind: h.kind,
      name: h.name,
      files: [h.uri],
      loc: headerLoc(h),
      arch: undefined,
      consumes: [],
      consumedBy: [],
    });
  }

  // Keyed by kind and name: a context and an adapter may share a name.
  const nodes = new Map<string, ProjectUnit>();
  for (const node of arch?.nodes ?? []) {
    const kind: UnitKind = node.kind === "Adapter" ? "adapter" : "context";
    const k = key(kind, node.name);
    let u = units.get(k);
    if (!u) {
      u = { kind, name: node.name, files: [node.loc.uri], loc: undefined, arch: undefined, consumes: [], consumedBy: [] };
      units.set(k, u);
    }
    u.arch = node;
    u.loc = node.loc;
    nodes.set(k, u);
  }
  // An edge names its ends without a kind. Only a context consumes, and a
  // `consumes` target is a context or an adapter; prefer the context on a
  // name clash, as the language resolves a unit name.
  const unitNamed = (name: string) => nodes.get(key("context", name)) ?? nodes.get(key("adapter", name));

  for (const e of arch?.edges ?? []) {
    unitNamed(e.from)?.consumes.push({ unit: e.to, capabilities: e.capabilities, loc: e.loc });
    unitNamed(e.to)?.consumedBy.push({ unit: e.from, capabilities: e.capabilities, loc: e.loc });
  }

  const groups: UnitGroup[] = [];
  for (const g of GROUPS) {
    const list = [...units.values()]
      .filter((u) => u.kind === g.kind)
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const u of list) {
      u.files.sort();
      u.consumes.sort((a, b) => a.unit.localeCompare(b.unit));
      u.consumedBy.sort((a, b) => a.unit.localeCompare(b.unit));
    }
    if (list.length > 0) groups.push({ ...g, units: list });
  }
  return groups;
}

