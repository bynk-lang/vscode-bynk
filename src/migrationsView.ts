// #2468: the State Migrations view — `bynk migrate status` in the Project
// sidebar, and a plan-first sweep.
//
// The tree node (projectTree.ts) reads this store: one `bynk migrate status
// --format json` per project, cached until a refresh (DECISION C: offline, the
// editor never reaches Cloudflare). **Bynk: Sweep State Migrations…** picks the
// environment and scope, shows the sweep plan, and its Sweep button asks for a
// typed confirmation when production is involved, then runs `bynk migrate
// sweep` in a terminal without `--yes`, so the driver's own prompt stays the
// final gate (DECISION B, as for deploy: ADR 0510). The plan is the driver's
// status report; the instance counts come from the account, so the driver
// prints them in the terminal before it asks.

import * as vscode from "vscode";
import { registerLocalCommand } from "./virtualWorkspace";

import { findProjectRoot } from "./cli";
import { isActionMessage, renderActionHtml } from "./cliView";
import { validContextName, validEnvironmentName } from "./deployPlan";
import { PLAN_CSS } from "./deployPlanView";
import { reportBynkNotFound } from "./doctorShell";
import {
  type ClassStatus,
  contextOf,
  isProductionEnvironment,
  renderSweepPlanHtml,
  sweepBlocker,
  sweepArgs,
  sweptEnvironments,
  type SweepTarget,
  typedConfirmation,
} from "./migrationsCore";
import { type MigrationsStore } from "./migrationsStore";
import { bynkPath } from "./tasks";
import { groupedSweepIssue } from "./workerGroups";
import { readWorkerGroups } from "./workerGroupsStore";
import { groupHolding, type WorkerGroup } from "./contextNames";

/** Command arguments that skip a picker, e.g. from a keybinding's `args`:
 *  `{ "environment": "staging", "context": "" }` (`""` is the whole project;
 *  an omitted `environment` sweeps every recorded environment). */
interface Preset {
  environment?: string;
  context?: string;
}

interface PlanState {
  root: vscode.Uri;
  target: SweepTarget;
  /** The environments the plan covers, fixed when it was shown. The sweep gates
   *  on these, never on a fresh status read, which could fail and fail open. */
  environments: string[];
}

export function registerMigrations(context: vscode.ExtensionContext, store: MigrationsStore): void {
  const view = new SweepView(store);
  // The store is the shell's to dispose (`projectTreeShell.ts`): the Project tree reads it without this body.
  context.subscriptions.push(
    view,
    registerLocalCommand("bynk.migrate.refresh", async () => {
      const roots = await migrationRoots();
      await Promise.all(roots.map((r) => store.refresh(r)));
    }),
    registerLocalCommand("bynk.migrate.sweep", (arg?: unknown) => view.startSweep(arg)),
  );
}

