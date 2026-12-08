// #226: the vscode side of `workerSizeCore.ts`: the size history in workspace
// state and the status bar item. **Bynk: Measure Worker Sizes** (`workerSizesMeasure.ts`) is the deploy
// body's (#333 slice 3): this module is the shell, which stays in the core because the status bar item
// shows the last measurement from workspace state at start-up, and the deployment diagram and the
// Environments view read the store from separate bundles.
//
// The extension never measures a bundle (Wrangler bundles further, so the numbers
// would be wrong) and never runs `bynk` for sizes on its own when a folder opens.
// Sizes come from `bynk` runs that are already made, the deploy plan (Show Deploy
// Plan, Check Deploy Readiness, Deploy), or from the explicit command, which runs
// `bynk build --target workers --format json`. What the status bar shows is the
// last measurement, kept in workspace state, so it is there on the next start.

import * as vscode from "vscode";
import { registerLocalCommand } from "./virtualWorkspace";

import type { DeployTarget, PlanRunOutcome } from "./deployPlan";
import { sizesToRecord } from "./deployPlan";
import {
  readHistory,
  recordSnapshot,
  scopeKey,
  statusModel,
  type ScopeHistory,
  type SizeHistory,
  type WorkerSize,
} from "./workerSizeCore";

const STATE_KEY = "bynk.workerSizes.v1";
export const MEASURE_COMMAND = "bynk.measureWorkerSizes";

/** Module-wide, so a view registered before the store exists can still listen. */
const changed = new vscode.EventEmitter<void>();

export class WorkerSizeStore implements vscode.Disposable {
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
export function recordPlanSizes(root: vscode.Uri, target: DeployTarget, outcome: PlanRunOutcome): void {
  const toRecord = sizesToRecord(root.fsPath, target, outcome); // a plan for one context or Worker is a subset: not recorded
  if (toRecord) store?.record(toRecord.scope, toRecord.workers);
}

/** The sizes the Environments view shows for an environment of `root`. */
export function sizesFor(root: vscode.Uri | undefined, environment: string): { history: ScopeHistory } | undefined {
  const history = root ? store?.forEnvironment(root.fsPath, environment) : undefined;
  return history ? { history } : undefined;
}

/** The store `registerWorkerSizes` made, for the measure command (the deploy body). */
export function workerSizeStore(): WorkerSizeStore | undefined {
  return store;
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
    // Test seam (not contributed): what the status bar would show.
    registerLocalCommand("bynk._workerSizesSnapshot", () => {
      const latest = sizes.latest();
      return latest ? statusModel(latest.history, scopeLabel(latest.key)) : undefined;
    }),
  );
  render(); // from workspace state alone: nothing is run
}
