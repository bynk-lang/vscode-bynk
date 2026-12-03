// #2101: plan-first deploy from the editor.
//
// **Bynk: Deploy…** picks an environment (from `bynk.deploy.lock`, or a new
// one) and a scope (the project, or one context), runs `bynk deploy --dry-run
// --format json`, and shows the plan: the upload order, what each context
// creates, reuses or sets, the required secrets, and any orphans. Its Deploy
// button runs the same `bynk deploy` in a terminal, without `--yes`, so the
// driver's own confirmation stays the final gate (DECISION A). **Bynk: Show
// Deploy Plan** is the preview alone and has no Deploy button. Both start with
// **Ready to deploy?** (#221, deployReadiness.ts), and Deploy's button is gated
// on it: a refusal `bynk` would make blocks it, a warning needs "Deploy anyway".
//
// The editor never offers `--prune` (DECISION B: orphans are shown with a
// "prune from a terminal" hint) and never reads, stores or prompts for a secret
// value (DECISION C: only a `--secrets-file` path is passed through). Both rules
// live in `deployArgs` (deployPlan.ts), the one place the arguments are built.

import * as vscode from "vscode";

import type { ApprovalState } from "./approveRequirements";
import type { WorkerGroup } from "./contextNames";
import type { LanguageClient } from "vscode-languageclient/node";

import { BynkNotFoundError, type BynkResult, findProjectRoot, projectContexts, runBynk } from "./cli";
import { isActionMessage, renderActionHtml } from "./cliView";
import {
  type PlanOutcome,
  DeployTarget,
  deployArgs,
  lockEnvironments,
  planOutcome,
  settledState,
  tailArgs,
  validContextName,
  PLAN_CSS,
  renderPlanHtml,
  validEnvironmentName,
} from "./deployPlan";
import { DeployReadiness, runPlanReadOnly } from "./deployReadiness";
import { recordPlanSizes } from "./workerSizes";
import { reportBynkNotFound } from "./doctor";
import { bynkPath } from "./tasks";
import { type ReadinessReport, verdictLine } from "./deployReadinessCore";
import type { ViewRefresh } from "./viewRefresh";
import { resolveScope, workerScopes } from "./workerGroups";
import { readWorkerGroups } from "./workerGroupsStore";

interface PlanState {
  root: vscode.Uri;
  target: DeployTarget;
  canDeploy: boolean;
  /** #221: the readiness verdict to show above the plan. */
  readiness?: ReadinessReport;
}

export function registerDeploy(
  context: vscode.ExtensionContext,
  approvals: ApprovalState,
  hub: ViewRefresh,
  client: () => LanguageClient | undefined,
): void {
  const view = new DeployView(approvals, new DeployReadiness(hub, client));
  context.subscriptions.push(
    view,
    // #221: the check on its own, for a chosen environment.
    vscode.commands.registerCommand("bynk.checkDeployReadiness", (preset?: Preset) => view.checkReadiness(preset)),
    // Test seam (not contributed): the report for a target, without the panel.
    vscode.commands.registerCommand("bynk._deployReadiness", async (preset?: Preset) => {
      const root = await findProjectRoot();
      if (!root || typeof preset?.environment !== "string") return undefined;
      const groups = await readWorkerGroups(root);
      const scope = presetScope(preset, groups, "deploy");
      return (await view.readiness.check(root, { environment: preset.environment, ...scope }))?.report;
    }),
    vscode.commands.registerCommand("bynk.deploy", (preset?: Preset) => view.start(true, preset)),
    vscode.commands.registerCommand("bynk.showDeployPlan", (preset?: Preset) => view.start(false, preset)),
    vscode.commands.registerCommand("bynk.tailLogs", (preset?: Preset) => tail(preset)),
  );
}

/** Command arguments that skip a picker, e.g. from a keybinding's `args`:
 *  `{ "environment": "staging", "context": "" }` (`""` is the whole project). */
interface Preset {
  environment?: string;
  context?: string;
  /** A Worker by its directory name: a `[deploy.workers.<key>]` group's key. A
   *  member named in `context` is turned into its group's Worker. */
  worker?: string;
}

