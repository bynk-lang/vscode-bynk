// Contract-aware rename, slice 3 (#227): "Delete the settled `replaces` clause", a
// quick fix on the compiler's `bynk.field.replaces_settled` warning. The server
// offers no action for it (bynk-lsp's code actions are suggestion-based and that
// diagnostic carries none). The logic is `replacesSettledCore.ts`; this is the
// VS Code wiring. It edits the one document the diagnostic names, never a lock.

import * as vscode from "vscode";

import { isSettledDiagnostic, settledClauseDeletion } from "./replacesSettledCore";

class ReplacesSettledFix implements vscode.CodeActionProvider {
  provideCodeActions(document: vscode.TextDocument, _range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const d of context.diagnostics) {
      if (!isSettledDiagnostic(d.code, d.source)) continue;
      const del = settledClauseDeletion(document.getText(), document.offsetAt(d.range.start), document.offsetAt(d.range.end));
      if (!del.ok) continue;
      const old = document.getText(d.range);
      const action = new vscode.CodeAction(`Delete the settled \`replaces ${old}\` clause`, vscode.CodeActionKind.QuickFix);
      action.diagnostics = [d];
      action.edit = new vscode.WorkspaceEdit();
      action.edit.delete(document.uri, new vscode.Range(document.positionAt(del.start), document.positionAt(del.end)));
      actions.push(action);
    }
    return actions;
  }
}

export function registerReplacesSettled(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider({ scheme: "file", language: "bynk" }, new ReplacesSettledFix(), {
      providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
    }),
  );
}
