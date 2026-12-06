// #223 slice 2 (docs/design/production-observability.md, 4.2 and 4.4): the production errors on the
// editor's surfaces: a Problems entry at the top `.bynk` frame, a code lens over the handler, and a
// Production Errors tree. What each says is decided in `tailProblemsCore.ts` (P4): the Problems entry
// and the lens carry only the name, the count, the age and the location; the redacted message is in the
// tree, in the extension's own UI. Everything here is cleared with the watch.

import * as fs from "node:fs";

import * as vscode from "vscode";

import { enclosingHandler } from "./refreshScheduler";
import { ErrorGroups } from "./tailGroupsCore";
import type { TailHubCore } from "./tailHubCore";
import {
  buildErrorTree,
  buildLensInputs,
  buildProblems,
  canonicalPath,
  lensTitle,
  type PlacedGroup,
  placeGroups,
  PROBLEM_CODE,
  PROBLEM_SOURCE,
  StaleFiles,
  type TreeModel,
} from "./tailProblemsCore";

/** What these surfaces read from the production watch's hub. The hub is loaded on first use
 *  (#326), so until `attach` hands it over they show what an idle watch shows: nothing. */
export type ProductionHub = Pick<TailHubCore, "active" | "groups" | "rootOf" | "startedAt">;

const IDLE_HUB: ProductionHub = {
  active: false,
  groups: new ErrorGroups(),
  rootOf: () => undefined,
  startedAt: () => undefined,
};

const REFRESH_MS = 150;
/** Ages move on their own: re-render now and then while watching. */
const AGE_MS = 30_000;

const realpath = (p: string): string | undefined => {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
};

const ICONS: Record<TreeModel["kind"], string> = {
  environment: "cloud",
  worker: "server",
  noframe: "question",
  group: "warning",
  occurrence: "bug",
  frame: "symbol-method",
};

class ErrorsTree implements vscode.TreeDataProvider<TreeModel>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private roots: TreeModel[] = [];
  private readonly parents = new Map<string, TreeModel>();
  private readonly byId = new Map<string, TreeModel>();

  dispose(): void {
    this.emitter.dispose();
  }

  set(roots: TreeModel[]): void {
    this.roots = roots;
    this.parents.clear();
    this.byId.clear();
    const walk = (nodes: TreeModel[], parent?: TreeModel) => {
      for (const n of nodes) {
        this.byId.set(n.id, n);
        if (parent) this.parents.set(n.id, parent);
        walk(n.children, n);
      }
    };
    walk(roots);
    this.emitter.fire();
  }

  find(id: string): TreeModel | undefined {
    return this.byId.get(id);
  }

  getChildren(node?: TreeModel): TreeModel[] {
    return node ? node.children : this.roots;
  }

  getParent(node: TreeModel): TreeModel | undefined {
    return this.parents.get(node.id);
  }

  getTreeItem(node: TreeModel): vscode.TreeItem {
    const open = node.kind === "environment" || node.kind === "worker";
    const item = new vscode.TreeItem(
      node.label,
      node.children.length === 0 ? vscode.TreeItemCollapsibleState.None : open ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed,
    );
    item.id = node.id;
    // Plain text, never markdown: the label is event text.
    if (node.description !== undefined) item.description = node.description;
    if (node.tooltip !== undefined) item.tooltip = node.tooltip;
    item.accessibilityInformation = { label: node.a11y, role: "treeitem" };
    item.iconPath = new vscode.ThemeIcon(ICONS[node.kind]);
    if (node.open) {
      const at = new vscode.Position(Math.max(0, node.open.line - 1), Math.max(0, node.open.col - 1));
      item.command = { command: "vscode.open", title: "Open", arguments: [vscode.Uri.file(node.open.file), { selection: new vscode.Range(at, at) }] };
    }
    return item;
  }
}

/** The lens over a handler (or over the line, when no handler is found). */
class ErrorLenses implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  /** What is placed on files now, set by each render. */
  placed: readonly PlacedGroup[] = [];
  constructor(private readonly hub: () => ProductionHub) {}

  fire(): void {
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const file = canonicalPath(document.uri.fsPath);
    const here = this.placed.filter((p) => p.file === file);
    if (here.length === 0) return [];
    let symbols: vscode.DocumentSymbol[] = [];
    try {
      symbols = (await vscode.commands.executeCommand<vscode.DocumentSymbol[]>("vscode.executeDocumentSymbolProvider", document.uri)) ?? [];
    } catch {
      symbols = [];
    }
    // Anchor each frame's line to its handler, then merge: one lens per handler and environment.
    const anchor = (_file: string, line: number) => {
      const handler = enclosingHandler(symbols, { line: line - 1, character: 0 });
      return handler ? handler.symbol.range.start.line + 1 : line;
    };
    return buildLensInputs(this.hub().groups, here, Date.now(), anchor).map((l) => {
      const line = Math.max(0, l.line - 1);
      return new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
        title: lensTitle(l),
        command: "bynk.production.revealGroup",
        arguments: [l.key],
        tooltip: "Show this error in the Production Errors view",
      });
    });
  }
}

