// #2097: the Bynk project sidebar — an activity-bar view listing the project's
// units (contexts, commons, adapters, tests), each expanding to its `consumes`
// edges in both directions (DECISION C) and its declarations, every node
// click-to-source. Handler nodes carry inline actions for the sequence-diagram
// and wire-contract views; unit nodes open the documentation view.
//
// DECISION A: the structure comes from `bynk/architectureModel` (through the
// shared `ModelCache`, so the architecture map and this tree share a request)
// plus a header scan of the `.bynk` files; declarations are fetched lazily
// from document symbols when a unit expands. It refreshes on the live views'
// trigger (#2093's `ViewRefresh`), only while visible.

import type { ApprovalState } from "./approveRequirements";
import * as path from "path";

import * as vscode from "vscode";
import { registerLocalCommand } from "./virtualWorkspace";

import { requestArchitectureModel } from "./architectureMap";
import { loadDependencies } from "./dependencies";
import { modelCoverage } from "./modelCoverage";
import { type ModelCoverage, stateCoverage } from "./modelCoverageCore";
import { agentCoverage, handlerCoverage, handlerMark, type NodeCoverage } from "./projectCoverageCore";
import type { AgentStateModel } from "./webview/stateTypes";
import type { DepRow } from "./dependenciesCore";
import {
  buildProjectModel,
  type EdgeRef,
  parseUnitHeader,
  type ProjectUnit,
  type UnitGroup,
  type UnitHeader,
} from "./projectModel";
import {
  classSummary,
  errorText,
  pendingText,
  agentName,
  contextOf,
  liveSteps,
  retirableSteps,
  type ClassStatus,
} from "./migrationsCore";
import { MigrationsStore, registerMigrations, sharedMigrationsStore } from "./migrationsView";
import { type PendingClass, pendingClasses, pendingLabel, registerLockedShapeProvider, runCompareShape, runWriteStep, type StepHost, trackSteps } from "./migrationStep";
import { accessibleLabel } from "./migrationStepCore";
import { clearProjectRoots, projectRootFor } from "./projectRoots";
import type { SymbolLike } from "./refreshScheduler";
import { isHttpHandler } from "./sendRequest";
import { inScope, mapLimit, ReloadQueue, type Scope } from "./refreshScope";
import type { ViewRefresh } from "./viewRefresh";
import type { ArchLoc } from "./webview/architectureTypes";

type Node =
  | { type: "project"; root: vscode.Uri; groups: UnitGroup[] }
  | { type: "group"; root: string; group: UnitGroup }
  | { type: "dependencies"; root: vscode.Uri; rows: DepRow[] }
  | { type: "dependency"; root: vscode.Uri; row: DepRow }
  | { type: "unit"; root: string; unit: ProjectUnit }
  | { type: "edges"; root: string; dir: "consumes" | "consumedBy"; unit: ProjectUnit }
  | { type: "edge"; dir: "consumes" | "consumedBy"; edge: EdgeRef }
  | { type: "migrations"; root: vscode.Uri }
  | { type: "migrationClass"; root: vscode.Uri; status: ClassStatus }
  | { type: "migrationPending"; root: vscode.Uri; cls: string; pending: PendingClass }
  | { type: "decl"; uri: string; symbol: SymbolLike; handler: boolean; label: string; http?: boolean; coverage?: NodeCoverage }
  | { type: "message"; label: string };

interface Project {
  root: vscode.Uri;
  groups: UnitGroup[];
  /** #2472: the manifest's dependencies (`bynk deps`); empty when there are
   *  none, or the driver can't say. */
  dependencies: DepRow[];
  /** The model request came back empty (cold start: no round yet). */
  modelMissing: boolean;
}

const DEPENDENCY_ICONS: Record<DepRow["kind"], string> = {
  registry: "package",
  git: "git-branch",
  path: "folder",
};

const UNIT_ICONS: Record<string, string> = {
  context: "symbol-namespace",
  commons: "library",
  adapter: "plug",
  test: "beaker",
};

