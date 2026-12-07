// #220, slice 1 of the domain model diagram (docs/design/domain-model-diagram.md):
// what `bynk/typeModel` answers, read into a graph the drawing, the filters, the
// Mermaid export and the cursor entry point will all read. Pure: no `vscode`, no Node,
// so the web build and the page can import it.
//
import type { CursorHint, DomainPayload } from "./webview/domainTypes";

// Optional metadata from newer servers is kept when present; older answers still use
// their type-level references. The client never derives targets or multiplicity from field
// text. It also inverts references ("referenced by"), walks neighbourhoods, filters, and
// reads the boundary flags as marks.

/** The `kind` values the server says (`bynk-ide/src/types.rs`); anything else is `other`. */
export type TypeKind = "record" | "sum" | "refined" | "alias" | "opaque" | "other";

/** The most types, and the longest string, a model keeps. A project beyond the first
 *  still draws (the model says how many it left out); a name beyond the second is
 *  clipped with an ellipsis. The members of one type are bounded too. */
export const MAX_TYPES = 5000;
export const MAX_TEXT = 400;
export const MAX_MEMBERS = 200;
/** A type's boundary lists (the agent fields that store it) and the references it names
 *  that are not declared types are bounded the same way. */
export const MAX_LIST = 200;
/** The most references one type's list is read to. */
export const MAX_REFERENCES = 1000;

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

/** Where a declaration is: a `file:` URI and a range. A server answer with any other
 *  scheme leaves the type without one, so it draws but cannot be opened. */
export interface Location {
  uri: string;
  range: Range;
}

export interface TypeField {
  name: string;
  /** The type as written in the unit, not an id (`List[Line]`, `Box[Line]`). */
  type: string;
  /** The field has an initialiser. */
  default: boolean;
  /** Resolved target ids and cardinalities, when supplied by newer servers. */
  targets?: TypeTarget[];
  /** Inline refinements (`lines: List[Line] where MaxLength(100)`), one per entry; absent when the
   *  server sends none (bynk v0.908.10). */
  where?: string[];
  /** The field's name in the file, when the server says (bynk v0.908.10): a click jumps to it. */
  range?: Range;
}

export interface TypeTarget {
  id: string;
  multiplicity: string;
  argOf?: string;
}

export interface TypeVariant {
  name: string;
  fields: TypeField[];
  /** The variant's name in the file, when the server says. */
  range?: Range;
}

/** A generic type parameter (`T`, with the bounds it must meet), in declaration order. */
export interface TypeParam {
  name: string;
  bounds: string[];
}

export interface Refines {
  /** A base type (`Int`) or, for a refined collection, the collection's text (`List[Line]`). */
  base: string;
  /** One string per predicate (an older server sent one for the whole refinement). */
  predicates: string[];
  /** The declared types a refined collection holds (`List[Line]`), as for a field. */
  targets?: TypeTarget[];
}

export interface Boundary {
  /** Reached from a service handler's types or from an event, directly or through what it contains. */
  wire: boolean;
  /** `"event"` or `"agent"` as the server says; another string is kept as is. */
  locked: string | null;
  /** The agent store field ids (`shop.orders.Cart.order`) that reach it. */
  store: string[];
  /** Why it is on the wire, when the server says (bynk v0.908.10's `wireRoots`): `event shop.orders.CartChanged`
   *  or `handler shop.orders.Cart.ping`, in the server's order. Empty when it does not say. */
  wireRoots: string[];
  /** The locked events and agents that reach it (`lockedBy`): `event shop.orders.CartChanged`. */
  lockedBy: string[];
}

export interface DomainType {
  id: string;
  unit: string;
  name: string;
  kind: TypeKind;
  /** The declaration is an event whose body is still a record. */
  event: boolean;
  /** Generic type parameters, empty for a type that has none (bynk v0.908.10). */
  typeParams: TypeParam[];
  /** The kind as the server wrote it, when it is not one this version knows. */
  rawKind?: string;
  fields: TypeField[];
  variants: TypeVariant[];
  /** Fields or variants left out because a type had more than `MAX_MEMBERS`. */
  moreMembers: number;
  refines: Refines | null;
  /** The ids of declared types this one mentions, sorted, de-duplicated, ids in the model only. */
  references: string[];
  /** The references that are no declared type of the model: a package type, a built-in the
   *  server did not resolve, or a type the server left out. Kept so nothing vanishes silently. */
  external: string[];
  boundary: Boundary;
  doc: string | null;
  /** The type's name; `null` when the server's location is not a `file:` one. */
  loc: Location | null;
  /** The whole declaration; `null` as `loc`. */
  extent: Location | null;
}

