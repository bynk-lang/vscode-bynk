// The Faults view and its code lenses (bynk-lang/bynk#5771): the open faults of the project's deployed
// Workers, read with `bynk faults --format json` from its copy of Bynk Faults. Loaded on first use.
//
// - It reads when the view first opens, on Refresh, and when the view is shown again after five minutes.
//   Nothing polls, and opening a file never asks.
// - The read key is in VS Code's secret storage, under the address it was given for, and goes to `bynk`
//   in the environment. The address is passed as `--url`, so a `bynk.toml` that changes its address can't
//   have the key sent there: a new address asks for its own key, and nothing runs without one.
// - No Problems entries: every extension and the language model tools can read those (as for the production
//   watch, docs/design/production-observability.md, 4.2).

import * as path from "node:path";
import * as vscode from "vscode";

import { runBynk } from "./cli";
import { failureText, type Fault, faultLenses, type FaultList, type FaultNode, faultNodes, faultsUrl, isFaultPage, parseFaults } from "./faultsCore";
import type { FaultsShell } from "./faultsShell";
import { isInside } from "./pathInside";
import { activeProjectRoot } from "./projectRoots";
import { registerLocalCommand } from "./virtualWorkspace";

const KEY_VARIABLE = "BYNK_FAULTS_KEY";
/** How long an answer is fresh when the view is shown again. */
const FRESH_MS = 5 * 60_000;
/** Longer than the command's own limit of 20 seconds, so that its message is the one shown. */
const TIMEOUT_MS = 30_000;

interface Project {
  root: vscode.Uri;
  url: string;
}

const secretName = (url: string): string => `bynk.faults.key:${url}`;

/** The project at `root` when it names its Bynk Faults; `null` when the address it gives is refused. */
async function projectAt(root: vscode.Uri | undefined): Promise<Project | null | undefined> {
  if (!root) return undefined;
  try {
    const url = faultsUrl(new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "bynk.toml"))));
    return typeof url === "string" ? { root, url } : url;
  } catch {
    return undefined;
  }
}

/** The project the user is in when it names its Bynk Faults, else the first in the workspace that does. One
 *  whose own address is refused gets no other project's faults in their place. */
async function faultsProject(): Promise<Project | undefined> {
  const active = await projectAt(await activeProjectRoot(true));
  if (active !== undefined) return active ?? undefined;
  const manifests = await vscode.workspace.findFiles("**/bynk.toml", "**/{node_modules,.bynk}/**");
  for (const uri of manifests.sort((a, b) => a.path.localeCompare(b.path))) {
    const project = uri.scheme === "file" ? await projectAt(vscode.Uri.joinPath(uri, "..")) : undefined;
    if (project) return project;
  }
  return undefined;
}

export class Faults implements vscode.TreeDataProvider<FaultNode>, vscode.CodeLensProvider {
  private readonly changed = new vscode.EventEmitter<FaultNode | undefined>();
  private readonly lensesChanged = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  readonly onDidChangeCodeLenses = this.lensesChanged.event;
  private project: Project | undefined;
  private list: FaultList | undefined;
  private problem: { text: string; key: boolean } | undefined;
  private readAt = 0;
  private reading: Promise<void> | undefined;

  constructor(
    private readonly secrets: vscode.SecretStorage,
    private readonly view: vscode.TreeView<FaultNode>,
  ) {}

  dispose(): void {
    this.changed.dispose();
    this.lensesChanged.dispose();
  }

  get fresh(): boolean {
    return Date.now() - this.readAt < FRESH_MS;
  }

  refresh(): Promise<void> {
    this.reading ??= this.read().finally(() => {
      this.reading = undefined;
      this.readAt = Date.now();
      this.view.description = this.list?.site;
      this.changed.fire(undefined);
      this.lensesChanged.fire();
    });
    return this.reading;
  }

  private async read(): Promise<void> {
    this.list = undefined;
    this.problem = undefined;
    const timeout = new vscode.CancellationTokenSource();
    const timer = setTimeout(() => timeout.cancel(), TIMEOUT_MS);
    try {
      this.project = await faultsProject();
      if (!this.project) {
        this.problem = { text: "`[faults] url` in `bynk.toml` must be `https://` and a host", key: false };
        return;
      }
      const { root, url } = this.project;
      const key = await this.secrets.get(secretName(url));
      // Only a key given for this address: without one nothing runs, so a `BYNK_FAULTS_KEY` in VS Code's own
      // environment can't go to whatever address a cloned `bynk.toml` names.
      if (key === undefined) {
        this.problem = { text: `No read key yet for ${url}`, key: true };
        return;
      }
      const run = await vscode.window.withProgress({ location: { viewId: "bynk.faults" } }, () =>
        runBynk(["faults", "--url", url, "--format", "json"], root.fsPath, timeout.token, undefined, { [KEY_VARIABLE]: key }),
      );
      if (timeout.token.isCancellationRequested) this.problem = { text: `No answer from ${url} in ${TIMEOUT_MS / 1000} seconds`, key: false };
      else if (run.code === 0) this.list = parseFaults(run.stdout);
      else this.problem = failureText(run.stderr);
    } catch (e) {
      this.problem = { text: e instanceof Error ? e.message : String(e), key: false };
    } finally {
      clearTimeout(timer);
      timeout.dispose();
    }
  }

