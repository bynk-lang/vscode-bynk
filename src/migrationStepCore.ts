// Writing the migration step, slice 0 (#228; docs/design/migration-step.md, 4.2
// to 4.8 and section 6): the pure core. The state of a pending class from the
// compiler's own `bynk/contractDiff` row and the diagnostics on the agent's file,
// the picker for the server's **Add migration from version N** action and its edit
// guards, the finder for the `_` holes in the new block, the messages, and a
// read-only reader for the locked shape. No UI, no request, no `vscode` import and
// no Node import, so it is unit-tested and the web bundle could carry it.
//
// The rules that shape it. The step's text is the server's; nothing here writes
// one (4.6). An answer that cannot be told is `unknown`, and `unknown` announces
// nothing and keeps the previous state. Nothing here writes a file: the picker
// refuses any edit that names `bynk.schema.lock` or `bynk.deploy.lock`, and the
// lock reader only reads.

import { editSetAvoidsLocks, parseServerVersion, splitHeader } from "./renameContractCore";

// --- The states of a class (4.3, 4.4) ---------------------------------------

/** The text of a `bynk/contractDiff` agent row's detail when a step carries it. */
export const CARRIED_BY_STEP = "carried by a `migrate` step";

/** The detail of the row the compiler reports while the unit does not parse
 *  (measured at v0.884.8, 4.3): a removed class's detail, with no location. */
export const NO_LONGER_DECLARED = "recorded in the lock but no longer declared";

/** The diagnostic code of the unfilled-step case that parses but is refused. */
export const MIGRATE_INCOMPLETE = "bynk.agent.migrate_incomplete";
export const MIGRATE_SHAPE_MISMATCH = "bynk.agent.migrate_shape_mismatch";

/** The parts of a `bynk/contractDiff` agent change the classification reads. */
export interface AgentRow {
  class: "compatible" | "breaking";
  lockedVersion: number;
  detail: string;
  /** Whether the row has a location (it has none while the unit does not parse). */
  hasLoc: boolean;
}

export interface StateInput {
  /** The class's contractDiff agent row, or `undefined` when there is none. */
  row?: AgentRow;
  /** Whether a parse error is on the agent's file (diagnostic codes `bynk.parse.*`). */
  parseError: boolean;
  /** Whether a lexical scan finds the class still declared in that file. */
  declaresClass: boolean;
  /** Whether a `migrate from N` block exists in the agent, N being the row's version. */
  hasStep: boolean;
  /** The version the lock now records for the class (`undefined`: not recorded). */
  lockVersion?: number;
  /** The version N the step was written from, when the view knows it (the last row's
   *  `lockedVersion`); it lets an absent row read as **recorded**. */
  stepFrom?: number;
}

/** What a class is doing, as the view words it. `none` is a class that needs no
 *  step; `removed` is a genuine removal (not a migration case); `unknown` is "cannot
 *  tell": announce nothing and keep the previous state. */
export type StepState =
  | { state: "needs"; from: number }
  | { state: "incomplete"; from: number; parseError: boolean }
  | { state: "accepted"; from: number }
  | { state: "recorded"; version: number }
  | { state: "removed" }
  | { state: "none" }
  | { state: "unknown" };

/** The state of one class. Read from the compiler's own row; the one thing the
 *  row cannot say is what the file looks like, so a "no longer declared" row is read
 *  together with a parse error on a file that still declares the class. */
export function classifyStep(input: StateInput): StepState {
  const { row } = input;
  if (!row) {
    // The row is gone. With the lock now past the version the step was written from
    // the class is recorded; with a parse error on the agent's file and the lock
    // unchanged the row's absence is not evidence of anything.
    if (input.stepFrom !== undefined && input.lockVersion !== undefined && input.lockVersion > input.stepFrom) {
      return { state: "recorded", version: input.lockVersion };
    }
    if (input.parseError && input.lockVersion !== undefined) return { state: "unknown" };
    return { state: "none" };
  }
  // A row older than the lock is stale: the lock moved after it was computed.
  if (input.lockVersion !== undefined && input.lockVersion !== row.lockedVersion) return { state: "unknown" };
  const from = row.lockedVersion;
  if (row.class === "compatible") {
    return row.detail.includes(CARRIED_BY_STEP) ? { state: "accepted", from } : { state: "none" };
  }
  if (row.detail.includes(NO_LONGER_DECLARED)) {
    // A genuine removal only when no parse error is on a file that declares the class.
    if (input.parseError && input.declaresClass) return { state: "incomplete", from, parseError: true };
    return { state: "removed" };
  }
  return input.hasStep ? { state: "incomplete", from, parseError: input.parseError } : { state: "needs", from };
}