export interface Edge {
  from: string;
  to: string;
  /** The field and multiplicity, when the server supplies per-field targets. */
  label?: string;
}

export interface DomainModel {
  /** By id, in the server's order (sorted by id). */
  types: Map<string, DomainType>;
  /** Every unit of the answer, sorted; a unit with no type is kept (a unit may declare none). */
  units: string[];
  /** Unit kinds from newer servers, keyed by unit name. */
  unitKinds: Map<string, string>;
  /** Resolved field-target edges, or type-level references when targets are absent; self-references are kept. */
  edges: Edge[];
}

export interface ParseNotes {
  /** Entries of `types` that were not objects with an id, a unit and a name: left out. */
  skipped: number;
  /** A second entry with an id already seen: left out. */
  duplicates: number;
  /** How many types the answer had beyond `MAX_TYPES`, not read. */
  truncated: number;
  /** References beyond `MAX_REFERENCES` on one type, not read (counted so they are not lost silently). */
  droppedReferences: number;
  /** Types the server itself left out of its answer (it could not place their declarations), when it
   *  says so (bynk v0.908.10's `omitted`). Absent when it sent none. */
  omitted?: number;
}

export type ParseResult =
  | { ok: true; model: DomainModel; notes: ParseNotes }
  | { ok: false; error: string };

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** `text` as the model keeps it: a string clipped to `MAX_TEXT` code points with an
 *  ellipsis (by code point: a UTF-16 slice could split a surrogate pair). */
export function clip(text: string, max: number = MAX_TEXT): string {
  const points = Array.from(text);
  return points.length > max ? `${points.slice(0, max - 1).join("")}…` : text;
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function strings(v: unknown, max: number = MAX_LIST): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    if (typeof item === "string" && out.length < max) out.push(clip(item));
  }
  return out;
}

function isRange(v: unknown): v is Range {
  return isObj(v) && isPosition(v.start) && isPosition(v.end);
}

function copyRange(r: Range): Range {
  return { start: { line: r.start.line, character: r.start.character }, end: { line: r.end.line, character: r.end.character } };
}

function isPosition(v: unknown): v is Position {
  return isObj(v) && Number.isInteger(v.line) && Number.isInteger(v.character) && (v.line as number) >= 0 && (v.character as number) >= 0;
}

/** A place a click may open: a `file:` URI, or one in a scheme the host named (the web build's
 *  files are `vscode-vfs:` and the like). The host checks the scheme again before it opens anything. */
function isPlaceUri(uri: string, schemes: readonly string[]): boolean {
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(uri)?.[1]?.toLowerCase();
  return scheme === "file" || (scheme !== undefined && schemes.some((s) => s.toLowerCase() === scheme));
}

/** A `{ uri, range }` whose uri is a `file:` URI (or in a scheme the host named) and whose range is
 *  two positions; else `null`. */
export function parseLocation(v: unknown, schemes: readonly string[] = []): Location | null {
  if (!isObj(v)) return null;
  const uri = str(v.uri);
  if (!uri || !isPlaceUri(uri, schemes)) return null;
  const range = v.range;
  if (!isObj(range) || !isPosition(range.start) || !isPosition(range.end)) return null;
  const { start, end } = range;
  return { uri, range: { start: { line: start.line, character: start.character }, end: { line: end.line, character: end.character } } };
}

function parseField(v: unknown): TypeField | undefined {
  if (!isObj(v)) return undefined;
  const name = str(v.name);
  const type = str(v.type);
  if (name === undefined || type === undefined) return undefined;
  return {
    name: clip(name),
    type: clip(type),
    default: v.default === true,
    ...(Array.isArray(v.targets) ? { targets: parseTargets(v.targets) } : {}),
    ...(Array.isArray(v.where) && strings(v.where).length > 0 ? { where: strings(v.where).map((p) => clip(p)) } : {}),
    ...(isRange(v.loc) ? { range: copyRange(v.loc) } : {}),
  };
}

