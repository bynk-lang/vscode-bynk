// #226: the vscode side of `workerSizeCore.ts`: the size history in workspace
// state, the status bar item, and **Bynk: Measure Worker Sizes**.
//
// The extension never measures a bundle (Wrangler bundles further, so the numbers
// would be wrong) and never runs `bynk` for sizes on its own when a folder opens.
// Sizes come from `bynk` runs that are already made, the deploy plan (Show Deploy
// Plan, Check Deploy Readiness, Deploy), or from the explicit command, which runs
// `bynk build --target workers --format json`. What the status bar shows is the
// last measurement, kept in workspace state, so it is there on the next start.

import * as vscode from "vscode";
import { registerLocalCommand } from "./virtualWorkspace";

import { BynkNotFoundError, findProjectRoot, runBynk } from "./cli";
import { reportBynkNotFound } from "./doctor";
import type { DeployTarget, PlanOutcome } from "./deployPlan";
import { planSizes } from "./deployPlan";
import {
  budgetLine,
  budgets,
  parseBuildReport,
  planScope,
  rejectsFormatFlag,
  readHistory,
  recordSnapshot,
  scopeKey,
  SIZES_NEED_NEWER_BYNK,
  statusModel,
  type ScopeHistory,
  type SizeHistory,
  type WorkerSize,
} from "./workerSizeCore";

const STATE_KEY = "bynk.workerSizes.v1";
export const MEASURE_COMMAND = "bynk.measureWorkerSizes";

/** Module-wide, so a view registered before the store exists can still listen. */
const changed = new vscode.EventEmitter<void>();

class WorkerSizeStore implements vscode.Disposable {
  readonly onDidChange = changed.event;

  constructor(private readonly state: vscode.Memento) {}

  private read(): SizeHistory {
    return readHistory(this.state.get<unknown>(STATE_KEY));
  }

  record(key: string, workers: WorkerSize[]): void {
    const next = recordSnapshot(this.read(), key, { at: Date.now(), workers });
    void Promise.resolve(this.state.update(STATE_KEY, next)).then(() => changed.fire());
  }

  /** The history to show for an environment of a project: its plan's sizes, else the last build's. */
  forEnvironment(root: string, environment: string): ScopeHistory | undefined {
    const all = this.read();
    return all[scopeKey(root, "plan", environment)] ?? all[scopeKey(root, "build")];
  }

  /** The most recently measured scope, for the status bar. */
  latest(): { key: string; history: ScopeHistory } | undefined {
    let best: { key: string; history: ScopeHistory } | undefined;
    for (const [key, history] of Object.entries(this.read())) {
      if (!best || history.latest.at > best.history.latest.at) best = { key, history };
    }
    return best;
  }

  dispose(): void {
    store = undefined;
  }
}

let store: WorkerSizeStore | undefined;

/** Keep the sizes a deploy plan came with (bynk v0.884.8 and later). A plan with none, or a failed one, records nothing. */
export function recordPlanSizes(root: vscode.Uri, target: DeployTarget, outcome: PlanOutcome): void {
  if (outcome.kind !== "plan") return;
  const scope = planScope(root.fsPath, target); // a plan for one context or Worker is a subset: not recorded
  const { measured } = planSizes(outcome.plan);
  if (scope && measured.length > 0) store?.record(scope, measured);
}

/** The sizes the Environments view shows for an environment of `root`. */
export function sizesFor(root: vscode.Uri | undefined, environment: string): { history: ScopeHistory } | undefined {
  const history = root ? store?.forEnvironment(root.fsPath, environment) : undefined;
  return history ? { history } : undefined;
}

export function onDidChangeWorkerSizes(listener: () => void): vscode.Disposable {
  return changed.event(listener);
}

function scopeLabel(key: string): string {
  const [root, scope] = key.split("|");
  const name = root.split(/[\\/]/).filter(Boolean).pop() ?? root;
  return `${name}, ${scope === "build" ? "last build" : `${scope.replace(/^plan:/, "")} plan`}`;
}

export function registerWorkerSizes(context: vscode.ExtensionContext): void {
  const sizes = new WorkerSizeStore(context.workspaceState);
  store = sizes;
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 96);
  item.name = "Bynk Worker size";
  item.command = MEASURE_COMMAND;

  const render = (): void => {
    const latest = sizes.latest();
    const model = latest ? statusModel(latest.history, scopeLabel(latest.key)) : undefined;
    if (!model || !latest) {
      item.hide();
      return;
    }
    item.text = `$(package) ${model.text}`;
    item.tooltip = model.tooltip.join("\n");
    item.backgroundColor =
      model.tone === "over"
        ? new vscode.ThemeColor("statusBarItem.errorBackground")
        : model.tone === "near"
          ? new vscode.ThemeColor("statusBarItem.warningBackground")
          : undefined;
    item.show();
  };

  context.subscriptions.push(
    sizes,
    item,
    sizes.onDidChange(render),
    registerLocalCommand(MEASURE_COMMAND, () => measure(sizes)),
    // Test seam (not contributed): what the status bar would show.
    registerLocalCommand("bynk._workerSizesSnapshot", () => {
      const latest = sizes.latest();
      return latest ? statusModel(latest.history, scopeLabel(latest.key)) : undefined;
    }),
  );
  render(); // from workspace state alone: nothing is run
}

/** Bynk: Measure Worker Sizes: an explicit `bynk build --target workers --format json`. */
async function measure(sizes: WorkerSizeStore): Promise<void> {
  if (!vscode.workspace.isTrusted) {
    void vscode.window.showWarningMessage("Bynk: Worker sizes are measured by building the project, which a workspace you have not trusted may not do.");
    return;
  }
  const root = await findProjectRoot();
  if (!root) {
    void vscode.window.showInformationMessage("Bynk: open a Bynk project (one with a bynk.toml) to measure its Workers.");
    return;
  }
  let result;
  try {
    result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Bynk: building to measure Worker sizes…", cancellable: true },
      (_progress, token) => runBynk(["build", "--target", "workers", "--format", "json"], root.fsPath, token),
    );
  } catch (e) {
    if (e instanceof BynkNotFoundError) await reportBynkNotFound();
    else void vscode.window.showErrorMessage(`Bynk: could not measure Worker sizes: ${String(e)}`);
    return;
  }
  if (result.code === null) return; // cancelled: the user asked for that
  const parsed = result.code === 0 ? parseBuildReport(result.stdout) : undefined;
  if (!parsed) {
    if (rejectsFormatFlag(result.stderr)) {
      void vscode.window.showInformationMessage(`Bynk: no Worker sizes: ${SIZES_NEED_NEWER_BYNK}.`);
      return;
    }
    const first = (result.stderr || result.stdout).split("\n").find((l) => l.trim() !== "")?.trim() ?? "no reason given";
    void vscode.window.showErrorMessage(`Bynk: the build failed, so no Worker sizes: ${first}`);
    return;
  }
  if (parsed.kind === "none") {
    void vscode.window.showInformationMessage(`Bynk: no Worker sizes: ${parsed.reason}.`);
    return;
  }
  sizes.record(scopeKey(root.fsPath, "build"), parsed.workers);
  const top = budgets(parsed.workers)[0];
  const missing = parsed.unmeasured.length > 0 ? ` No size for ${parsed.unmeasured.join(", ")}.` : "";
  const text = `Bynk: ${budgetLine(top)}.${missing}`;
  if (top.state === "over") void vscode.window.showWarningMessage(`${text} Over the limit: Cloudflare refuses the Worker.`);
  else void vscode.window.showInformationMessage(text);
}