/** The project root and the environment (from the preset, else the picker), or
 *  `undefined` when there is no project or the user cancelled. A preset that
 *  names an invalid environment or context is reported, not ignored. */
async function resolveEnvironment(
  preset: Preset | undefined,
  pick: (root: vscode.Uri) => Promise<string | undefined>,
): Promise<{ root: vscode.Uri; environment: string } | undefined> {
  const root = await findProjectRoot();
  if (!root) {
    void vscode.window.showErrorMessage("Bynk: no bynk.toml found in the workspace.");
    return undefined;
  }
  if (typeof preset?.environment === "string" && !validEnvironmentName(preset.environment)) {
    void vscode.window.showErrorMessage(
      `Bynk: ${JSON.stringify(preset.environment)} is not an environment name (no spaces, and not starting with \`-\`).`,
    );
    return undefined;
  }
  if (typeof preset?.worker === "string" && preset.worker && !validContextName(preset.worker)) {
    void vscode.window.showErrorMessage(`Bynk: ${JSON.stringify(preset.worker)} is not a Worker name (a context's \`commerce-orders\`, or a group's key).`);
    return undefined;
  }
  if (typeof preset?.context === "string" && preset.context && !validContextName(preset.context)) {
    void vscode.window.showErrorMessage(
      `Bynk: ${JSON.stringify(preset.context)} is not a context name (\`commerce.orders\` or \`commerce-orders\`).`,
    );
    return undefined;
  }
  const environment = typeof preset?.environment === "string" ? preset.environment : await pick(root);
  return environment === undefined ? undefined : { root, environment };
}

/** The deploy plan's one panel, the plan it shows and the output channel for a
 *  dry run the driver refused. */