/** `wireRoots` entries as words: an event by its id, a handler as `context.service.handler`. An entry
 *  of a kind this version does not know, or without its names, is left out. */
function wireRoots(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    if (!isObj(item) || out.length >= MAX_LIST) continue;
    if (item.kind === "event" && str(item.event)) out.push(clip(`event ${str(item.event)}`));
    else if (item.kind === "handler" && str(item.context) && str(item.service) && str(item.handler)) out.push(clip(`handler ${str(item.context)}.${str(item.service)}.${str(item.handler)}`));
  }
  return out;
}

/** `lockedBy` entries as words: `event <id>` or `agent <id>`. */
function lockedBy(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    if (!isObj(item) || out.length >= MAX_LIST) continue;
    const kind = str(item.kind);
    const id = str(item.id);
    if ((kind === "event" || kind === "agent") && id) out.push(clip(`${kind} ${id}`));
  }
  return out;
}

/** A bounded, readable list of provenance reasons: "a", "a and b", "a, b and c", "a, b, c and 2 more". */
export function someOf(items: readonly string[], shown = 3): string {
  const head = items.slice(0, shown);
  if (items.length > shown) return `${head.join(", ")} and ${items.length - shown} more`;
  return head.length > 1 ? `${head.slice(0, -1).join(", ")} and ${head[head.length - 1]}` : head.join("");
}

/** A type's generic parameters; anything that is not a `{ name, bounds }` entry is left out. */
function parseTypeParams(v: unknown): TypeParam[] {
  if (!Array.isArray(v)) return [];
  const params: TypeParam[] = [];
  for (const item of v) {
    if (!isObj(item) || params.length >= MAX_LIST) continue;
    const name = str(item.name);
    if (name) params.push({ name: clip(name), bounds: strings(item.bounds).map((b) => clip(b)) });
  }
  return params;
}

/** The names the server separates from `references` as not declared in the project (bynk v0.908.10's
 *  `external`): a package type `pkg.unit.Name`, a built-in, or a name it could not resolve. */
function parseExternal(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const item of v) {
    if (!isObj(item) || out.length >= MAX_LIST) continue;
    const name = str(item.name);
    if (!name) continue;
    const unit = str(item.unit);
    const pkg = str(item.package);
    // `unit` is the unit's full name (`pay.money`, `bynk.time`), so the package is added only where it is
    // not already the front of it.
    const inPackage = pkg && !(unit && unit.startsWith(`${pkg}.`)) ? ` (package ${pkg})` : "";
    const text = clip(`${unit ? `${unit}.` : ""}${name}${inPackage}${item.unresolved === true ? " (unresolved)" : ""}`);
    if (!out.includes(text)) out.push(text);
  }
  return out;
}

function parseTargets(v: unknown): TypeTarget[] {
  if (!Array.isArray(v)) return [];
  const targets: TypeTarget[] = [];
  for (const item of v) {
    if (!isObj(item)) continue;
    const id = str(item.id);
    const multiplicity = str(item.multiplicity);
    if (!id || !multiplicity) continue;
    const argOf = str(item.argOf);
    targets.push({ id, multiplicity: clip(multiplicity), ...(argOf ? { argOf: clip(argOf) } : {}) });
  }
  return targets;
}

function parseFields(v: unknown): { fields: TypeField[]; more: number } {
  if (!Array.isArray(v)) return { fields: [], more: 0 };
  const fields: TypeField[] = [];
  let more = 0;
  for (const item of v) {
    const field = parseField(item);
    if (!field) continue;
    if (fields.length < MAX_MEMBERS) fields.push(field);
    else more++;
  }
  return { fields, more };
}

const KINDS: ReadonlySet<string> = new Set(["record", "sum", "refined", "alias", "opaque"]);

/** A type with the references the server listed for it, not yet matched against the ids. */
interface Parsed {
  type: DomainType;
  /** Every name the server listed, unclipped, so one matches the id it names however long. */
  refs: string[];
  droppedRefs: number;
  /** The names the server listed as `external`, already readable. */
  listedExternal: string[];
}

