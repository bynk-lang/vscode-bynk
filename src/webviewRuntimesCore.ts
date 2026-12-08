// #333, slice 10: the scripts a webview page needs loaded before its own bundle.
//
// Three scripts under `out/` are shared by the pages instead of being bundled into each:
//   - `elk.js`              ELK, the layout engine (sets `globalThis.__BYNK_ELK__`);
//   - `runtime-diagram.js`  the diagram engine, `src/diagram/*` and the modules only it needs
//                           (sets `globalThis.__BYNK_DIAGRAM__`);
//   - `runtime-markdown.js` `markdown-it` and its dependencies (sets `globalThis.__BYNK_MARKDOWN_IT__`).
//
// `scripts/build.mjs` works out which of them each page imports and refuses to build when this table
// disagrees, so a page and its host cannot drift apart. Every host gets the table through
// `renderWebviewHtml` (and `modelDiffHtml`), which load the scripts, with the host's own nonce, before the
// page. A page whose script did not load shows an error in place of the view (see `runtimeGuard` in
// `scripts/build.mjs`), so a missing script never leaves a blank panel.
//
// Pure: no `vscode`.

export type Runtime = "elk" | "diagram" | "markdown";

/** The built script for each runtime, under `out/`. Their order here is the load order. */
export const RUNTIME_SCRIPTS: Readonly<Record<Runtime, string>> = {
  elk: "elk.js",
  diagram: "runtime-diagram.js",
  markdown: "runtime-markdown.js",
};

/** The runtimes each page (`out/<file>`) takes from a global rather than bundling. A page missing here
 *  needs none. */
export const PAGE_RUNTIMES: Readonly<Record<string, readonly Runtime[]>> = {
  "architecture.js": ["elk", "diagram"],
  "component.js": ["elk", "diagram"],
  "contractDiff.js": [],
  "deployment.js": ["elk", "diagram"],
  "docview.js": ["markdown"],
  "domain.js": ["elk", "diagram"],
  "explainview.js": ["markdown"],
  "model-diff.js": ["elk", "diagram"],
  "refinedExplorer.js": [],
  "sendRequest.js": [],
  "state.js": ["elk", "diagram"],
  "timing.js": ["diagram"],
  "webview.js": ["diagram"],
  "wireContract.js": [],
};

const ORDER = Object.keys(RUNTIME_SCRIPTS) as Runtime[];

/** The scripts to load before a page's own, in load order (file names under `out/`). `page` is the page's
 *  file name, such as `"architecture.js"`. */
export function runtimeScriptsFor(page: string): string[] {
  const needs = PAGE_RUNTIMES[page] ?? [];
  return ORDER.filter((r) => needs.includes(r)).map((r) => RUNTIME_SCRIPTS[r]);
}

/** The URLs of the scripts to load before the page at `scriptUrl`: they sit beside it under `out/`. */
export function runtimeUrlsFor(scriptUrl: string): string[] {
  const cut = scriptUrl.search(/[?#]/);
  const base = cut < 0 ? scriptUrl : scriptUrl.slice(0, cut);
  const slash = base.lastIndexOf("/");
  return runtimeScriptsFor(base.slice(slash + 1)).map((name) => base.slice(0, slash + 1) + name);
}