/** The pending agent rows of a contractDiff answer: `breaking` agent changes, in the
 *  order given. Events and compatible rows are not pending migration. */
export function pendingAgentRows<T extends { kind: string; class: string }>(changes: readonly T[]): T[] {
  return changes.filter((c) => c.kind === "agent" && c.class === "breaking");
}

/** The words of a state: the row's `description`, its tooltip and the sentence a
 *  screen reader gets (4.7). One wording, so the three cannot drift. */
export function stateLabel(s: StepState): string | undefined {
  switch (s.state) {
    case "needs":
      return `needs a migration step from version ${s.from}`;
    case "incomplete":
      return `migration step from ${s.from} is incomplete${s.parseError ? " (the file does not parse)" : ""}`;
    case "accepted":
      return `step accepted: build to record version ${s.from + 1}`;
    default:
      return undefined;
  }
}

/** The sentence `TreeItem.accessibilityInformation` carries. */
export function accessibleLabel(cls: string, s: StepState): string | undefined {
  const label = stateLabel(s);
  return label === undefined ? undefined : `${cls}, ${label}`;
}

/** Whether a change from `prev` to `next` is worth announcing. `unknown` never is,
 *  and the same state twice is not either (once per class, not per round). With no
 *  previous state (the first look at a class) nothing is announced: the row says it. */
export function announces(prev: StepState | undefined, next: StepState): boolean {
  if (prev === undefined) return false;
  if (next.state === "unknown" || next.state === "none" || next.state === "removed") return false;
  if (prev.state === next.state) return false;
  return next.state === "accepted" || next.state === "recorded";
}

/** The version a step was written from, while the class is waiting on a build. */
export function stepFromOf(s: StepState | undefined): number | undefined {
  return s && (s.state === "needs" || s.state === "incomplete" || s.state === "accepted") ? s.from : undefined;
}

/** The message for the step the check has accepted: the lock still says version N,
 *  and only a build records N+1, which the extension does not run (design Q5). */
export function acceptedMessage(cls: string, from: number): string {
  return `${cls}: the migration step is accepted. Build the project (bynk compile) to record version ${from + 1}.`;
}

/** The message for a step the lock now records. */
export function recordedMessage(cls: string, version: number): string {
  return `${cls}: the migration step is recorded; the class is now at version ${version}.`;
}

/** What each class was last seen as, so the two events a user waits on are announced
 *  once, not on every round. `unknown` keeps the previous state. */
export class StepTracker {
  private readonly seen = new Map<string, StepState>();

  /** The last state, for the `stepFrom` of a class whose row has gone. */
  last(key: string): StepState | undefined {
    return this.seen.get(key);
  }

  /** Keys the tracker holds. */
  keys(): string[] {
    return [...this.seen.keys()];
  }

  /** Record a class's new state and return the message to show, if any. Synchronous,
   *  so two concurrent reads of the same answer announce once. */
  update(key: string, cls: string, next: StepState): string | undefined {
    const prev = this.seen.get(key);
    if (next.state === "unknown") return undefined;
    this.seen.set(key, next);
    if (!announces(prev, next)) return undefined;
    if (next.state === "accepted") return acceptedMessage(cls, next.from);
    if (next.state === "recorded") return recordedMessage(cls, next.version);
    return undefined;
  }
}

// --- The server's action (4.1, 4.2) ------------------------------------------

/** What the server's action title is. Matched exactly. */
export const STEP_TITLE = /^Add migration from version (\d+)$/;