// `vscode.SymbolKind` → codicon (`symbol-*`).
const SYMBOL_ICONS: Record<number, string> = {
  1: "symbol-module",
  4: "symbol-class",
  5: "symbol-method",
  6: "symbol-property",
  7: "symbol-field",
  9: "symbol-enum",
  10: "symbol-interface",
  11: "symbol-function",
  13: "symbol-constant",
  18: "symbol-object",
  21: "symbol-enum-member",
  22: "symbol-struct",
  25: "symbol-type-parameter",
};
const SYMBOL_KIND_CLASS = 4;
const SYMBOL_KIND_METHOD = 5;

/** Cold start: re-ask for the model this often while it is missing. */
const MODEL_RETRY_MS = 3000;
const MODEL_RETRIES = 10;

/** `.bynk` headers read at once while loading the tree. */
const READ_CONCURRENCY = 32;

function openCommand(loc: ArchLoc | { uri: string; range: vscode.Range }, title = "Open"): vscode.Command {
  const r = loc.range;
  return {
    command: "vscode.open",
    title,
    arguments: [
      vscode.Uri.parse(loc.uri),
      {
        selection: new vscode.Range(r.start.line, r.start.character, r.start.line, r.start.character),
      } satisfies vscode.TextDocumentShowOptions,
    ],
  };
}

/** A handler's symbol is named `call` (or `call x`); its first source line
 *  (`on GET("/a") ()`) says far more. */
function handlerLabel(doc: vscode.TextDocument, symbol: SymbolLike): string {
  const line = doc.lineAt(symbol.range.start.line).text.slice(symbol.range.start.character).trim();
  // Search a copy with string literals blanked (same length), so a route
  // like `"/sort by name"` doesn't cut the label short.
  const masked = line.replace(/"(?:[^"\\]|\\.)*"/g, (m) => `"${"_".repeat(m.length - 2)}"`);
  const cut = masked.search(/\s(->|by|given)\s|\s*\{\s*$/);
  return (cut > 0 ? line.slice(0, cut) : line) || symbol.name;
}

