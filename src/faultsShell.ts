// The Faults view's shell (bynk-lang/bynk#5771): what VS Code asks for at activation, and nothing that reads
// a fault. The `bynk.faults` view is shown only in a workspace whose `bynk.toml` has a `[faults] url`, which
// the `bynk.faults.configured` context key says. Its provider loads the body (`faults.ts`) on the first
// `getChildren`, so nothing asks the project's copy of Bynk Faults until the view is open.

import * as vscode from "vscode";

import { DeferredTreeProvider } from "./deferredTreeProvider";
import type { FaultNode } from "./faultsCore";

export class FaultsShell extends DeferredTreeProvider<FaultNode> {
  /** Set once the view exists; the body names the site on it and follows its visibility. */
  view!: vscode.TreeView<FaultNode>;
}

const HAS_FAULTS = /^\s*\[\s*faults\s*\]/m;

async function updateContext(): Promise<void> {
  const decoder = new TextDecoder();
  let configured = false;
  for (const uri of await vscode.workspace.findFiles("**/bynk.toml", "**/{node_modules,.bynk}/**")) {
    try {
      configured ||= HAS_FAULTS.test(decoder.decode(await vscode.workspace.fs.readFile(uri)));
    } catch {
      /* deleted since: not configured there */
    }
  }
  await vscode.commands.executeCommand("setContext", "bynk.faults.configured", configured);
}

/** Register the view. `ensure` loads the body (`lazyFaults`). */
export function registerFaultsShell(context: vscode.ExtensionContext, ensure: () => Promise<boolean>): FaultsShell {
  const shell = new FaultsShell(ensure);
  shell.view = vscode.window.createTreeView<FaultNode>("bynk.faults", { treeDataProvider: shell });
  const manifests = vscode.workspace.createFileSystemWatcher("**/bynk.toml");
  const update = (): void => void updateContext();
  context.subscriptions.push(shell, shell.view, manifests, manifests.onDidCreate(update), manifests.onDidChange(update), manifests.onDidDelete(update));
  update();
  return shell;
}