/** A code action, reduced to what the picker reads. */
export interface ActionInfo {
  title: string;
  kind?: string;
  /** Whether the action carries a workspace edit. */
  hasEdit: boolean;
  /** Whether it carries a command (a command-only action is not the step). */
  hasCommand?: boolean;
  /** The URIs of the documents its edit changes, one per change (not deduplicated). */
  editUris: readonly string[];
}

export type PickReason = "no-action" | "command-only" | "multi-document" | "other-document" | "names-lock" | "ambiguous" | "wrong-version";

export type Pick = { ok: true; index: number; from: number } | { ok: false; reason: PickReason };

/** Choose the server's step action. It must be titled exactly `Add migration from
 *  version N`, be a `quickfix`, carry an edit and no command, change one document,
 *  and that document must be the agent's file; an edit that names a contract lock
 *  is refused. `expectedFrom` (the row's N), when given, must match the title's. */
export function pickStepAction(
  actions: readonly ActionInfo[],
  agentUri: string,
  expectedFrom?: number,
  sameDocument: (a: string, b: string) => boolean = (a, b) => a === b,
): Pick {
  const candidates = actions
    .map((a, index) => ({ a, index, m: STEP_TITLE.exec(a.title) }))
    .filter((c) => c.m && c.a.kind === "quickfix");
  if (candidates.length === 0) return { ok: false, reason: "no-action" };
  if (candidates.length > 1) return { ok: false, reason: "ambiguous" };
  const { a, index, m } = candidates[0];
  if (!a.hasEdit || a.hasCommand) return { ok: false, reason: "command-only" };
  if (!editSetAvoidsLocks(a.editUris)) return { ok: false, reason: "names-lock" };
  if (a.editUris.length === 0) return { ok: false, reason: "command-only" };
  const distinct = new Set(a.editUris);
  if (distinct.size > 1) return { ok: false, reason: "multi-document" };
  if (!sameDocument([...distinct][0], agentUri)) return { ok: false, reason: "other-document" };
  const from = Number(m![1]);
  if (expectedFrom !== undefined && from !== expectedFrom) return { ok: false, reason: "wrong-version" };
  return { ok: true, index, from };
}

// --- The holes (4.2, section 6) ----------------------------------------------

export interface Holes {
  /** How many `_` holes are in the block. */
  count: number;
  /** The offset of the first hole, or `undefined`. */
  first?: number;
  /** The offset of the `migrate from N` header, or `undefined` when there is none. */
  header?: number;
}

/** The text with comments and strings blanked to spaces (same length, so offsets
 *  hold): `//` line comments, `--- …` and `---` … `---` doc comments, and `"…"`
 *  strings with backslash escapes. A newline is kept. */
export function blankNonCode(text: string): string {
  const out = text.split("");
  const n = text.length;
  let i = 0;
  let inDoc = false;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== "\n" && out[k] !== "\r") out[k] = " ";
  };
  while (i < n) {
    const lineStart = i === 0 || text[i - 1] === "\n";
    if (lineStart) {
      let j = i;
      while (j < n && (text[j] === " " || text[j] === "\t")) j++;
      const eol = text.indexOf("\n", j) === -1 ? n : text.indexOf("\n", j);
      const rest = text.slice(j, eol).trimEnd();
      if (inDoc) {
        blank(i, eol);
        if (rest === "---") inDoc = false;
        i = eol;
        continue;
      }
      if (rest === "---") {
        inDoc = true;
        blank(i, eol);
        i = eol;
        continue;
      }
      if (rest.startsWith("--- ")) {
        blank(i, eol);
        i = eol;
        continue;
      }
    }
    const c = text[i];
    if (c === "/" && text[i + 1] === "/") {
      const eol = text.indexOf("\n", i);
      const end = eol === -1 ? n : eol;
      blank(i, end);
      i = end;
    } else if (c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== '"' && text[j] !== "\n") {
        if (text[j] === "\\" && j + 1 < n) j++;
        j++;
      }
      blank(i, Math.min(j + 1, n));
      i = j + 1;
    } else {
      i++;
    }
  }
  return out.join("");
}

/** The `_` holes in the `migrate from N` block of the agent: a lone `_` that is the
 *  whole right-hand side of a `field := _` assignment between the block's braces,
 *  outside comments and strings. `from` picks the step;
 *  without it the first `migrate from` block is read. The first hole's offset is the
 *  cursor's place. */
