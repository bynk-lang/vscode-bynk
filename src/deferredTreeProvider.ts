// #333 slices 2 and 3: the provider VS Code calls for a contributed view whose body is a lazy feature.
// It answers from the body once that has loaded, and its first `getChildren` is what loads it
// (`DeferredTree`, the `vscode`-free half). The Project view and the Environments view both use it.

import * as vscode from "vscode";

import { type DeferredBody, DeferredTree } from "./projectTreeShellCore";

export class DeferredTreeProvider<N> implements vscode.TreeDataProvider<N>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<N | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly tree: DeferredTree<N, vscode.TreeItem>;
  private sub: vscode.Disposable | undefined;

  /** `ensure` loads the body and resolves to whether it is loaded now. */
  constructor(ensure: () => Promise<boolean>) {
    this.tree = new DeferredTree(ensure, () => new vscode.TreeItem(""));
  }

  /** The body's registration hands its provider over: its repaints are the view's. */
  bind(body: DeferredBody<N, vscode.TreeItem> & { onDidChangeTreeData: vscode.Event<N | undefined | void> }): void {
    this.tree.bind(body);
    this.sub = body.onDidChangeTreeData((e) => this.emitter.fire(e ?? undefined));
  }

  get isBound(): boolean {
    return this.tree.isBound;
  }

  getChildren(node?: N): Promise<N[]> {
    return this.tree.children(node);
  }

  getTreeItem(node: N): vscode.TreeItem {
    return this.tree.item(node);
  }

  dispose(): void {
    this.sub?.dispose();
    this.emitter.dispose();
  }
}
