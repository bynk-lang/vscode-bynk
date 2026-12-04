// #223 slice 2 (docs/design/production-observability.md, 4.2 and 4.4): the production errors on the
// editor's surfaces: a Problems entry at the top `.bynk` frame, a code lens over the handler, and a
// Production Errors tree. What each says is decided in `tailProblemsCore.ts` (P4): the Problems entry
// and the lens carry only the name, the count, the age and the location; the redacted message is in the
// tree, in the extension's own UI. Everything here is cleared with the watch.

import * as fs from "node:fs";

import * as vscode from "vscode";

import { enclosingHandler } from "./refreshScheduler";
import type { TailHubCore } from "./tailHubCore";
import {
  buildErrorTree,
  buildLensInputs,
  buildProblems,
  type LensInput,
  lensTitle,
  placeGroups,
  PROBLEM_CODE,
  PROBLEM_SOURCE,
  type TreeModel,
} from "./tailProblemsCore";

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

class ErrorsTree implements vscode.TreeDataProvider<TreeModel> {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.emitter.event;
  private roots: TreeModel[] = [];
  private readonly parents = new Map<string, TreeModel>();
  private readonly byId = new Map<string, TreeModel>();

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
class ErrorLenses implements vscode.CodeLensProvider {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  inputs: LensInput[] = [];

  fire(): void {
    this.emitter.fire();
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    const here = this.inputs.filter((l) => l.file === document.uri.fsPath);
    if (here.length === 0) return [];
    let symbols: vscode.DocumentSymbol[] = [];
    try {
      symbols = (await vscode.commands.executeCommand<vscode.DocumentSymbol[]>("vscode.executeDocumentSymbolProvider", document.uri)) ?? [];
    } catch {
      symbols = [];
    }
    return here.map((l) => {
      const handler = enclosingHandler(symbols, { line: l.line - 1, character: 0 });
      const line = handler ? handler.symbol.range.start.line : Math.max(0, l.line - 1);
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
}

export function registerProductionProblems(context: vscode.ExtensionContext, hub: TailHubCore): ProductionErrorsUi {
  const collection = vscode.languages.createDiagnosticCollection("bynk-production");
  const lenses = new ErrorLenses();
  const tree = new ErrorsTree();
  const view = vscode.window.createTreeView("bynk.productionErrors", { treeDataProvider: tree, showCollapseAll: true });
  /** Files edited since the watch started: their entries say so (4.4). */
  const changed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ageTimer: ReturnType<typeof setInterval> | undefined;
  const files = new Set<string>();

  function render(): void {
    timer = undefined;
    const now = Date.now();
    if (!hub.active || hub.groups.size === 0) {
      collection.clear();
      files.clear();
      lenses.inputs = [];
      tree.set([]);
      lenses.fire();
      if (!hub.active) {
        changed.clear();
        if (ageTimer) clearInterval(ageTimer);
        ageTimer = undefined;
      }
      return;
    }
    if (!ageTimer) ageTimer = setInterval(() => render(), AGE_MS);
    const { placed } = placeGroups(hub.groups.all(), (e) => hub.rootOf(e), realpath);
    const builtAt = new Date(hub.startedAt() ?? now).toLocaleTimeString();
    const byFile = new Map<string, vscode.Diagnostic[]>();
    for (const e of buildProblems(hub.groups, placed, now, changed, builtAt)) {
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
    lenses.inputs = buildLensInputs(hub.groups, placed, now);
    tree.set(buildErrorTree(hub.groups, now, (e) => hub.rootOf(e), realpath));
    lenses.fire();
  }

  const ui: ProductionErrorsUi = {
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
    ui,
    vscode.languages.registerCodeLensProvider({ language: "bynk" }, lenses),
    vscode.commands.registerCommand("bynk.production.revealGroup", (id: unknown) => {
      const node = typeof id === "string" ? tree.find(id) : undefined;
      if (node) void view.reveal(node, { select: true, focus: true, expand: true });
    }),
    // An edit makes the line a stale claim (4.4): the entry stays listed, as Information, and says so.
    vscode.workspace.onDidChangeTextDocument((e) => {
      const file = e.document.uri.fsPath;
      if (e.contentChanges.length === 0 || !files.has(file) || changed.has(file)) return;
      changed.add(file);
      ui.refresh();
    }),
  );
  return ui;
}
