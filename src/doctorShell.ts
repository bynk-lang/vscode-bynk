// #2095, #333 slice 7: what the rest of the extension calls to point at the doctor, kept in the core so
// a failing task or command can offer it without loading the doctor itself (`doctor.ts`, the body,
// which `lazyDoctor` loads when `bynk.doctor` first runs).

import * as vscode from "vscode";

import { targetTriple, userSuppliedBynk } from "./server";
import { bynkPath } from "./tasks";

/** A `bynk doctor --only` capability. */
export type Capability = "compile" | "test" | "deploy" | "editor" | "build";

/** Show `message` as an error with a "Run Doctor" action, scoped to `only`. */
export async function offerDoctor(message: string, only?: Capability): Promise<void> {
  const choice = await vscode.window.showErrorMessage(message, "Run Doctor");
  if (choice) await vscode.commands.executeCommand("bynk.doctor", only ? { only } : undefined);
}

/** The fixed message for a `bynk` that cannot be started at all, where the
 *  doctor (which runs through `bynk`) cannot help. */
export async function reportBynkNotFound(detail?: string): Promise<void> {
  const download = "Install Toolchain";
  const install = "Install Guide";
  const settings = "Open Settings";
  const choice = await vscode.window.showErrorMessage(
    `Bynk: could not run \`${bynkPath()}\`${detail ? ` (${detail})` : ""}. Install the Bynk toolchain, or point the \`bynk.bynkPath\` setting at the \`bynk\` executable.`,
    ...(targetTriple() && !userSuppliedBynk() ? [download] : []),
    install,
    settings,
  );
  if (choice === download) {
    void vscode.commands.executeCommand("bynk.installToolchain");
  } else if (choice === install) {
    void vscode.env.openExternal(vscode.Uri.parse("https://bynk-lang.org/book/introduction/install/"));
  } else if (choice === settings) {
    void vscode.commands.executeCommand("workbench.action.openSettings", "bynk.bynkPath");
  }
}
