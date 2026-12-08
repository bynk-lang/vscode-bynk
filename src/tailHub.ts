// #223/#224 slice 1 (docs/design/production-observability.md, 3.1, 4.3 and 6): the editor side of the
// production watch: the commands, the consent modal (P1, P9, P10), the status bar item and its menu
// (P7), and the notices. The decisions are in `tailHubCore.ts`; this file only wires them to VS Code.
//
// Privacy (binding): nothing here writes a file, creates an OutputChannel or logs event content. A
// failed start's stderr is shown only when the user asks, in a modal message, not a document (an
// untitled document can be backed up to disk by hot exit).

import * as vscode from "vscode";

import { bynkVersionOutput, findProjectRoot, projectContexts, spawnBynk } from "./cli";
import type { RequestTrace } from "./requestTraceCore";
import { clearProductionTraces, recordProductionTraces, setProductionInfoProvider } from "./requestTraces";
import type { Sampling } from "./tailSamplingCore";
import { readTraceSample, tracesPrecheck } from "./tailSamplingReadCore";
import { pickEnvironment } from "./pickEnvironment";
import { readLedger } from "./deploymentOverlayCore";
import { isInside } from "./pathInside";
import type { ProductionErrorsUi } from "./tailProblems";
import { consentText, describeStatus, type Notice, noticeText, readSettings, resolveWatchContext, runsMayOverlap, TailHubCore, type WatchRequest } from "./tailHubCore";
import { whenHappened } from "./tailOrderCore";
import { registerLocalCommand } from "./virtualWorkspace";
import { workerScopes } from "./workerGroups";
import { readWorkerGroups } from "./workerGroupsStore";

/** Command arguments that skip the pickers (a keybinding's `args`, a test). */
interface Preset {
  environment?: string;
  /** One context, or a Worker group's key. */
  context?: string;
  /** Several, for one run. */
  contexts?: string[];
}

const settings = () => readSettings((key) => vscode.workspace.getConfiguration("bynk.production").get(key));

/** `problems` is the Problems entries, lens and tree, registered at activation (`lazyFeatures.ts`);
 *  this registers the hub and the commands, and hands the hub to them. */
