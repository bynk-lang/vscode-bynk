// `DomainModel` (the `bynk/typeModel` answer, read by `domainModelCore.ts`) → the structure
// IR: the domain model as a UML class diagram (docs/design/domain-model-diagram.md, 4.1).
//
// - Each unit is a group, folded by default; opened, it holds a class box per type.
//   Newer answers include a unit kind; older answers leave the stereotype blank.
// - A box has a stereotype (`«record»`), the name, the boundary marks in words under it,
//   and a compartment: a record's fields, a sum's variants, a refined, alias or opaque
//   type's base. Field targets and multiplicities label edges when the server supplies them;
//   older answers keep the unlabelled type-level references.
// - A `has` edge runs to each resolved field target, or each type-level reference when targets
//   are absent. Between folded units the edges are lifted to the units and counted. A
//   self-reference is no edge (a self-loop does not lay out); the box's tooltip says it.
//
// Pure: no DOM, no `vscode`.

import { clip, marksOf, someOf, type DomainModel, type DomainType, type Range } from "../../domainModelCore";
import type { ArchLoc } from "../../webview/architectureTypes";
import type { StructDiagram, StructEdge, StructItem, StructNode, StructNodeKind } from "./ir";

export interface DomainOptions {
  /** The units (by name) the reader opened. */
  expanded: ReadonlySet<string>;
  /** Every unit that holds a type is open and cannot be folded: a filtered view shows what matched,
   *  not a row of closed groups. */
  fixedOpen?: boolean;
  /** Each box offers Show Impact (the ↗ link). Off where the host has no Impact view (the web). Default on. */
  impact?: boolean;
}

export const ids = {
  unit: (unit: string): string => `u:${unit}`,
  type: (id: string): string => `t:${id}`,
  item: (id: string, index: number): string => `i:${id}/${index}`,
  edge: (from: string, to: string, occurrence?: number): string => `has:${from}>${to}${occurrence === undefined ? "" : `#${occurrence}`}`,
};

/** The most type boxes drawn without asking. A project past it opens folded and an expansion that
 *  would pass it asks first (design 4.6). 300 from the measurement in #327 (`scripts/measure-domain-cap.mjs`,
 *  design 4.6): layout of 300 generated types took about half a second there (about 4 s in slice 2's
 *  run, the worst case accepted; the two disagree for a reason nobody has confirmed); the request
 *  stays under 20 ms. The layout runs on the page's thread, so this is the number to revisit if
 *  real projects feel slow. */
export const TYPE_CAP = 300;
/** The most compartment lines of one box; the rest are summed as "… and N more". */
export const MAX_LINES = 15;
/** A compartment line is clipped to this many characters. */
export const LINE_WIDTH = 72;

/** Whether drawing `count` types needs the reader's say-so: past the cap, and, when they have already
 *  accepted a size (`accepted`, 0 for none), well past what they accepted (the cap again beyond it),
 *  so one yes to a few over the cap is no yes to 1000 (design 4.6). */
export function needsConfirmation(count: number, accepted: number): boolean {
  return count > TYPE_CAP && (accepted === 0 || count > accepted + TYPE_CAP);
}

/** What the reader has accepted after folding units back to `count` drawn types: nothing, once the
 *  drawing is back within the cap. */
