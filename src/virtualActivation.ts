// #270: the limited activation for a workspace whose folders are all virtual
// (GitHub Repositories, ...), kept apart from `activate` so that nothing in it
// can start a process.

import * as vscode from "vscode";

import { registerInlineDocRendering } from "./inlineDocRendering";
import { registerNotebookSerializer } from "./notebookSerializer";
import { registerCoreLmTools } from "./lmToolsCore";
import { registerPlaygroundCommands } from "./playgroundCommands";
import { isAllVirtual, registerUnavailableCommands } from "./virtualWorkspace";

/** The limited activation for a workspace whose folders are all virtual (#270): the
 *  declarative features (grammar, snippets) and the client-only ones the web build
 *  also has (playground links, notebook files, inline docs). No server, no process,
 *  no file-system watcher; every other `bynk.*` command says why it is unavailable. */
export function activateVirtual(context: vscode.ExtensionContext, output: vscode.LogOutputChannel): void {
  void vscode.commands.executeCommand("setContext", "bynk.hasProject", false);
  const kept = new Set(["bynk.copyPlaygroundLink", "bynk.openInPlayground"]);
  const contributed = (context.extension.packageJSON?.contributes?.commands ?? []) as { command: string }[];
  registerInlineDocRendering(context);
  registerPlaygroundCommands(context);
  // Client-only (the web build registers them too); the manifest contributes them everywhere.
  registerCoreLmTools(context);
  context.subscriptions.push(
    registerNotebookSerializer(),
    ...registerUnavailableCommands(contributed.map((c) => c.command).filter((c) => !kept.has(c))),
    // Adding a local folder does not re-activate the extension: say so.
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (isAllVirtual()) return;
      void vscode.window
        .showInformationMessage("Reload the window to enable Bynk's local features for the folder you added.", "Reload Window")
        .then((choice) => choice && vscode.commands.executeCommand("workbench.action.reloadWindow"));
    }),
  );
  output.appendLine("[virtual] all workspace folders are virtual; the language server and `bynk` commands are not started");
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  item.text = "$(info) Bynk: limited";
  item.name = "Bynk (limited)";
  item.tooltip = "Virtual workspace: highlighting, snippets, notebook files and the playground only. Open a local folder for diagnostics, tests and the other Bynk features.";
  item.show();
  context.subscriptions.push(item);
}
