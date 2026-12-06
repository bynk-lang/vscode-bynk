// #272: starts the wasm language server for virtual folders on desktop VS Code. The
// server's code is a lazy bundle (`out/features/virtualServer.js`, see
// `scripts/server-bundles.mjs`), required here only when a folder is virtual, so a
// local-only session never loads it. The decisions are in `virtualServerCore.ts`.

import * as vscode from "vscode";

import { requireFeature } from "./lazyFeature";
import type * as NodeHost from "./virtualServerHost";
import { planChangeNeedsReload, RELOAD_MESSAGE, serverPlan, startsVirtualServer } from "./virtualServerCore";

const currentPlan = () => serverPlan((vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.scheme));

/** Start the wasm server if a folder is virtual; resolves to whether it is running. A
 *  failure is reported once and logged, and leaves the virtual folder without a server
 *  (fail closed) rather than failing activation. */
export async function startVirtualServer(context: vscode.ExtensionContext, output: vscode.LogOutputChannel): Promise<boolean> {
  const plan = currentPlan();
  if (!startsVirtualServer(plan)) return false;
  try {
    const host = requireFeature<typeof NodeHost>("virtualServer");
    const server = await host.startNodeServer(context, output, plan);
    context.subscriptions.push({ dispose: () => void server.stop().catch((e) => output.warn(`[virtual] stopping the language server: ${e instanceof Error ? e.message : String(e)}`)) });
    output.appendLine(`[virtual] language server for ${plan.virtualSchemes.join(", ")} folders started (${plan.mode} workspace)`);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    output.appendLine(`[virtual] language server did not start: ${message}`);
    void vscode.window.showErrorMessage(`Bynk: ${message}`, "Show Output").then((pick) => pick && output.show(true));
    return false;
  }
}

/** Offer a reload when the folders change the plan. Registered for every activation,
 *  since a local-only window can gain a virtual folder and the reverse. */
export function watchServerPlan(context: vscode.ExtensionContext): void {
  const started = currentPlan();
  let asked = false;
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (asked || !planChangeNeedsReload(started, currentPlan())) return;
      asked = true;
      void vscode.window.showInformationMessage(RELOAD_MESSAGE, "Reload Window").then((choice) => {
        asked = false;
        if (choice) void vscode.commands.executeCommand("workbench.action.reloadWindow");
      });
    }),
  );
}
