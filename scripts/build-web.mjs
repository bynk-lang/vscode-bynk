// Build the web extension (#2102): the browser entry (`out/web/extension.js`),
// its language-server worker (`out/web/server.js`), and the `bynk-wasm` module
// the worker fetches (`out/web/bynk_wasm_bg.wasm`).
//
// The wasm glue + module come from `npm run fetch:wasm`, which downloads
// them from the pinned compiler release into `wasm/` (gitignored). They are a
// build artefact, never committed, the same as the playground's `src/vendor/`.
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";

import * as esbuild from "esbuild";

const root = new URL("..", import.meta.url).pathname;
const glue = `${root}wasm/bynk_wasm.js`;
const module = `${root}wasm/bynk_wasm_bg.wasm`;

if (!existsSync(glue) || !existsSync(module)) {
  console.error(
    "build:web needs the bynk-wasm glue in wasm/. Run `npm run fetch:wasm` first.",
  );
  process.exit(1);
}

const minify = process.env.BYNK_WEB_NO_MINIFY !== "1";
const common = {
  absWorkingDir: root,
  bundle: true,
  platform: "browser",
  target: "es2022",
  minify,
  sourcemap: !minify,
};

// The extension host loads the browser entry as CommonJS, with `vscode`
// provided by the host.
const entry = await esbuild.build({
  ...common,
  entryPoints: ["src/web/extension.ts"],
  outfile: "out/web/extension.js",
  format: "cjs",
  external: ["vscode"],
  metafile: true,
});
// Which `src/` modules the browser entry holds, for `scripts/check-bundle.mjs --web` (git-ignored, not shipped).
const entryOutput = Object.values(entry.metafile.outputs).find((o) => Object.keys(o.inputs).length > 0);
mkdirSync(`${root}.bundle-meta`, { recursive: true });
writeFileSync(
  `${root}.bundle-meta/web-extension.json`,
  JSON.stringify({ modules: Object.fromEntries(Object.entries(entryOutput?.inputs ?? {}).map(([f, v]) => [f, v.bytesInOutput])) }, null, 1) + "\n",
);

// The worker is a classic script. The glue's only `import.meta.url` use is its
// default module path, which the worker never takes (it passes the bytes it
// fetched from `initializationOptions.wasmUrl`).
await esbuild.build({
  ...common,
  entryPoints: ["src/web/server.ts"],
  outfile: "out/web/server.js",
  format: "iife",
  alias: { "bynk-wasm": glue },
  logOverride: { "empty-import-meta": "silent" },
});

// #272: desktop VS Code runs the same worker in a Node worker thread, through this shim.
// It is the thread's entry and requires the server by path, so it is built apart from it.
await esbuild.build({
  absWorkingDir: root,
  bundle: true,
  platform: "node",
  target: "node18",
  minify,
  sourcemap: !minify,
  entryPoints: ["src/virtualServerWorker.ts"],
  outfile: "out/web/node-worker.js",
  format: "cjs",
});

mkdirSync(`${root}out/web`, { recursive: true });
copyFileSync(module, `${root}out/web/bynk_wasm_bg.wasm`);
console.log("built out/web/ (extension.js, server.js, node-worker.js, bynk_wasm_bg.wasm)");