export function findHoles(text: string, from?: number): Holes {
  const code = blankNonCode(text);
  const header = new RegExp(`(?:^|[^A-Za-z0-9_])migrate\\s+from\\s+${from === undefined ? "\\d+" : String(from)}\\b`, "m").exec(code);
  if (!header) return { count: 0 };
  const headerAt = header.index + header[0].lastIndexOf("migrate");
  const open = code.indexOf("{", header.index + header[0].length);
  if (open === -1) return { count: 0, header: headerAt };
  let depth = 0;
  let close = code.length;
  for (let i = open; i < code.length; i++) {
    if (code[i] === "{") depth++;
    else if (code[i] === "}" && --depth === 0) {
      close = i;
      break;
    }
  }
  const body = code.slice(open, close);
  // A hole is the shape the server writes: a lone `_` that is the whole right-hand
  // side of a `field := _` assignment. A wildcard pattern (`case _ =>`) or a `_`
  // binding in a step the author has started to fill is not one.
  const holes = [...body.matchAll(/:=[ \t]*(_)(?=[ \t]*(?:\r?\n|;|\}|$))/g)];
  return holes.length === 0
    ? { count: 0, header: headerAt }
    : { count: holes.length, first: open + holes[0].index! + holes[0][0].lastIndexOf("_"), header: headerAt };
}

/** Whether the agent has a `migrate from N` block, lexically (comments and strings
 *  blanked). It is the "a step already exists" signal of 4.3 and 4.6. */
export function hasMigrateStep(text: string, from?: number): boolean {
  return findHoles(text, from).header !== undefined;
}

/** Whether the file still declares `agent Name`, lexically. It is the second half of
 *  the "no longer declared" rule: a parse error on a file that declares the class. */
