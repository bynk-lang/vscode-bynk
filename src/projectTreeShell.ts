// #333 slice 2: the Project view's shell. Everything VS Code asks for at activation, and
// nothing that builds the tree: the `bynk.project` view (restored visible or hidden), its
// badge, the provider that loads the body (`projectTree.ts`, `out/features/projectTree.js`)
// on its first `getChildren`, the manifest watcher, the stored-shape document scheme and
// the State Migrations commands (`migrationsView.ts`, which slice 3 moves).
//
// The commands of the body are proxies from `lazyFeatures.ts` (`lazyProjectTree`); the body's
// registration hands its provider to `bind`. This module imports the body for its types only.

import * as vscode from "vscode";

import type { ApprovalState } from "./approveRequirements";
import { registerMigrations, sharedMigrationsStore } from "./migrationsView";
import type { ProjectNode, ProjectTreeProvider } from "./projectTree";
import { clearProjectRoots } from "./projectRoots";
import { DeferredTree, LOCKED_SHAPE_SCHEME, refreshNeedsBody } from "./projectTreeShellCore";
import type { ViewRefresh } from "./viewRefresh";

/** The provider VS Code calls; it answers from the body once that has loaded. */
export class ProjectTreeShell implements vscode.TreeDataProvider<ProjectNode>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<ProjectNode | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private readonly tree: DeferredTree<ProjectNode, vscode.TreeItem>;
  private sub: vscode.Disposable | undefined;
  private body: ProjectTreeProvider | undefined;
  /** Set once the view exists; the body's `attach` follows its visibility. */
  view!: vscode.TreeView<unknown>;

  constructor(ensure: () => Promise<boolean>) {
    this.tree = new DeferredTree(ensure, () => new vscode.TreeItem(""));
  }

  /** The body's registration hands its provider over: its repaints are the view's. */
  bind(body: ProjectTreeProvider): void {
    this.body = body;
    this.tree.bind(body);
    this.sub = body.onDidChangeTreeData((e) => this.emitter.fire(e));
  }

  get isBound(): boolean {
    return this.tree.isBound;
  }

  /** Announce step changes (the body does this on each refresh once loaded). */
  trackSteps(): Promise<void> {
    return this.body?.trackSteps() ?? Promise.resolve();
  }

  getChildren(node?: ProjectNode): Promise<ProjectNode[]> {
    return this.tree.children(node);
  }

  getTreeItem(node: ProjectNode): vscode.TreeItem {
    return this.tree.item(node);
  }

  dispose(): void {
    this.sub?.dispose();
    this.emitter.dispose();
  }
}

/** Serve the read-only documents of Compare Stored Shape. */
function registerLockedShapeProvider(): vscode.Disposable {
  return vscode.workspace.registerTextDocumentContentProvider(LOCKED_SHAPE_SCHEME, {
    provideTextDocumentContent: (uri) => uri.query,
  });
}

/** Register the view and the rest of the shell. `ensure` loads the body (`lazyProjectTree`). */
export function registerProjectTreeShell(
  context: vscode.ExtensionContext,
  hub: ViewRefresh,
  approvals: ApprovalState | undefined,
  ensure: () => Promise<boolean>,
): ProjectTreeShell {
  // #2468: the State Migrations node's store and commands.
  registerMigrations(context, sharedMigrationsStore());
  const shell = new ProjectTreeShell(ensure);
  const view = vscode.window.createTreeView<ProjectNode>("bynk.project", {
    treeDataProvider: shell,
    showCollapseAll: true,
  });
  shell.view = view;

  // #2473: npm packages awaiting approval badge the view.
  const badge = () => {
    const value = approvals?.pendingCount() ?? 0;
    view.badge =
      value > 0
        ? { value, tooltip: `${value} npm package${value === 1 ? "" : "s"} awaiting approval (Bynk: Review Pending npm Requirements)` }
        : undefined;
  };
  badge();

  // A manifest created or deleted moves project roots. The reload itself
  // comes through the hub, which watches `.bynk`/`bynk.toml` changes made
  // outside the editor and respects `bynk.views.refresh`.
  const manifests = vscode.workspace.createFileSystemWatcher("**/bynk.toml");

  // Whether a project here has a schema lock, asked once and kept (a new lock flips it).
  const locks = vscode.workspace.createFileSystemWatcher("**/bynk.schema.lock");
  let hasSchemaLock: boolean | undefined;
  const lockSeen = (): Promise<boolean> =>
    hasSchemaLock !== undefined
      ? Promise.resolve(hasSchemaLock)
      : Promise.resolve(vscode.workspace.findFiles("**/bynk.schema.lock", "**/node_modules/**", 1)).then(
          (found) => (hasSchemaLock = found.length > 0),
          () => false,
        );

  context.subscriptions.push(
    shell,
    view,
    manifests,
    locks,
    locks.onDidCreate(() => (hasSchemaLock = true)),
    ...(approvals ? [approvals.onDidChange(badge)] : []),
    manifests.onDidCreate(clearProjectRoots),
    manifests.onDidDelete(clearProjectRoots),
    // #228: the body announces a step being accepted or recorded on each refresh, the node
    // open or not, so a refresh loads it, for a project with a lock to announce from.
    hub.onDidRefresh(() => {
      if (shell.isBound) return; // the body listens itself
      void lockSeen().then((hasLock) => {
        if (!refreshNeedsBody({ bound: shell.isBound, hasSchemaLock: hasLock })) return;
        void ensure().then((ok) => (ok ? shell.trackSteps() : undefined));
      });
    }),
    registerLockedShapeProvider(),
  );
  return shell;
}