export function acceptedAfterFold(count: number, accepted: number): number {
  return count <= TYPE_CAP ? 0 : accepted;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

const KIND_NODE: Record<DomainType["kind"], StructNodeKind> = {
  record: "record",
  sum: "sum",
  refined: "refined",
  alias: "alias",
  opaque: "opaque",
  other: "type",
};

function loc(type: DomainType): ArchLoc | null {
  return type.loc;
}

/** The type's name with its generic parameters and their bounds (`Box[T]`, `Cache[K: Hash, V]`); the
 *  plain name for a type that has none, or from a server that does not say (bynk v0.908.10). */
export function displayName(type: DomainType): string {
  if (type.typeParams.length === 0) return type.name;
  const params = type.typeParams.map((p) => (p.bounds.length > 0 ? `${p.name}: ${p.bounds.join(" + ")}` : p.name));
  return `${type.name}[${params.join(", ")}]`;
}

function fieldLine(field: { name: string; type: string; default: boolean; where?: string[] }): string {
  const bound = field.where && field.where.length > 0 ? ` where ${field.where.join(", ")}` : "";
  return `${field.name}: ${field.type}${bound}${field.default ? " = …" : ""}`;
}

/** The compartment's lines for a type, before clipping: its fields, variants or base. Shared by the
 *  drawing, the list view and the Mermaid copy, so the three say the same. */
export function declarationLines(type: DomainType): string[] {
  switch (type.kind) {
    case "record":
      return type.fields.map(fieldLine);
    case "sum":
      return type.variants.map((v) => (v.fields.length > 0 ? `${v.name}(${v.fields.map((f) => fieldLine({ ...f, default: false })).join(", ")})` : v.name));
    case "alias":
      return type.refines ? [`= ${type.refines.base}`] : [];
    case "refined":
      return type.refines ? [`${type.refines.base}${type.refines.predicates.length > 0 ? ` where ${type.refines.predicates.join(", ")}` : ""}`] : [];
    case "opaque":
      return type.refines ? [`opaque ${type.refines.base}${type.refines.predicates.length > 0 ? ` where ${type.refines.predicates.join(", ")}` : ""}`] : [];
    default:
      return [];
  }
}

/** Where each compartment line leads, aligned with `declarationLines`: a field's or a variant's own
 *  place when the server says where it is (bynk v0.908.10), else the type's. */
function lineLocs(type: DomainType): (ArchLoc | null)[] {
  const own = loc(type);
  const at = (range: Range | undefined): ArchLoc | null => (own && range ? { uri: own.uri, range } : own);
  if (type.kind === "record") return type.fields.map((f) => at(f.range));
  if (type.kind === "sum") return type.variants.map((v) => at(v.range));
  return declarationLines(type).map(() => own);
}

function items(type: DomainType): StructItem[] {
  const all = declarationLines(type);
  const places = lineLocs(type);
  const shown = all.slice(0, MAX_LINES);
  const out: StructItem[] = shown.map((text, i) => ({
    ref: { id: ids.item(type.id, i), loc: places[i] ?? loc(type) },
    text: clip(text, LINE_WIDTH),
    role: "attribute" as const,
  }));
  const more = all.length - shown.length + type.moreMembers;
  if (more > 0) out.push({ ref: { id: ids.item(type.id, MAX_LINES), loc: null }, text: `… and ${more} more`, role: "attribute" });
  return out;
}

/** The tooltip lines under a box's description. */
function noteOf(type: DomainType): string {
  const parts: string[] = [];
  if (type.doc) parts.push(type.doc);
  parts.push(type.id);
  for (const mark of marksOf(type)) {
    if (mark.kind === "stored") parts.push(`Stored in ${mark.detail.join(", ")}.`);
    else if (mark.kind === "locked") {
      const by = type.boundary.lockedBy;
      parts.push(by.length > 0 ? `Locked by ${someOf(by)}, so bynk.schema.lock pins it.` : `Reached from a locked ${mark.detail[0] ?? "entry"}, so bynk.schema.lock pins it.`);
    } else {
      const roots = type.boundary.wireRoots;
      parts.push(roots.length > 0 ? `Reaches a wire contract through ${someOf(roots)}, directly or through what it contains.` : "Reaches a wire contract, directly or through what it contains.");
    }
  }
  if (type.references.includes(type.id)) parts.push("References itself.");
  if (type.external.length > 0) parts.push(`Also mentions ${type.external.join(", ")}, which the project does not declare.`);
  return parts.join("\n");
}

const KIND_WORD: Record<DomainType["kind"], string> = {
  record: "record",
  sum: "sum type",
  refined: "refined type",
  alias: "alias",
  opaque: "opaque type",
  other: "type",
};

/** The sentence a screen reader hears for a type: `Order, record in shop.orders, 4 fields, wire, locked
 *  by event, stored in Cart.order`. The drawn text (a stereotype, a name, the marks, the lines) is
 *  fragments of it. */
export function accessibleName(type: DomainType): string {
  const kind = type.event ? "event" : type.kind === "other" ? (type.rawKind ?? "type") : KIND_WORD[type.kind];
  const parts = [displayName(type), `${kind} in ${type.unit}`];
  if (type.kind === "record") parts.push(type.fields.length + type.moreMembers === 0 ? "no fields" : plural(type.fields.length + type.moreMembers, "field"));
  if (type.kind === "sum") parts.push(plural(type.variants.length + type.moreMembers, "variant"));
  for (const mark of marksOf(type)) {
    if (mark.kind === "wire") parts.push("wire");
    else if (mark.kind === "locked") parts.push(`locked by ${mark.detail[0] ?? "the lock"}`);
    else parts.push(`stored in ${mark.detail.join(" and ")}`);
  }
  return parts.join(", ");
}

function typeNode(type: DomainType, impact: boolean): StructNode {
  const marks = marksOf(type);
  return {
    ref: { id: ids.type(type.id), loc: loc(type) },
    kind: KIND_NODE[type.kind],
    name: displayName(type),
    stereotype: type.event ? "event" : type.kind === "other" ? (type.rawKind ?? "type") : type.kind,
    detail: marks.length > 0 ? marks.map((m) => m.text).join(" · ") : null,
    children: [],
    expandable: false,
    expanded: false,
    cycle: false,
    items: items(type),
    ...(marks.length > 0 ? { marked: true } : {}),
    ...(marks.length > 0 ? { boundaryMarks: marks.map((mark) => mark.kind) } : {}),
    note: noteOf(type),
    // Every box offers its impact (#146): the ↗ link, and I on the selected box.
    opens: impact && type.loc !== null,
    openLabel: "Show the impact of",
    ariaLabel: accessibleName(type),
  };
}

// -- The list view: the same model as nested text --

export interface ListType {
  id: string;
  name: string;
  /** `record`, `sum type`, … as the drawing's stereotype and the accessible name say. */
  kind: string;
  /** The boundary marks in words (`wire`, `locked: event`, `stored in Cart.order`). */
  marks: string[];
  /** The fields, variants or base, in full. */
  lines: string[];
  /** The declared types it mentions: the name in its own unit, the id in another. */
  mentions: string[];
  loc: ArchLoc | null;
}

export interface ListUnit {
  unit: string;
  types: ListType[];
}

/** A mark in the list view: its words, with why where the server says. */
function markText(type: DomainType, mark: { kind: string; text: string; detail: string[] }): string {
  if (mark.kind === "stored") return `stored in ${mark.detail.join(" and ")}`;
  if (mark.kind === "wire" && type.boundary.wireRoots.length > 0) return `wire via ${someOf(type.boundary.wireRoots)}`;
  if (mark.kind === "locked" && type.boundary.lockedBy.length > 0) return `locked by ${someOf(type.boundary.lockedBy)}`;
  return mark.text;
}

/** A model as nested text, for a reader who cannot use the drawing and for a project too big to draw:
 *  every unit with its types, each with what it holds, where it stands at the boundary and what it
 *  mentions. Built from the same `DomainModel` (so the filters apply), in its order. */
export function listOf(model: DomainModel): ListUnit[] {
  const byUnit = new Map<string, ListType[]>(model.units.map((unit) => [unit, []]));
  for (const type of model.types.values()) {
    byUnit.get(type.unit)?.push({
      id: type.id,
      name: displayName(type),
      kind: type.event ? "event" : type.kind === "other" ? (type.rawKind ?? "type") : KIND_WORD[type.kind],
      marks: marksOf(type).map((m) => markText(type, m)),
      lines: [...declarationLines(type), ...(type.moreMembers > 0 ? [`… and ${type.moreMembers} more`] : [])],
      mentions: type.references.filter((r) => r !== type.id).map((r) => (model.types.get(r)?.unit === type.unit ? (model.types.get(r)?.name ?? r) : r)),
      loc: type.loc,
    });
  }
  return [...byUnit].map(([unit, types]) => ({ unit, types }));
}

function unitDetail(types: DomainType[]): string | null {
  if (types.length === 0) return "no types";
  const wire = types.filter((t) => t.boundary.wire).length;
  return `${plural(types.length, "type")}${wire > 0 ? ` · ${wire} on the wire` : ""}`;
}

/** How many type boxes `expanded` would draw. */
export function visibleTypeCount(model: DomainModel, expanded: ReadonlySet<string>): number {
  let n = 0;
  for (const type of model.types.values()) if (expanded.has(type.unit)) n++;
  return n;
}

/** The model as a structure diagram. */
export function toDomainDiagram(model: DomainModel, opts: DomainOptions): StructDiagram {
  const byUnit = new Map<string, DomainType[]>();
  for (const type of model.types.values()) {
    const list = byUnit.get(type.unit);
    if (list) list.push(type);
    else byUnit.set(type.unit, [type]);
  }
  const open = (unit: string): boolean => (opts.fixedOpen || opts.expanded.has(unit)) && (byUnit.get(unit)?.length ?? 0) > 0;

  const nodes: StructNode[] = model.units.map((unit) => {
    const types = byUnit.get(unit) ?? [];
    const expanded = open(unit);
    return {
      ref: { id: ids.unit(unit), loc: null },
      kind: "unit",
      name: unit,
      stereotype: model.unitKinds.get(unit) ?? null,
      detail: unitDetail(types),
      children: expanded ? types.map((t) => typeNode(t, opts.impact !== false)) : [],
      expandable: types.length > 0 && !opts.fixedOpen,
      expanded,
      cycle: false,
    };
  });

  // An edge ends at the type's box when its unit is open, else at the unit's.
  const end = (id: string): { id: string; folded: boolean } | undefined => {
    const type = model.types.get(id);
    if (!type) return undefined;
    return open(type.unit) ? { id: ids.type(id), folded: false } : { id: ids.unit(type.unit), folded: true };
  };
  const counts = new Map<string, { source: string; target: string; count: number }>();
  const edges: StructEdge[] = [];
  for (const [index, edge] of model.edges.entries()) {
    if (edge.from === edge.to) continue;
    const a = end(edge.from);
    const b = end(edge.to);
    if (!a || !b || a.id === b.id) continue;
    if (!a.folded && !b.folded) {
      edges.push({
        ref: { id: ids.edge(a.id, b.id, edge.label === undefined ? undefined : index), loc: null },
        kind: "has",
        source: a.id,
        target: b.id,
        label: edge.label ?? null,
        cycle: false,
      });
      continue;
    }
    const key = ids.edge(a.id, b.id);
    const entry = counts.get(key);
    if (entry) entry.count++;
    else counts.set(key, { source: a.id, target: b.id, count: 1 });
  }
  for (const [key, e] of counts) {
    edges.push({
      ref: { id: key, loc: null },
      kind: "has",
      source: e.source,
      target: e.target,
      // A lifted edge stands for several references: say how many, in words, not by line weight.
      label: e.count > 1 ? `×${e.count}` : null,
      cycle: false,
    });
  }
  return { nodes, edges };
}
