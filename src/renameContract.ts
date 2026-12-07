// Contract-aware rename, slice 1 (#227; docs/design/contract-aware-rename.md,
// 4.1 and 4.4): the middleware that wraps the language server's rename. The
// server's edit is always the base, so its refusals (collision, capture) still
// win; the extension only ever *adds* one insertion (`replaces` on an agent
// class), and only after the user chose it.
//
// An unknown answer (a missing flag, a failed or slow request, an answer it
// cannot read) is the server's rename, unchanged, with no modal. The logic that
// can be tested without VS Code is in `renameContractCore.ts` and
// `renameContractPromptCore.ts`; this module reads documents, asks the server
// what the lock records (`bynk/lockedSymbol`; it does not read the lock itself),
// and edits.

import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

import { hasTypeModelCapability } from "./domainModelCore";
import { fieldReplacesInsertion, type FieldInsertion } from "./fieldReplacesInsertCore";
import { projectRootFor } from "./projectRoots";
import {
  classifyRename,
  editSetAvoidsLocks,
  fieldOffer,
  isCandidate,
  readLockedSymbol,
  needsTypeModel,
  raisesModal,
  scanDeclaration,
  type DeclSyntax,
  type LockedSymbolResult,
  type RenameContext,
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

async function requestTypeModel(deps: RenameDeps, uri: vscode.Uri, found: Found): Promise<TypeModelAnswer> {
  const client = deps.client();
  const experimental = client?.initializeResult?.capabilities.experimental as Record<string, unknown> | undefined;
  if (!client || !hasTypeModelCapability(experimental)) return { status: "missing" };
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
  // `bynk/lockedSymbol` is the authority on what the lock records, for a class
  // too. A server that does not advertise it cannot say, so the rename is the
  // server's own (it fails closed); the extension does not read the lock itself.
  const flags = advertised(deps);
  if (!flags.lockedSymbol) deps.log("[rename] this server does not advertise bynk/lockedSymbol (needs a newer bynk); it cannot say what the lock records, so no lock-based check is made.");
  const [lockedSymbol, typeModel] = await Promise.all([
    flags.lockedSymbol ? requestLockedSymbol(deps, found) : Promise.resolve<LockedSymbolResult>({ status: "missing" }),
    needsTypeModel(found.syntax) ? requestTypeModel(deps, found.uri, found) : Promise.resolve<TypeModelAnswer>({ status: "missing" }),
  ]);
  // `wireContract` is not consulted: with `typeModel` missing a record field is
  // `unknown`, the server's rename.
  const ctx = classifyRename({ syntax: found.syntax, typeModel, wire: { status: "missing" }, lockedSymbol });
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

/** Whether every entry of the edit is a plain text edit (the extension host's internal entry
 *  type 2). Anything else, or an edit whose entries cannot be read, is not. */
export function holdsOnlyTextEdits(edit: vscode.WorkspaceEdit): boolean {
  const all = (edit as unknown as { _allEntries?: () => { _type?: number }[] })._allEntries;
  if (typeof all !== "function") return false;
  const entries = all.call(edit);
  return Array.isArray(entries) && entries.every((e) => e._type === 2);
}

/** The same text edits with no change annotation: the server's `needsConfirmation` label would
 *  hold the apply for a Refactor Preview after the user has already answered the modal. */
export function withoutServerAnnotations(edit: vscode.WorkspaceEdit): vscode.WorkspaceEdit {
  // Rebuilding keeps text edits only. `bynk-lsp`'s rename sends `documentChanges` of text edits
  // alone (`DocumentChanges::Edits`), but if a file operation or any other kind of entry ever
  // arrives, the server's edit goes on untouched, annotation and all: nothing is dropped
  // silently, and the worst case is a second question.
  if (!holdsOnlyTextEdits(edit)) return edit;
  const clean = new vscode.WorkspaceEdit();
  for (const [uri, edits] of edit.entries()) {
    for (const e of edits) clean.replace(uri, e.range, e.newText);
  }
  return clean;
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
  const serverEdit = await next();
  // A refused or empty edit goes back as it is, with no modal.
  if (!serverEdit || serverEdit.size === 0) return serverEdit;

  const classified = await withBudget(classify(deps, serverEdit, document.uri), CLASSIFY_BUDGET_MS);
  if (!classified.ok) {
    deps.log(`[rename] contract check ${classified.reason}; renaming without it.`);
    return serverEdit;
  }
  const { ctx, found } = classified.value;
  if (!found || !raisesModal(ctx)) return serverEdit;
  // The user may have cancelled the rename (Esc, or another rename started)
  // while the lock was being read or `typeModel` answered: no modal, no edit.
  if (token.isCancellationRequested) return cancelled();

  // The edit set must never name a contract lock (design 4.5): a rename edits
  // source only. The server does not; this is the guard, and it fails closed.
  const uris = [...serverEdit.entries()].map(([u]) => u.toString());
  if (!editSetAvoidsLocks(uris)) {
    deps.log("[rename] the rename's edit set names a contract lock; cancelled.");
    void vscode.window.showErrorMessage("Bynk: the rename would edit a lock file, so it was cancelled.");
    return cancelled();
  }

  // A field's `replaces` clause is slice 2; a class's is offered when the lock
  // records the old name and the server's edit for its name is in hand.
  const oldName0 = found.syntax.name;
  const fieldInsertion =
    ctx.kind === "field" ? fieldReplacesInsertion(found.doc.getText(), found.doc.offsetAt(found.edit.range.start), oldName0, { store: ctx.storeDecl === true })
      : undefined;
  const offer: ReplacesOffer = fieldOffer(ctx, advertised(deps).fieldReplaces, fieldInsertion);
  const spec = modalSpec(ctx, offer, newName);
  if (!spec) return serverEdit;
  const oldName = found.syntax.name;

  const choice = await ask(spec);
  if (choice === "cancel") return cancelled();
  // The user has been asked, here: the server's own lost-value warning (its
  // `needsConfirmation` annotation, bynk-lang/bynk#5003) would ask a second time, so the
  // edit goes on without it. Every path above that returned the server's edit as it was
  // leaves that warning in place, so a rename that is not put to the user here still is
  // warned about by a newer server (#298).
  const edit = withoutServerAnnotations(serverEdit);
  if (choice === "replaces" && ctx.kind === "field" && offer.ok && fieldInsertion?.ok) {
    // ` replaces old` at the end of the field's type (and refinement), before a
    // comma or an initialiser, wherever the declaration ends (it may span lines).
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