function parseType(v: unknown, schemes: readonly string[]): Parsed | undefined {
  if (!isObj(v)) return undefined;
  const id = str(v.id);
  const unit = str(v.unit);
  const name = str(v.name);
  if (!id || !unit || !name) return undefined;
  const rawKind = str(v.kind);
  const kind: TypeKind = rawKind !== undefined && KINDS.has(rawKind) ? (rawKind as TypeKind) : "other";

  const own = parseFields(v.fields);
  let more = own.more;
  const variants: TypeVariant[] = [];
  if (Array.isArray(v.variants)) {
    for (const item of v.variants) {
      if (!isObj(item)) continue;
      const variantName = str(item.name);
      if (variantName === undefined) continue;
      if (variants.length >= MAX_MEMBERS) {
        more++;
        continue;
      }
      const payload = parseFields(item.fields);
      more += payload.more;
      variants.push({ name: clip(variantName), fields: payload.fields, ...(isRange(item.loc) ? { range: copyRange(item.loc) } : {}) });
    }
  }

  let refines: Refines | null = null;
  if (isObj(v.refines)) {
    const base = str(v.refines.base);
    if (base !== undefined) {
      const targets = Array.isArray(v.refines.targets) ? parseTargets(v.refines.targets) : [];
      refines = { base: clip(base), predicates: strings(v.refines.predicates), ...(targets.length > 0 ? { targets } : {}) };
    }
  }

  const boundary = isObj(v.boundary) ? v.boundary : {};
  const doc = str(v.doc);
  const refs: string[] = [];
  let droppedRefs = 0;
  if (Array.isArray(v.references)) {
    for (const ref of v.references) {
      if (typeof ref !== "string") continue;
      if (refs.length < MAX_REFERENCES) refs.push(ref);
      else droppedRefs++;
    }
  }
  const type: DomainType = {
    id,
    unit,
    name: clip(name),
    kind,
    event: v.event === true,
    typeParams: parseTypeParams(v.typeParams),
    ...(kind === "other" && rawKind !== undefined ? { rawKind: clip(rawKind) } : {}),
    fields: own.fields,
    variants,
    moreMembers: more,
    refines,
    references: [],
    external: [],
    boundary: {
      wire: boundary.wire === true,
      locked: typeof boundary.locked === "string" ? clip(boundary.locked) : null,
      store: strings(boundary.store),
      wireRoots: wireRoots(boundary.wireRoots),
      lockedBy: lockedBy(boundary.lockedBy),
    },
    doc: doc && doc.trim() ? clip(doc) : null,
    loc: parseLocation(v.loc, schemes),
    extent: parseLocation(v.extent, schemes),
  };
  return { type, refs, droppedRefs, listedExternal: parseExternal(v.external) };
}

/** Read a `bynk/typeModel` answer. It is lenient where a newer server may add or change
 *  something (an unknown `kind` becomes `other`, an unknown field is ignored) and strict
 *  where drawing needs it (a type with no id, unit and name is left out and counted). A
 *  `null` answer (no committed analysis round yet) is an error the caller shows as such. */