async function migrationRoots(): Promise<vscode.Uri[]> {
  const root = await findProjectRoot();
  return root ? [root] : [];
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

/** A tree node or command argument naming a project (`{ root }`), a class
 *  (`{ root, status: { class } }`), or a preset. */
function parseArg(arg: unknown): { root?: vscode.Uri; preset: Preset; cls?: string } {
  const a = (arg && typeof arg === "object" ? arg : {}) as Record<string, unknown>;
  const root = a.root instanceof vscode.Uri ? a.root : undefined;
  const preset: Preset = {};
  if (typeof a.environment === "string") preset.environment = a.environment;
  if (typeof a.context === "string") preset.context = a.context;
  const status = rec(a.status);
  return { root, preset, cls: typeof status.class === "string" ? status.class : undefined };
}

/** The whole project (`""`) or one context; `undefined` when cancelled. A
 *  project with one context skips the pick. */
async function pickScope(classes: ClassStatus[], groups: readonly WorkerGroup[]): Promise<string | undefined> {
  const names = [...new Set(classes.map((c) => contextOf(c.class)))].sort();
  if (names.length <= 1) return "";
  const picked = await vscode.window.showQuickPick(
    [
      { label: "Whole project", description: "every context's classes", context: "" },
      ...names.map((n) => ({
        label: n,
        description: groupHolding(n, groups) ? "in a Worker group: needs bynk-lang/bynk#3686" : "this context's classes alone",
        context: n,
      })),
    ],
    { placeHolder: "What should the sweep cover?" },
  );
  return picked?.context;
}

/** One environment, or `""` for every recorded one; `undefined` when cancelled. */
async function pickEnvironment(classes: ClassStatus[], target: SweepTarget): Promise<string | undefined> {
  const recorded = sweptEnvironments(classes, target);
  const ALL = "Every recorded environment";
  const picked = await vscode.window.showQuickPick(
    [
      { label: ALL, description: recorded.join(", ") || "none recorded", environment: "" },
      ...recorded.map((n) => ({
        label: n,
        description: "migrates but raises no floor unless it is the only environment recorded",
        environment: n,
      })),
    ],
    { placeHolder: "Which environment should the sweep cover?" },
  );
  return picked?.environment;
}

/** The sweep plan's one panel and the plan it shows. */
class SweepView implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private planned: PlanState | undefined;

  constructor(private readonly store: MigrationsStore) {}

  dispose(): void {
    this.panel?.dispose();
  }

  async startSweep(arg: unknown): Promise<void> {
    const parsed = parseArg(arg);
    const root = parsed.root ?? (await findProjectRoot());
    if (!root) {
      void vscode.window.showErrorMessage("Bynk: no bynk.toml found in the workspace.");
      return;
    }
    const state = await this.store.refresh(root);
    if (state.kind === "missing") {
      await reportBynkNotFound();
      return;
    }
    if (state.kind === "failed") {
      void vscode.window.showErrorMessage(
        `Bynk: \`bynk migrate status\` could not report: ${state.detail.split("\n")[0] || "no output"}`,
      );
      return;
    }
    const sweepBlock = sweepBlocker(state);
    if (sweepBlock) {
      void vscode.window.showErrorMessage(`Bynk: cannot sweep: ${sweepBlock}.`);
      return;
    }
    const classes = state.classes;
    if (classes.length === 0) {
      void vscode.window.showInformationMessage("Bynk: no agent classes are recorded in bynk.schema.lock; nothing to sweep.");
      return;
    }
    const { preset } = parsed;
    if (preset.environment !== undefined && !validEnvironmentName(preset.environment)) {
      void vscode.window.showErrorMessage(`Bynk: ${JSON.stringify(preset.environment)} is not an environment name.`);
      return;
    }
    if (preset.context && !validContextName(preset.context)) {
      void vscode.window.showErrorMessage(
        `Bynk: ${JSON.stringify(preset.context)} is not a context name (\`commerce.orders\` or \`commerce-orders\`).`,
      );
      return;
    }
    const groups = await readWorkerGroups(root);
    const scope = preset.context ?? (parsed.cls ? contextOf(parsed.cls) : await pickScope(classes, groups));
    if (scope === undefined) return;
    // The driver cannot yet sweep a Worker group's classes (bynk-lang/bynk#3686).
    const blocked = groupedSweepIssue(scope, classes.map((c) => contextOf(c.class)), groups);
    if (blocked) {
      void vscode.window.showWarningMessage(`Bynk: ${blocked}`);
      return;
    }
    const target: SweepTarget = { environments: [] };
    if (scope) target.context = scope;
    let environment: string | undefined = preset.environment;
    if (environment === undefined) {
      // A preset that names only a context sweeps every recorded environment.
      environment = preset.context !== undefined ? "" : await pickEnvironment(classes, target);
      if (environment === undefined) return; // cancelled
    }
    if (environment) target.environments = [environment];
    await this.showPlan({ root, target, environments: sweptEnvironments(classes, target) }, classes);
  }

  /** Show (or refresh) the sweep plan view. */
  async showPlan(input: PlanState, classes: ClassStatus[]): Promise<void> {
    const next = { ...input, environments: sweptEnvironments(classes, input.target) };
    this.planned = next;
    const confirmation = typedConfirmation(next.environments);
    if (!this.panel) {
      const panel = (this.panel = vscode.window.createWebviewPanel("bynkSweepPlan", "Bynk Sweep Plan", vscode.ViewColumn.Active, {
        enableScripts: true,
      }));
      panel.onDidDispose(() => {
        this.panel = undefined;
        this.planned = undefined;
      });
      panel.webview.onDidReceiveMessage((m: unknown) => {
        if (isActionMessage(m) && this.planned) void this.onAction(m.action, this.planned);
      });
    }
    const panel = this.panel;
    const title = `Bynk Sweep Plan: ${next.target.environments[0] ?? "all environments"}`;
    panel.title = title;
    panel.webview.html = renderActionHtml(
      panel.webview,
      title,
      renderSweepPlanHtml(classes, { target: next.target, confirmation }),
      PLAN_CSS,
    );
    panel.reveal();
  }

  private async onAction(action: string, current: PlanState): Promise<void> {
    if (action === "refresh") {
      const state = await this.store.refresh(current.root);
      const blocked = state.kind === "status" ? sweepBlocker(state) : undefined;
      if (state.kind === "status" && !blocked) {
        await this.showPlan(current, state.classes);
      } else if (blocked) {
        void vscode.window.showErrorMessage(`Bynk: the sweep plan could not be refreshed: ${blocked}.`);
      } else {
        // Keep the plan the user was looking at, but say why it is not refreshed.
        void vscode.window.showErrorMessage(
          `Bynk: the sweep plan could not be refreshed: ${state.kind === "failed" ? state.detail.split("\n")[0] : "bynk is not available"}`,
        );
      }
    } else if (action === "sweep") {
      await this.runSweep(current);
    }
  }

  /** The typed confirmation (production only), then a modal, then the terminal. */
  private async runSweep(current: PlanState): Promise<void> {
    const envs = current.environments;
    const phrase = typedConfirmation(envs);
    if (phrase) {
      const typed = await vscode.window.showInputBox({
        title: "Sweep production?",
        prompt: `This sweep touches ${envs.filter(isProductionEnvironment).join(", ")}. Type "${phrase}" to continue.`,
        validateInput: (v) => (v === phrase ? undefined : `Type ${phrase} exactly.`),
      });
      if (typed !== phrase) return;
    }
    const args = sweepArgs(current.target);
    const go = "Open Terminal and Sweep";
    const choice = await vscode.window.showWarningMessage(
      `Sweep ${envs.length > 0 ? envs.join(", ") : "the recorded environments"}?`,
      {
        modal: true,
        detail: `This runs \`bynk ${args.join(" ")}\` in a terminal. bynk lists the instances and asks you to confirm there before it changes anything on your Cloudflare account.`,
      },
      go,
    );
    if (choice !== go) return;
    const terminal = vscode.window.createTerminal({
      name: `Bynk Sweep (${envs.join(", ") || "all"})`,
      cwd: current.root,
      shellPath: bynkPath(),
      shellArgs: args,
    });
    terminal.show();
    // The lock may change when the run ends: refresh when the terminal closes.
    const sub = vscode.window.onDidCloseTerminal((t) => {
      if (t !== terminal) return;
      sub.dispose();
      this.store.invalidate();
    });
  }
}
