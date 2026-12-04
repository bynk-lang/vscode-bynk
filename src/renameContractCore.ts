// Contract-aware rename, slice 0 (#227; docs/design/contract-aware-rename.md,
// section 4.2): the pure classifier that says whether a rename touches a
// contract (a locked agent class, a stored, locked or wire field), the read-only
// reader for `agents.*` and `events.*` in `bynk.schema.lock`, and the version
// gate for field `replaces`. No UI, no request, no `vscode` import and no Node
// import, so the web bundle can carry it (the web build offers no rename).
//
// The rule that shapes every function here: an *unknown* answer (a request or
// flag missing, a request that failed or timed out, a lock that cannot be read,
// a version that does not parse) is never a reason to block or rewrite a rename.
// It classifies as `unknown`, which the caller treats exactly as `plain`: the
// server's own rename, unchanged. The only positive answers need evidence.
//
// Nothing here writes a file. `bynk.schema.lock` and `bynk.deploy.lock` are the
// compiler's and `bynk deploy`'s to write; `touchesContractLock` lets a caller
// (and a test) prove an edit set never names either.

import type { FieldInsertion } from "./fieldReplacesInsertCore";

// --- Positions -------------------------------------------------------------

/** A half-open range of UTF-16 offsets in the document text the scan was given. */
export interface OffsetRange {
  start: number;
  end: number;
}

// --- Evidence: the lock (signal L) ------------------------------------------

/** What `bynk.schema.lock` records for one agent class or event. `fields` holds
 *  the field names the lock records *now*: an event's `fields`, and an agent's
 *  store fields in the shape whose `version` equals the entry's own `version`
 *  (the current shape; older shapes are history and list names that may since
 *  have been renamed away). It is empty when the entry lists none, and then the
 *  entry's presence is the only evidence: the field is NOT counted as recorded. */
export interface LockEntry {
  fields: string[];
}

export type LockState = "ok" | "absent" | "unreadable";

/** The part of `bynk.schema.lock` the classifier reads. Keys are the lock's own:
 *  `<unit>.<Name>`. */
export interface RenameLock {
  state: LockState;
  agents: Map<string, LockEntry>;
  events: Map<string, LockEntry>;
}

/** The lock when there is none, or it could not be read: nothing is locked. */
export function emptyLock(state: Exclude<LockState, "ok">): RenameLock {
  return { state, agents: new Map(), events: new Map() };
}

/** Quoted or bare TOML key segments in a table header, split on the dots that
 *  are outside quotes. A quoted key such as `"shop.Cart"` stays whole. */
export function splitHeader(header: string): string[] | undefined {
  const out: string[] = [];
  let i = 0;
  while (i < header.length) {
    while (i < header.length && header[i] === " ") i++;
    if (i >= header.length) break;
    let seg = "";
    if (header[i] === '"') {
      i++;
      while (i < header.length && header[i] !== '"') {
        if (header[i] === "\\" && i + 1 < header.length) i++;
        seg += header[i++];
      }
      if (i >= header.length) return undefined; // unterminated quote
      i++;
    } else {
      while (i < header.length && header[i] !== "." && header[i] !== " ") seg += header[i++];
    }
    out.push(seg);
    while (i < header.length && header[i] === " ") i++;
    if (i < header.length) {
      if (header[i] !== ".") return undefined;
      i++;
    }
  }
  return out.length > 0 ? out : undefined;
}

/** One agent's shapes while the lock is read: `version` is the entry's, each
 *  shape has its own. */
interface AgentRead {
  version?: number;
  shapes: { version?: number; fields: string[] }[];
}

type Mode =
  | { m: "top" }
  | { m: "none" }
  | { m: "event"; key: string }
  | { m: "agent"; key: string }
  | { m: "shape"; key: string }
  | { m: "agentField"; key: string };

