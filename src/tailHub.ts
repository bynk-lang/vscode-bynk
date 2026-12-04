// #223/#224 slice 1 (docs/design/production-observability.md, 3.1, 4.3 and 6): the editor side of the
// production watch: the commands, the consent modal (P1, P9, P10), the status bar item and its menu
// (P7), and the notices. The decisions are in `tailHubCore.ts`; this file only wires them to VS Code.
//
// Privacy (binding): nothing here writes a file, creates an OutputChannel or logs event content. A
// failed start's stderr is shown only when the user asks, in a modal message, not a document (an
// untitled document can be backed up to disk by hot exit).

import * as vscode from "vscode";

import { findProjectRoot, projectContexts, spawnBynk } from "./cli";
import { pickEnvironment } from "./deploy";
import { readLedger } from "./deploymentOverlayCore";
import { isInside } from "./pathInside";
import { registerProductionProblems, type ProductionErrorsUi } from "./tailProblems";
import { consentText, describeStatus, type Notice, noticeText, readSettings, resolveWatchContext, TailHubCore, type WatchRequest } from "./tailHubCore";
import { registerLocalCommand } from "./virtualWorkspace";
import { workerScopes } from "./workerGroups";
import { readWorkerGroups } from "./workerGroupsStore";

/** Command arguments that skip the pickers (a keybinding's `args`, a test). */
interface Preset {
  environment?: string;
  context?: string;
}

const settings = () => readSettings((key) => vscode.workspace.getConfiguration("bynk.production").get(key));

export function registerProductionWatch(context: vscode.ExtensionContext): void {
  let item: vscode.StatusBarItem | undefined;
  let lastWatching = false;
  void vscode.commands.executeCommand("setContext", "bynk.production.watching", false);
  const roots = new Set<string>();

  let problems: ProductionErrorsUi | undefined;
  const hub: TailHubCore = new TailHubCore({
    settings,
    spawn: (args, root) => spawnBynk(args, root),
    notify: (n) => announce(n),
    onChange: () => {
      refreshStatus();
      problems?.refresh();
    },
  });
  // The Problems entries, the lens and the tree (slice 2): all empty and hidden unless a watch holds data.
  problems = registerProductionProblems(context, hub);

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
  async function recordedWorkers(root: vscode.Uri, environment: string, ctx: string | undefined): Promise<string[]> {
    let text: string | undefined;
    try {
      text = new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "bynk.deploy.lock")));
    } catch {
      text = undefined;
    }
    const view = readLedger(text, environment);
    if (view.kind !== "read" || !view.env) return ctx ? [ctx] : [];
    const key = ctx?.replace(/\./g, "-");
    const records = view.env.workers.filter((w) => w.deployed && (key === undefined || w.worker === key));
    const names = records.map((w) => w.script ?? w.worker);
    return names.length > 0 ? names : ctx ? [ctx] : [];
  }

  async function watch(preset?: Preset): Promise<{ started: boolean }> {
    const root = await findProjectRoot();
    if (!root) {
      void vscode.window.showErrorMessage("Bynk: no bynk.toml found in the workspace.");
      return { started: false };
    }
    const room = hub.canStart();
    if (!room.ok) {
      void vscode.window.showInformationMessage(`Bynk: ${room.reason}`);
      return { started: false };
    }
    const environment =
      typeof preset?.environment === "string"
        ? preset.environment
        : await pickEnvironment(root, { placeHolder: "Which deployed environment should be watched?", recordedOnly: true });
    if (!environment) return { started: false };

    // One Worker per watch (3.1): `bynk tail` follows one, and a second process would degrade the
    // first one's frame mapping. A group is one choice.
    let ctx: string | undefined = typeof preset?.context === "string" ? preset.context : undefined;
    if (ctx !== undefined) {
      // A group member finds no Worker of its own (`bynk tail` has no `--worker`): it is the group's
      // key that is tailed, as for Tail Deployed Logs, and the user is told so.
      const resolved = resolveWatchContext(ctx, await readWorkerGroups(root));
      if (resolved.member) {
        void vscode.window.showInformationMessage(`Bynk: ${ctx} is in the Worker group \`${resolved.context}\`, which runs as one Worker, so it is the group that is watched.`);
      }
      ctx = resolved.context;
    } else {
      const choices = workerScopes(await projectContexts(root), await readWorkerGroups(root));
      if (choices.length > 1) {
        const picked = await vscode.window.showQuickPick(
          choices.map((c) => ({ label: c.label, description: c.description, value: c.value })),
          { placeHolder: "Which Worker should be watched? (one at a time)" },
        );
        if (!picked) return { started: false };
        ctx = picked.value;
      }
    }

    const current = settings();
    if (current.confirmStart) {
      const text = consentText({ environment, workers: await recordedWorkers(root, environment, ctx), idleMinutes: current.idleMinutes });
      const choice = await vscode.window.showWarningMessage(text.message, { modal: true, detail: text.detail }, "Watch");
      if (choice !== "Watch") return { started: false };
    }

    const request: WatchRequest = { root: root.fsPath, environment, ...(ctx !== undefined ? { context: ctx } : {}) };
    const result = hub.start(request);
    if (!result.ok) {
      void vscode.window.showErrorMessage(`Bynk: cannot watch production: ${result.reason}`);
      return { started: false };
    }
    roots.add(root.fsPath);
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
