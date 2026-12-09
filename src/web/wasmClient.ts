// The language-server client shared by the web build (src/web/extension.ts) and the
// desktop build on a virtual folder (src/virtualServerHost.ts, #272): a `bynk-wasm` worker
// server (src/web/server.ts) that reads each Bynk project through
// `vscode.workspace.fs` and is kept current as files change. What differs between
// the two is the worker (a web worker, a Node worker thread), the documents and
// folders served and the status bar wording, so those are the `WasmServerHost`.
// Nothing here reads a local path, so it works on any file system provider.

import * as vscode from "vscode";
// The desktop bundle (`out/features/virtualServer.js`, #333) swaps this import for the core's
// `vscode-languageclient/node`, so use only the API the browser and Node clients share: the
// constructor taking a function that returns `MessageTransports`, and the common base class.
import {
  LanguageClient,
  type DocumentSelector,
  CloseAction,
  ErrorAction,
  State,
  type LanguageClientOptions,
  type MessageTransports,
} from "vscode-languageclient/browser";

import { CRASH_LOOP_MESSAGE, type CrashBudget } from "./crashBudgetCore";
import {
  bindingDelta,
  bindingSet,
  filesUnder,
  isWalkedPath,
  type ProjectSnapshot,
  SCHEMA_LOCK,
} from "./project";
import {
  PROJECT_FILE,
  PROJECTS,
  WASM_TRAPPED,
  type InitializationOptions,
  type ProjectFileParams,
  type ProjectsParams,
} from "./protocol";
import {
  fileUri,
  isDirectory,
  loadProjects,
  MAX_PROJECT_FILES,
  readChanged,
  relativeTo,
  rootOf,
} from "./workspace";

/** The minimum gap between two trap-triggered worker restarts. */
const RESTART_COOLDOWN_MS = 60_000;

export interface StatusText {
  text: string;
  tooltip: string;
}

export interface WasmServerHost {
  /** The client's display name. */
  clientName: string;
  /** The status bar item's name. */
  statusName: string;
  /** What the status bar says for a file in a project and for one analysed on its own. */
  status: { project: StatusText; single: StatusText };
  /** The documents the server answers for. */
  selector: DocumentSelector;
  /** Whether a document is one the server answers for, so the status item is shown for it.
   *  The web build serves every document (including one outside any folder). */
  servesDocument: (uri: vscode.Uri) => boolean;
  /** The workspace folders it reads projects from (a getter: they change). */
  folders: () => readonly vscode.WorkspaceFolder[];
  initializationOptions: InitializationOptions;
  /** Start a fresh worker (terminating any previous one) and return its transports. A
   *  function returning the transports, not a Worker: the client's `instanceof Worker`
   *  check fails against the web extension host's own `Worker`. */
  connect: () => Promise<MessageTransports>;
  /** Set where the worker can die on its own (#369): the connection closing then restarts it, with
   *  the projects resent, until this budget is spent, and then leaves it stopped, said once. */
  crashBudget?: CrashBudget;
}

export interface WasmServer {
  /** A custom request to the worker (`bynk/typeModel`, #327). */
  request(method: string, params: unknown): Promise<unknown>;
  stop(): Promise<void>;
}

/** Start the client and load the projects. What it registers goes into `subscriptions`, for the
 *  caller to dispose, which it must also do when this rejects. */
