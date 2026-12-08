// #226, #333 slice 3: **Bynk: Measure Worker Sizes**, the explicit `bynk build --target workers --format json`.
// The store and the status bar item it feeds are the shell (`workerSizes.ts`, in the core).

import * as vscode from "vscode";
import { registerLocalCommand } from "./virtualWorkspace";

import { BynkNotFoundError, findProjectRoot, runBynk } from "./cli";
import { reportBynkNotFound } from "./doctorShell";
import { budgetLine, budgets, parseBuildReport, rejectsFormatFlag, scopeKey, SIZES_NEED_NEWER_BYNK } from "./workerSizeCore";
import { type WorkerSizeStore, workerSizeStore } from "./workerSizes";

export function registerMeasureWorkerSizes(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    // The id `workerSizes.ts` gives the status bar item (`MEASURE_COMMAND`).
    registerLocalCommand("bynk.measureWorkerSizes", () => {
      const sizes = workerSizeStore();
      // The shell registers the store at start-up; without one there is nowhere to keep a measurement.
      if (!sizes) throw new Error("Worker size store not registered");
      return measure(sizes);
    }),
  );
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