/** Parse the `agents.*` and `events.*` entries of `bynk.schema.lock`, read-only.
 *
 *  The shape is the compiler's own, from the lock's serialiser at v0.884.8
 *  (`bynk-project/src/schema_registry.rs`, `SchemaRegistry`, `serialize` at
 *  line 511, `toml::to_string_pretty`): a top-level integer `version`
 *  (`parse` rejects a document without one as corrupt), then
 *  - `[events."<unit>.<Event>"]` (`EventEntry`: `schema`) with
 *    `[[events."…".fields]]` (`FieldShape`: `name`, `type`, `default`);
 *  - `[agents."<unit>.<Class>"]` (`AgentEntry`: `version`, `floor`,
 *    `renamed_from`) with `[[agents."…".shapes]]` (`AgentShape`: `version`,
 *    `additive`) and `[[agents."…".shapes.fields]]` (`StoreShape`: `name`,
 *    `kind`, `type`, `refinement`).
 *  A `name` is read only under those two array tables. `….paths` tables
 *  (`PathShape`) and every other table (`orders`, `analytics`, `renamed_from`)
 *  are skipped. An agent's recorded fields are those of the shape whose
 *  `version` is the entry's current `version`.
 *
 *  Text with no top-level integer `version`, or an unclosed table header, is
 *  `unreadable`, so a half-written lock never reads as "locked". */
export function readRenameLock(text: string | undefined): RenameLock {
  if (text === undefined) return emptyLock("absent");
  const lock: RenameLock = { state: "ok", agents: new Map(), events: new Map() };
  const agentReads = new Map<string, AgentRead>();
  let mode: Mode = { m: "top" };
  let sawVersion = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      const array = line.startsWith("[[");
      const close = array ? "]]" : "]";
      const open = array ? 2 : 1;
      // A quoted key can contain `]`, so the close is the last one on the line.
      const closeAt = line.lastIndexOf(close);
      if (closeAt < open) return emptyLock("unreadable");
      const segs = splitHeader(line.slice(open, closeAt));
      if (!segs) return emptyLock("unreadable");
      mode = { m: "none" };
      const [table, key, sub, subsub] = [segs[0], segs[1], segs[2], segs[3]];
      if (table === "events" && key !== undefined) {
        if (segs.length === 2 && !array) {
          if (!lock.events.has(key)) lock.events.set(key, { fields: [] });
          mode = { m: "event", key };
        } else if (segs.length === 3 && array && sub === "fields" && lock.events.has(key)) {
          mode = { m: "event", key };
        }
      } else if (table === "agents" && key !== undefined) {
        if (segs.length === 2 && !array) {
          if (!lock.agents.has(key)) lock.agents.set(key, { fields: [] });
          if (!agentReads.has(key)) agentReads.set(key, { shapes: [] });
          mode = { m: "agent", key };
        } else if (agentReads.has(key) && array && segs.length === 3 && sub === "shapes") {
          agentReads.get(key)!.shapes.push({ fields: [] });
          mode = { m: "shape", key };
        } else if (agentReads.has(key) && array && segs.length === 4 && sub === "shapes" && subsub === "fields") {
          if (agentReads.get(key)!.shapes.length > 0) mode = { m: "agentField", key };
        }
      }
      continue;
    }
    if (mode.m === "top") {
      if (/^version\s*=\s*\d+\s*(?:#.*)?$/.test(line)) sawVersion = true;
      continue;
    }
    const ver = /^version\s*=\s*(\d+)\s*(?:#.*)?$/.exec(line);
    if (ver && mode.m === "agent") agentReads.get(mode.key)!.version = Number(ver[1]);
    else if (ver && mode.m === "shape") {
      const shapes = agentReads.get(mode.key)!.shapes;
      shapes[shapes.length - 1].version = Number(ver[1]);
    }
    const nm = /^name\s*=\s*"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(line);
    if (!nm) continue;
    if (mode.m === "event") lock.events.get(mode.key)!.fields.push(nm[1]);
    else if (mode.m === "agentField") {
      const shapes = agentReads.get(mode.key)!.shapes;
      shapes[shapes.length - 1].fields.push(nm[1]);
    }
  }
  if (!sawVersion) return emptyLock("unreadable");
  for (const [key, read] of agentReads) {
    const current = read.version === undefined ? undefined : read.shapes.find((sh) => sh.version === read.version);
    lock.agents.get(key)!.fields = current ? current.fields : [];
  }
  return lock;
}

// --- Evidence: the declaration (signal S) -----------------------------------

/** What the declaration a rename starts from is, read from the document text. */
export type DeclSyntax =
  | { kind: "agent"; unit?: string; name: string; range: OffsetRange; hasReplaces: boolean }
  | { kind: "storeField"; unit?: string; agent: string; name: string; range: OffsetRange; hasReplaces: boolean }
  | { kind: "eventField"; unit?: string; event: string; name: string; range: OffsetRange; hasReplaces: boolean }
  | { kind: "recordField"; unit?: string; type: string; name: string; range: OffsetRange; hasReplaces: boolean }
  | { kind: "other" };

/** Blank out comments and string literals, keeping every offset, so a brace or
 *  a keyword inside them cannot confuse the scan. */
function blank(text: string): string {
  const out = text.split("");
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") out[i++] = " ";
    } else if (c === "/" && text[i + 1] === "*") {
      out[i++] = " ";
      out[i++] = " ";
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] !== "\n") out[i] = " ";
        i++;
      }
      if (i < text.length) {
        out[i++] = " ";
        out[i++] = " ";
      }
    } else if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"' && text[i] !== "\n") {
        if (text[i] === "\\" && i + 1 < text.length) out[i++] = " ";
        out[i++] = " ";
      }
      if (i < text.length && text[i] === '"') i++;
    } else {
      i++;
    }
  }
  return out.join("");
}

