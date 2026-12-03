// Contract-aware rename, slice 1 (#227; docs/design/contract-aware-rename.md,
// 4.1 and 4.4): the middleware that wraps the language server's rename. The
// server's edit is always the base, so its refusals (collision, capture) still
// win; the extension only ever *adds* one insertion (`replaces` on an agent
// class), and only after the user chose it.
//
// An unknown answer (a missing flag, a failed or slow request, an unreadable
// lock, an old server) is the server's rename, unchanged, with no modal. The
// logic that can be tested without VS Code is in `renameContractCore.ts` and
// `renameContractPromptCore.ts`; this module reads documents and the lock, asks,
// and edits.

import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

import { fieldReplacesInsertion, type FieldInsertion } from "./fieldReplacesInsertCore";
import { projectRootFor } from "./projectRoots";
import {
  classifyRename,
  editSetAvoidsLocks,
  emptyLock,
  isCandidate,
  keepsPlainRename,
  readLockedSymbol,
  needsTypeModel,
  raisesModal,
  readRenameLock,
  replacesOffer,
  scanDeclaration,
  type DeclSyntax,
  type LockedSymbolResult,
  type RenameContext,
  type RenameLock,
  type ReplacesOffer,
  type TypeModelAnswer,
} from "./renameContractCore";
import {
  CLASSIFY_BUDGET_MS,
  SHOW_CONTRACT_DIFF,
  afterMessage,
  boundaryOf,
  modalSpec,
  renameShowsApplied,
  replacesClause,
  withBudget,
  type ModalSpec,
  type RenameChoice,
} from "./renameContractPromptCore";
import type { ViewRefresh } from "./viewRefresh";

export interface RenameDeps {
  client: () => LanguageClient | undefined;
  hub: () => ViewRefresh | undefined;
  /** One line to the extension's output channel. */
  log: (line: string) => void;
}

const SCHEMA_LOCK = "bynk.schema.lock";

/** The declaration the server's edit set contains, with the edit that renames it. */
interface Found {
  uri: vscode.Uri;
  doc: vscode.TextDocument;
  edit: vscode.TextEdit;
  syntax: Exclude<DeclSyntax, { kind: "other" }>;
}

async function textOf(uri: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (open) return open;
  try {
    return await vscode.workspace.openTextDocument(uri);
  } catch {
    return undefined;
  }
}

/** The line prefilter: only a line that could hold an agent class, a `store`
 *  field or a `name:` field is scanned, so a rename of a fn or a type does not
 *  scan every use site. */
const CANDIDATE_LINE = /\bagent\s+[A-Za-z_]|^\s*(?:store\s+)?[A-Za-z_][A-Za-z0-9_]*\s*:/;

/** The declaration among the server's edits (S: the one edit that lands in a
 *  declaration position; every use site shares it), current document first.
 *  Reads documents only; no request. */
async function findDeclaration(edit: vscode.WorkspaceEdit, current: vscode.Uri): Promise<Found | undefined> {
  const entries = [...edit.entries()].sort(([a], [b]) => Number(b.toString() === current.toString()) - Number(a.toString() === current.toString()));
  for (const [uri, edits] of entries) {
    if (edits.length === 0) continue;
    const doc = await textOf(uri);
    if (!doc) continue;
    for (const te of edits) {
      if (te.range.isEmpty || te.range.start.line !== te.range.end.line) continue;
      if (!CANDIDATE_LINE.test(doc.lineAt(te.range.start.line).text)) continue;
      const syntax = scanDeclaration(doc.getText(), doc.offsetAt(te.range.start));
      if (syntax.kind !== "other") return { uri, doc, edit: te, syntax };
    }
  }
  return undefined;
}