export function parseTypeModel(raw: unknown, schemes: readonly string[] = []): ParseResult {
  if (raw === null || raw === undefined) return { ok: false, error: "the server has not analysed the project yet" };
  if (!isObj(raw) || !Array.isArray(raw.types)) return { ok: false, error: "the server's type model has no `types` list" };

  const notes: ParseNotes = { skipped: 0, duplicates: 0, truncated: 0, droppedReferences: 0 };
  const types = new Map<string, DomainType>();
  const declared: unknown[] = raw.types;
  const pending = new Map<string, string[]>();
  const listed = new Map<string, string[]>();
  for (const item of declared) {
    if (types.size >= MAX_TYPES) {
      notes.truncated++;
      continue;
    }
    const parsed = parseType(item, schemes);
    if (!parsed) {
      notes.skipped++;
      continue;
    }
    if (types.has(parsed.type.id)) {
      notes.duplicates++;
      continue;
    }
    types.set(parsed.type.id, parsed.type);
    pending.set(parsed.type.id, parsed.refs);
    listed.set(parsed.type.id, parsed.listedExternal);
    notes.droppedReferences += parsed.droppedRefs;
  }

  // References are only worth keeping when they name a declared type of this answer; the
  // rest are kept apart, never dropped without a trace (the server can name a type it left out).
  const edges: Edge[] = [];
  for (const type of types.values()) {
    const references = new Set<string>();
    const external: string[] = [...(listed.get(type.id) ?? [])];
    for (const ref of pending.get(type.id) ?? []) {
      // Matched as the server wrote it; only what is kept apart is clipped.
      if (types.has(ref)) references.add(ref);
      else {
        const shown = clip(ref);
        if (!external.includes(shown) && external.length < MAX_LIST) external.push(shown);
      }
    }
    type.references = [...references].sort();
    type.external = external;
    const fields = [...type.fields, ...type.variants.flatMap((variant) => variant.fields)];
    const targeted = new Set<string>();
    for (const field of fields) {
      for (const target of field.targets ?? []) {
        if (!types.has(target.id)) continue;
        targeted.add(target.id);
        const multiplicity = multiplicityText(target.multiplicity);
        const argumentType = target.argOf?.split(".").pop();
        const argument = argumentType ? ` of ${argumentType}` : "";
        edges.push({ from: type.id, to: target.id, label: `${field.name}: ${multiplicity}${argument}` });
      }
    }
    // A refined collection (`type Lines = List[Line] where MaxLength(50)`) holds the types its
    // `refines.targets` name; its edge says how, as a field's does.
    for (const target of type.refines?.targets ?? []) {
      if (!types.has(target.id)) continue;
      targeted.add(target.id);
      const argumentType = target.argOf?.split(".").pop();
      edges.push({ from: type.id, to: target.id, label: `elements: ${multiplicityText(target.multiplicity)}${argumentType ? ` of ${argumentType}` : ""}` });
    }
    for (const to of type.references) if (!targeted.has(to)) edges.push({ from: type.id, to });
  }

  // Types the server itself could not place (`omitted`, bynk v0.908.10): counted, said on the page.
  if (Array.isArray(raw.omitted) && raw.omitted.length > 0) notes.omitted = raw.omitted.length;

  const units = new Set<string>();
  if (Array.isArray(raw.units)) for (const unit of raw.units) if (typeof unit === "string") units.add(unit);
  for (const type of types.values()) units.add(type.unit);
  const unitKinds = new Map<string, string>();
  if (isObj(raw.unitKinds)) {
    for (const [unit, kind] of Object.entries(raw.unitKinds)) if (typeof kind === "string") unitKinds.set(unit, clip(kind));
  }
  return { ok: true, model: { types, units: [...units].sort(), unitKinds, edges }, notes };
}

function multiplicityText(value: string): string {
  switch (value) {
    case "one":
      return "1";
    case "option":
      return "0..1";
    case "many":
    case "set":
      return "0..*";
    case "mapKey":
      return "key 0..*";
    case "mapValue":
      return "value 0..*";
    default:
      return value;
  }
}

/** What the page says on the web, when the WebAssembly compiler in this build has no type model. */
export const WEB_NEEDS_NEWER_BYNK =
  "Show Domain Model needs a newer `bynk`: the WebAssembly compiler in this build of the extension does not serve the type model. Update the Bynk extension.";

/** What the page says when the server cannot answer. */
export const NEEDS_NEWER_SERVER =
  "Show Domain Model needs a newer `bynk`: this language server does not answer `bynk/typeModel` (it arrived in v0.875.0). Point `bynk.executablePath` at a newer binary, or update the one on your `PATH`.";
export const NOT_ANALYSED = "The server has not analysed this project yet. Save a Bynk file, or use Refresh, in a moment.";

export interface TypeModelAsk {
  /** The server advertised `experimental.typeModel`. */
  capable: boolean;
  /** An explicit command (or a restore's first draw): the reader is waiting for an answer. A live
   *  refresh is not fresh: it must not blank a good drawing for a moment's trouble. */
  fresh: boolean;
  load(): Promise<unknown>;
}