const IDENT = /[A-Za-z_][A-Za-z0-9_]*/y;

interface Block {
  /** The header text before the `{`, back to the previous `{`, `}` or `;`. */
  header: string;
}

/** Classify the declaration whose *name token* starts at `offset`: an agent
 *  class (`agent <Name>`), a `store` field inside an `agent`, a field inside an
 *  `event … = { }`, or a field inside a `type … = { }`. The caller finds that
 *  token from the server's edit set or a definition lookup, so a rename started
 *  from a use is classified by its declaration. Lexical only, no request. Where
 *  the shape is not one of these (a nested record, a multi-line header, a local,
 *  a fn), the answer is `other`, never a guess. */
export function scanDeclaration(text: string, offset: number): DeclSyntax {
  const src = blank(text);
  if (offset < 0 || offset >= src.length) return { kind: "other" };
  IDENT.lastIndex = offset;
  const id = IDENT.exec(src);
  if (!id || (offset > 0 && /[A-Za-z0-9_]/.test(src[offset - 1]))) return { kind: "other" };
  const name = id[0];
  const range = { start: offset, end: offset + name.length };

  // The unit: the file's `context a.b` line (the lock keys `<unit>.<Name>`).
  const ctx = /(?:^|\n)[ \t]*context[ \t]+([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)/.exec(src);
  const unit = ctx ? ctx[1] : undefined;

  // Walk to `offset`, keeping the stack of open blocks and their headers.
  const stack: Block[] = [];
  let headerStart = 0;
  for (let i = 0; i < offset; i++) {
    const c = src[i];
    if (c === "{") {
      stack.push({ header: src.slice(headerStart, i) });
      headerStart = i + 1;
    } else if (c === "}") {
      stack.pop();
      headerStart = i + 1;
    } else if (c === ";") {
      headerStart = i + 1;
    }
  }
  const before = src.slice(headerStart, offset);
  const lineStart = src.lastIndexOf("\n", offset - 1) + 1;
  const lineBefore = src.slice(lineStart, offset);
  const lineAfter = src.slice(offset + name.length, src.indexOf("\n", offset) < 0 ? src.length : src.indexOf("\n", offset));

  // Agent class: `agent <Name>` at top level (not nested in another block).
  // A `removed agent Old` is out of scope (design section 1): never a class to rename.
  if (stack.length === 0 && /(?:^|[\s;}])removed\s+agent\s+$/.test(before)) return { kind: "other" };
  if (stack.length === 0 && /(?:^|[\s;}])agent\s+$/.test(before)) {
    return { kind: "agent", unit, name, range, hasReplaces: /^\s+replaces\s+[A-Za-z_]/.test(lineAfter) };
  }

  const inner = stack[stack.length - 1];
  if (stack.length !== 1 || !inner) return { kind: "other" };
  // A field: the name starts the declaration (after an optional `store`), and a
  // `:` follows. Anything else on the line before it (`let`, `on`, `fn`) is not.
  const isStore = /^\s*store\s+$/.test(lineBefore);
  const startsLine = /^\s*$/.test(lineBefore) || /^\s*[,{]\s*$/.test(lineBefore);
  if (!/^\s*:/.test(lineAfter) || (!isStore && !startsLine)) return { kind: "other" };
  const hasReplaces = /\sreplaces\s+[A-Za-z_]/.test(lineAfter);

  const agent = /(?:^|[\s;}])(?<!removed\s+)agent\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:replaces\s+[A-Za-z_][A-Za-z0-9_]*\s*)?$/.exec(inner.header);
  if (agent) {
    return isStore ? { kind: "storeField", unit, agent: agent[1], name, range, hasReplaces } : { kind: "other" };
  }
  if (isStore) return { kind: "other" };
  const event = /(?:^|[\s;}])event\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*$/.exec(inner.header);
  if (event) return { kind: "eventField", unit, event: event[1], name, range, hasReplaces };
  const type = /(?:^|[\s;}])type\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*$/.exec(inner.header);
  if (type) return { kind: "recordField", unit, type: type[1], name, range, hasReplaces };
  return { kind: "other" };
}