  async getChildren(node?: FaultNode): Promise<FaultNode[]> {
    if (node) return [];
    if (this.readAt === 0) await this.refresh();
    if (this.list) return faultNodes(this.list, Date.now());
    if (!this.problem) return [];
    const { text, key } = this.problem;
    const setKey: FaultNode = { kind: "setKey", label: "Set the read key…", tooltip: `Keep the read key of ${this.project?.url} in VS Code's secret storage` };
    return [{ kind: "trouble", label: text, tooltip: text }, ...(key ? [setKey] : [])];
  }

  getTreeItem(node: FaultNode): vscode.TreeItem {
    const item = new vscode.TreeItem(node.label);
    // Plain text, never Markdown: a fault's text comes from outside.
    if (node.description !== undefined) item.description = node.description;
    if (node.tooltip !== undefined) item.tooltip = node.tooltip;
    const icons: Record<FaultNode["kind"], string> = { fault: "bug", trouble: "warning", note: "pass", setKey: "key", heard: "pulse" };
    item.iconPath = new vscode.ThemeIcon(icons[node.kind]);
    if (node.kind === "setKey") item.command = { command: "bynk.faults.setKey", title: "Set the Read Key" };
    if (node.fault) {
      item.contextValue = "bynkFault";
      const target = this.target(node.fault);
      item.command = target
        ? { command: "vscode.open", title: "Open", arguments: [target.uri, { selection: target.range }] }
        : { command: "bynk.faults.openPage", title: "Open in Bynk Faults", arguments: [node] };
    }
    return item;
  }

  /** The fault's line in the project; nothing when its file isn't inside it. */
  private target(fault: Fault): vscode.Location | undefined {
    if (!fault.place || !this.project) return undefined;
    const root = this.project.root.fsPath;
    const file = path.join(root, fault.place.file);
    if (!isInside(root, file)) return undefined;
    const at = new vscode.Position(fault.place.line - 1, 0);
    return new vscode.Location(vscode.Uri.file(file), at);
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!this.list || !this.project || document.uri.scheme !== "file") return [];
    const file = path.relative(this.project.root.fsPath, document.uri.fsPath).split(path.sep).join("/");
    return faultLenses(this.list, file, Date.now())
      .filter((l) => l.line <= document.lineCount)
      .map(
        (l) =>
          new vscode.CodeLens(new vscode.Range(l.line - 1, 0, l.line - 1, 0), {
            title: l.title,
            tooltip: "Open this fault in Bynk Faults. The line is from the deployed version, so it may have moved since.",
            command: "bynk.faults.openPage",
            arguments: [{ fault: l.fault }],
          }),
      );
  }

  /** Open a fault's page, which is always on the project's own copy. */
  async openPage(fault: Fault | undefined): Promise<void> {
    if (!fault || !this.project) return;
    if (!isFaultPage(fault.url, this.project.url)) {
      void vscode.window.showWarningMessage(`Bynk: this fault's page isn't at ${this.project.url}, so it wasn't opened.`);
      return;
    }
    await vscode.env.openExternal(vscode.Uri.parse(fault.url, true));
  }

  async setKey(): Promise<void> {
    const project = await faultsProject();
    if (!project) {
      void vscode.window.showInformationMessage("Bynk: no `bynk.toml` here says where its Bynk Faults is. Add `[faults]` with a `url` that starts with `https://`.");
      return;
    }
    const key = await vscode.window.showInputBox({
      title: `Read key of ${project.url}`,
      prompt: "`./deploy.sh <folder> --new-read-key` in Bynk Faults makes one. Leave it empty to forget the key.",
      password: true,
      ignoreFocusOut: true,
    });
    if (key === undefined) return;
    if (key.trim() === "") await this.secrets.delete(secretName(project.url));
    else await this.secrets.store(secretName(project.url), key.trim());
    // A read under way began with the key before this one.
    await this.reading;
    await this.refresh();
  }

  /** For the integration tests: what the view shows now. */
  snapshot(): Promise<FaultNode[]> {
    return this.getChildren();
  }
}

export function registerFaults(context: vscode.ExtensionContext, view: vscode.TreeView<FaultNode>): Faults {
  const faults = new Faults(context.secrets, view);
  context.subscriptions.push(
    faults,
    view.onDidChangeVisibility((e) => {
      if (e.visible && !faults.fresh) void faults.refresh();
    }),
    vscode.languages.registerCodeLensProvider({ language: "bynk", scheme: "file" }, faults),
    registerLocalCommand("bynk.faults.refresh", () => faults.refresh()),
    registerLocalCommand("bynk.faults.setKey", () => faults.setKey()),
    registerLocalCommand("bynk.faults.openPage", (node?: { fault?: Fault }) => faults.openPage(node?.fault)),
    registerLocalCommand("bynk._faultsSnapshot", () => faults.snapshot()),
  );
  return faults;
}