export class ProjectTreeProvider implements vscode.TreeDataProvider<Node>, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private projects: Project[] = [];
  /** Reloads are serialized: those asked for during a pass join one follow-up. */
  private readonly queue = new ReloadQueue((scope, fresh) => this.pass(scope, fresh));
  private loaded = false;
  private dirty = false;
  private retries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private visible = () => true;

  /** Repaint without reloading the project's units. */
  refreshNode(): void {
    this.emitter.fire(undefined);
  }

  /** A (re)started language client gets a fresh set of cold-start retries. */
  resetRetries(): void {
    this.retries = 0;
  }
  /** Test seam counter. */
  reloads = 0;

  constructor(
    private readonly hub: ViewRefresh,
    private readonly migrations: MigrationsStore,
    private readonly log?: (line: string) => void,
  ) {}

  /** Tie refreshes to the view's visibility. */
  attach(view: vscode.TreeView<Node>): vscode.Disposable {
    this.visible = () => view.visible;
    return view.onDidChangeVisibility((e) => {
      if (e.visible && this.dirty) void this.start();
    });
  }

  /** Something changed: reload now if visible, else when next shown. `keys`
   *  are the changed files' URIs; only their projects reload (all, when omitted
   *  or when a manifest is among them, since that moves project roots). */
  invalidate(keys?: ReadonlySet<string>): void {
    if (!this.loaded) return; // nothing shown yet; the first getChildren loads
    void this.scopeOf(keys).then((scope) => {
      this.queue.want(scope);
      if (this.visible()) void this.start();
      else this.dirty = true;
    });
  }

  /** The projects `keys` belong to. */
  private async scopeOf(keys: ReadonlySet<string> | undefined): Promise<Scope> {
    if (!keys || keys.size === 0) return "all";
    const roots = new Set<string>();
    for (const key of keys) {
      const uri = vscode.Uri.parse(key);
      if (uri.path.endsWith("/bynk.toml")) return "all";
      const root = await projectRootFor(uri);
      if (!root) return "all"; // outside every project we know of: be safe
      roots.add(root.toString());
    }
    return roots;
  }

  /** Reload the projects in `scope` (and whatever else was asked for while a
   *  load ran, in one follow-up pass). */
  reload(fresh = false, scope: Scope = "all"): Promise<void> {
    this.queue.want(scope, fresh);
    return this.start();
  }

  private start(): Promise<void> {
    this.dirty = false;
    return this.queue.start();
  }

  private async pass(scope: Scope, fresh: boolean): Promise<void> {
    this.reloads++;
    // The State Migrations node re-reads `bynk migrate status` with the
    // rest, for the projects that reload.
    if (scope === "all") this.migrations.clear();
    else for (const root of scope) this.migrations.clear(vscode.Uri.parse(root));
    try {
      await this.load(fresh, scope);
      this.emitter.fire(undefined);
    } finally {
      this.scheduleRetry();
    }
  }

  getTreeItem(node: Node): vscode.TreeItem {
    switch (node.type) {
      case "project": {
        const item = new vscode.TreeItem(path.basename(node.root.fsPath), vscode.TreeItemCollapsibleState.Expanded);
        item.id = `project:${node.root.toString()}`;
        item.iconPath = new vscode.ThemeIcon("folder-library");
        item.resourceUri = node.root;
        item.contextValue = "bynkProject";
        return item;
      }
      case "group": {
        const item = new vscode.TreeItem(node.group.label, vscode.TreeItemCollapsibleState.Expanded);
        item.id = `group:${node.root}:${node.group.kind}`;
        item.description = String(node.group.units.length);
        return item;
      }
      case "dependencies": {
        const item = new vscode.TreeItem("Dependencies", vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `dependencies:${node.root.toString()}`;
        item.description = String(node.rows.length);
        item.iconPath = new vscode.ThemeIcon("library");
        item.contextValue = "bynkDependencies";
        return item;
      }
      case "dependency": {
        const r = node.row;
        const item = new vscode.TreeItem(r.alias, vscode.TreeItemCollapsibleState.None);
        const version = r.locked ?? r.requested;
        item.description = `${version} · ${r.source}${r.dev ? " · dev" : ""}`;
        item.tooltip = `${r.package} ${r.locked ? `${r.locked} (requested ${r.requested})` : `requested ${r.requested}`}\n${r.kind}: ${r.source}`;
        item.iconPath = new vscode.ThemeIcon(DEPENDENCY_ICONS[r.kind]);
        item.contextValue = "bynkDependency";
        item.command = { command: "bynk.dependencies.openManifest", title: "Open bynk.toml", arguments: [node.root] };
        return item;
      }
      case "unit": {
        const u = node.unit;
        const item = new vscode.TreeItem(u.name, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `unit:${node.root}:${u.kind}:${u.name}`;
        item.iconPath = new vscode.ThemeIcon(UNIT_ICONS[u.kind] ?? "symbol-namespace");
        if (u.files.length > 1) item.description = `${u.files.length} files`;
        item.tooltip = `${u.kind} ${u.name}`;
        item.contextValue = "bynkUnit";
        if (u.loc) item.command = openCommand(u.loc, "Open unit");
        return item;
      }
      case "edges": {
        const list = node.dir === "consumes" ? node.unit.consumes : node.unit.consumedBy;
        const item = new vscode.TreeItem(
          node.dir === "consumes" ? "Consumes" : "Consumed by",
          vscode.TreeItemCollapsibleState.Collapsed,
        );
        item.id = `edges:${node.root}:${node.unit.kind}:${node.unit.name}:${node.dir}`;
        item.description = String(list.length);
        item.iconPath = new vscode.ThemeIcon(node.dir === "consumes" ? "arrow-right" : "arrow-left");
        return item;
      }
      case "edge": {
        const e = node.edge;
        const item = new vscode.TreeItem(e.unit, vscode.TreeItemCollapsibleState.None);
        if (e.capabilities.length > 0) item.description = `{ ${e.capabilities.join(", ")} }`;
        item.tooltip =
          node.dir === "consumes" ? `consumes ${e.unit}` : `consumed by ${e.unit}`;
        item.iconPath = new vscode.ThemeIcon("references");
        item.command = openCommand(e.loc, "Open consumes clause");
        return item;
      }
      case "migrations": {
        const item = new vscode.TreeItem("State Migrations", vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `migrations:${node.root.toString()}`;
        item.iconPath = new vscode.ThemeIcon("versions");
        item.tooltip = "Each agent class's state version, floor and migrate steps (bynk migrate status)";
        item.contextValue = "bynkMigrations";
        return item;
      }
      case "migrationClass": {
        const c = node.status;
        const item = new vscode.TreeItem(c.class, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `migration:${node.root.toString()}:${c.class}`;
        item.description = classSummary(c);
        item.iconPath = new vscode.ThemeIcon(c.withoutPath.length > 0 ? "warning" : "symbol-class");
        item.contextValue = "bynkMigrationClass";
        item.command = {
          command: "bynk.migrate.showAgentState",
          title: "Show Agent State",
          arguments: [node.root, c.class],
        };
        return item;
      }
      case "migrationPending": {
        // #228: a class waiting on a migration step (from `bynk/contractDiff`, not the
        // driver, which refuses while the error stands). The state is text in the
        // description and tooltip; the icon is decoration.
        const label = pendingLabel(node.pending);
        const item = new vscode.TreeItem(node.cls, vscode.TreeItemCollapsibleState.None);
        item.id = `migrationPending:${node.root.toString()}:${node.cls}`;
        item.description = label;
        item.tooltip = `${node.cls}: ${label}`;
        item.accessibilityInformation = { label: accessibleLabel(node.cls, node.pending.state) ?? node.cls, role: "treeitem" };
        item.iconPath = new vscode.ThemeIcon("warning");
        item.contextValue = "bynkMigrationPending";
        item.command = {
          command: "bynk.migrate.showAgentState",
          title: "Show Agent State",
          arguments: [node.root, node.cls],
        };
        return item;
      }
      case "decl": {
        const s = node.symbol;
        const hasChildren = (s.children?.length ?? 0) > 0;
        const item = new vscode.TreeItem(
          node.label,
          hasChildren ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
        );
        item.iconPath = new vscode.ThemeIcon(SYMBOL_ICONS[s.kind] ?? "symbol-misc");
        // #188: what the last coverage run says of it (lines ran; not per test).
        if (node.coverage) {
          item.description = node.coverage.description;
          item.tooltip = node.coverage.tooltip;
        }
        // #67: an HTTP handler is told apart for Send Request; the other
        // handler actions take either.
        item.contextValue = node.http ? "bynkHttpHandler" : node.handler ? "bynkHandler" : "bynkDeclaration";
        const r = s.selectionRange;
        item.command = openCommand({
          uri: node.uri,
          range: new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character),
        });
        return item;
      }
      case "message":
        return new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
    }
  }

  async getChildren(node?: Node): Promise<Node[]> {
    if (!node) {
      if (!this.loaded) await this.reload();
      if (this.projects.length === 1) {
        const p = this.projects[0];
        return [
          ...p.groups.map((group): Node => ({ type: "group", root: p.root.toString(), group })),
          ...depsNode(p),
          { type: "migrations", root: p.root },
        ];
      }
      return this.projects.map((p) => ({ type: "project", root: p.root, groups: p.groups }));
    }
    switch (node.type) {
      case "project": {
        const p = this.projects.find((x) => x.root.toString() === node.root.toString());
        return [
          ...node.groups.map((group): Node => ({ type: "group", root: node.root.toString(), group })),
          ...(p ? depsNode(p) : []),
          { type: "migrations", root: node.root },
        ];
      }
      case "dependencies":
        return node.rows.map((row) => ({ type: "dependency", root: node.root, row }));
      case "migrations":
        return this.migrationChildren(node.root);
      case "migrationClass":
        return migrationNotes(node.status);
      case "group":
        return node.group.units.map((unit) => ({ type: "unit", root: node.root, unit }));
      case "unit":
        return this.unitChildren(node.root, node.unit);
      case "edges": {
        const list = node.dir === "consumes" ? node.unit.consumes : node.unit.consumedBy;
        return list.map((edge) => ({ type: "edge", dir: node.dir, edge }));
      }
      case "decl":
        return this.declChildren(node);
      default:
        return [];
    }
  }

  /** Test seam: the tree's labels, `depth` levels deep (lazy levels load). */
  async snapshot(depth: number): Promise<unknown[]> {
    const walk = async (n: Node | undefined, d: number): Promise<unknown[]> => {
      const kids = await this.getChildren(n);
      const out: unknown[] = [];
      for (const k of kids) {
        const item = this.getTreeItem(k);
        const label = typeof item.label === "string" ? item.label : (item.label?.label ?? "");
        const entry: Record<string, unknown> = { label, contextValue: item.contextValue };
        if (item.description) entry.description = item.description;
        if (d > 1 && item.collapsibleState !== vscode.TreeItemCollapsibleState.None) {
          entry.children = await walk(k, d - 1);
        }
        out.push(entry);
      }
      return out;
    };
    return walk(undefined, depth);
  }

  /** The first file of the first project (or of `root`) — what the
   *  architecture map resolves the project from. */
  projectFile(root?: vscode.Uri): string | undefined {
    const p = root ? this.projects.find((x) => x.root.toString() === root.toString()) : this.projects[0];
    for (const g of p?.groups ?? []) for (const u of g.units) if (u.files[0]) return u.files[0];
    return undefined;
  }

  dispose(): void {
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.emitter.dispose();
  }

  /** While a project's model is missing (the server has not committed a
   *  round yet), re-ask a few times, so the edges appear without an edit.
   *  The next load re-requests just the missing projects' models, fresh
   *  (`load`), leaving the shared cache alone. */
  private scheduleRetry(): void {
    if (this.retryTimer !== undefined) return;
    if (!this.projects.some((p) => p.modelMissing) || this.retries >= MODEL_RETRIES) return;
    this.retries++;
    const missing = new Set(this.projects.filter((p) => p.modelMissing).map((p) => p.root.toString()));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      this.queue.want(missing);
      if (this.loaded && this.visible()) void this.start();
      else this.dirty = true;
    }, MODEL_RETRY_MS);
  }

  private async load(fresh: boolean, scope: Scope): Promise<void> {
    // A project whose model was missing last time is asked again, bypassing
    // the cache (which holds that `null`), however this load was triggered.
    const wasMissing = new Set(this.projects.filter((p) => p.modelMissing).map((p) => p.root.toString()));
    const files =
      scope === "all"
        ? await vscode.workspace.findFiles("**/*.bynk", "**/node_modules/**")
        : (
            await Promise.all(
              [...scope].map((root) =>
                vscode.workspace.findFiles(
                  new vscode.RelativePattern(vscode.Uri.parse(root), "**/*.bynk"),
                  "**/node_modules/**",
                ),
              ),
            )
          ).flat();
    const byRoot = new Map<string, { root: vscode.Uri; headers: UnitHeader[] }>();
    await mapLimit(files, READ_CONCURRENCY, async (file) => {
      const root = await projectRootFor(file);
      // A nested project's files are found under its parent's pattern too.
      if (!root || !inScope(scope, root.toString())) return;
      const header = parseUnitHeader(await readText(file));
      if (!header) return;
      const key = root.toString();
      let entry = byRoot.get(key);
      if (!entry) {
        entry = { root, headers: [] };
        byRoot.set(key, entry);
      }
      entry.headers.push({ ...header, uri: file.toString() });
    });

    const client = this.hub.getClient();
    const projects: Project[] = [];
    for (const { root, headers } of byRoot.values()) {
      headers.sort((a, b) => a.uri.localeCompare(b.uri));
      let model = null;
      if (client && headers.length > 0) {
        try {
          const again = fresh || wasMissing.has(root.toString());
          model = await requestArchitectureModel(client, this.hub, headers[0].uri, again);
        } catch {
          model = null;
        }
      }
      // Only a project with a context or adapter has a model to wait for: a
      // `null` for one of only commons and tests is the answer, not a cold start.
      const expectsModel = headers.some((h) => h.kind === "context" || h.kind === "adapter");
      projects.push({
        root,
        dependencies: (await loadDependencies(root.fsPath, fresh)) ?? [],
        groups: buildProjectModel(headers, model),
        modelMissing: !!client && !model && expectsModel,
      });
    }
    // Projects outside the scope keep what they had.
    for (const p of this.projects) if (!inScope(scope, p.root.toString())) projects.push(p);
    projects.sort((a, b) => a.root.toString().localeCompare(b.root.toString()));
    if (projects.every((p) => !p.modelMissing)) this.retries = 0;
    this.projects = projects;
    this.loaded = true;
  }

  /** What the pending rows and **Write Migration Step…** read of the tree. */
  stepHost(): StepHost {
    return {
      hub: this.hub,
      unitFiles: (root, unit) => {
        const project = this.projects.find((p) => p.root.toString() === root.toString());
        return (project?.groups ?? []).flatMap((g) => g.units).filter((u) => u.kind === "context" && u.name === unit).flatMap((u) => u.files);
      },
      projectFile: (root) => this.projectFile(root),
      roots: () => this.projects.map((p) => p.root),
      log: this.log,
    };
  }

  private async migrationChildren(root: vscode.Uri): Promise<Node[]> {
    // The classes waiting on a step come first, from the compiler's own contract
    // diff. The driver follows them: a driver before bynk-lang/bynk#5010 refuses while
    // the project has errors (shown as its message); a newer one reports, with the
    // errors listed after its classes.
    const pending: Node[] = (await pendingClasses(this.stepHost(), root)).map((p) => ({
      type: "migrationPending",
      root,
      cls: p.cls,
      pending: p,
    }));
    const state = await this.migrations.get(root);
    if (state.kind === "missing") {
      return [...pending, { type: "message", label: "bynk is not installed (see Bynk: Doctor)" }];
    }
    if (state.kind === "failed") {
      return [...pending, { type: "message", label: state.detail.split("\n")[0] || "bynk migrate status failed" }];
    }
    // A class shown as pending is not shown again as the driver's row: the pending row
    // reads the editor's text, the driver's the files on disk, and while an edit is
    // unsaved both can name the same class. The newer text wins.
    const waiting = new Set(pending.map((n) => (n.type === "migrationPending" ? n.cls : "")));
    const classes: Node[] = state.classes
      .filter((status) => !waiting.has(status.class))
      .map((status): Node => ({ type: "migrationClass", root, status }));
    // The project's other errors, which a driver since bynk-lang/bynk#5010 lists with the classes.
    const errors: Node[] = (state.errors ?? []).map((e): Node => ({ type: "message", label: errorText(e) }));
    if (pending.length === 0 && classes.length === 0 && errors.length === 0) return [{ type: "message", label: "No agent classes recorded" }];
    return [...pending, ...classes, ...errors];
  }

  /** Where the agent `cls` (`<context>.<Agent>`) is declared, for the agent
   *  state view: the class symbol in its context's files. */
  async locateAgent(root: vscode.Uri, cls: string): Promise<{ uri: string; position: vscode.Position } | undefined> {
    const project = this.projects.find((p) => p.root.toString() === root.toString());
    const context = contextOf(cls);
    const name = agentName(cls);
    for (const g of project?.groups ?? []) {
      for (const unit of g.units) {
        if (unit.kind !== "context" || unit.name !== context) continue;
        for (const file of unit.files) {
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(file));
          const found = (await this.hub.documentSymbols(doc))
            .flatMap((s) => [s, ...(s.children ?? [])])
            .find((s) => s.kind === SYMBOL_KIND_CLASS && s.name === name);
          if (found) return { uri: doc.uri.toString(), position: found.selectionRange.start as vscode.Position };
        }
      }
    }
    return undefined;
  }

  private async unitChildren(root: string, unit: ProjectUnit): Promise<Node[]> {
    const out: Node[] = [];
    if (unit.consumes.length > 0) out.push({ type: "edges", root, dir: "consumes", unit });
    if (unit.consumedBy.length > 0) out.push({ type: "edges", root, dir: "consumedBy", unit });
    for (const file of unit.files) {
      let doc: vscode.TextDocument;
      try {
        doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(file));
      } catch {
        continue; // a platform adapter's file the workspace cannot open
      }
      const symbols = await this.hub.documentSymbols(doc);
      // The file's one top-level symbol is the unit; its children are the
      // declarations.
      const decls = symbols.length === 1 ? (symbols[0].children ?? []) : symbols;
      const cov = await modelCoverage.forUri(doc.uri.toString());
      out.push(...(await Promise.all(decls.map((s) => this.declNode(doc, s, false, cov)))));
    }
    if (out.length === 0) out.push({ type: "message", label: "No declarations" });
    return out;
  }

  private async declChildren(node: Extract<Node, { type: "decl" }>): Promise<Node[]> {
    const children = node.symbol.children ?? [];
    if (children.length === 0) return [];
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(node.uri));
    const isOwner = node.symbol.kind === SYMBOL_KIND_CLASS;
    const cov = await modelCoverage.forUri(node.uri);
    return Promise.all(children.map((c) => this.declNode(doc, c, isOwner && c.kind === SYMBOL_KIND_METHOD, cov)));
  }

  /** #188: a handler's, or an agent's, coverage in the last run (if any). */
  private async coverageOf(doc: vscode.TextDocument, symbol: SymbolLike, handler: boolean, cov: ModelCoverage | undefined): Promise<NodeCoverage | undefined> {
    if (!cov) return undefined;
    if (handler) return handlerCoverage(cov, symbol.range);
    if (symbol.kind !== SYMBOL_KIND_CLASS) return undefined;
    const marks = (symbol.children ?? []).filter((c) => c.kind === SYMBOL_KIND_METHOD).map((c) => handlerMark(cov, c.range));
    // Services are class symbols too: only what the server answers with an
    // agent's state model is an agent, so a service is left unmarked.
    const client = this.hub.getClient();
    if (!client) return undefined;
    let model: AgentStateModel | null;
    try {
      model = await client.sendRequest<AgentStateModel | null>("bynk/agentStateModel", {
        textDocument: { uri: doc.uri.toString() },
        position: symbol.selectionRange.start,
      });
    } catch {
      return undefined; // an older server: nothing says it is an agent
    }
    if (!model || model.agent !== symbol.name) return undefined;
    return agentCoverage(cov, model.machines.map((m) => stateCoverage(m, cov)), marks);
  }

  private async declNode(doc: vscode.TextDocument, symbol: SymbolLike, handler: boolean, cov?: ModelCoverage): Promise<Node> {
    return {
      type: "decl",
      uri: doc.uri.toString(),
      symbol,
      handler,
      label: handler ? handlerLabel(doc, symbol) : symbol.name,
      http: handler && isHttpHandler(doc, symbol.range),
      coverage: await this.coverageOf(doc, symbol, handler, cov),
    };
  }
}