// --- Evidence: the requests (signals T and W) -------------------------------

/** `bynk/typeModel`'s answer for the owning type, as far as the classifier
 *  reads it: where the type is on a boundary. `missing` is "the server does not
 *  advertise `experimental.typeModel`" (an old server); `failed` is a request
 *  that errored or ran past the budget. Both mean we cannot tell. */
export type TypeModelAnswer =
  | { status: "missing" }
  | { status: "failed" }
  | { status: "ok"; boundary: { wire: boolean; locked?: "event" | "agent"; store: string[] } };

/** `bynk/wireContract`'s answer for a record, the fallback when `typeModel` is
 *  missing: whether the type is a request or response type of a handler. */
export type WireAnswer = { status: "missing" } | { status: "failed" } | { status: "ok"; wire: boolean };

// --- Evidence: `bynk/lockedSymbol` (design Q8, bynk-lang/bynk#4968) --------------

/** The wire answer of `bynk/lockedSymbol` (`bynk-lsp/src/locked_symbol_request.rs`
 *  on bynk main, `WireLockedSymbol`, camelCase): whether `bynk.schema.lock`
 *  records the symbol as a live name. `lock` says whether the lock was read:
 *  `absent` and `unreadable` are never "not recorded". */
export interface LockedSymbolAnswer {
  lock: "read" | "absent" | "unreadable";
  recorded: boolean;
  kind?: "agent" | "event" | "storeField" | "eventField" | "nestedField";
  name?: string;
  renamedFrom: string[];
}

/** What asking came to. `missing`: the server does not advertise the request
 *  (`experimental.lockedSymbol`); then the lock reader above is the evidence.
 *  `failed`: the request errored, timed out or answered a shape we do not read.
 *  `answered` with `null`: the server answered nothing (no project, or the
 *  position names no recorded agent, event or field). */
export type LockedSymbolResult =
  | { status: "missing" }
  | { status: "failed" }
  | { status: "answered"; answer: LockedSymbolAnswer | null };

const LOCK_WIRE = new Set(["read", "absent", "unreadable"]);
const KIND_WIRE = new Set(["agent", "event", "storeField", "eventField", "nestedField"]);

/** Read a `bynk/lockedSymbol` reply strictly: `null` stays `answered` with no
 *  answer, anything not of the documented shape is `failed` (unknown, so the
 *  rename stays plain), never a guess. */