// Reading `bynk.schema.lock` here is a workaround for the server having no
// per-symbol "does the lock record this" request, which only a server newer than v0.884.8 answers (asked for in bynk-lang/bynk#4968, landed as bynk-lang/bynk#4977); the
// reader is read-only and fails to "not locked".
async function readLock(deps: RenameDeps, uri: vscode.Uri): Promise<RenameLock> {
  const root = await projectRootFor(uri);
  if (!root) return emptyLock("absent");
  const file = vscode.Uri.joinPath(root, SCHEMA_LOCK);
  let text: string;
  try {
    text = new TextDecoder().decode(await vscode.workspace.fs.readFile(file));
  } catch (e) {
    if (e instanceof vscode.FileSystemError && e.code === "FileNotFound") return emptyLock("absent");
    deps.log(`[rename] ${SCHEMA_LOCK} could not be read (${String(e)}); renaming without contract checks.`);
    return emptyLock("unreadable");
  }
  const lock = readRenameLock(text);
  if (lock.state === "unreadable") {
    deps.log(`[rename] ${SCHEMA_LOCK} does not parse; renaming without contract checks.`);
  }
  return lock;
}

async function requestTypeModel(deps: RenameDeps, uri: vscode.Uri, found: Found): Promise<TypeModelAnswer> {
  const client = deps.client();
  const experimental = client?.initializeResult?.capabilities.experimental as Record<string, unknown> | undefined;
  if (!client || experimental?.typeModel !== true) return { status: "missing" };
  try {
    const root = await projectRootFor(uri);
    const params = { textDocument: { uri: uri.toString() } };
    // Fresh, not the hub's cached model: the request is cheap and a type that
    // has just become (or stopped being) a request type must not be classified
    // from an old model; the caller's budget bounds it.
    const request = () => client.sendRequest<unknown>("bynk/typeModel", params);
    const hub = deps.hub();
    const model = hub ? await hub.cache.get(`bynk/typeModel:${root?.toString() ?? uri.toString()}`, request, { fresh: true }) : await request();
    const syntax = found.syntax;
    return syntax.kind === "recordField" ? boundaryOf(model, syntax.unit, syntax.type) : { status: "failed" };
  } catch (e) {
    deps.log(`[rename] bynk/typeModel failed (${String(e)}); renaming without the wire check.`);
    return { status: "failed" };
  }
}

/** `bynk/lockedSymbol` for the declaration's position (bynk-lang/bynk#4968): the
 *  server's own answer to "does the lock record this symbol", read on request. A
 *  failure is `failed` (unknown), logged once. */
async function requestLockedSymbol(deps: RenameDeps, found: Found): Promise<LockedSymbolResult> {
  const client = deps.client();
  if (!client) return { status: "failed" };
  try {
    const start = found.edit.range.start;
    const raw = await client.sendRequest<unknown>("bynk/lockedSymbol", {
      textDocument: { uri: found.uri.toString() },
      position: { line: start.line, character: start.character },
    });
    const result = readLockedSymbol(raw);
    if (result.status === "failed") deps.log("[rename] bynk/lockedSymbol answered a shape this version does not read; renaming without contract checks.");
    if (result.status === "answered" && result.answer?.lock === "unreadable") {
      deps.log(`[rename] ${SCHEMA_LOCK} does not parse; renaming without contract checks.`);
    }
    return result;
  } catch (e) {
    deps.log(`[rename] bynk/lockedSymbol failed (${String(e)}); renaming without contract checks.`);
    return { status: "failed" };
  }
}

/** The capability flags the server advertises under `experimental`. */
function advertised(deps: RenameDeps): { lockedSymbol: boolean; fieldReplaces: boolean } {
  const experimental = deps.client()?.initializeResult?.capabilities.experimental as Record<string, unknown> | undefined;
  return { lockedSymbol: experimental?.lockedSymbol === true, fieldReplaces: experimental?.fieldReplaces === true };
}

