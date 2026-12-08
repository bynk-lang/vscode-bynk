// #2471, #333 slice 7: the part of "Show Compiled Output" VS Code asks for without a command: the
// `bynk-emitted:` document provider. A view's tab is restored with the window, and VS Code asks the provider
// for it; the views themselves are in the body (`emittedOutput.ts`, loaded when the command first runs), so
// with no body there is nothing to show and the document is empty, as it was after a reload before this
// split (a restored view had no entry then either). Loading the body would not change that, so it is not
// loaded for it.

import * as vscode from "vscode";

export const EMITTED_SCHEME = "bynk-emitted";
export const SHOW_COMPILED_OUTPUT = "bynk.showCompiledOutput";

/** What the body gives the provider: the text of an open view, and when it changes. */
export interface EmittedContent {
  onDidChange: vscode.Event<vscode.Uri>;
  text(uri: vscode.Uri): string;
}

export interface EmittedOutputShell {
  /** Serve the loaded body's views. */
  bind(body: EmittedContent): void;
}

export function registerEmittedOutputShell(context: vscode.ExtensionContext): EmittedOutputShell {
  let body: EmittedContent | undefined;
  const changed = new vscode.EventEmitter<vscode.Uri>();
  context.subscriptions.push(
    changed,
    vscode.workspace.registerTextDocumentContentProvider(EMITTED_SCHEME, {
      onDidChange: changed.event,
      provideTextDocumentContent: (uri) => body?.text(uri) ?? "",
    }),
  );
  return {
    bind: (b) => {
      body = b;
      context.subscriptions.push(b.onDidChange((uri) => changed.fire(uri)));
    },
  };
}
