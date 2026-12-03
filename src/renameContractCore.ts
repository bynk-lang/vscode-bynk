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

// --- Positions -------------------------------------------------------------

/** A half-open range of UTF-16 offsets in the document text the scan was given. */
export interface OffsetRange {
  start: number;
  end: number;
}

// --- Evidence: the lock (signal L) ------------------------------------------

/** What `bynk.schema.lock` records for one agent class or event. `fields` holds
 *  the field names its array tables list; it is empty when the entry lists none
 *  (then the entry's presence is the only evidence we have). */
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
function splitHeader(header: string): string[] | undefined {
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

/** Parse the `agents.*` and `events.*` entries of `bynk.schema.lock`, read-only.
 *  A deliberately small TOML reader: tables `[agents."<unit>.<Class>"]` and
 *  `[events."<unit>.<Event>"]`, and any array table under one of them
 *  (`[[events."…".fields]]`) whose `name = "…"` line names a field. Everything
 *  else in the lock is skipped. Text that has no `version` line or an unclosed
 *  table header is `unreadable`, so a half-written lock never reads as "empty
 *  and therefore plain" by accident of parsing, and never as "locked". */
export function readRenameLock(text: string | undefined): RenameLock {
  if (text === undefined) return emptyLock("absent");
  const lock: RenameLock = { state: "ok", agents: new Map(), events: new Map() };
  let current: LockEntry | undefined;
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
      current = undefined;
      const table = segs[0];
      if ((table === "agents" || table === "events") && segs.length >= 2) {
        const map = table === "agents" ? lock.agents : lock.events;
        // Only the entry's own table creates it; a stray sub-table must not
        // invent a locked symbol.
        if (segs.length === 2 && !array && !map.has(segs[1])) map.set(segs[1], { fields: [] });
        current = map.get(segs[1]);
      }
      continue;
    }
    if (!sawVersion && /^version\s*=/.test(line)) sawVersion = true;
    const m = /^name\s*=\s*"((?:[^"\\]|\\.)*)"\s*(?:#.*)?$/.exec(line);
    if (m && current) current.fields.push(m[1]);
  }
  return sawVersion ? lock : emptyLock("unreadable");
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

  const agent = /(?:^|[\s;}])agent\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:replaces\s+[A-Za-z_][A-Za-z0-9_]*\s*)?$/.exec(inner.header);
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
       *  (`bynk.field.replaces_unknown`). `true` where the lock lists no field
       *  names for the entry and the entry alone is the evidence. */
      lockRecordsField: boolean;
      declRange: OffsetRange;
    }
  | { kind: "unknown" };

export interface ClassifyInput {
  syntax: DeclSyntax;
  lock: RenameLock;
  typeModel: TypeModelAnswer;
  wire: WireAnswer;
}

/** The decision table of design section 4.2. Pure and total. Whether a request
 *  is needed at all is `needsTypeModel`: the caller asks it first so a symbol
 *  that is not a candidate pays no request. */
export function classifyRename(input: ClassifyInput): RenameContext {
  const { syntax, lock } = input;
  switch (syntax.kind) {
    case "other":
      return { kind: "plain" };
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
        hasReplaces: syntax.hasReplaces,
        lockRecordsField: entry.fields.length === 0 || entry.fields.includes(syntax.name),
        declRange: syntax.range,
      };
    }
    case "recordField": {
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
        // A record field's `replaces` is checked against the lock record of the
        // event or agent that carries it, which only the lock can confirm.
        lockRecordsField: recordFieldInLock(lock, syntax.name),
        declRange: syntax.range,
      };
    }
  }
}

function recordFieldInLock(lock: RenameLock, name: string): boolean {
  if (lock.state !== "ok") return false;
  for (const m of [lock.events, lock.agents]) {
    for (const e of m.values()) if (e.fields.includes(name)) return true;
  }
  return false;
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

/** The oldest server we support, below which a rename stays plain. */
export const RENAME_MIN_SERVER_VERSION = "0.434.0";

/** `[major, minor, patch]` from a bare `X.Y.Z` or `vX.Y.Z` (a pre-release or
 *  build suffix is allowed and ignored); `undefined` for anything else. The
 *  server's reported version is the `bynk-lsp` crate's, which can differ from the
 *  compiler's for a user-supplied server, so a string we cannot read is "no". */
export function parseServerVersion(s: string | undefined): [number, number, number] | undefined {
  if (!s) return undefined;
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.+-]*)?$/.exec(s.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function atLeast(v: [number, number, number], min: string): boolean {
  const m = parseServerVersion(min)!;
  for (let i = 0; i < 3; i++) if (v[i] !== m[i]) return v[i] > m[i];
  return true;
}

/** Can a field `replaces` clause be written for this server? Only when the
 *  version parses and is at least v0.791.0; anything else degrades to
 *  warn-only. */
export function fieldReplacesSupported(serverVersion: string | undefined): boolean {
  const v = parseServerVersion(serverVersion);
  return !!v && atLeast(v, FIELD_REPLACES_MIN_VERSION);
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
export function replacesOffer(ctx: RenameContext, serverVersion: string | undefined): ReplacesOffer {
  if (ctx.kind === "agentClass") {
    return ctx.hasReplaces
      ? { ok: false, reason: "The class already has a replaces clause." }
      : { ok: true };
  }
  if (ctx.kind !== "field") return { ok: false, reason: "Not a contract rename." };
  if (!fieldReplacesSupported(serverVersion)) {
    return { ok: false, reason: `Field replaces needs bynk ${FIELD_REPLACES_MIN_VERSION} or later.` };
  }
  if (ctx.hasReplaces) return { ok: false, reason: "The field already has a replaces clause." };
  if (!ctx.lockRecordsField) return { ok: false, reason: "bynk.schema.lock does not record this field." };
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