async function classify(
  deps: RenameDeps,
  edit: vscode.WorkspaceEdit,
  current: vscode.Uri,
): Promise<{ ctx: RenameContext; found?: Found }> {
  const found = await findDeclaration(edit, current);
  // Not a candidate: nothing is read and nothing is asked.
  if (!found || !isCandidate(found.syntax)) return { ctx: { kind: "plain" } };
  // With `bynk/lockedSymbol` the server is the authority on the lock, for a class
  // too; the lock is read here only when the server cannot say (design Q8).
  const flags = advertised(deps);
  const [lockedSymbol, lock, typeModel] = await Promise.all([
    flags.lockedSymbol ? requestLockedSymbol(deps, found) : Promise.resolve<LockedSymbolResult>({ status: "missing" }),
    flags.lockedSymbol ? Promise.resolve(emptyLock("absent")) : readLock(deps, found.uri),
    needsTypeModel(found.syntax) ? requestTypeModel(deps, found.uri, found) : Promise.resolve<TypeModelAnswer>({ status: "missing" }),
  ]);
  // `wireContract` is not consulted: with `typeModel` missing a record field is
  // `unknown`, the server's rename.
  const ctx = classifyRename({ syntax: found.syntax, lock, typeModel, wire: { status: "missing" }, lockedSymbol });
  return { ctx, found };
}

/** What a cancelled rename returns: an empty edit. VS Code applies nothing and
 *  shows nothing. Throwing (even `CancellationError`) reaches the user as an
 *  information message "Canceled", and returning `undefined` as "No result."
 *  (design Q13, read from the rename controller in VS Code 1.145 and observed in
 *  the test host). */
function cancelled(): vscode.WorkspaceEdit {
  return new vscode.WorkspaceEdit();
}

/** The modal. The seam for tests is `vscode.window.showWarningMessage`, read at
 *  call time. Dismissing it (Esc, the close button) is Cancel. */
async function ask(spec: ModalSpec): Promise<RenameChoice> {
  const picked = await vscode.window.showWarningMessage(
    spec.message,
    { modal: true, detail: spec.detail },
    ...spec.items.map((i) => ({ title: i.title, isCloseAffordance: i.isCloseAffordance })),
  );
  return spec.items.find((i) => i.title === picked?.title)?.choice ?? "cancel";
}

/** Once the rename's edit has been applied (not before, and not at all if the
 *  user discards it in the preview), offer **Show Contract Diff**. A change to a
 *  watched file counts only when the declaration there now reads the new name
 *  (`renameShowsApplied`), so typing in the file does not raise it. */
function announceWhenApplied(
  uris: vscode.Uri[],
  declUri: vscode.Uri,
  kind: "agent" | "field",
  choice: RenameChoice,
  oldName: string,
  newName: string,
): void {
  const message = afterMessage(choice, oldName, newName);
  if (!message) return;
  const watched = new Set(uris.map((u) => u.toString()));
  const sub = vscode.workspace.onDidChangeTextDocument((e) => {
    if (e.contentChanges.length === 0 || !watched.has(e.document.uri.toString())) return;
    const decl = vscode.workspace.textDocuments.find((d) => d.uri.toString() === declUri.toString());
    if (!decl || !renameShowsApplied(decl.getText(), kind, choice, oldName, newName)) return;
    sub.dispose();
    clearTimeout(timer);
    void vscode.window.showInformationMessage(message, SHOW_CONTRACT_DIFF).then((pick) => {
      if (pick === SHOW_CONTRACT_DIFF) void vscode.commands.executeCommand("bynk.showContractDiff", declUri.toString());
    });
  });
  const timer = setTimeout(() => sub.dispose(), 60_000);
}

/** Whether **Rename with replaces** can be offered. An agent class needs only the
 *  lock entry. A field needs a server that parses the clause (gated on its
 *  `experimental.fieldReplaces` flag, bynk-lang/bynk#4975, else its reported version), a lock that
 *  records the old name, and a declaration whose single-line shape is recognised.
 *  A `store` field is not offered: the server does not rename one at v0.884.8
 *  (bynk-lang/bynk#4980), so it is not reached here. */
function offerFor(
  ctx: RenameContext,
  serverVersion: string | undefined,
  fieldReplacesFlag: boolean,
  insertion: FieldInsertion | undefined,
): ReplacesOffer {
  if (ctx.kind === "agentClass") return replacesOffer(ctx, serverVersion);
  if (ctx.kind !== "field") return { ok: false, reason: "not a contract rename." };
  if (ctx.where.includes("store")) return { ok: false, reason: "a replaces clause on a stored field is not offered yet (bynk-lang/bynk#4980)." };
  const base = replacesOffer(ctx, serverVersion, fieldReplacesFlag);
  if (!base.ok) return base;
  if (!insertion || !insertion.ok) return { ok: false, reason: insertion ? insertion.reason : "the declaration was not read." };
  return { ok: true };
}