class DeployView implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private state: PlanState | undefined;
  private output: vscode.OutputChannel | undefined;

  constructor(
    private readonly approvals: ApprovalState,
    readonly readiness: DeployReadiness,
  ) {}

  dispose(): void {
    this.readiness.dispose();
    this.panel?.dispose();
    this.output?.dispose();
  }

  async start(canDeploy: boolean, preset?: Preset): Promise<void> {
    const resolved = await resolveEnvironment(preset, pickEnvironment);
    if (!resolved) return;
    const { root, environment } = resolved;
    const groups = await readWorkerGroups(root);
    const scope = await scopeFor(root, groups, preset, "deploy");
    if (scope === undefined) return;
    const target: DeployTarget = { environment, ...scope };
    // #221: "Ready to deploy?" first (a fresh check: this is an explicit
    // request). Show Deploy Plan is a preview and always opens the plan, with the
    // verdict above it. Deploy… opens the plan when there is nothing to say, and
    // otherwise the readiness panel, with a way on to the plan.
    const entry = await this.readiness.checkWithProgress(root, target, true);
    if (!entry) return;
    const next: PlanState = { root, target, canDeploy, readiness: entry.report };
    if (!canDeploy || entry.report.verdict === "ready") {
      await this.showPlan(next, entry.plan);
      return;
    }
    await this.readiness.show({ root, target, canDeploy, continueTo: (plan) => this.showPlan(next, plan) });
  }

  /** #221: Bynk: Check Deploy Readiness, for a chosen environment and scope. */
  async checkReadiness(preset?: Preset): Promise<void> {
    const resolved = await resolveEnvironment(preset, pickEnvironment);
    if (!resolved) return;
    const { root, environment } = resolved;
    const groups = await readWorkerGroups(root);
    const scope = await scopeFor(root, groups, preset, "deploy");
    if (scope === undefined) return;
    const target: DeployTarget = { environment, ...scope };
    const next: PlanState = { root, target, canDeploy: false };
    await this.readiness.show({ root, target, canDeploy: false, continueTo: (plan) => this.showPlan(next, plan) }, true);
  }

  /** Run the dry run and show (or refresh) the plan view. */
  async showPlan(next: PlanState, prefetched?: PlanOutcome): Promise<void> {
    const args = deployArgs(next.target, "plan");
    let result;
    let cancelled = false;
    try {
      // The readiness check has just run this very dry run: show its answer.
      if (prefetched) result = undefined;
      else result = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: `Bynk: planning a deploy to ${next.target.environment}…`,
          cancellable: true,
        },
        (_progress, token) => {
          token.onCancellationRequested(() => (cancelled = true));
          return runPlanReadOnly(next.root, args, token);
        },
      );
    } catch (e) {
      if (e instanceof BynkNotFoundError) {
        await reportBynkNotFound();
      } else {
        void vscode.window.showErrorMessage(`Bynk: the deploy plan failed: ${String(e)}`);
      }
      return;
    }
    const outcome = prefetched ?? planOutcome(result as BynkResult, cancelled);
    if (!prefetched) recordPlanSizes(next.root, next.target.environment, outcome); // #226
    this.state = settledState(this.state, next, outcome);
    if (outcome.kind === "cancelled") return; // the user pressed Cancel
    if (outcome.kind === "failed") {
      // The driver refused before planning (contract skew, a cycle, a broken
      // pin, a build error…): its stderr says why and what to do. The view, if
      // open, keeps showing the last plan it had.
      const output = (this.output ??= vscode.window.createOutputChannel("Bynk Deploy"));
      output.clear();
      output.appendLine(`$ bynk ${args.join(" ")}`);
      output.append(outcome.detail);
      this.approvals.noteDriverOutput(next.root.fsPath, outcome.detail);
      const choice = await vscode.window.showErrorMessage(
        `Bynk: \`bynk deploy --dry-run\` could not plan a deploy to ${next.target.environment}.`,
        "Show Output",
      );
      if (choice) output.show();
      return;
    }
    const plan = outcome.plan;
    if (!this.panel) {
      const panel = (this.panel = vscode.window.createWebviewPanel("bynkDeployPlan", "Bynk Deploy Plan", vscode.ViewColumn.Active, {
        enableScripts: true,
      }));
      panel.onDidDispose(() => {
        this.panel = undefined;
        this.state = undefined;
      });
      panel.webview.onDidReceiveMessage((m: unknown) => {
        if (isActionMessage(m) && this.state) void this.onAction(m.action, this.state);
      });
    }
    const panel = this.panel;
    const title = `Bynk Deploy Plan: ${plan.environment}`;
    panel.title = title;
    panel.webview.html = renderActionHtml(
      panel.webview,
      title,
      renderPlanHtml(plan, {
        target: next.target,
        canDeploy: next.canDeploy,
        warnings: outcome.warnings,
        ...(next.readiness ? { readiness: { line: verdictLine(next.readiness), tone: next.readiness.verdict } } : {}),
      }),
      PLAN_CSS,
    );
    panel.reveal();
  }

  private async onAction(action: string, current: PlanState): Promise<void> {
    switch (action) {
      case "refresh":
        await this.showPlan(current);
        break;
      case "secretsFile": {
        const picked = await vscode.window.showOpenDialog({
          defaultUri: current.root,
          canSelectMany: false,
          openLabel: "Use as secrets file",
          title: "A dotenv-style NAME=value file for `bynk deploy --secrets-file`",
        });
        if (!picked?.[0]) return;
        // Only the path is kept: the driver reads the file, the editor never does.
        // The readiness line described the target without the file: drop it, not show it stale.
        await this.showPlan({ ...current, readiness: undefined, target: { ...current.target, secretsFile: picked[0].fsPath } });
        break;
      }
      case "readiness":
        await this.readiness.show(
          { root: current.root, target: current.target, canDeploy: current.canDeploy, continueTo: (plan) => this.showPlan(current, plan) },
          true,
        );
        break;
      case "deploy":
        if (current.canDeploy) await runDeploy(current, this.readiness, (plan) => this.showPlan(current, plan));
        break;
    }
  }
}

/** #2546: stream a deployed Worker's logs, stack frames at their `.bynk` lines.
 *  `bynk tail` runs in a terminal (it streams until stopped, and `wrangler tail`
 *  may ask the user to log in); an absolute `path:line:col` in it is clickable.
 *  Only environments recorded in `bynk.deploy.lock` have a Worker to tail. */
