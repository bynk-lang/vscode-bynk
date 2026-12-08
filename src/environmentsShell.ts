// #333 slice 3: the Environments view's shell. What VS Code asks for at activation, and nothing that reads
// the lock, the drift or the migrations: the `bynk.environments` view (restored visible or hidden) and a
// provider that loads the deploy body (`deployBody.ts`, `out/features/deploy.js`) on its first `getChildren`.
// A view in a closed container never asks; one restored visible loads the body at start-up, as before.
//
// The body's registration (`registerEnvironments`) hands its provider to `bind`, and its commands are
// proxies from `lazyFeatures.ts` (`lazyDeploy`). This module imports the body for its types only.

import * as vscode from "vscode";

import { DeferredTreeProvider } from "./deferredTreeProvider";
import type { EnvTreeNode } from "./environmentsCore";

export class EnvironmentsShell extends DeferredTreeProvider<EnvTreeNode> {
  /** Set once the view exists; the body's `attach` follows its visibility. */
  view!: vscode.TreeView<EnvTreeNode>;
}

/** Register the view. `ensure` loads the body (`lazyDeploy`). */
export function registerEnvironmentsShell(context: vscode.ExtensionContext, ensure: () => Promise<boolean>): EnvironmentsShell {
  const shell = new EnvironmentsShell(ensure);
  const view = vscode.window.createTreeView<EnvTreeNode>("bynk.environments", { treeDataProvider: shell });
  shell.view = view;
  context.subscriptions.push(shell, view);
  return shell;
}