export function readLockedSymbol(raw: unknown): LockedSymbolResult {
  if (raw === null || raw === undefined) return { status: "answered", answer: null };
  if (typeof raw !== "object") return { status: "failed" };
  const r = raw as Record<string, unknown>;
  if (typeof r.lock !== "string" || !LOCK_WIRE.has(r.lock) || typeof r.recorded !== "boolean") return { status: "failed" };
  if (r.kind !== undefined && (typeof r.kind !== "string" || !KIND_WIRE.has(r.kind))) return { status: "failed" };
  if (r.name !== undefined && typeof r.name !== "string") return { status: "failed" };
  const from = r.renamedFrom;
  if (!Array.isArray(from) || !from.every((x) => typeof x === "string")) return { status: "failed" };
  return {
    status: "answered",
    answer: {
      lock: r.lock as LockedSymbolAnswer["lock"],
      recorded: r.recorded,
      ...(r.kind !== undefined ? { kind: r.kind as NonNullable<LockedSymbolAnswer["kind"]> } : {}),
      ...(r.name !== undefined ? { name: r.name } : {}),
      renamedFrom: from as string[],
    },
  };
}

// --- The classification ------------------------------------------------------

export type FieldPosition = "store" | "event" | "wire" | "locked";

export type RenameContext =
  | { kind: "plain" }
  | { kind: "agentClass"; unit: string; name: string; locked: true; classRange: OffsetRange; hasReplaces: boolean }
  | {
      kind: "field";
      owner: string;
      name: string;
      where: FieldPosition[];
      /** The declaration already has a `replaces` clause (design Q7: slice 2
       *  falls back to Rename anyway). */
      hasReplaces: boolean;
      /** Whether the lock records this field by name, which `replaces` needs
       *  (`bynk.field.replaces_unknown`). `false` unless the lock lists the field
       *  by name: an entry with no listed fields does not record it. */
      lockRecordsField: boolean;
      /** The server's `bynk/lockedSymbol` answered for this declaration, so the
       *  lock fact is the server's and not the extension's own read. A `store`
       *  field's `replaces` is offered only then (`fieldOffer`). */
      lockedSymbolAnswered?: boolean;
      /** The declaration is an agent's own `store` field, not a record field
       *  whose type an agent stores (that also has `"store"` in `where`). Only
       *  the declaration is offered `replaces` as a store field is. */
      storeDecl?: true;
      declRange: OffsetRange;
    }
  | { kind: "unknown" };

export interface ClassifyInput {
  syntax: DeclSyntax;
  lock: RenameLock;
  typeModel: TypeModelAnswer;
  wire: WireAnswer;
  /** `bynk/lockedSymbol` for the declaration's position, when the server
   *  advertises it: then its answer, not `lock`, is the authority on what the lock
   *  records. Absent means `missing`. */
  lockedSymbol?: LockedSymbolResult;
}

/** The decision table of design section 4.2. Pure and total. Whether a request
 *  is needed at all is `needsTypeModel`: the caller asks it first so a symbol
 *  that is not a candidate pays no request. */
export function classifyRename(input: ClassifyInput): RenameContext {
  const { syntax, lock } = input;
  const ls = input.lockedSymbol ?? { status: "missing" };
  if (syntax.kind === "other") return { kind: "plain" };

  if (ls.status !== "missing") return classifyByLockedSymbol(input, ls);

  switch (syntax.kind) {
    case "agent": {
      if (!syntax.unit) return { kind: "unknown" };
      if (lock.state !== "ok") return { kind: "plain" };
      if (!lock.agents.has(`${syntax.unit}.${syntax.name}`)) return { kind: "plain" };
      return { kind: "agentClass", unit: syntax.unit, name: syntax.name, locked: true, classRange: syntax.range, hasReplaces: syntax.hasReplaces };
    }
    case "storeField":
    case "eventField": {
      if (!syntax.unit) return { kind: "unknown" };
      if (lock.state !== "ok") return { kind: "plain" };
      const store = syntax.kind === "storeField";
      const owner = store ? syntax.agent : syntax.event;
      const entry = (store ? lock.agents : lock.events).get(`${syntax.unit}.${owner}`);
      if (!entry) return { kind: "plain" };
      return {
        kind: "field",
        owner,
        name: syntax.name,
        where: [store ? "store" : "event", "locked"],
        ...(store ? { storeDecl: true as const } : {}),
        hasReplaces: syntax.hasReplaces,
        lockRecordsField: entry.fields.includes(syntax.name),
        declRange: syntax.range,
      };
    }
    case "recordField":
      return classifyRecordField(syntax, input, false);
  }
}