/** What to hand the panel for one ask of the server.
 *  - A server that cannot answer is a notice, always: there is no good drawing to keep.
 *  - A request that fails, or a `null` answer (no committed round yet): a notice for the explicit
 *    command; on a live refresh the error is rethrown and a `null` returned, which is how the live
 *    flow keeps showing the last good drawing (`liveFlow.ts`), with no toast either.
 *  - Otherwise the answer, as the server sent it (the page reads it with `parseTypeModel`). */
export async function typeModelPayload(ask: TypeModelAsk): Promise<DomainPayload | null> {
  if (!ask.capable) return { kind: "notice", message: NEEDS_NEWER_SERVER };
  let answer: unknown;
  try {
    answer = await ask.load();
  } catch (e) {
    if (!ask.fresh) throw e;
    return { kind: "notice", message: `The type model could not be read: ${String(e)}` };
  }
  if (answer === null || answer === undefined) return ask.fresh ? { kind: "notice", message: NOT_ANALYSED } : null;
  return { kind: "answer", answer };
}

/** `payload` with the cursor the explicit command ran at, for the page to open on the type there. The
 *  hint is kept as given for a live refresh (`at` undefined means none), so the page, which applies each
 *  `seq` once, does not jump back to the cursor on every refresh. A notice carries none. */
export function withCursor(payload: DomainPayload | null, at: CursorHint | undefined): DomainPayload | null {
  return payload && payload.kind === "answer" && at ? { ...payload, at } : payload;
}

/** `experimental.typeModel === true` on the initialise result: the server's own word that
 *  it answers `bynk/typeModel`. Shared with the rename classifier. */
export function hasTypeModelCapability(experimental: unknown): boolean {
  return isObj(experimental) && experimental.typeModel === true;
}

// ---------------------------------------------------------------------------
// The graph

/** For each type, the types that mention it ("referenced by"), sorted. A type with
 *  nothing mentioning it has an empty list; a self-reference counts. */
export function inverse(model: DomainModel): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const id of model.types.keys()) out.set(id, []);
  for (const edge of model.edges) out.get(edge.to)?.push(edge.from);
  for (const list of out.values()) list.sort();
  return out;
}

export type Direction = "refs" | "referencedBy" | "both";
export const DIRECTIONS: readonly Direction[] = ["refs", "referencedBy", "both"];
export const MIN_HOPS = 1;
export const MAX_HOPS = 3;

/** The types within `hops` steps of `id`, with each one's distance (the root is 0).
 *  `refs` follows what a type mentions, `referencedBy` what mentions it, `both` either. A
 *  cycle ends the walk where it meets itself. An id not in the model gives an empty map. */
export function neighbourhood(model: DomainModel, id: string, hops: number, direction: Direction = "both"): Map<string, number> {
  const distance = new Map<string, number>();
  if (!model.types.has(id)) return distance;
  const limit = Number.isFinite(hops) ? Math.max(0, Math.floor(hops)) : 0;
  const back = direction === "refs" ? undefined : inverse(model);
  distance.set(id, 0);
  let frontier = [id];
  for (let step = 1; step <= limit && frontier.length > 0; step++) {
    const next: string[] = [];
    for (const from of frontier) {
      const around: string[] = [];
      if (direction !== "referencedBy") around.push(...(model.types.get(from)?.references ?? []));
      if (back) around.push(...(back.get(from) ?? []));
      for (const to of around) {
        if (distance.has(to)) continue;
        distance.set(to, step);
        next.push(to);
      }
    }
    frontier = next;
  }
  return distance;
}

/** Whether two document URIs name the same file, tolerating how two producers of a `file:` URI differ:
 *  `%3A` for the colon of a drive, and the case of the drive letter (`c` from `Uri.toString()`, `C` from a
 *  server that builds the URI from a path). */
export function sameUri(a: string, b: string): boolean {
  if (a === b) return true;
  const norm = (u: string): string => {
    let s: string;
    try {
      s = decodeURIComponent(u);
    } catch {
      s = u;
    }
    return s.replace(/^file:\/\/\/([A-Za-z]):/, (_m, d: string) => `file:///${d.toLowerCase()}:`);
  };
  return norm(a) === norm(b);
}

/** The id of the type whose declaration holds `position` in `uri`: the innermost, when declarations nest
 *  (they do not today), else `undefined`. By the declaration's whole extent, so a cursor in a field is in
 *  its type. */