export function registerProductionWatch(context: vscode.ExtensionContext, problems: ProductionErrorsUi): void {
  let item: vscode.StatusBarItem | undefined;
  let lastWatching = false;
  const roots = new Set<string>();

  /** What `bynk.toml` said about each watched environment's `trace_sample` when its watch started. */
  const sampling = new Map<string, Sampling>();
  /** Whether the installed `bynk` gives each `bynk tail` run a build directory of its own
   *  (bynk-lang/bynk#5112), read when a watch is started; until then, and when `bynk --version` cannot
   *  be read, a project has one run. */
  let overlappingRuns = false;
  const hub: TailHubCore = new TailHubCore({
    settings,
    overlappingRuns: () => overlappingRuns,
    spawn: (args, root) => spawnBynk(args, root),
    notify: (n) => announce(n),
    onChange: () => {
      refreshStatus();
      problems.refresh();
    },
    // #224: a sampled request goes to the production trace store, tagged with its environment and the Worker
    // that served it (the source is set here, never read from the event as such). In memory only. A run of
    // several Workers says which one each request is from (`worker`, #5051); one that does not is not
    // attributed to a guess, and is dropped unless the run has only one Worker.
    onEvents: (environment, root, batch) => {
      const traces: RequestTrace[] = [];
      for (const received of batch) {
        const { event } = received;
        if (event.event !== "request") continue;
        const worker = event.trace.worker ?? hub.soleWorker(root, environment);
        if (worker === undefined) continue;
        const safeWorker = worker.replace(/[:\s]/g, "_").slice(0, 128);
        traces.push({ ...event.trace, receivedAt: whenHappened(received), source: { kind: "production", environment, worker: safeWorker } });
      }
      if (traces.length > 0) recordProductionTraces(traces, vscode.Uri.file(root));
    },
    // Stop clears the production traces of that environment, with everything else it held (3.5).
    onCleared: (environment) => {
      clearProductionTraces(environment);
      if (environment === undefined) sampling.clear();
      else sampling.delete(environment);
    },
  });
  // What the sequence and timing pages say about the watch: sampling configured, apart from requests seen (5.5).
  setProductionInfoProvider(() => {
    const environments = hub.environments();
    return environments.length === 0
      ? undefined
      : {
          environments: environments.map((name) => {
            const deployed = hub.deployedSampling(name);
            return { name, sampling: sampling.get(name) ?? { kind: "absent" as const }, seen: hub.requestsSeen(name), ...(deployed !== undefined ? { deployed } : {}) };
          }),
        };
  });
  // The Problems entries, the lens and the tree (slice 2): all empty and hidden unless a watch holds data.
  problems.attach(hub);

  /** The status bar item exists exactly while a session does (4.3): its presence answers "is this
   *  streaming?". */
  function refreshStatus(): void {
    // Stop Watching Production is offered only while something is being watched.
    const watching = hub.active;
    if (watching !== lastWatching) {
      lastWatching = watching;
      void vscode.commands.executeCommand("setContext", "bynk.production.watching", watching);
    }
    if (!hub.active) {
      item?.dispose();
      item = undefined;
      roots.clear();
      return;
    }
    if (!item) {
      item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 96);
      item.name = "Bynk Production Watch";
      item.command = "bynk.production.menu";
    }
    const status = describeStatus(hub.summary());
    item.text = status.text;
    item.tooltip = status.tooltip;
    item.backgroundColor = status.warn ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
    // A screen reader hears the words, not the codicon.
    item.accessibilityInformation = { label: `${status.text.replace(/\$\([a-z-]+\)\s*/g, "")}. Activate for the menu.`, role: "button" };
    item.show();
  }

  function announce(n: Notice): void {
    const text = `Bynk: ${noticeText(n)}`;
    if (n.kind === "failed") {
      void vscode.window.showErrorMessage(text, "Open in a terminal", "Show details").then((choice) => {
        if (choice === "Open in a terminal") void vscode.commands.executeCommand("bynk.tailLogs", terminalPreset(n.environment, n.context));
        else if (choice === "Show details") showDetails(n.environment);
      });
    } else {
      void vscode.window.showInformationMessage(text);
    }
  }

  /** What **Open in a terminal** asks `bynk.tailLogs` for: the same environment and Worker, so it does not ask again. */
  function terminalPreset(environment: string, ctx: string | undefined): { environment: string; context?: string } {
    return ctx !== undefined ? { environment, context: ctx } : { environment };
  }

  /** A failed start's stderr, shown only on request and not written anywhere (P5). */
  function showDetails(environment: string): void {
    const info = hub.failure(environment);
    const lines = info?.stderr ?? [];
    void vscode.window.showInformationMessage(
      `Bynk: what \`bynk tail\` said for ${environment}`,
      { modal: true, detail: lines.length > 0 ? lines.join("\n") : "It printed nothing." },
    );
  }

  /** The deployed Worker names `bynk.deploy.lock` records for this watch, for the modal (P9). */
  async function recordedWorkers(root: vscode.Uri, environment: string, ctxs: readonly string[] | undefined): Promise<string[]> {
    let text: string | undefined;
    try {
      text = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "bynk.deploy.lock")));
    } catch {
      text = undefined;
    }
    const view = readLedger(text, environment);
    const named = ctxs ?? [];
    if (view.kind !== "read" || !view.env) return [...named];
    const keys = named.map((c) => c.replace(/\./g, "-"));
    const records = view.env.workers.filter((w) => w.deployed && (ctxs === undefined || keys.includes(w.worker)));
    const names = records.map((w) => w.script ?? w.worker);
    return names.length > 0 ? names : [...named];
  }

  /** The manifest's text, read-only; `undefined` when there is none. */
  async function readManifest(root: vscode.Uri): Promise<string | undefined> {
    try {
      return new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "bynk.toml")));
    } catch {
      return undefined;
    }
  }

  /** Open `bynk.toml` at the environment's `[deploy.environments.<env>]` table (a lexical scan, in the
   *  workspace's own manifest: never a path outside it). The extension does not edit it. */
  async function openSampling(environment: unknown): Promise<void> {
    const root = await findProjectRoot();
    if (!root || typeof environment !== "string") return;
    const text = await readManifest(root);
    const read = readTraceSample(text ?? "", environment);
    const editor = await vscode.window.showTextDocument(vscode.Uri.joinPath(root, "bynk.toml"), { preview: false });
    if (read.headerLine !== undefined) {
      const at = new vscode.Position(read.headerLine, 0);
      editor.selection = new vscode.Selection(at, at);
      editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenter);
    } else {
      void vscode.window.showInformationMessage(
        `Bynk: bynk.toml has no [deploy.environments.${environment}] table. Add \`trace_sample = 0.01\` under it (it takes effect at the next \`bynk deploy --env ${environment}\`).`,
      );
    }
  }

  async function watch(preset?: Preset, opts: { traces?: boolean } = {}): Promise<{ started: boolean }> {
    const root = await findProjectRoot();
    if (!root) {
      void vscode.window.showErrorMessage("Bynk: no bynk.toml found in the workspace.");
      return { started: false };
    }
    // Whether another environment of this project may be watched alongside one that already is depends on
    // the `bynk` installed (bynk-lang/bynk#5112), so it is read before anything is asked.
    overlappingRuns = runsMayOverlap(await bynkVersionOutput(root.fsPath));
    const room = hub.canStart(root.fsPath);
    if (!room.ok) {
      void vscode.window.showInformationMessage(`Bynk: ${room.reason}`);
      return { started: false };
    }
    const environment =
      typeof preset?.environment === "string"
        ? preset.environment
        : await pickEnvironment(root, { placeHolder: "Which deployed environment should be watched?", recordedOnly: true });
    if (!environment) return { started: false };
    // Where runs may overlap, only the same environment is refused, and that is known only now.
    const roomHere = hub.canStart(root.fsPath, environment);
    if (!roomHere.ok) {
      void vscode.window.showInformationMessage(`Bynk: ${roomHere.reason}`);
      return { started: false };
    }

    // The Workers of a project are one run per environment (3.1): `bynk tail --context a,b` builds once and
    // follows each. On a `bynk` older than #5112 a second run would delete the first one's build directory.
    // A group is one choice.
    const asked = [...(typeof preset?.context === "string" ? [preset.context] : []), ...(Array.isArray(preset?.contexts) ? preset.contexts.filter((c): c is string => typeof c === "string") : [])];
    let ctxs: string[] | undefined;
    if (asked.length > 0) {
      // A group member finds no Worker of its own (`bynk tail` has no `--worker`): it is the group's
      // key that is tailed, as for Tail Deployed Logs, and the user is told so.
      const groups = await readWorkerGroups(root);
      const resolvedAll = asked.map((name) => ({ name, resolved: resolveWatchContext(name, groups) }));
      for (const { name, resolved } of resolvedAll) {
        if (resolved.member) {
          void vscode.window.showInformationMessage(`Bynk: ${name} is in the Worker group \`${resolved.context}\`, which runs as one Worker, so it is the group that is watched.`);
        }
      }
      ctxs = [...new Set(resolvedAll.map((r) => r.resolved.context))];
    } else {
      const choices = workerScopes(await projectContexts(root), await readWorkerGroups(root));
      if (choices.length > 1) {
        const picked = await vscode.window.showQuickPick(
          choices.map((c) => ({ label: c.label, description: c.description, value: c.value })),
          { placeHolder: "Which Workers should be watched? Tick one or more.", canPickMany: true },
        );
        if (!picked || picked.length === 0) return { started: false };
        ctxs = picked.map((c) => c.value);
      }
    }

    const current = settings();
    // The limit is checked before the consent modal, so nobody agrees to a watch that is then refused.
    if (ctxs !== undefined && ctxs.length > current.maxWorkers) {
      void vscode.window.showInformationMessage(`Bynk: ${ctxs.length} Workers were chosen and \`bynk.production.maxWorkers\` is ${current.maxWorkers}. Each is a \`wrangler tail\` process and one of the Worker's 10 live-log slots; choose fewer, or raise the setting.`);
      return { started: false };
    }
    // What the manifest configures for sampling (known for the pages' note whichever command started it).
    const manifest = await readManifest(root);
    const read = readTraceSample(manifest ?? "", environment);
    let samplingLine: string | undefined;
    if (opts.traces) {
      const check = tracesPrecheck({ environment, sampling: read.sampling, status: current.status });
      if (check.kind === "status") {
        void vscode.window.showInformationMessage(`Bynk: ${check.message}`);
        return { started: false };
      }
      if (check.kind === "no-sampling") {
        // Exceptions still arrive, so the watch can go on; the user chooses.
        const choice = await vscode.window.showInformationMessage(`Bynk: ${check.message}`, "Watch anyway", "Open bynk.toml");
        if (choice === "Open bynk.toml") {
          await openSampling(environment);
          return { started: false };
        }
        if (choice !== "Watch anyway") return { started: false };
      } else {
        samplingLine = check.line;
      }
    }
    if (current.confirmStart) {
      const text = consentText({ environment, workers: await recordedWorkers(root, environment, ctxs), idleMinutes: current.idleMinutes, ...(samplingLine ? { samplingLine } : {}) });
      const choice = await vscode.window.showWarningMessage(text.message, { modal: true, detail: text.detail }, "Watch");
      if (choice !== "Watch") return { started: false };
    }

    const request: WatchRequest = { root: root.fsPath, environment, ...(ctxs !== undefined ? { contexts: ctxs } : {}) };
    const result = hub.start(request);
    if (!result.ok) {
      void vscode.window.showErrorMessage(`Bynk: cannot watch production: ${result.reason}`);
      return { started: false };
    }
    roots.add(root.fsPath);
    sampling.set(environment, read.sampling);
    return { started: true };
  }

  /** The status bar's menu: stop one environment or all, and the details of what happened. */
  async function menu(): Promise<void> {
    const summary = hub.summary();
    const live = summary.sessions.filter((s) => s.state !== "stopped");
    if (live.length === 0) return;
    const environments = [...new Set(live.map((s) => s.environment))];
    type Pick = vscode.QuickPickItem & { run: () => unknown };
    const picks: Pick[] = [{ label: "$(debug-stop) Stop watching production", description: "all environments", run: () => hub.stop() }];
    if (environments.length > 1) {
      for (const environment of environments) {
        picks.push({ label: `$(debug-stop) Stop watching ${environment}`, run: () => hub.stop(environment) });
      }
    }
    for (const s of live.filter((x) => x.state === "failed")) {
      picks.push({ label: `$(terminal) Open ${s.environment} in a terminal`, description: "where Wrangler can log in", run: () => vscode.commands.executeCommand("bynk.tailLogs", terminalPreset(s.environment, s.context)) });
      picks.push({ label: `$(info) Show what bynk said for ${s.environment}`, run: () => showDetails(s.environment) });
    }
    picks.push({
      label: "$(graph) Show streaming status",
      run: () =>
        vscode.window.showInformationMessage(
          `Bynk: ${describeStatus(summary).tooltip.replace(/\n/g, " ")} Dropped here: ${summary.oversized} oversized, ${summary.overQueue} over the queue.`,
          { modal: true },
        ),
    });
    const chosen = await vscode.window.showQuickPick(picks, { placeHolder: "Production watch" });
    if (chosen) await chosen.run();
  }

  context.subscriptions.push(
    registerLocalCommand("bynk.production.watch", (preset?: Preset) => watch(preset)),
    registerLocalCommand("bynk.production.watchTraces", (preset?: Preset) => watch(preset, { traces: true })),
    registerLocalCommand("bynk.production.openSampling", (environment?: unknown) => openSampling(environment)),
    registerLocalCommand("bynk.production.stop", () => hub.stop()),
    registerLocalCommand("bynk.production.menu", () => menu()),
    // Test seams (not contributed): what the hub holds, and where the extension's log folder is.
    registerLocalCommand("bynk._productionSummary", () => ({ ...hub.summary(), hasStatusItem: item !== undefined })),
    registerLocalCommand("bynk._productionLogDir", () => context.logUri.fsPath),
    // Closing the project folder ends its watch (3.1).
    vscode.workspace.onDidChangeWorkspaceFolders((e) => {
      for (const removed of e.removed) {
        const gone = removed.uri.fsPath;
        if ([...roots].some((r) => r === gone || isInside(gone, r))) void hub.stop();
      }
    }),
    // The window closing, or the extension being disabled: every child is signalled.
    { dispose: () => hub.dispose() },
  );
}