/** A record field's positions from `typeModel` (or, with it missing, from
 *  `wireContract`). `recorded` says whether `bynk/lockedSymbol` confirmed the
 *  lock records this field; without it a record field is warn-only, never offered
 *  `replaces` (a field of the same name elsewhere in the lock says nothing about
 *  this record). A newer server asked by position still answers nothing for a
 *  plain record field (bynk-lang/bynk#4981), so this path stays warn-only until
 *  it resolves one; no interim tie is built. */
function classifyRecordField(
  syntax: Extract<DeclSyntax, { kind: "recordField" }>,
  input: ClassifyInput,
  recorded: boolean,
): RenameContext {
  const where: FieldPosition[] = [];
  const t = input.typeModel;
  if (t.status === "ok") {
    if (t.boundary.wire) where.push("wire");
    if (t.boundary.locked) where.push("locked");
    if (t.boundary.store.length > 0) where.push("store");
  } else if (t.status === "failed") {
    return { kind: "unknown" };
  } else if (input.wire.status === "ok") {
    // `typeModel` missing, `wireContract` present: wire if it says so.
    if (!input.wire.wire) return { kind: "unknown" };
    where.push("wire");
  } else if (recorded) {
    // No boundary evidence, but the lock records the field: a contract position.
    where.push("locked");
  } else {
    return { kind: "unknown" };
  }
  if (where.length === 0) return { kind: "plain" };
  return {
    kind: "field",
    owner: syntax.type,
    name: syntax.name,
    where,
    hasReplaces: syntax.hasReplaces,
    lockRecordsField: recorded,
    declRange: syntax.range,
  };
}

const FIELD_KINDS = new Set(["storeField", "eventField", "nestedField"]);

/** The decision table when the server answers `bynk/lockedSymbol`: its answer is
 *  the authority on whether the lock records the symbol, for a class too, and the
 *  lock reader is not consulted. A failed request is `unknown` for a class, an
 *  event field and a store field (the server's rename, unchanged), and warn-only
 *  for a record field, whose modal rests on `typeModel`. */
function classifyByLockedSymbol(input: ClassifyInput, ls: Exclude<LockedSymbolResult, { status: "missing" }>): RenameContext {
  const syntax = input.syntax;
  if (syntax.kind === "other") return { kind: "plain" };
  if (syntax.kind === "recordField") {
    const a = ls.status === "answered" ? ls.answer : null;
    const recorded = !!a && a.lock === "read" && a.recorded && a.kind !== undefined && FIELD_KINDS.has(a.kind);
    return classifyRecordField(syntax, input, recorded);
  }
  if (ls.status === "failed") return { kind: "unknown" };
  const a = ls.answer;
  // Nothing recorded owns this position, or there is no readable lock: not locked.
  if (!a || a.lock !== "read") return { kind: "plain" };
  if (syntax.kind === "agent") {
    if (!a.recorded || a.kind !== "agent") return { kind: "plain" };
    // As on the fallback path: no unit (no `context` line) is unknown, so an empty
    // unit never reaches the modal or `replacesOffer`.
    if (!syntax.unit) return { kind: "unknown" };
    return { kind: "agentClass", unit: syntax.unit, name: syntax.name, locked: true, classRange: syntax.range, hasReplaces: syntax.hasReplaces };
  }
  const store = syntax.kind === "storeField";
  const want = store ? "storeField" : "eventField";
  if (a.kind !== want) return { kind: "plain" };
  return {
    kind: "field",
    owner: store ? syntax.agent : syntax.event,
    name: syntax.name,
    where: [store ? "store" : "event", "locked"],
    ...(store ? { storeDecl: true as const } : {}),
    hasReplaces: syntax.hasReplaces,
    // `recorded` is the server's answer for the field's current name, which is the
    // name a `replaces` clause would give.
    lockRecordsField: a.recorded,
    lockedSymbolAnswered: true,
    declRange: syntax.range,
  };
}

/** Whether classifying this declaration could need a `typeModel` (or
 *  `wireContract`) request: only a record field does. The syntax signal and the
 *  lock answer every other case, so the common F2 pays no round trip. */