export function declaresAgent(text: string, name: string): boolean {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[\\s;}])agent\\s+${esc}(?![A-Za-z0-9_])`, "m").test(blankNonCode(text));
}

/** Where `agent Name` is declared (the name's offsets), lexically, or `undefined`. It
 *  is the cursor's place for the code-action request, found without the server's
 *  help because while a step has holes the file does not parse (4.3). */
export function findAgentName(text: string, name: string): { start: number; end: number } | undefined {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = new RegExp(`(?:^|[\\s;}])agent\\s+${esc}(?![A-Za-z0-9_])`, "m").exec(blankNonCode(text));
  if (!m) return undefined;
  const end = m.index + m[0].length;
  return { start: end - name.length, end };
}

// --- Messages (4.2, 4.6) ------------------------------------------------------

/** The wait before a code-action request that failed, or came back with nothing at
 *  all, is made once more. The first request after the server starts can fail; a user
 *  who clicks the row early would otherwise be told it "did not answer". */
export const CODE_ACTION_RETRY_MS = 500;

/** The version at which the server learned to write the step (bynk-lang/bynk#3794). */
export const STEP_ACTION_MIN_VERSION = "0.872.0";

/** Whether the server is known to be older than the action. An unreadable version is
 *  not "old": the request is made and its answer decides. */
export function serverLacksStepAction(serverVersion: string | undefined): boolean {
  const v = parseServerVersion(serverVersion);
  const m = parseServerVersion(STEP_ACTION_MIN_VERSION)!;
  if (!v) return false;
  for (let i = 0; i < 3; i++) if (v[i] !== m[i]) return v[i] < m[i];
  return false;
}

export type NoStepReason =
  | { why: "old-server" }
  | { why: "parse-errors" }
  | { why: "unrecorded"; cls: string }
  | { why: "step-exists"; from: number; errors: string[] }
  | { why: "request-failed" }
  | { why: "file-changed" }
  | { why: "unknown" };

export interface NoStepInput {
  serverVersion?: string;
  parseError: boolean;
  /** Whether the lock records the class (`undefined`: the lock could not be read). */
  lockRecords?: boolean;
  cls: string;
  stepFrom?: number;
  stepErrors: string[];
  requestFailed: boolean;
}

/** Why the server offered no step, in the order of 4.2: the server's age, parse
 *  errors in the agent's file, whether the lock records the class, whether a step
 *  already exists, and last the request failing. When none can be told, `unknown`. */
export function explainNoStep(i: NoStepInput): NoStepReason {
  if (serverLacksStepAction(i.serverVersion)) return { why: "old-server" };
  if (i.parseError) return { why: "parse-errors" };
  if (i.lockRecords === false) return { why: "unrecorded", cls: i.cls };
  if (i.stepFrom !== undefined) return { why: "step-exists", from: i.stepFrom, errors: i.stepErrors };
  if (i.requestFailed) return { why: "request-failed" };
  return { why: "unknown" };
}

/** The sentence for a reason the command wrote nothing. */
export function noStepMessage(r: NoStepReason): string {
  switch (r.why) {
    case "old-server":
      return `This language server cannot write the step (needs bynk v${STEP_ACTION_MIN_VERSION} or later).`;
    case "parse-errors":
      return "The file has syntax errors, so the server cannot plan the step. Fix them first.";
    case "unrecorded":
      return `bynk.schema.lock records no class ${r.cls}, so there is no stored shape to migrate from.`;
    case "step-exists":
      return `The class already has a migrate from ${r.from} step.${r.errors.length > 0 ? ` Finish it: ${r.errors.join("; ")}.` : " Finish it."}`;
    case "request-failed":
      return "The language server did not answer, so nothing was written.";
    case "file-changed":
      return "The file changed; nothing was applied.";
    case "unknown":
      return "The server offered no migration step for this class.";
  }
}

/** The sentence for a server answer the picker refused: the step is the server's, so
 *  an answer that is not one plain edit to the agent's file is not applied. */
export function pickRefusalMessage(reason: Exclude<PickReason, "no-action">): string {
  switch (reason) {
    case "command-only":
      return "The server's answer was not a plain edit, so nothing was written.";
    case "multi-document":
      return "The server's step would change more than one file, so nothing was written.";
    case "other-document":
      return "The server's step would change a file other than the agent's, so nothing was written.";
    case "names-lock":
      return "The server's step names a lock file, which this command never edits, so nothing was written.";
    case "ambiguous":
      return "The server offered more than one migration step, so nothing was written.";
    case "wrong-version":
      return "The server's step is from a different version than the lock records, so nothing was written.";
  }
}

/** What the command says once the step is written: the file does not parse, on
 *  purpose, and how many holes there are (4.2, 4.7). */
export function writtenMessage(holes: number): string {
  const n = holes === 1 ? "1 hole" : `${holes} holes`;
  return `Step written. Fill the \`_\` holes (${n}); the file will not parse until then.`;
}

// --- The locked shape (4.8) ---------------------------------------------------

export interface LockedField {
  name: string;
  kind?: string;
  type?: string;
  refinement?: string;
  renamedFrom: string[];
}

export type LockedShape =
  | { state: "absent" | "unreadable" }
  /** The lock is readable and does not record the class. */
  | { state: "unrecorded" }
  | { state: "ok"; version: number; fields: LockedField[] };

interface ShapeRead {
  version?: number;
  fields: LockedField[];
}