export function typeAt(model: DomainModel, uri: string, position: Position): string | undefined {
  let best: { id: string; size: number } | undefined;
  for (const type of model.types.values()) {
    const extent = type.extent;
    if (!extent || !sameUri(extent.uri, uri)) continue;
    const { start, end } = extent.range;
    const afterStart = position.line > start.line || (position.line === start.line && position.character >= start.character);
    const beforeEnd = position.line < end.line || (position.line === end.line && position.character <= end.character);
    if (!afterStart || !beforeEnd) continue;
    const size = (end.line - start.line) * 100000 + (end.character - start.character);
    if (!best || size < best.size) best = { id: type.id, size };
  }
  return best?.id;
}

// ---------------------------------------------------------------------------
// Boundary marks

export type MarkKind = "wire" | "locked" | "stored";
export const MARK_KINDS: readonly MarkKind[] = ["wire", "locked", "stored"];

export interface Mark {
  kind: MarkKind;
  /** The words the drawing prints: `wire`, `locked: event`, `stored`. */
  text: string;
  /** The `Agent.field` names behind `stored`, or the lock's reason behind `locked`. */
  detail: string[];
}

/** An agent store field id (`shop.orders.Cart.order`, unit then agent then field) as the
 *  reader writes it, `Cart.order`. The unit is dotted and the agent and field are not, so
 *  the last two segments are the name. */
export function storeFieldLabel(id: string): string {
  const parts = id.split(".");
  return parts.length > 2 ? parts.slice(-2).join(".") : id;
}

/** The boundary marks of a type, in a fixed order (wire, locked, stored). Each is a
 *  closure over what the type contains, so a type nested in a wire type is `wire` too;
 *  where the server says why (`wireRoots`, `lockedBy`) the box's note and the list say so. */
export function marksOf(type: DomainType): Mark[] {
  const marks: Mark[] = [];
  if (type.boundary.wire) marks.push({ kind: "wire", text: "wire", detail: [] });
  if (type.boundary.locked !== null) marks.push({ kind: "locked", text: `locked: ${type.boundary.locked}`, detail: [type.boundary.locked] });
  if (type.boundary.store.length > 0) marks.push({ kind: "stored", text: "stored", detail: type.boundary.store.map(storeFieldLabel) });
  return marks;
}

// ---------------------------------------------------------------------------
// Filters

export interface Focus {
  id: string;
  hops: number;
  direction: Direction;
}

export interface Filter {
  /** Keep the types of these units. `undefined` keeps all; an empty list keeps none. */
  units?: readonly string[];
  /** Keep only types with at least one boundary mark. */
  boundaryOnly?: boolean;
  /** Keep only types with at least one of these marks (the legend's chips). */
  marks?: readonly MarkKind[];
  /** Keep only the neighbourhood of one type. Computed over the whole model, so a neighbour
   *  hidden by the other filters does not cut the walk short. An id not in the model keeps nothing. */
  focus?: Focus;
}

/** The sub-model a filter selects: its types in the model's order, the edges between two
 *  kept types, and the units of the types kept. Never changes `model`. With no filter
 *  it returns an equal model. */
export function filterModel(model: DomainModel, filter: Filter = {}): DomainModel {
  const near = filter.focus ? neighbourhood(model, filter.focus.id, filter.focus.hops, filter.focus.direction) : undefined;
  const units = filter.units ? new Set(filter.units) : undefined;
  const wanted = filter.marks && filter.marks.length > 0 ? new Set<MarkKind>(filter.marks) : undefined;
  const types = new Map<string, DomainType>();
  for (const [id, type] of model.types) {
    if (near && !near.has(id)) continue;
    if (units && !units.has(type.unit)) continue;
    if (filter.boundaryOnly || wanted) {
      const marks = marksOf(type);
      if (marks.length === 0) continue;
      if (wanted && !marks.some((mark) => wanted.has(mark.kind))) continue;
    }
    types.set(id, type);
  }
  const edges = model.edges.filter((edge) => types.has(edge.from) && types.has(edge.to));
  const kept = new Set<string>();
  for (const type of types.values()) kept.add(type.unit);
  return {
    types,
    units: model.units.filter((unit) => kept.has(unit)),
    unitKinds: new Map([...model.unitKinds].filter(([unit]) => kept.has(unit))),
    edges,
  };
}