/** The Dependencies node, when the project has any. */
function depsNode(p: Project): Node[] {
  return p.dependencies.length > 0 ? [{ type: "dependencies", root: p.root, rows: p.dependencies }] : [];
}

/** A class's detail rows: its steps, with the ones the floor has passed marked
 *  retirable, the versions with no path, and where it is deployed. */
function migrationNotes(c: ClassStatus): Node[] {
  const notes: string[] = [];
  if (c.pending) notes.push(pendingText(c.pending));
  const retirable = new Set(retirableSteps(c).map((s) => s.from));
  for (const s of [...retirableSteps(c), ...liveSteps(c)]) {
    const range = s.coversFrom === s.from ? `${s.from}` : `${s.coversFrom}..=${s.from}`;
    notes.push(
      retirable.has(s.from)
        ? `migrate from ${s.from} (covers ${range}): retire it, the floor is ${c.floor}`
        : `migrate from ${s.from} (covers ${range}): live until the floor passes ${s.from}`,
    );
  }
  for (const v of c.withoutPath) notes.push(`version ${v} has no path: a stored record there faults`);
  notes.push(
    c.deployedTo.length > 0 ? `deployed to ${c.deployedTo.join(", ")}` : "not recorded in bynk.deploy.lock",
  );
  return notes.map((label) => ({ type: "message", label }));
}

