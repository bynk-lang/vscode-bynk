// Contract-aware rename (#227; docs/design/contract-aware-rename.md, section
// 4.2): the pure classifier that says whether a rename touches a contract (a
// locked agent class, a stored, locked or wire field), and the capability check
// for field `replaces`. The server's `bynk/lockedSymbol` is the authority on what
// `bynk.schema.lock` records; the extension no longer reads the lock itself
// (#308). No UI, no request, no `vscode` import and no Node import, so the web
// bundle can carry it (the web build offers no rename).
//
// The rule that shapes every function here: an *unknown* answer (a request or
// flag missing, a request that failed or timed out, an answer we cannot read) is never a reason to block or rewrite a rename.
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
  kind?: "agent" | "event" | "storeField" | "eventField" | "nestedField" | "recordField";
  name?: string;
  renamedFrom: string[];
  /** #4981: for `kind: "recordField"`, every locked event or agent class (and
   *  position) the record sits at. Absent from the wire for any other answer. */
  carriers?: LockedCarrier[];
  /** #4981: why a record field is not recorded when the lock cannot say
   *  (`lockPredatesPaths`: a lock written before per-path shapes). */
  reason?: string;
}

/** One locked entry that carries a record, at one position (`bynk/lockedSymbol`'s
 *  `carriers[]`, `locked_symbol_request.rs` `WireCarrier`). */
export interface LockedCarrier {
  /** The entry as the lock keys it (`shop.cart.Cart`). */
  entry: string;
  kind: "agent" | "event";
  /** The lock path to the field at this position (`items[].name`). */
  path: string;
  /** Whether the lock records the field at exactly this path. */
  recorded: boolean;
  /** `false` when no `replaces` could ever be recorded here (a record beneath a
   *  map's key). */
  replaceable: boolean;
  standing?: string;
}

/** What asking came to. `missing`: the server does not advertise the request
 *  (`experimental.lockedSymbol`); then nothing says what the lock records, so the
 *  rename is the server's own (it fails closed).
 *  `failed`: the request errored, timed out or answered a shape we do not read.
 *  `answered` with `null`: the server answered nothing (no project, or the
 *  position names no recorded agent, event or field). */
export type LockedSymbolResult =
  | { status: "missing" }
  | { status: "failed" }
  | { status: "answered"; answer: LockedSymbolAnswer | null };

const LOCK_WIRE = new Set(["read", "absent", "unreadable"]);
const KIND_WIRE = new Set(["agent", "event", "storeField", "eventField", "nestedField", "recordField"]);

