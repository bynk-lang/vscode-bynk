// #326: the VS Code side of a lazy feature (see `lazyFeatureCore.ts` for the rules).
//
// A feature's implementation is built as its own bundle, `out/features/<name>.js`
// (`scripts/lazy-features.mjs` lists them; `scripts/build.mjs` builds them), and
// loaded with `require` the first time it is needed: a command it contributes
// runs, or a document or notebook it serves opens. What stays eager is what
// VS Code needs before then: `package.json` contributions, the command ids
// (as proxies), context keys, status bar items and any provider VS Code asks
// for without a command; each stub says what it keeps.

import * as path from "node:path";
import * as vscode from "vscode";

import { LazyFeature, lazyFailureMessage } from "./lazyFeatureCore";

export interface LazyOptions<M> {
  /** The bundle's name: `out/features/<name>.js`. */
  name: string;
  /** What the user knows the feature as, for the failure message. */
  label: string;
  /** Every command id the feature's registration registers, `bynk._…` test seams included. */
  commands: readonly string[];
  /** Load the feature when a document in one of these languages is open or opens. */
  documentLanguages?: readonly string[];
  /** Load the feature when a notebook of one of these types is open or opens. */
  notebookTypes?: readonly string[];
  /** The feature's own registration, given its loaded module. */
  register(module: M): void;
}

const features = new Map<string, LazyFeature>();

/** The lazy features whose code has loaded, for the tests' seam (`bynk._lazyFeatures`). */
export function loadedLazyFeatures(): string[] {
  return [...features].filter(([, f]) => f.isLoaded).map(([name]) => name).sort();
}

let failureChannel: vscode.OutputChannel | undefined;

/** A failed load is an error the user sees, and the stack goes to the output channel. */
function reportFailure(context: vscode.ExtensionContext, label: string, stage: "load" | "register", error: unknown): void {
  if (!failureChannel) {
    failureChannel = vscode.window.createOutputChannel("Bynk Features");
    context.subscriptions.push(failureChannel, { dispose: () => (failureChannel = undefined) });
  }
  failureChannel.appendLine(`${label} (${stage}): ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  void vscode.window
    .showErrorMessage(lazyFailureMessage(label, stage, error), "Show Output", "Reload Window")
    .then((pick) => {
      if (pick === "Show Output") failureChannel?.show(true);
      else if (pick === "Reload Window") void vscode.commands.executeCommand("workbench.action.reloadWindow");
    });
}

/** Load a feature's bundle: `features/<name>.js` beside the running `extension.js`. */
export function requireFeature<M>(name: string): M {
  return require(path.join(__dirname, "features", `${name}.js`)) as M;
}

/** Register a feature's command proxies and triggers; its bundle loads on the first of them. */
export function lazyFeature<M>(context: vscode.ExtensionContext, options: LazyOptions<M>): LazyFeature {
  const feature = new LazyFeature(options.name, options.commands, {
    registerCommand: (id, run) => vscode.commands.registerCommand(id, run),
    load: () => requireFeature<M>(options.name),
    register: (module) => options.register(module as M),
    execute: (id, args) => vscode.commands.executeCommand(id, ...args),
    fail: (stage, error) => reportFailure(context, options.label, stage, error),
  });
  features.set(options.name, feature);
  context.subscriptions.push(feature.start(), { dispose: () => features.delete(options.name) });
  const trigger = (): void => void feature.ensureLoaded();
  const languages = new Set(options.documentLanguages ?? []);
  const types = new Set(options.notebookTypes ?? []);
  if (languages.size > 0) {
    context.subscriptions.push(vscode.workspace.onDidOpenTextDocument((d) => languages.has(d.languageId) && trigger()));
    if (vscode.workspace.textDocuments.some((d) => languages.has(d.languageId))) trigger();
  }
  if (types.size > 0) {
    context.subscriptions.push(vscode.workspace.onDidOpenNotebookDocument((n) => types.has(n.notebookType) && trigger()));
    if (vscode.workspace.notebookDocuments.some((n) => types.has(n.notebookType))) trigger();
  }
  return feature;
}