async function tail(preset?: Preset): Promise<void> {
  const resolved = await resolveEnvironment(preset, (r) =>
    pickEnvironment(r, { placeHolder: "Which deployed environment should be tailed?", recordedOnly: true }),
  );
  if (!resolved) return;
  const { root, environment } = resolved;
  // `bynk tail` follows one Worker; a project with several Workers must pick,
  // and `""` (Deploy's "whole project") is no pick. A Worker group is one
  // choice, and a member named alone is the group's Worker.
  const groups = await readWorkerGroups(root);
  let scope: { context?: string; worker?: string } | undefined = {};
  if (preset?.worker || preset?.context) {
    scope = presetScope(preset, groups, "tail");
  } else {
    const choices = workerScopes(await projectContexts(root), groups);
    if (choices.length > 1) {
      const picked = await vscode.window.showQuickPick(
        choices.map((c) => ({ label: c.label, description: c.description, scope: c })),
        { placeHolder: "Which Worker should be tailed?" },
      );
      if (!picked) return;
      scope = picked.scope.kind === "worker" ? { worker: picked.scope.value } : { context: picked.scope.value };
    }
  }
  // A missing or older `bynk` would only close the terminal at once, with no
  // reason shown: ask the driver first.
  try {
    const { code } = await runBynk(["tail", "--help"], root.fsPath);
    if (code !== 0) {
      void vscode.window.showErrorMessage(
        "Bynk: this `bynk` has no `tail` command. Bynk: Tail Deployed Logs needs v0.436.0 or newer; run Bynk: Install Toolchain to update.",
      );
      return;
    }
  } catch (e) {
    if (e instanceof BynkNotFoundError) await reportBynkNotFound();
    else void vscode.window.showErrorMessage(`Bynk: could not run \`bynk tail\`: ${String(e)}`);
    return;
  }
  openBynkTerminal(`Bynk Tail (${environment})`, root, tailArgs({ environment, ...scope }));
}

/** Run `bynk <args>` as a terminal's own process, so its prompts and streamed
 *  output are the user's to read. */
function openBynkTerminal(name: string, root: vscode.Uri, args: string[]): void {
  const terminal = vscode.window.createTerminal({
    name,
    cwd: root,
    shellPath: bynkPath(),
    shellArgs: args,
  });
  terminal.show();
}

/** Environments recorded in `bynk.deploy.lock` (`default` always first), then
 *  "New environment…". `undefined` when cancelled. */
async function pickEnvironment(
  root: vscode.Uri,
  opts: { placeHolder?: string; recordedOnly?: boolean } = {},
): Promise<string | undefined> {
  let recorded: string[] = [];
  try {
    const text = new TextDecoder().decode(
      await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "bynk.deploy.lock")),
    );
    recorded = lockEnvironments(text);
  } catch {
    /* no lock yet: nothing deployed */
  }
  if (opts.recordedOnly) {
    if (recorded.length === 0) {
      void vscode.window.showInformationMessage(
        "Bynk: bynk.deploy.lock records no deployed environment, so there is no Worker to tail. Deploy first.",
      );
      return undefined;
    }
    return (
      await vscode.window.showQuickPick(
        recorded.map((n) => ({ label: n, description: "recorded in bynk.deploy.lock" })),
        { placeHolder: opts.placeHolder },
      )
    )?.label;
  }
  const names = ["default", ...recorded.filter((n) => n !== "default")];
  const NEW = "$(add) New environment…";
  const picked = await vscode.window.showQuickPick(
    [
      ...names.map((n) => ({
        label: n,
        description: recorded.includes(n) ? "recorded in bynk.deploy.lock" : "not deployed yet",
      })),
      { label: NEW, description: "" },
    ],
    { placeHolder: opts.placeHolder ?? "Which environment should the deploy plan target?" },
  );
  if (!picked) return undefined;
  if (picked.label !== NEW) return picked.label;
  return vscode.window.showInputBox({
    prompt: "New environment name (`bynk deploy --env NAME`)",
    validateInput: (v) =>
      validEnvironmentName(v)
        ? undefined
        : "Use no spaces, and don't start with `-`.",
  });
}

/** The deploy scope a preset names: a Worker, or a context on its own Worker.
 *  A member of a group is the group's Worker (`bynk deploy --context` refuses
 *  it), and the user is told so. */