export function needsTypeModel(syntax: DeclSyntax): boolean {
  return syntax.kind === "recordField";
}

/** Whether the syntax signal says this could be a candidate at all. `other`
 *  never is, so the caller makes no request and returns the server's rename. */
export function isCandidate(syntax: DeclSyntax): boolean {
  return syntax.kind !== "other";
}

// --- The version gate (design Q6) --------------------------------------------

/** The first compiler release that parses `name: T replaces old` (design 4.3;
 *  the release rows put it at v0.791.0, not v0.884.8). */
export const FIELD_REPLACES_MIN_VERSION = "0.791.0";

/** The oldest server we support, below which a rename stays plain. A copy of
 *  `bynkServerMinVersion` in `package.json`; a unit test fails if they differ. */
export const RENAME_MIN_SERVER_VERSION = "0.902.18";

/** `[major, minor, patch]` from the first `X.Y.Z` in the text: a bare or
 *  `v`-prefixed version, a pre-release suffix, or what `bynk-lsp --version`
 *  prints (`bynk-lsp 0.884.8`), as `parseVersion` in `server.ts` accepts.
 *  Splitting on digit runs keeps the scan linear (no backtracking on input from
 *  an external process). `undefined` for text with no `X.Y.Z`. The reported
 *  version is the `bynk-lsp` crate's, which can differ from the compiler's for a
 *  user-supplied server; one we cannot read is "no". */
export function parseServerVersion(s: string | undefined): [number, number, number] | undefined {
  if (!s) return undefined;
  const parts = s.split(/(\d+)/);
  for (let i = 1; i + 4 < parts.length; i += 2) {
    if (parts[i + 1] === "." && parts[i + 3] === ".") {
      return [Number(parts[i]), Number(parts[i + 2]), Number(parts[i + 4])];
    }
  }
  return undefined;
}

function atLeast(v: [number, number, number], min: string): boolean {
  const m = parseServerVersion(min)!;
  for (let i = 0; i < 3; i++) if (v[i] !== m[i]) return v[i] > m[i];
  return true;
}

/** Can a field `replaces` clause be written for this server? Gated on the
 *  reported version until the compiler advertises it (asked for in bynk-lang/bynk#4967, landed as bynk-lang/bynk#4975; an
 *  `experimental` capability flag for field `replaces`). Only when the
 *  version parses and is at least v0.791.0; anything else degrades to
 *  warn-only. */
export function fieldReplacesSupported(serverVersion: string | undefined): boolean {
  const v = parseServerVersion(serverVersion);
  return !!v && atLeast(v, FIELD_REPLACES_MIN_VERSION);
}

/** Can a field `replaces` clause be written? The server's own flag
 *  (`experimental.fieldReplaces`, bynk-lang/bynk#4975) when it advertises one;
 *  otherwise the reported version (`fieldReplacesSupported`). */
export function fieldReplacesAvailable(flag: boolean | undefined, serverVersion: string | undefined): boolean {
  return flag === true || fieldReplacesSupported(serverVersion);
}

/** Does a server this old keep the plain rename untouched? True below the
 *  supported minimum or when the version cannot be read. The extension supports
 *  `bynkServerMinVersion` upward; a server older than that is not ours to
 *  annotate. */
export function keepsPlainRename(serverVersion: string | undefined): boolean {
  const v = parseServerVersion(serverVersion);
  return !v || !atLeast(v, RENAME_MIN_SERVER_VERSION);
}

// --- What may be written ------------------------------------------------------

export type ReplacesOffer = { ok: true } | { ok: false; reason: string };

/** Whether **Rename with `replaces`** can be offered for a contract-aware
 *  context. Agent classes need only the lock entry the classifier already
 *  confirmed. A field needs a server that parses the clause, no existing clause
 *  (Q7), and a lock that records the old name (else `replaces_unknown`). The
 *  reason is the one line the modal's detail shows. */