// ---------------------------------------------------------------------------
// What the page may ask of the host (design section 6)

/** The one message of this page's own the host acts on: **Show Impact** (#146) for the type at a place. It
 *  carries the location the page already has, as the shared `reveal` does, and the host checks the URI
 *  with `allowedPageUri` before it runs the command, so a page cannot name another command, a flag, or
 *  a place outside the workspace. (An id the host looked up in its own model would need the host to read
 *  the type model too, for nothing the check does not give.) */
export interface ShowImpactMessage {
  type: "showImpact";
  uri: string;
  position: Position;
}

const MAX_URI = 4096;

/** The message `raw` is, or `undefined`: not an object, not `showImpact`, a URI that is not a string or
 *  is empty or absurdly long, a position that is not two non-negative integers. Extra fields are dropped
 *  (the result is built, not passed on). */
export function showImpactMessage(raw: unknown): ShowImpactMessage | undefined {
  if (!isObj(raw) || raw.type !== "showImpact") return undefined;
  const { uri, position } = raw;
  if (typeof uri !== "string" || uri.length === 0 || uri.length > MAX_URI || !isPosition(position)) return undefined;
  return { type: "showImpact", uri, position: { line: position.line, character: position.character } };
}

/** The view state a page keeps and may persist (a remembered filter, or one restored after
 *  a refresh): read back, never trusted. */
export interface ViewState {
  /** The units shown: `null` is all of them (the default), a list is exactly those, and an empty
   *  list is a deliberate "none". Not the same as `Filter.units`' `undefined`: see `viewFilter`. */
  units: string[] | null;
  boundaryOnly: boolean;
  marks: MarkKind[];
  focus: Focus | null;
  expanded: string[];
}

export const EMPTY_VIEW: ViewState = { units: null, boundaryOnly: false, marks: [], focus: null, expanded: [] };

/** `raw` as a view state for `model`: a unit the model does not have is dropped (and a selection left with none falls back to all), `hops`
 *  must be an integer from `MIN_HOPS` to `MAX_HOPS` and `direction` one of `DIRECTIONS`
 *  (else the focus is dropped), a mark must be a known kind, a flag must be a boolean
 *  (else false). Anything else gives the empty view. Never throws. */
export function viewState(raw: unknown, model: DomainModel): ViewState {
  if (!isObj(raw)) return { ...EMPTY_VIEW };
  const units = new Set(model.units);
  const pick = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((u): u is string => typeof u === "string" && units.has(u)))] : []);
  let focus: Focus | null = null;
  if (isObj(raw.focus)) {
    const { id, hops, direction } = raw.focus;
    if (typeof id === "string" && model.types.has(id) && typeof hops === "number" && Number.isInteger(hops) && hops >= MIN_HOPS && hops <= MAX_HOPS && DIRECTIONS.includes(direction as Direction)) {
      focus = { id, hops, direction: direction as Direction };
    }
  }
  const marks = Array.isArray(raw.marks) ? MARK_KINDS.filter((kind) => (raw.marks as unknown[]).includes(kind)) : [];
  // A remembered selection whose units have all gone from the project falls back to all of
  // them, not to none: nothing the reader chose is left, so nothing should be hidden. An
  // explicit empty list is kept as "none".
  let shown: string[] | null = null;
  if (Array.isArray(raw.units)) {
    const kept = pick(raw.units);
    shown = kept.length > 0 || raw.units.length === 0 ? kept : null;
  }
  return { units: shown, boundaryOnly: raw.boundaryOnly === true, marks, focus, expanded: pick(raw.expanded) };
}

/** The `Filter` a view means, for `filterModel`: `units: null` becomes no unit filter (all), a
 *  list stays a list (an empty one keeps nothing). The one place the two readings meet. */
export function viewFilter(view: ViewState): Filter {
  return {
    ...(view.units === null ? {} : { units: view.units }),
    boundaryOnly: view.boundaryOnly,
    marks: view.marks,
    ...(view.focus ? { focus: view.focus } : {}),
  };
}