function readCarrier(raw: unknown): LockedCarrier | undefined {
  if (raw === null || typeof raw !== "object") return undefined;
  const c = raw as Record<string, unknown>;
  if (typeof c.entry !== "string" || typeof c.path !== "string") return undefined;
  if (c.kind !== "agent" && c.kind !== "event") return undefined;
  if (typeof c.recorded !== "boolean" || typeof c.replaceable !== "boolean") return undefined;
  if (c.standing !== undefined && typeof c.standing !== "string") return undefined;
  return { entry: c.entry, kind: c.kind, path: c.path, recorded: c.recorded, replaceable: c.replaceable, ...(c.standing !== undefined ? { standing: c.standing } : {}) };
}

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
  // `carriers` is omitted from the wire when empty; present, each must read.
  let carriers: LockedCarrier[] | undefined;
  if (r.carriers !== undefined) {
    if (!Array.isArray(r.carriers)) return { status: "failed" };
    const read = r.carriers.map(readCarrier);
    if (read.some((c) => c === undefined)) return { status: "failed" };
    carriers = read as LockedCarrier[];
  }
  if (r.reason !== undefined && typeof r.reason !== "string") return { status: "failed" };
  return {
    status: "answered",
    answer: {
      lock: r.lock as LockedSymbolAnswer["lock"],
      recorded: r.recorded,
      ...(r.kind !== undefined ? { kind: r.kind as NonNullable<LockedSymbolAnswer["kind"]> } : {}),
      ...(r.name !== undefined ? { name: r.name } : {}),
      renamedFrom: from as string[],
      ...(carriers !== undefined ? { carriers } : {}),
      ...(r.reason !== undefined ? { reason: r.reason } : {}),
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
      /** The declaration is an agent's own `store` field, not a record field
       *  whose type an agent stores (that also has `"store"` in `where`). Only
       *  the declaration is offered `replaces` as a store field is. */
      storeDecl?: true;
      /** The declaration is a field of an ordinary record type (`type T = { … }`),
       *  judged through the locked entries that carry the record (#4981). */
      recordDecl?: true;
      /** Every locked entry that carries the record, when `bynk/lockedSymbol`
       *  said (a record field only). */
      carriers?: LockedCarrier[];
      /** Why the lock cannot say (`lockPredatesPaths`), when it said. */
      lockReason?: string;
      /** The lock was not read for this answer: no `bynk.schema.lock`, or one that does not parse. */
      lockUnread?: "absent" | "unreadable";
      declRange: OffsetRange;
    }
  | { kind: "unknown" };

export interface ClassifyInput {
  syntax: DeclSyntax;
  typeModel: TypeModelAnswer;
  wire: WireAnswer;
  /** `bynk/lockedSymbol` for the declaration's position: the authority on what
   *  the lock records. Absent means `missing`, and then no contract check is made. */
  lockedSymbol?: LockedSymbolResult;
}

/** The decision table of design section 4.2. Pure and total. Whether a request
 *  is needed at all is `needsTypeModel`: the caller asks it first so a symbol
 *  that is not a candidate pays no request. */
export function classifyRename(input: ClassifyInput): RenameContext {
  if (input.syntax.kind === "other") return { kind: "plain" };
  return classifyByLockedSymbol(input, input.lockedSymbol ?? { status: "missing" });
}

/** Whether `bynk/lockedSymbol` says the lock records a record field: it answered
 *  `kind: "recordField"` with at least one carrier, and every carrier records the
 *  field at its path and can be replaced (#4981). The top-level `recorded` is the
 *  server's own reading of the same thing; both must agree, so a reply that
 *  contradicts itself is not recorded. */
export function recordFieldRecorded(a: LockedSymbolAnswer | null): boolean {
  if (!a || a.lock !== "read" || !a.recorded || a.kind !== "recordField") return false;
  const carriers = a.carriers ?? [];
  return carriers.length > 0 && carriers.every((c) => c.recorded && c.replaceable);
}

/** A record field's positions from `typeModel` (or, with it missing, from
 *  `wireContract`). `recorded` says whether `bynk/lockedSymbol` confirmed the
 *  lock records this field at every carrier; without it a record field is
 *  warn-only, never offered `replaces` (a field of the same name elsewhere in the
 *  lock says nothing about this record). The carriers the server lists are
 *  evidence of a contract position of their own, so they also stand when
 *  `typeModel` cannot say. A server that answers nothing by position for a record
 *  field (before bynk-lang/bynk#4981) leaves the field warn-only. */
function classifyRecordField(
  syntax: Extract<DeclSyntax, { kind: "recordField" }>,
  input: ClassifyInput,
  recorded: boolean,
  answer: LockedSymbolAnswer | null,
): RenameContext {
  const where: FieldPosition[] = [];
  // With no readable lock the carriers are only where the record is used: nothing is locked.
  const carried = answer?.lock === "read" && (answer.carriers?.length ?? 0) > 0;
  const t = input.typeModel;
  if (t.status === "ok") {
    if (t.boundary.wire) where.push("wire");
    if (t.boundary.locked) where.push("locked");
    if (t.boundary.store.length > 0) where.push("store");
  } else if (t.status === "failed" && !carried) {
    return { kind: "unknown" };
  } else if (t.status !== "failed" && input.wire.status === "ok") {
    // `typeModel` missing, `wireContract` present: wire if it says so.
    if (!input.wire.wire && !carried) return { kind: "unknown" };
    if (input.wire.wire) where.push("wire");
  } else if (!recorded && !carried) {
    return { kind: "unknown" };
  }
  // No boundary evidence, or none that says locked: the lock's own entries carry it.
  if ((recorded || carried) && !where.includes("locked")) where.push("locked");
  if (where.length === 0) return { kind: "plain" };
  return {
    kind: "field",
    owner: syntax.type,
    name: syntax.name,
    where,
    hasReplaces: syntax.hasReplaces,
    lockRecordsField: recorded,
    recordDecl: true,
    ...(carried ? { carriers: answer!.carriers } : {}),
    ...(answer?.reason !== undefined ? { lockReason: answer.reason } : {}),
    ...(answer && answer.lock !== "read" ? { lockUnread: answer.lock } : {}),
    declRange: syntax.range,
  };
}


/** The decision table when the server answers `bynk/lockedSymbol`: its answer is
 *  the authority on whether the lock records the symbol, for a class too. A
 *  request that is missing (not advertised) or failed is `unknown` for a class, an
 *  event field and a store field (the server's rename, unchanged), and warn-only
 *  for a record field, whose modal rests on `typeModel`. */
function classifyByLockedSymbol(input: ClassifyInput, ls: LockedSymbolResult): RenameContext {
  const syntax = input.syntax;
  if (syntax.kind === "other") return { kind: "plain" };
  if (syntax.kind === "recordField") {
    const a = ls.status === "answered" ? ls.answer : null;
    // Only `recordFieldRecorded` says yes: every carrier recorded and replaceable.
    const recorded = recordFieldRecorded(a);
    return classifyRecordField(syntax, input, recorded, a);
  }
  if (ls.status !== "answered") return { kind: "unknown" };
  const a = ls.answer;
  // Nothing recorded owns this position, or there is no readable lock: not locked.
  if (!a || a.lock !== "read") return { kind: "plain" };
  if (syntax.kind === "agent") {
    if (!a.recorded || a.kind !== "agent") return { kind: "plain" };
    // No unit (no `context` line) is unknown, so an empty unit never reaches the
    // modal or `replacesOffer`.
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

// --- The capability gate (design Q6) -----------------------------------------

/** Can a field `replaces` clause be written? Only when the server says it parses
 *  one (`experimental.fieldReplaces`, bynk-lang/bynk#4975). A server at the
 *  supported minimum can still lack a capability, so a missing flag degrades to
 *  warn-only rather than assuming it; the check is kept general for the day the
 *  minimum rises again (#308). */
export function fieldReplacesAvailable(flag: boolean | undefined): boolean {
  return flag === true;
}

// --- What may be written ------------------------------------------------------

export type ReplacesOffer = { ok: true } | { ok: false; reason: string };

/** Whether **Rename with `replaces`** can be offered for a contract-aware
 *  context. Agent classes need only the lock entry the classifier already
 *  confirmed. A field needs a server that parses the clause, no existing clause
 *  (Q7), and a lock that records the old name (else `replaces_unknown`). The
 *  reason is the one line the modal's detail shows. */
export function replacesOffer(ctx: RenameContext, fieldReplacesFlag?: boolean): ReplacesOffer {
  if (ctx.kind === "agentClass") {
    return ctx.hasReplaces
      ? { ok: false, reason: "The class already has a replaces clause, and a clause names one old name, so a second rename would drop the first." }
      : { ok: true };
  }
  if (ctx.kind !== "field") return { ok: false, reason: "Not a contract rename." };
  if (!fieldReplacesAvailable(fieldReplacesFlag)) {
    return { ok: false, reason: "Field replaces needs a newer bynk: this server does not say it parses a replaces clause (experimental.fieldReplaces)." };
  }
  if (ctx.hasReplaces) return { ok: false, reason: "The field already has a replaces clause, and a clause names one old name, so a second rename would drop the first." };
  if (!ctx.lockRecordsField) return { ok: false, reason: unrecordedReason(ctx) };
  return { ok: true };
}

/** Why a field the lock does not record gets no clause. For a record field the
 *  server's carriers say which entry is the problem; with no carriers the server
 *  either found no locked entry that carries the record, or it is older than
 *  bynk-lang/bynk#4981 and does not answer by position for a record field. */
export function unrecordedReason(ctx: Extract<RenameContext, { kind: "field" }>): string {
  if (!ctx.recordDecl) return "bynk.schema.lock does not record this field.";
  if (ctx.lockUnread === "absent") return "There is no bynk.schema.lock to check this field against.";
  if (ctx.lockUnread === "unreadable") return "bynk.schema.lock does not parse, so it cannot say whether it records this field.";
  const carriers = ctx.carriers ?? [];
  if (carriers.length === 0) {
    return "The language server did not say that bynk.schema.lock records this field: no locked event or agent carries this type, or the server needs a newer bynk to say (bynk-lang/bynk#4981).";
  }
  const blocked = carriers.filter((c) => !c.replaceable);
  if (blocked.length > 0) {
    return `${blocked.map((c) => `${c.entry} (${c.path})`).join(", ")} holds this record beneath a map key, which the lock does not record, so no replaces clause can apply there.`;
  }
  if (ctx.lockReason === "lockPredatesPaths") {
    return "bynk.schema.lock was written before it recorded per-field paths, so it cannot say. Build the project to rewrite it, then rename again.";
  }
  const missing = carriers.filter((c) => !c.recorded);
  if (missing.length === 0) {
    return "The language server did not confirm that bynk.schema.lock records this field at every locked entry that carries the record.";
  }
  return `bynk.schema.lock does not record this field at ${missing.map((c) => `${c.entry} (${c.path})`).join(", ")}; a replaces clause must hold at every locked entry that carries the record.`;
}

/** Whether **Rename with replaces** can be offered for a class or a field, with
 *  the field's insertion (`fieldReplacesInsertion`) in hand. An agent class needs
 *  only the lock entry. A field needs a server that parses the clause
 *  (`experimental.fieldReplaces`, bynk-lang/bynk#4975), a lock that records the
 *  old name, and a declaration whose
 *  single-line shape the insertion recognises; `insertion` is `undefined` when
 *  the declaration could not be read. A `store` field (renamed by the server
 *  since bynk-lang/bynk#4980) is offered on the same terms: the server advertises
 *  `experimental.fieldReplaces` and its `bynk/lockedSymbol` says the lock
 *  records the field. Without the flag the modal is warn-only, and says why. */
export function fieldOffer(
  ctx: RenameContext,
  fieldReplacesFlag: boolean,
  insertion: FieldInsertion | undefined,
): ReplacesOffer {
  if (ctx.kind === "agentClass") return replacesOffer(ctx);
  if (ctx.kind !== "field") return { ok: false, reason: "not a contract rename." };
  if (ctx.storeDecl) {
    if (fieldReplacesFlag !== true) return { ok: false, reason: "this server does not say it parses replaces on a stored field (experimental.fieldReplaces)." };
  }
  const base = replacesOffer(ctx, fieldReplacesFlag);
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
