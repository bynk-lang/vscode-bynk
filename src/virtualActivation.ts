// #270: the limited activation for a workspace whose folders are all virtual
// (GitHub Repositories, ...), kept apart from `activate` so that nothing in it
// can start a process.

import * as vscode from "vscode";

import { registerInlineDocRendering } from "./inlineDocRendering";
import { registerNotebookSerializer } from "./notebookSerializer";
import { registerCoreLmTools } from "./lmToolsCore";
import { registerPlaygroundCommands } from "./playgroundCommands";
import { startVirtualServer } from "./virtualServer";
import { registerUnavailableCommands } from "./virtualWorkspace";

/** The limited activation for a workspace whose folders are all virtual (#270): the
 *  declarative features (grammar, snippets) and the client-only ones the web build
 *  also has (playground links, notebook files, inline docs). No `bynk` process; every
 *  other `bynk.*` command says why it is unavailable. The language features (diagnostics,
 *  hover, completion) come from the web build's wasm worker server, started in-process
 *  (#272); if it cannot start, the status bar says the workspace is limited. */
export function activateVirtual(context: vscode.ExtensionContext, output: vscode.LogOutputChannel): void {
  void vscode.commands.executeCommand("setContext", "bynk.hasProject", false);
  const kept = new Set(["bynk.copyPlaygroundLink", "bynk.openInPlayground", "bynk.showServerOutput"]);
  const contributed = (context.extension.packageJSON?.contributes?.commands ?? []) as { command: string }[];
  registerInlineDocRendering(context);
  registerPlaygroundCommands(context);
  // Client-only (the web build registers them too); the manifest contributes them everywhere.
  registerCoreLmTools(context);
  context.subscriptions.push(
    registerNotebookSerializer(),
    ...registerUnavailableCommands(contributed.map((c) => c.command).filter((c) => !kept.has(c))),
    vscode.commands.registerCommand("bynk.showServerOutput", () => output.show()),
  );
  // Adding or removing a folder that changes which server applies is offered as a reload by
  // `watchServerPlan` (src/virtualServer.ts).
  void startVirtualServer(context, output).then((running) => {
    if (running) return;
    output.appendLine("[virtual] all workspace folders are virtual; no language server is running");
    const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
    item.text = "$(info) Bynk: limited";
    item.name = "Bynk (limited)";
    item.tooltip = "Virtual workspace: highlighting, snippets, notebook files and the playground only. Open a local folder for diagnostics, tests and the other Bynk features.";
    item.command = "bynk.showServerOutput";
    item.show();
    context.subscriptions.push(item);
  });
}
