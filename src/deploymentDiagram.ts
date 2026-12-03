// #265 (slice 2 of #219): "Bynk: Show Deployment Diagram" — a UML deployment
// view of what `bynk deploy` would create in one environment: Workers as nodes
// with their contexts, bindings and triggers, the service and queue edges
// between them, and the upload order.
//
// The plan is expensive and not read-only (it builds, may run Wrangler, and
// writes `bynk.schema.lock`), so it runs only when asked: the command, or the
// page's Refresh. It goes through `runPlanReadOnly`, which serialises plans with
// reverts and deploys and puts a committed lock back byte for byte. A workspace
// that is not trusted gets a message and nothing runs. The page is untrusted:
// it can post `refresh` and `error` and nothing else (`pageAction`).

import * as vscode from "vscode";

import { BynkNotFoundError, findProjectRoot } from "./cli";
import { pickEnvironment } from "./deploy";
import { deployArgs, planOutcomeKeepingPlan, validEnvironmentName } from "./deployPlan";
import { runPlanReadOnly } from "./deployReadiness";
import {
  failedPayload,
  pageAction,
  payloadForOutcome,
  planningPayload,
  RefreshGate,
  untrustedPayload,
  type DeploymentPayload,
} from "./deploymentDiagramCore";
import { allowLocalWork, registerLocalCommand } from "./virtualWorkspace";
import { getNonce, renderWebviewHtml } from "./webviewHost";
import { readWorkerGroups } from "./workerGroupsStore";
import type { DeploymentUpdate } from "./webview/deploymentTypes";

const VIEW_TYPE = "bynkDeploymentDiagram";
const TRUST_MESSAGE =
  "Bynk: trust this workspace first. Show Deployment Diagram compiles and bundles your project, so it does not run in a restricted workspace.";