export interface ProductionErrorsUi extends vscode.Disposable {
  /** The hub's data changed: re-render soon. */
  refresh(): void;
  /** The hub the production watch loaded; the surfaces read it from now on. */
  attach(hub: ProductionHub): void;
}

/** The Problems entries, the lens and the tree stay registered from activation (a contributed view
 *  and a provider VS Code asks for); the hub behind them loads with the watch. */
export function registerProductionProblems(context: vscode.ExtensionContext): ProductionErrorsUi {
  let hub: ProductionHub = IDLE_HUB;
  const collection = vscode.languages.createDiagnosticCollection("bynk-production");
  const lenses = new ErrorLenses(() => hub);
  const tree = new ErrorsTree();
  const view = vscode.window.createTreeView("bynk.productionErrors", { treeDataProvider: tree, showCollapseAll: true });
  /** Files edited since the watch started: their entries say so (4.4). */
  const stale = new StaleFiles();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ageTimer: ReturnType<typeof setInterval> | undefined;
  const files = new Set<string>();

  function render(): void {
    timer = undefined;
    const now = Date.now();
    if (!hub.active || hub.groups.size === 0) {
      collection.clear();
      files.clear();
      lenses.placed = [];
      tree.set([]);
      lenses.fire();
      if (!hub.active) {
        stale.clear();
        if (ageTimer) clearInterval(ageTimer);
        ageTimer = undefined;
      }
      return;
    }
    if (!ageTimer) ageTimer = setInterval(() => render(), AGE_MS);
    const { placed } = placeGroups(hub.groups.all(), (e, w) => hub.rootOf(e, w), realpath);
    const builtAt = new Date(hub.startedAt() ?? now).toLocaleTimeString();
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const e of buildProblems(hub.groups, placed, now, stale.set, builtAt)) {
      const uri = vscode.Uri.file(e.file);
      const range = new vscode.Range(e.line - 1, 0, e.line - 1, Number.MAX_SAFE_INTEGER);
      const d = new vscode.Diagnostic(range, e.message, e.severity === "warning" ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information);
      d.source = PROBLEM_SOURCE;
      d.code = PROBLEM_CODE; // a plain string, never a link
      d.relatedInformation = [new vscode.DiagnosticRelatedInformation(new vscode.Location(uri, range), e.related)];
      byFile.set(e.file, [...(byFile.get(e.file) ?? []), d]);
    }
    collection.clear();
    for (const [file, list] of byFile) collection.set(vscode.Uri.file(file), list);
    files.clear();
    for (const f of byFile.keys()) files.add(f);
    lenses.placed = placed;
    tree.set(buildErrorTree(hub.groups, now, (e, w) => hub.rootOf(e, w), realpath));
    lenses.fire();
  }

  const ui: ProductionErrorsUi = {
    attach: (attached) => {
      hub = attached;
      ui.refresh();
    },
    refresh: () => {
      if (!timer) timer = setTimeout(render, REFRESH_MS);
    },
    dispose: () => {
      if (timer) clearTimeout(timer);
      if (ageTimer) clearInterval(ageTimer);
    },
  };

  context.subscriptions.push(
    collection,
    view,
    tree,
    lenses,
    ui,
    vscode.languages.registerCodeLensProvider({ language: "bynk" }, lenses),
    vscode.commands.registerCommand("bynk.production.revealGroup", (id: unknown) => {
      const node = typeof id === "string" ? tree.find(id) : undefined;
      if (node) void view.reveal(node, { select: true, focus: true, expand: true });
    }),
    // An edit makes the line a stale claim (4.4). Every .bynk edit while a watch is active is recorded,
    // not only a file that already has an entry: an exception can arrive after the edit. The entries
    // are re-rendered only when this file has any.
    vscode.workspace.onDidChangeTextDocument((e) => {
      const file = e.document.uri.fsPath;
      const added = stale.record({ file, languageId: e.document.languageId, changes: e.contentChanges.length, watching: hub.active });
      if (added && files.has(canonicalPath(file))) ui.refresh();
    }),
  );
  return ui;
}
