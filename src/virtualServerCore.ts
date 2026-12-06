// #272: which language server serves which workspace folders. Desktop VS Code runs
// the local `bynk-lsp` for `file:` folders, as before, and the wasm worker server of
// the web build (src/web/server.ts) for virtual folders (GitHub Repositories, ...), so
// a virtual folder gets the same diagnostics, hover and completion as on vscode.dev.
// These are the pure decisions; the `vscode` plumbing is in `virtualServer.ts` and the
// worker's host in `src/virtualServerHost.ts`.
//
// Mixed workspace (file and virtual folders together): the two servers run side by side,
// each for its own folders and documents. `bynk-lsp` keeps its `scheme: "file"` selector
// and never sees a virtual document; the wasm server's selector names only the virtual
// folders' schemes, and it reads only the virtual folders. `bynk` commands keep acting
// on the local folder and refuse the virtual one (virtualWorkspaceCore.ts).

import { allFoldersVirtual, isLocalScheme } from "./virtualWorkspaceCore";

export type ServerMode =
  /** No virtual folder (or no folder at all): only the local server, as before #272. */
  | "local"
  /** Every folder is virtual: only the wasm server. */
  | "virtual"
  /** Both kinds: the local server for the `file:` folders, the wasm server for the rest. */
  | "mixed";

export interface ServerPlan {
  mode: ServerMode;
  /** The URI schemes of the virtual folders, sorted, without repeats. */
  virtualSchemes: string[];
}

export function serverPlan(folderSchemes: readonly string[]): ServerPlan {
  const virtualSchemes = [...new Set(folderSchemes.filter((s) => !isLocalScheme(s)))].sort();
  const mode: ServerMode = virtualSchemes.length === 0 ? "local" : allFoldersVirtual(folderSchemes) ? "virtual" : "mixed";
  return { mode, virtualSchemes };
}

/** Whether the local `bynk-lsp` should start. */
export function startsLocalServer(plan: ServerPlan): boolean {
  return plan.mode !== "virtual";
}

/** Whether the wasm server should start. */
export function startsVirtualServer(plan: ServerPlan): boolean {
  return plan.virtualSchemes.length > 0;
}

/** The wasm server's document selector: Bynk documents under a virtual folder's scheme
 *  only, never `file`, so it cannot answer for what `bynk-lsp` serves. */
export function virtualDocumentSelector(plan: ServerPlan): { language: string; scheme: string }[] {
  return plan.virtualSchemes.map((scheme) => ({ language: "bynk", scheme }));
}

/** Whether a change of workspace folders needs a window reload: a server started at
 *  activation cannot be swapped for the other kind or retargeted at other schemes. */
export function planChangeNeedsReload(before: ServerPlan, now: ServerPlan): boolean {
  return before.mode !== now.mode || before.virtualSchemes.join(" ") !== now.virtualSchemes.join(" ");
}

export const RELOAD_MESSAGE =
  "Reload the window so Bynk's language features match the folders you opened: a local folder gets the local language server and a virtual folder (such as GitHub Repositories) gets the in-process one.";

/** What the worker needs on disk: the built worker server, its Node shim and the compiler. */
export interface WorkerAssets {
  server: boolean;
  shim: boolean;
  wasm: boolean;
}

/** `undefined` when everything is there. Otherwise the plain message to show, so a VSIX
 *  or a source build missing the web bundles fails closed and says so, not a vague
 *  failure when the first document opens. */
export function missingAssetsMessage(assets: WorkerAssets): string | undefined {
  const missing = [
    ...(assets.server ? [] : ["server.js"]),
    ...(assets.shim ? [] : ["node-worker.js"]),
    ...(assets.wasm ? [] : ["bynk_wasm_bg.wasm"]),
  ];
  return missing.length === 0
    ? undefined
    : `Bynk's language features for virtual folders need files this install lacks (${missing.join(", ")} under out/web/). Reinstall the extension, or build it with \`npm run build:web\`.`;
}

/** What the worker's `fetch` may read: exactly the one `file:` URL of the compiler it was
 *  given, so a worker can never read another file or reach the network. */
export function mayFetch(requested: string, wasmUrl: string): boolean {
  return wasmUrl.startsWith("file:") && requested === wasmUrl;
}

/** The status bar wording for a file served by the wasm server on desktop. */
export function desktopStatus(mode: ServerMode): { project: { text: string; tooltip: string }; single: { text: string; tooltip: string } } {
  const mixed = mode === "mixed" ? " The local folders in this workspace use the local `bynk-lsp`." : "";
  return {
    project: {
      text: "Bynk (virtual)",
      tooltip:
        "Bynk on a virtual folder: diagnostics, hover and completion across this project, from the WebAssembly compiler. " +
        "Clone the folder locally for navigation, rename, tests and debugging." +
        mixed,
    },
    single: {
      text: "Bynk (virtual, single-file)",
      tooltip:
        "This file isn't in a folder with a bynk.toml, so it is analysed on its own: names from other units aren't resolved, and their errors are hidden." +
        mixed,
    },
  };
}