export async function startWasmServer(
  subscriptions: vscode.Disposable[],
  output: vscode.LogOutputChannel,
  host: WasmServerHost,
): Promise<WasmServer> {
  // The projects the worker holds, by root, so a restarted worker gets them back.
  let projects: ProjectSnapshot[] = [];
  const roots = (): string[] => projects.map((p) => p.root);
  /** Each project's adapter binding modules, as last derived (by root). */
  const bindings = new Map<string, Set<string>>();

  // DECISION B: say which mode the active file is in.
  const mode = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  mode.name = host.statusName;
  mode.command = "bynk.showServerOutput";
  const updateMode = (): void => {
    const doc = vscode.window.activeTextEditor?.document;
    if (stopped || !doc || doc.languageId !== "bynk" || !host.servesDocument(doc.uri)) {
      mode.hide();
      return;
    }
    const shown = rootOf(roots(), doc.uri) ? host.status.project : host.status.single;
    mode.text = shown.text;
    mode.tooltip = shown.tooltip;
    mode.show();
  };
  subscriptions.push(mode, vscode.window.onDidChangeActiveTextEditor(updateMode));

  const budget = host.crashBudget;
  const clientOptions: LanguageClientOptions = {
    documentSelector: host.selector,
    outputChannel: output,
    initializationOptions: host.initializationOptions,
    // Only where the worker can die on its own; the web build keeps the client's default.
    errorHandler: budget && {
      error: () => ({ action: ErrorAction.Continue }),
      closed: () => {
        if (budget.allowRestart(Date.now())) {
          resendOnRunning = true;
          return { action: CloseAction.Restart, handled: true };
        }
        // Stopped for good: nothing is sent to it (fail closed), and the status item goes.
        stopped = true;
        updateMode();
        output.error(CRASH_LOOP_MESSAGE);
        void vscode.window.showErrorMessage(CRASH_LOOP_MESSAGE);
        return { action: CloseAction.DoNotRestart, handled: true };
      },
    },
  };
  // A worker that died is replaced by the client's own restart, which starts it empty (it calls
  // `connect`, not `sendProjects`), so the projects are sent once it is running again.
  let resendOnRunning = false;
  let stopped = false;

  const lc = new LanguageClient("bynk", host.clientName, host.connect, clientOptions);
  subscriptions.push(
    lc.onDidChangeState((e) => {
      if (e.newState !== State.Running || !resendOnRunning) return;
      resendOnRunning = false;
      sendProjects().catch((e) => output.error(`resend: ${e}`));
    }),
  );

  // Nothing is sent once the server is left stopped (fail closed, silently).
  const send = async (method: string, params: object): Promise<void> => {
    if (!stopped) await lc.sendNotification(method, params);
  };
  const sendProjects = async (): Promise<void> => {
    const params: ProjectsParams = { projects };
    await send(PROJECTS, params);
  };
  // Loads can overlap (a folder change and a manifest create, say). Only the
  // last one started is applied, whatever order they finish in.
  let generation = 0;
  const reloadProjects = async (): Promise<void> => {
    const mine = ++generation;
    const loaded = await loadProjects(host.folders());
    if (mine !== generation) return;
    projects = loaded;
    bindings.clear();
    for (const p of projects) bindings.set(p.root, bindingSet(p.files));
    output.info(
      projects.length > 0
        ? `loaded ${projects.length} Bynk project(s): ${roots().join(", ")}`
        : "no bynk.toml at a workspace folder root; analysing files on their own",
    );
    updateMode();
    await sendProjects();
  };

  // A restarted worker starts empty, so it gets the projects again.
  const restart = async (): Promise<void> => {
    await lc.stop();
    await lc.start();
    await sendProjects();
  };
  // A trap restarts the worker at most once per cooldown. One inside the
  // cooldown isn't dropped: the restart is deferred to the cooldown's end. The
  // worker stops calling a trapped instance meanwhile (it answers with
  // fallbacks), so nothing is served from the poisoned instance while it waits.
  let lastRestart = 0;
  let deferred: ReturnType<typeof setTimeout> | undefined;
  const restartNow = (): void => {
    deferred = undefined;
    lastRestart = Date.now();
    output.warn("bynk-wasm trapped; restarting the worker");
    void restart();
  };
  subscriptions.push(
    // Handlers registered with `onNotification` survive a stop/start.
    lc.onNotification(WASM_TRAPPED, () => {
      if (deferred) return;
      const wait = lastRestart + RESTART_COOLDOWN_MS - Date.now();
      if (wait <= 0) {
        restartNow();
      } else {
        output.warn(`bynk-wasm trapped; restarting the worker in ${Math.ceil(wait / 1000)}s`);
        deferred = setTimeout(restartNow, wait);
      }
    }),
    { dispose: () => deferred && clearTimeout(deferred) },
  );

  // Keep the worker's copy of each project current. Edits to open files reach
  // it through document sync; these cover files changed, created or deleted on
  // disk, saves (on hosts whose watcher misses its own writes), and adapters'
  // binding modules.
  const projectOf = (uri: vscode.Uri): { root: string; project: ProjectSnapshot } | undefined => {
    const root = rootOf(roots(), uri);
    const project = projects.find((p) => p.root === root);
    return root && project ? { root, project } : undefined;
  };
  /** Record one file in the client's snapshot and send it to the worker. */
  /**
   * Record one file in the client's snapshot and send it to the worker, unless
   * a reload replaced the projects since `gen` (the update was read against a
   * snapshot that no longer exists, and the reload already sent fresh files).
   */
  const sendFile = async (
    gen: number,
    root: string,
    project: ProjectSnapshot,
    params: ProjectFileParams,
  ): Promise<void> => {
    if (gen !== generation) return;
    project.files = project.files.filter((f) => f.path !== params.path);
    if (params.text !== null) {
      project.files.push({ path: params.path, uri: params.uri, text: params.text });
    }
    await send(PROJECT_FILE, params);
  };
  /**
   * Re-derive the binding modules the project's adapters name, from their
   * current text (`live`: an open editor's unsaved text), and read the ones
   * newly named or forget the ones no longer named.
   */
  const refreshBindings = async (
    root: string,
    project: ProjectSnapshot,
    live?: { path: string; text: string },
  ): Promise<void> => {
    const gen = generation;
    const sources = project.files.map((f) => (live && f.path === live.path ? live : f));
    if (live && !sources.some((f) => f.path === live.path)) sources.push(live);
    const next = bindingSet(sources);
    const { add, drop } = bindingDelta(bindings.get(root) ?? new Set(), next);
    bindings.set(root, next);
    for (const path of add) {
      const uri = fileUri(root, path);
      const text = await readChanged(uri);
      if (text !== null) await sendFile(gen, root, project, { root, path, uri: uri.toString(), text });
    }
    for (const path of drop) {
      const uri = fileUri(root, path);
      await sendFile(gen, root, project, { root, path, uri: uri.toString(), text: null });
    }
  };
  const fileChanged = async (uri: vscode.Uri, deleted: boolean): Promise<void> => {
    const gen = generation;
    const found = projectOf(uri);
    if (!found) return;
    const { root, project } = found;
    const path = relativeTo(root, uri);
    const known = project.files.some((f) => f.path === path);
    // A deleted folder: forget every project file under it.
    if (deleted && !known) {
      const under = filesUnder(
        project.files.map((f) => f.path),
        path,
      );
      if (under.length === 0) return;
      for (const p of under) {
        const uri = fileUri(root, p);
        await sendFile(gen, root, project, { root, path: p, uri: uri.toString(), text: null });
      }
      await refreshBindings(root, project);
      return;
    }
    if (path.endsWith(".bynk")) {
      // The initial walk's rules: no skipped directory on the way, and no new
      // file past the cap.
      if (!isWalkedPath(path)) return;
      const count = project.files.filter((f) => f.path.endsWith(".bynk")).length;
      if (!deleted && !known && count >= MAX_PROJECT_FILES) {
        output.warn(`${path}: project is at ${MAX_PROJECT_FILES} .bynk files; not adding it`);
        return;
      }
    } else if (path !== "bynk.toml" && path !== SCHEMA_LOCK && !bindings.get(root)?.has(path)) {
      // Not a project file. A folder created or moved in may hold some, so
      // walk the projects again; anything else is ignored.
      if (!deleted && (await isDirectory(uri))) await reloadProjects();
      return;
    }
    const text = deleted ? null : await readChanged(uri);
    await sendFile(gen, root, project, { root, path, uri: uri.toString(), text });
    if (path.endsWith(".bynk")) await refreshBindings(root, project);
  };
  // Typing a `binding` line into an open adapter, before it is saved.
  const pendingBindings = new Map<string, ReturnType<typeof setTimeout>>();
  const adapterEdited = (doc: vscode.TextDocument): void => {
    if (doc.languageId !== "bynk") return;
    const found = projectOf(doc.uri);
    if (!found) return;
    const key = doc.uri.toString();
    const prior = pendingBindings.get(key);
    if (prior) clearTimeout(prior);
    pendingBindings.set(
      key,
      setTimeout(() => {
        pendingBindings.delete(key);
        const live = { path: relativeTo(found.root, doc.uri), text: doc.getText() };
        void refreshBindings(found.root, found.project, live);
      }, 300),
    );
  };
  const bynkWatcher = vscode.workspace.createFileSystemWatcher("**/*.bynk");
  const manifestWatcher = vscode.workspace.createFileSystemWatcher("**/bynk.toml");
  const lockWatcher = vscode.workspace.createFileSystemWatcher(`**/${SCHEMA_LOCK}`);
  const bindingWatcher = vscode.workspace.createFileSystemWatcher("**/*.{ts,mts,js,mjs}");
  subscriptions.push(
    bynkWatcher,
    manifestWatcher,
    lockWatcher,
    bindingWatcher,
    bynkWatcher.onDidCreate((uri) => void fileChanged(uri, false)),
    bynkWatcher.onDidChange((uri) => void fileChanged(uri, false)),
    bynkWatcher.onDidDelete((uri) => void fileChanged(uri, true)),
    bindingWatcher.onDidCreate((uri) => void fileChanged(uri, false)),
    bindingWatcher.onDidChange((uri) => void fileChanged(uri, false)),
    bindingWatcher.onDidDelete((uri) => void fileChanged(uri, true)),
    // The lock changing re-runs the analysis, as an edit to a `.bynk` file does.
    lockWatcher.onDidCreate((uri) => void fileChanged(uri, false)),
    lockWatcher.onDidChange((uri) => void fileChanged(uri, false)),
    lockWatcher.onDidDelete((uri) => void fileChanged(uri, true)),
    // A manifest appearing or going away changes which folders are projects.
    manifestWatcher.onDidCreate(() => void reloadProjects()),
    manifestWatcher.onDidDelete(() => void reloadProjects()),
    manifestWatcher.onDidChange((uri) => void fileChanged(uri, false)),
    // Not every web host's filesystem reports changes to watchers (the test
    // host's doesn't), so files created, deleted, renamed or saved through the
    // editor are routed here too. `fileChanged` ignores anything that isn't a
    // project file, so a doubled event is harmless.
    vscode.workspace.onDidSaveTextDocument((doc) => void fileChanged(doc.uri, false)),
    vscode.workspace.onDidCreateFiles((e) => e.files.forEach((uri) => void fileChanged(uri, false))),
    vscode.workspace.onDidDeleteFiles((e) => e.files.forEach((uri) => void fileChanged(uri, true))),
    vscode.workspace.onDidRenameFiles((e) =>
      e.files.forEach(({ oldUri, newUri }) => {
        void fileChanged(oldUri, true);
        void fileChanged(newUri, false);
      }),
    ),
    vscode.workspace.onDidChangeTextDocument((e) => adapterEdited(e.document)),
    vscode.workspace.onDidChangeWorkspaceFolders(() => void reloadProjects()),
    { dispose: () => pendingBindings.forEach((t) => clearTimeout(t)) },
  );

  await lc.start();
  updateMode();
  await reloadProjects();
  return { request: (method, params) => lc.sendRequest(method, params), stop: () => lc.stop() };
}