/** A file's current text: the open document's buffer if any, else disk. */
async function readText(file: vscode.Uri): Promise<string> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === file.toString());
  if (open) return open.getText();
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(file));
  } catch {
    return "";
  }
}

type DeclNode = Extract<Node, { type: "decl" }>;
type UnitNode = Extract<Node, { type: "unit" }>;

export function registerProjectTree(
  context: vscode.ExtensionContext,
  hub: ViewRefresh,
  approvals?: ApprovalState,
  log?: (line: string) => void,
): ProjectTreeProvider {
  // #2468: the State Migrations node's store and commands.
  const migrations = sharedMigrationsStore();
  registerMigrations(context, migrations);
  const provider = new ProjectTreeProvider(hub, migrations, log);
  const view = vscode.window.createTreeView("bynk.project", {
    treeDataProvider: provider,
    showCollapseAll: true,
  });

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

  context.subscriptions.push(
    provider,
    view,
    provider.attach(view),
    migrations.onDidChange(() => provider.refreshNode()),
    // #188: a coverage run landing, or Clear Model Coverage, repaints the marks.
    modelCoverage.onDidChange(() => provider.refreshNode()),
    manifests,
    ...(approvals ? [approvals.onDidChange(badge)] : []),
    // The live views' trigger (#2093): saves by default, `bynk.views.refresh`,
    // and changes made outside the editor.
    hub.onDidRefresh((keys) => provider.invalidate(keys)),
    // #228: a class's step being accepted, or recorded by a build, is announced once,
    // whether or not the State Migrations node is open. A refresh fires on a save and on
    // a change to `bynk.schema.lock`.
    hub.onDidRefresh(() => void trackSteps(provider.stepHost())),
    hub.onDidStartClient(() => {
      provider.resetRetries();
      provider.invalidate();
    }),
    manifests.onDidCreate(clearProjectRoots),
    manifests.onDidDelete(clearProjectRoots),
    registerLocalCommand("bynk.project.refresh", () => provider.reload(true)),
    registerLocalCommand("bynk.migrate.showAgentState", async (root: vscode.Uri, cls: string) => {
      const at = await provider.locateAgent(root, cls);
      if (at) return vscode.commands.executeCommand("bynk.showAgentState", at.uri, at.position);
      void vscode.window.showWarningMessage(`Bynk: could not find the agent \`${cls}\` in the project's sources.`);
    }),
    // #228: the read-only documents of Compare Stored Shape.
    registerLockedShapeProvider(),
    // #228: "Write Migration Step…", over the server's own code action.
    registerLocalCommand("bynk.migrate.writeStep", (arg?: unknown, cls?: unknown) => runWriteStep(provider.stepHost(), arg, cls)),
    // #228 slice 4: the stored shape beside the declared one (`bynk/agentShape`).
    registerLocalCommand("bynk.migrate.compareShape", (arg?: unknown, cls?: unknown) => runCompareShape(provider.stepHost(), arg, cls)),
    registerLocalCommand("bynk.project.showArchitectureMap", (node?: Node) => {
      const root = node?.type === "project" ? node.root : undefined;
      const file = provider.projectFile(root);
      return vscode.commands.executeCommand("bynk.showArchitectureMap", file);
    }),
    registerLocalCommand("bynk.project.showDocumentation", (node?: UnitNode) => {
      const file = node?.unit.loc?.uri ?? node?.unit.files[0];
      if (file) return vscode.commands.executeCommand("bynk.showDocumentation", file);
    }),
    registerLocalCommand("bynk.project.sequenceDiagram", (node?: DeclNode) => {
      if (node) return vscode.commands.executeCommand("bynk.showSequenceDiagram", node.uri, node.symbol.selectionRange.start);
    }),
    registerLocalCommand("bynk.project.wireContract", (node?: DeclNode) => {
      if (node) return vscode.commands.executeCommand("bynk.showWireContract", node.uri, node.symbol.selectionRange.start);
    }),
    registerLocalCommand("bynk.project.sendRequest", (node?: DeclNode) => {
      if (node) return vscode.commands.executeCommand("bynk.sendRequest", node.uri, node.symbol.selectionRange.start);
    }),
    // Test seams (not contributed): the rendered tree, `depth` levels deep,
    // and the reload count / visibility.
    registerLocalCommand("bynk._projectTreeSnapshot", async (depth = 3, reload = false) => {
      if (reload) await provider.reload(true);
      return provider.snapshot(depth);
    }),
    registerLocalCommand("bynk._sawExternalChange", (uri: string) => hub.sawExternal(uri)),
    registerLocalCommand("bynk._projectTreeState", () => ({
      reloads: provider.reloads,
      visible: view.visible,
      hub: { ...hub.stats, mode: hub.mode },
    })),
  );
  return provider;
}