export function replacesOffer(ctx: RenameContext, serverVersion: string | undefined, fieldReplacesFlag?: boolean): ReplacesOffer {
  if (ctx.kind === "agentClass") {
    return ctx.hasReplaces
      ? { ok: false, reason: "The class already has a replaces clause, and a clause names one old name, so a second rename would drop the first." }
      : { ok: true };
  }
  if (ctx.kind !== "field") return { ok: false, reason: "Not a contract rename." };
  if (!fieldReplacesAvailable(fieldReplacesFlag, serverVersion)) {
    return { ok: false, reason: `Field replaces needs bynk ${FIELD_REPLACES_MIN_VERSION} or later.` };
  }
  if (ctx.hasReplaces) return { ok: false, reason: "The field already has a replaces clause, and a clause names one old name, so a second rename would drop the first." };
  if (!ctx.lockRecordsField) return { ok: false, reason: "bynk.schema.lock does not record this field." };
  return { ok: true };
}

/** Whether **Rename with replaces** can be offered for a class or a field, with
 *  the field's insertion (`fieldReplacesInsertion`) in hand. An agent class needs
 *  only the lock entry. A field needs a server that parses the clause
 *  (`experimental.fieldReplaces`, bynk-lang/bynk#4975, else its reported
 *  version), a lock that records the old name, and a declaration whose
 *  single-line shape the insertion recognises; `insertion` is `undefined` when
 *  the declaration could not be read. A `store` field (renamed by the server
 *  since bynk-lang/bynk#4980) is offered only on the server's own say-so, not a
 *  version: the server advertises `experimental.fieldReplaces` and answered
 *  `bynk/lockedSymbol` that the lock records the field. The version fallback and
 *  the extension's own lock read never offer it: with either, the modal is
 *  warn-only, and says why. */
export function fieldOffer(
  ctx: RenameContext,
  serverVersion: string | undefined,
  fieldReplacesFlag: boolean,
  insertion: FieldInsertion | undefined,
): ReplacesOffer {
  if (ctx.kind === "agentClass") return replacesOffer(ctx, serverVersion);
  if (ctx.kind !== "field") return { ok: false, reason: "not a contract rename." };
  if (ctx.where.includes("store") && !ctx.storeDecl) {
    // A record field whose type an agent stores: the server answers nothing by
    // position for it yet (bynk-lang/bynk#4981), so no clause is offered.
    return { ok: false, reason: "a replaces clause on a record field held in agent state is not offered yet (bynk-lang/bynk#4981)." };
  }
  if (ctx.storeDecl) {
    if (fieldReplacesFlag !== true) return { ok: false, reason: "this server does not say it parses replaces on a stored field (experimental.fieldReplaces)." };
    if (ctx.lockedSymbolAnswered !== true) return { ok: false, reason: "this server did not say whether bynk.schema.lock records the field (bynk/lockedSymbol)." };
  }
  const base = replacesOffer(ctx, serverVersion, fieldReplacesFlag);
  if (!base.ok) return base;
  if (!insertion) return { ok: false, reason: "the declaration was not read." };
  if (!insertion.ok) return { ok: false, reason: insertion.reason };
  return { ok: true };
}

/** Whether the modal is raised: only for a contract-aware context. `plain` and
 *  `unknown` are the server's rename, unchanged, with no modal. */
export function raisesModal(ctx: RenameContext): boolean {
  return ctx.kind === "agentClass" || ctx.kind === "field";
}

// --- Lock safety ----------------------------------------------------------------

const LOCK_FILES = ["bynk.schema.lock", "bynk.deploy.lock"];

/** Whether a path or URI names `bynk.schema.lock` or `bynk.deploy.lock`. A
 *  rename edits source only; an edit set that names either is refused. */
export function touchesContractLock(pathOrUri: string): boolean {
  const base = pathOrUri.split(/[\\/]/).pop() ?? "";
  let decoded = base;
  try {
    decoded = decodeURIComponent(base);
  } catch {
    // keep the raw segment
  }
  return LOCK_FILES.some((f) => base === f || decoded === f || base.endsWith(`%2F${f}`) || decoded.endsWith(`/${f}`));
}

/** True when none of an edit set's URIs is a contract lock. */
export function editSetAvoidsLocks(uris: readonly string[]): boolean {
  return !uris.some(touchesContractLock);
}