function unquote(raw: string): string | undefined {
  const m = /^"((?:[^"\\]|\\.)*)"$/.exec(raw);
  return m ? m[1].replace(/\\(["\\])/g, "$1") : undefined;
}

function strings(raw: string): string[] | undefined {
  const m = /^\[(.*)\]$/.exec(raw);
  if (!m) return undefined;
  const out: string[] = [];
  for (const part of m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)) out.push(part[1].replace(/\\(["\\])/g, "$1"));
  return out;
}

/** The shape the lock records for `unit.Class` at the class's current version, read
 *  read-only: the fields' `name`, `kind`, `type`, `refinement` and `renamed_from`.
 *  The same TOML subset as `readRenameLock` (the compiler's own serialiser at
 *  v0.884.8); text with no top-level integer `version` or an unclosed header is
 *  `unreadable`. A class the lock does not name, or whose current-version shape is
 *  missing, is `unrecorded`: nothing is stored to migrate from. */
export function readLockedShape(text: string | undefined, key: string): LockedShape {
  if (text === undefined) return { state: "absent" };
  let entryVersion: number | undefined;
  let named = false;
  const shapes: ShapeRead[] = [];
  let mode: "top" | "none" | "agent" | "shape" | "field" = "top";
  let sawVersion = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("[")) {
      const array = line.startsWith("[[");
      const close = array ? "]]" : "]";
      const open = array ? 2 : 1;
      const closeAt = line.lastIndexOf(close);
      if (closeAt < open) return { state: "unreadable" };
      const segs = splitHeader(line.slice(open, closeAt));
      if (!segs) return { state: "unreadable" };
      mode = "none";
      if (segs[0] === "agents" && segs[1] === key) {
        if (segs.length === 2 && !array) {
          named = true;
          mode = "agent";
        } else if (named && array && segs.length === 3 && segs[2] === "shapes") {
          shapes.push({ fields: [] });
          mode = "shape";
        } else if (named && array && segs.length === 4 && segs[2] === "shapes" && segs[3] === "fields" && shapes.length > 0) {
          shapes[shapes.length - 1].fields.push({ name: "", renamedFrom: [] });
          mode = "field";
        }
      }
      continue;
    }
    if (mode === "top") {
      if (/^version\s*=\s*\d+\s*(?:#.*)?$/.test(line)) sawVersion = true;
      continue;
    }
    if (mode === "none") continue;
    const kv = /^([A-Za-z_][A-Za-z0-9_-]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!kv) continue;
    const value = kv[2].replace(/\s+#.*$/, "");
    if (kv[1] === "version") {
      const n = /^\d+$/.test(value) ? Number(value) : undefined;
      if (n === undefined) continue;
      if (mode === "agent") entryVersion = n;
      else if (mode === "shape") shapes[shapes.length - 1].version = n;
    } else if (mode === "field") {
      const f = shapes[shapes.length - 1].fields.slice(-1)[0];
      if (kv[1] === "renamed_from") f.renamedFrom = strings(value) ?? [];
      else if (kv[1] === "name" || kv[1] === "kind" || kv[1] === "type" || kv[1] === "refinement") {
        const s = unquote(value);
        if (s !== undefined) (f as unknown as Record<string, string>)[kv[1]] = s;
      }
    }
  }
  if (!sawVersion) return { state: "unreadable" };
  if (!named || entryVersion === undefined) return { state: "unrecorded" };
  const current = shapes.find((s) => s.version === entryVersion);
  if (!current) return { state: "unrecorded" };
  return { state: "ok", version: entryVersion, fields: current.fields.filter((f) => f.name !== "") };
}

/** One field as the document lists it: `name: Kind[Type]`, with ` (was a, b)` where
 *  the lock records a `renamed_from`. */
export function lockedFieldLine(f: LockedField): string {
  const shape = f.kind && f.type ? `${f.kind}[${f.type}]` : (f.type ?? f.kind ?? "?");
  return `${f.name}: ${shape}${f.renamedFrom.length > 0 ? ` (was ${f.renamedFrom.join(", ")})` : ""}`;
}

/** The read-only document for a server without the action: the diagnostic's own list
 *  of what changed, then the locked shape. It does not claim to diff against the
 *  source (a record or sum is recorded with its names erased). */
export function lockedShapeDocument(cls: string, shape: Extract<LockedShape, { state: "ok" }>, changed: string): string {
  const head = [`${cls} as version ${shape.version} stored it`, ""];
  if (changed.trim() !== "") head.push("What the compiler says changed:", `  ${changed.trim()}`, "");
  head.push("Locked shape (bynk.schema.lock):", ...shape.fields.map((f) => `  ${lockedFieldLine(f)}`), "");
  head.push("The lock records a record or sum type structurally, with its names erased, so this is not diffed against your source.");
  return head.join("\n") + "\n";
}

/** The message to show for `cls`, unless the command reporting on `quietFor` is about
 *  to say it itself. Only that class is muted: another class's announcement still fires. */
export function announcementFor(message: string | undefined, cls: string, quietFor: string | undefined): string | undefined {
  return cls === quietFor ? undefined : message;
}