function presetScope(
  preset: Preset | undefined,
  groups: readonly WorkerGroup[],
  verb: "deploy" | "tail",
): { context?: string; worker?: string } {
  const name = preset?.worker || preset?.context;
  if (!name) return {};
  const resolved = resolveScope(name, groups);
  if (resolved.kind === "context") return { context: resolved.context };
  if (resolved.member) {
    void vscode.window.showInformationMessage(
      `Bynk: ${name} is in the Worker group \`${resolved.worker}\`, which runs as one Worker, so it is the group that ${verb === "deploy" ? "deploys" : "is tailed"}.`,
    );
  }
  return { worker: resolved.worker };
}

/** The scope of a deploy (or tail): from the preset, else the picker. `{}` is
 *  the whole project; `undefined` when cancelled. */
async function scopeFor(
  root: vscode.Uri,
  groups: readonly WorkerGroup[],
  preset: Preset | undefined,
  verb: "deploy" | "tail",
): Promise<{ context?: string; worker?: string } | undefined> {
  if (typeof preset?.worker === "string" || typeof preset?.context === "string") return presetScope(preset, groups, verb);
  return pickScope(root, groups);
}

/** The whole project, one Worker group or one context; `undefined` when
 *  cancelled. A project with one Worker skips the pick. A group is one choice:
 *  its members cannot be deployed alone. */
async function pickScope(
  root: vscode.Uri,
  groups: readonly WorkerGroup[],
): Promise<{ context?: string; worker?: string } | undefined> {
  const choices = workerScopes(await projectContexts(root), groups);
  if (choices.length <= 1) return {};
  const picked = await vscode.window.showQuickPick(
    [
      { label: "Whole project", description: "every Worker, in dependency order", scope: {} as { context?: string; worker?: string } },
      ...choices.map((c) => ({
        label: c.label,
        description: c.kind === "worker" ? `${c.description}; deploys as one Worker` : "this context alone; the contexts it calls must already be live",
        scope: (c.kind === "worker" ? { worker: c.value } : { context: c.value }) as { context?: string; worker?: string },
      })),
    ],
    { placeHolder: "What should the deploy cover?" },
  );
  return picked?.scope;
}

/** Run the real deploy in a terminal, with exactly the previewed arguments
 *  minus `--dry-run --format json`. `bynk` itself is the terminal's process, so
 *  its confirmation prompts are answered there. */
async function runDeploy(
  current: PlanState,
  readiness: DeployReadiness,
  showPlan: (plan: PlanOutcome | undefined) => Promise<void>,
): Promise<void> {
  const env = current.target.environment;
  // #221: a refusal `bynk` would itself make blocks the editor's Deploy; a
  // warning is the user's to accept, by name, with an explicit "Deploy anyway".
  const checked = await readiness.gate(current.root, current.target);
  if (!checked) return; // cancelled
  const { gate } = checked;
  if (gate.kind === "block") {
    const open = "Show Readiness";
    const choice = await vscode.window.showErrorMessage(
      `Bynk: deploying to "${env}" is blocked. bynk itself would refuse it: ${gate.failures.join("; ")}`,
      open,
    );
    if (choice === open) {
      await readiness.show({ root: current.root, target: current.target, canDeploy: true, continueTo: showPlan });
    }
    return;
  }
  const go = gate.kind === "confirm" ? "Deploy anyway" : `Open Terminal and Deploy`;
  const choice = await vscode.window.showWarningMessage(
    gate.kind === "confirm" ? `Deploy to "${env}" with warnings?` : `Deploy to "${env}"?`,
    {
      modal: true,
      detail:
        (gate.kind === "confirm" ? `Readiness warnings:\n- ${gate.warnings.join("\n- ")}\n\n` : "") +
        `This runs \`bynk ${deployArgs(current.target, "deploy").join(" ")}\` in a terminal. bynk asks you to confirm there before it creates anything or publishes a Worker.`,
    },
    go,
  );
  if (choice !== go) return;
  openBynkTerminal(`Bynk Deploy (${env})`, current.root, deployArgs(current.target, "deploy"));
}
