// #2478, #333 slice 7: the Explorer decoration provider VS Code is told about at activation. What a file is
// decorated with (the owning context's badge, the failed-test tint, a contract break, a generated client) comes
// from a scan of the workspace's `.bynk` files and manifests and from watchers, all in the body
// (`fileDecorations.ts`).
//
// Can the shell answer without it? Not for a `.bynk` file, whose badge is the scan's. Not for any other file
// either: a generated client module can be at any path a manifest names, and only reading the manifests says
// which. So this shell loads the body at the first request VS Code makes, which is the Explorer's (or an editor
// tab's) first paint, and answers that one with no decoration; the body redraws every file when its first scan
// ends (it fires `onDidChangeFileDecorations` for all). It does not load the body again for each request
// afterwards: a body that cannot load is asked for once, and the shell answers "no decoration" from then on.
//
// What this saves is the body's code and its work at `activate()`, not the load itself: a window whose
// Explorer is never painted never loads it, and the first paint no longer waits on the scan's start.

import * as vscode from "vscode";

import type { FileDecorations } from "./fileDecorations";

export interface FileDecorationsShell {
  /** Connect the loaded body: its answers and its change events. */
  bind(body: FileDecorations): void;
  /** The body once it has loaded, for the test seam. */
  readonly body: FileDecorations | undefined;
}

/** Register the provider. `load` loads the body and says whether it did. */
export function registerFileDecorationsShell(context: vscode.ExtensionContext, load: () => Promise<boolean>): FileDecorationsShell {
  let body: FileDecorations | undefined;
  /** Asked once; a failure is not asked again (it is reported when it happens, not for every file). */
  let asked = false;
  const changed = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
  const provider: vscode.FileDecorationProvider = {
    onDidChangeFileDecorations: changed.event,
    provideFileDecoration: (uri) => {
      if (body) return body.provideFileDecoration(uri);
      if (!asked) {
        asked = true;
        void load();
      }
      return undefined;
    },
  };
  context.subscriptions.push(changed, vscode.window.registerFileDecorationProvider(provider));
  return {
    bind: (b) => {
      body = b;
      context.subscriptions.push(b.onDidChangeFileDecorations((e) => changed.fire(e)));
    },
    get body() {
      return body;
    },
  };
}