export function registerDeploymentDiagram(context: vscode.ExtensionContext): void {
  let panel: vscode.WebviewPanel | undefined;
  let shown: DeploymentPayload | undefined;
  /** What Refresh re-plans: held by the host, never read from the page. */
  let target: { root: vscode.Uri; environment: string } | undefined;
  let output: vscode.OutputChannel | undefined;
  const gate = new RefreshGate();
  let latest = 0;
  /** The running plan's own cancellation: closing the panel stops the build. */
  let running: vscode.CancellationTokenSource | undefined;

  const post = (payload: DeploymentPayload, planning: boolean): void => {
    shown = payload;
    const update: DeploymentUpdate = { type: "deployment", payload, planning };
    void panel?.webview.postMessage(update);
  };

  const ensurePanel = (payload: DeploymentPayload): void => {
    const title = `Bynk: Deployment — ${payload.environment}`;
    if (panel) {
      panel.title = title;
      panel.reveal(undefined, true);
      return;
    }
    const created = (panel = vscode.window.createWebviewPanel(
      VIEW_TYPE,
      title,
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "out")],
      },
    ));
    created.onDidDispose(() => {
      panel = undefined;
      shown = undefined;
      target = undefined;
      latest++; // a plan still running has nowhere to land,
      running?.cancel(); // and is stopped, so it does not hold the queue
    });
    created.webview.onDidReceiveMessage((message: unknown) => {
      // The page is untrusted: default deny.
      const action = pageAction(message);
      if (!action) return;
      if (action.kind === "pageError") {
        (output ??= vscode.window.createOutputChannel("Bynk Deployment Diagram")).appendLine(`page error: ${action.text}`);
        return;
      }
      void refresh();
    });
    const initial: DeploymentUpdate = { type: "deployment", payload, planning: true };
    created.webview.html = renderWebviewHtml({
      webview: created.webview,
      vendorScriptUris: [created.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "out", "elk.js"))],
      scriptUri: created.webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "out", "deployment.js")),
      nonce: getNonce(),
      title: "Bynk: Deployment Diagram",
      globalName: "__BYNK_DEPLOYMENT__",
      payload: initial,
      bodyCss: DEPLOYMENT_PAGE_CSS,
    });
    created.reveal(vscode.ViewColumn.Beside, true);
  };

  /** Plan `environment` in `root` and show the answer. */
  const plan = async (root: vscode.Uri, environment: string): Promise<void> => {
    const ran = await gate.run(
      () => vscode.workspace.isTrusted,
      async () => {
        // Inside the gate: a refused (busy) request must not make the running plan's answer look stale.
        const mine = ++latest;
        target = { root, environment };
        ensurePanel(planningPayload(environment));
        post(planningPayload(environment), true);
        let payload: DeploymentPayload;
        try {
          const cts = (running = new vscode.CancellationTokenSource());
          let result: Awaited<ReturnType<typeof runPlanReadOnly>>;
          let cancelled: boolean;
          try {
            result = await vscode.window.withProgress(
              {
                location: vscode.ProgressLocation.Notification,
                title: `Bynk: planning the deployment diagram for ${environment}…`,
                cancellable: true,
              },
              (_progress, token) => {
                // Cancelling the notification, or closing the panel, stops the one run.
                token.onCancellationRequested(() => cts.cancel());
                return runPlanReadOnly(root, deployArgs({ environment }, "plan"), cts.token);
              },
            );
          } finally {
            cancelled = cts.token.isCancellationRequested;
            if (running === cts) running = undefined;
            cts.dispose();
          }
          const outcome = planOutcomeKeepingPlan(result, cancelled);
          payload = payloadForOutcome(outcome, environment, await readWorkerGroups(root), undefined, result.stderr);
        } catch (e) {
          payload =
            e instanceof BynkNotFoundError
              ? failedPayload(environment, e.message, true)
              : failedPayload(environment, `bynk could not make the plan: ${String(e)}`);
        }
        if (mine !== latest || !panel) return; // a newer plan, or the panel closed: drop this answer
        post(payload, false);
      },
    );
    if (ran === "busy") {
      void vscode.window.showInformationMessage("Bynk: a deployment plan is already running. Wait for it, or cancel it.");
    } else if (ran === "untrusted") {
      void vscode.window.showInformationMessage(TRUST_MESSAGE);
      if (panel) post(untrustedPayload(environment), false);
    }
  };

  const refresh = async (): Promise<void> => {
    // Trust is checked again here, when the request is handled, and a re-plan
    // names only what the host holds.
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showInformationMessage(TRUST_MESSAGE);
      if (target) post(untrustedPayload(target.environment), false);
      return;
    }
    if (!target || gate.busy) return;
    // A mixed workspace: the root must still be a local folder, as at the command.
    if (!allowLocalWork(target.root)) return;
    await plan(target.root, target.environment);
  };

  const show = async (preset?: unknown): Promise<DeploymentPayload | undefined> => {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showInformationMessage(TRUST_MESSAGE);
      return undefined;
    }
    const root = await findProjectRoot();
    if (!root) {
      void vscode.window.showErrorMessage("Bynk: no bynk.toml found in the workspace.");
      return undefined;
    }
    let environment: string | undefined;
    if (typeof preset === "string") {
      if (!validEnvironmentName(preset)) {
        void vscode.window.showErrorMessage(
          `Bynk: ${JSON.stringify(preset)} is not an environment name (no spaces, and not starting with \`-\`).`,
        );
        return undefined;
      }
      environment = preset;
    } else {
      environment = await pickEnvironment(root, { placeHolder: "Which environment should the deployment diagram show?" });
    }
    if (environment === undefined) return undefined;
    await plan(root, environment);
    return shown;
  };

  context.subscriptions.push(
    { dispose: () => panel?.dispose() },
    { dispose: () => output?.dispose() },
    registerLocalCommand("bynk.showDeploymentDiagram", (preset?: unknown) => show(preset)),
    // Not in package.json: what the open page was given, for the integration tests.
    vscode.commands.registerCommand("bynk._deploymentDiagram", () => shown),
  );
}

const DEPLOYMENT_PAGE_CSS = `
  .bynk-deploy-bar { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
  .bynk-deploy-notice, .bynk-deploy-entries, .bynk-deploy-orphans { margin: 8px 0; padding: 6px 10px; border-left: 3px solid var(--vscode-panel-border, currentColor); }
  .bynk-deploy-notice--refused, .bynk-deploy-notice--failed, .bynk-deploy-refusals { border-left-color: var(--vscode-editorError-foreground, red); }
  .bynk-deploy-notice--unavailable, .bynk-deploy-notice--untrusted, .bynk-deploy-notice--cancelled, .bynk-deploy-warnings { border-left-color: var(--vscode-editorWarning-foreground, orange); }
  .bynk-deploy-page h2 { font-size: 1em; margin: 0 0 4px; }
  .bynk-deploy-page ul { margin: 4px 0; padding-left: 20px; }
  .bynk-deploy-note { color: var(--vscode-descriptionForeground); margin: 2px 0; }
  .bynk-deploy-legend { margin-top: 10px; font-size: 0.9em; }
  .bynk-deploy-page button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; border-radius: 2px; padding: 2px 8px; cursor: pointer; }
  .bynk-deploy-page button:disabled { opacity: 0.5; cursor: default; }
`;