/** `middleware.provideRenameEdits`: the server's edit, classified, and where it
 *  is a contract rename, put to the user. */
export async function provideContractAwareRename(
  deps: RenameDeps,
  document: vscode.TextDocument,
  _position: vscode.Position,
  newName: string,
  token: vscode.CancellationToken,
  next: () => vscode.ProviderResult<vscode.WorkspaceEdit>,
): Promise<vscode.WorkspaceEdit | null | undefined> {
  const edit = await next();
  // A refused or empty edit goes back as it is, with no modal.
  if (!edit || edit.size === 0) return edit;
  const serverVersion = deps.client()?.initializeResult?.serverInfo?.version;
  if (keepsPlainRename(serverVersion)) return edit;

  const classified = await withBudget(classify(deps, edit, document.uri), CLASSIFY_BUDGET_MS);
  if (!classified.ok) {
    deps.log(`[rename] contract check ${classified.reason}; renaming without it.`);
    return edit;
  }
  const { ctx, found } = classified.value;
  if (!found || !raisesModal(ctx)) return edit;
  // The user may have cancelled the rename (Esc, or another rename started)
  // while the lock was being read or `typeModel` answered: no modal, no edit.
  if (token.isCancellationRequested) return cancelled();

  // The edit set must never name a contract lock (design 4.5): a rename edits
  // source only. The server does not; this is the guard, and it fails closed.
  const uris = [...edit.entries()].map(([u]) => u.toString());
  if (!editSetAvoidsLocks(uris)) {
    deps.log("[rename] the rename's edit set names a contract lock; cancelled.");
    void vscode.window.showErrorMessage("Bynk: the rename would edit a lock file, so it was cancelled.");
    return cancelled();
  }

  // A field's `replaces` clause is slice 2; a class's is offered when the lock
  // records the old name and the server's edit for its name is in hand.
  const oldName0 = found.syntax.name;
  const fieldInsertion =
    ctx.kind === "field" ? fieldReplacesInsertion(found.doc.getText(), found.doc.offsetAt(found.edit.range.start), oldName0) : undefined;
  const offer: ReplacesOffer = offerFor(ctx, serverVersion, advertised(deps).fieldReplaces, fieldInsertion);
  const spec = modalSpec(ctx, offer, newName);
  if (!spec) return edit;
  const oldName = found.syntax.name;

  const choice = await ask(spec);
  if (choice === "cancel") return cancelled();
  if (choice === "replaces" && ctx.kind === "field" && offer.ok && fieldInsertion?.ok) {
    // ` replaces old` at the end of the field's type (and refinement), before a
    // comma or an initialiser, on the line of the declaration.
    edit.insert(found.uri, found.doc.positionAt(fieldInsertion.offset), fieldInsertion.text, {
      label: `Keep stored data: replaces ${oldName}`,
      description: SCHEMA_LOCK,
      needsConfirmation: false,
    });
  }
  if (choice === "replaces" && ctx.kind === "agentClass" && offer.ok) {
    // A zero-width insert at the end of the server's edit for the class name:
    // `agent Basket replaces Cart`. The label and description name it in the
    // Refactor Preview when the user asks for one. Not `needsConfirmation`: that
    // forces the preview open whatever `editor.rename.enablePreview` says (the
    // slice 1 test-host check, design Q4), a second dialog after this one.
    edit.insert(found.uri, found.edit.range.end, replacesClause(oldName), {
      label: `Keep stored data: replaces ${oldName}`,
      description: SCHEMA_LOCK,
      needsConfirmation: false,
    });
  }
  announceWhenApplied(
    [...edit.entries()].map(([u]) => u),
    found.uri,
    found.syntax.kind === "agent" ? "agent" : "field",
    choice,
    oldName,
    newName,
  );
  return edit;
}
