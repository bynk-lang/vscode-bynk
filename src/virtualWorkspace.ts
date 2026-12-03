// #270: the runtime guard for virtual workspaces. A command, task, debug
// configuration or language-model tool that would run `bynk` checks the target's
// URI scheme first and refuses with `UNAVAILABLE_MESSAGE` when it is not a local
// path. The manifest hides these in the all-virtual case (`!virtualWorkspace`);
// this catches a mixed workspace (a virtual folder next to a local one) and a
// palette, keybinding or URI invocation. The decisions are in virtualWorkspaceCore.ts.

import * as vscode from "vscode";

import { allFoldersVirtual, checkTarget, targetSchemeOf, UNAVAILABLE_MESSAGE } from "./virtualWorkspaceCore";

const folderSchemes = (): string[] => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.scheme);

/** Whether every workspace folder is virtual. */
export function isAllVirtual(): boolean {
  return allFoldersVirtual(folderSchemes());
}

/** The scheme of the Bynk file in the active editor, as the implicit target of a
 *  command invoked with no argument. */
function activeTargetScheme(): string | undefined {
  const doc = vscode.window.activeTextEditor?.document;
  return doc && (doc.languageId === "bynk" || doc.languageId === "bynk-http") ? doc.uri.scheme : undefined;
}

/** `true` when work on `target` (else the active file, else the workspace) may
 *  run; otherwise `false` after telling the user why (unless `quiet`). */
export function allowLocalWork(target?: vscode.Uri, quiet = false): boolean {
  const result = checkTarget(target?.scheme ?? activeTargetScheme(), folderSchemes());
  if (!result.ok && !quiet) void vscode.window.showInformationMessage(result.message);
  return result.ok;
}

/** The refusal as an error, for a caller that reports failures by throwing (a
 *  language-model tool). */
export function assertLocalWork(target?: vscode.Uri): void {
  const result = checkTarget(target?.scheme ?? activeTargetScheme(), folderSchemes());
  if (!result.ok) throw new Error(result.message);
}

/** `assertLocalWork` for a tool input naming a resource (a `Uri` or a URI string), checked
 *  before the tool tries to resolve it, so a virtual one is refused with the reason. */
export function assertLocalArg(arg: unknown): void {
  const result = checkTarget(targetSchemeOf([arg]), folderSchemes());
  if (!result.ok) throw new Error(result.message);
}

/** `vscode.commands.registerCommand` for a command that needs a local folder: the
 *  handler runs only when its target (the first argument's URI, else the active
 *  Bynk file, else the workspace) is local. */
export function registerLocalCommand(command: string, handler: (...args: any[]) => unknown): vscode.Disposable {
  return vscode.commands.registerCommand(command, (...args: unknown[]) => {
    const result = checkTarget(targetSchemeOf(args) ?? activeTargetScheme(), folderSchemes());
    if (!result.ok) {
      void vscode.window.showInformationMessage(result.message);
      return undefined;
    }
    return handler(...args);
  });
}

/** Register a refusing stand-in for each of `commands`, so one invoked from the
 *  palette, a keybinding or a URI says why instead of "command not found". */
export function registerUnavailableCommands(commands: readonly string[]): vscode.Disposable[] {
  return commands.map((c) => vscode.commands.registerCommand(c, () => void vscode.window.showInformationMessage(UNAVAILABLE_MESSAGE)));
}
