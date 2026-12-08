// #2472, #333 slice 7: what VS Code asks of the dependencies without a command: the upgrade code lenses
// above a `bynk.toml`'s dependencies, and the Project view's row that opens the manifest. The commands
// (Add Dependency, Fetch, Publish, upgrade) and the lens provider's work are `dependencies.ts`, the body.
//
// The shell answers an empty list itself whenever the body could not add a lens: lenses switched off,
// not a manifest, not a local file. A manifest that could hold lenses loads the body (the first
// `bynk.toml` shown, with the lenses on) and asks it; it is not loaded on a refresh or a save.

import * as vscode from "vscode";

import { isManifestPath } from "./manifestSchema";
import { registerLocalCommand } from "./virtualWorkspace";
import type { UpgradeLensProvider } from "./dependencies";

/** The lenses the setting `bynk.dependencies.upgradeLenses` switches. */
export function upgradeLensesEnabled(): boolean {
  return vscode.workspace.getConfiguration("bynk").get<boolean>("dependencies.upgradeLenses", true);
}

export interface DependenciesShell {
  /** Connect the loaded body's provider: its answers and its change events. */
  bind(body: UpgradeLensProvider): void;
}

/** Register the lens provider for `bynk.toml` and the command that opens a manifest. `load` loads the body and
 *  says whether it did. */
export function registerDependenciesShell(context: vscode.ExtensionContext, load: () => Promise<boolean>): DependenciesShell {
  let body: UpgradeLensProvider | undefined;
  const changed = new vscode.EventEmitter<void>();
  const provider: vscode.CodeLensProvider = {
    onDidChangeCodeLenses: changed.event,
    provideCodeLenses: async (document) => {
      if (!upgradeLensesEnabled() || !isManifestPath(document.fileName) || document.uri.scheme !== "file") return [];
      if (!body && !(await load())) return [];
      return body ? body.provideCodeLenses(document) : [];
    },
  };
  context.subscriptions.push(
    changed,
    vscode.languages.registerCodeLensProvider({ pattern: "**/bynk.toml" }, provider),
    // The setting is read by the shell's answer too, so turning the lenses on or off redraws them with no body.
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("bynk.dependencies.upgradeLenses")) changed.fire();
    }),
    registerLocalCommand("bynk.dependencies.openManifest", async (root: vscode.Uri) => {
      await vscode.commands.executeCommand("vscode.open", vscode.Uri.joinPath(root, "bynk.toml"));
    }),
  );
  return {
    bind: (b) => {
      body = b;
      context.subscriptions.push(b.onDidChangeCodeLenses(() => changed.fire()));
    },
  };
}
