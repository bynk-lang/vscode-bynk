// #227, #333 slice 7: the contract-aware rename on the language client's request path. The middleware is
// installed with the client (`extension.ts`), so every rename in a Bynk file goes through it. This shell
// forwards an ordinary rename straight to `next` and loads nothing; the body (`renameContract.ts`) loads
// only when the server's edit touches a line that could hold an agent class, a `store` field or a
// `name:` field, which is all a contract-aware rename can be (`renameContractShellCore.ts`).
//
// So a rename of a fn, a type, a parameter or a local, which is nearly every rename, never loads it. A
// field or agent rename does, once per session; the body then answers as it always did, from the edit the
// shell already has (it is not asked for twice). If the body cannot load the server's edit stands, with
// no modal: the fail-closed answer for every case the body could not classify either.

import * as vscode from "vscode";

import type * as RenameContract from "./renameContract";
import { isCandidateLine } from "./renameContractShellCore";

export type RenameBody = Pick<typeof RenameContract, "provideContractAwareRename">;

/** The middleware's shape once the body's loader is bound. */
export type ProvideRename = (
  deps: Parameters<RenameBody["provideContractAwareRename"]>[0],
  document: vscode.TextDocument,
  position: vscode.Position,
  newName: string,
  token: vscode.CancellationToken,
  next: () => vscode.ProviderResult<vscode.WorkspaceEdit>,
) => Promise<vscode.WorkspaceEdit | null | undefined>;

/** The text of `uri`: the open document, else the file read through VS Code. */
export async function textOf(uri: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (open) return open;
  try {
    return await vscode.workspace.openTextDocument(uri);
  } catch {
    return undefined;
  }
}

/** How long the shell spends reading documents for the check. The body's own classification has the same bound
 *  (`CLASSIFY_BUDGET_MS` in `renameContractPromptCore.ts`, which the core does not import); a rename that spans many
 *  files that are not open must not hold the rename up. */
export const CANDIDATE_BUDGET_MS = 1500;

/** Whether any text edit of `edit` lands on a line that could hold a contract-aware declaration, current document
 *  first (the common case, already open). Reads documents only; no request. `stop` ends the scan between documents. */
export async function touchesCandidateLine(edit: vscode.WorkspaceEdit, current: vscode.Uri, stop: { stopped: boolean } = { stopped: false }): Promise<boolean> {
  const here = current.toString();
  const entries = [...edit.entries()].sort(([a], [b]) => Number(b.toString() === here) - Number(a.toString() === here));
  for (const [uri, edits] of entries) {
    if (stop.stopped) return false;
    if (edits.length === 0) continue;
    const doc = await textOf(uri);
    if (!doc) continue;
    for (const te of edits) {
      if (te.range.isEmpty || te.range.start.line !== te.range.end.line) continue;
      if (isCandidateLine(doc.lineAt(te.range.start.line).text)) return true;
    }
  }
  return false;
}

/** `middleware.provideRenameEdits`. `deps` is what the body takes; `body` loads it, or says it cannot. */
export async function provideRename(
  body: () => Promise<RenameBody | undefined>,
  deps: Parameters<RenameBody["provideContractAwareRename"]>[0],
  document: vscode.TextDocument,
  position: vscode.Position,
  newName: string,
  token: vscode.CancellationToken,
  next: () => vscode.ProviderResult<vscode.WorkspaceEdit>,
): Promise<vscode.WorkspaceEdit | null | undefined> {
  const serverEdit = await next();
  // A refused or empty edit goes back as it is, as the body does.
  if (!serverEdit || serverEdit.size === 0) return serverEdit;
  // Bounded like the body's classification: if the documents cannot be read in time, the server's edit stands, which is
  // what the body does when its own check runs out (fail closed).
  const stop = { stopped: false };
  let timer: NodeJS.Timeout | undefined;
  const budget = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), CANDIDATE_BUDGET_MS);
  });
  const verdict = await Promise.race([touchesCandidateLine(serverEdit, document.uri, stop).catch(() => false), budget]);
  clearTimeout(timer);
  if (verdict === "timeout") {
    stop.stopped = true;
    deps.log(`[rename] reading the edited documents took over ${CANDIDATE_BUDGET_MS} ms; renaming without the contract check.`);
    return serverEdit;
  }
  if (!verdict) return serverEdit;
  const loaded = await body();
  if (!loaded) return serverEdit;
  return loaded.provideContractAwareRename(deps, document, position, newName, token, () => serverEdit);
}
