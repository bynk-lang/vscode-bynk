// Fails if the esbuild bundle (out/extension.js) has any unresolved external
// `require` other than `vscode` (which the host provides). This guards against
// the packaging regression shipped in 0.20.0, where the VSIX excluded
// node_modules but the code wasn't bundled, so `vscode-languageserver-protocol`
// (a transitive dep of vscode-languageclient) was missing at activation.
//
// It also holds the desktop bundles to their size budgets (model-diagrams
// slice 6): each webview page, the one shared copy of ELK, the extension, and
// the total. Mermaid left the extension in that slice; `out/mermaid.js` coming
// back, or a page bundling its own ELK, fails here.
//
// It also holds the core to `scripts/eager-modules.json` (#333): a `src/` module that
// `out/extension.js` newly holds, or one past its allowance, fails the build until it is put
// behind `lazyFeature` or listed there with a reason (`scripts/eager-check.mjs`).
//
// With `--web` it checks the web extension (#2102) instead: the browser entry
// may require only `vscode`, the worker nothing at all (a browser has no Node
// builtins to fall back on), and the two bundles and the wasm module stay within
// their size budgets (DECISION C).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";

import { lazyFeatures } from "./lazy-features.mjs";
import { checkEagerModules, checkWebShared, staleEagerEntries } from "./eager-check.mjs";
import { onDemandBundles } from "./server-bundles.mjs";

const featureBundles = [...lazyFeatures, ...onDemandBundles];

const out = (file) => new URL(`../out/${file}`, import.meta.url);
const requiresOf = (file) => [
  ...new Set(
    [...readFileSync(out(file), "utf8").matchAll(/require\(['"]([^'"]+)['"]\)/g)].map((m) => m[1]),
  ),
];

function checkNode() {
  const isBuiltin = (name) => builtinModules.includes(name.replace(/^node:/, ""));
  // #326: a lazy feature's bundle also requires `../extension.js`, the core's exports of the
  // modules it shares with it.
  const unresolved = ["extension.js", ...featureBundles.map((f) => `features/${f.name}.js`)].flatMap((file) => {
    if (!existsSync(out(file))) {
      console.error(`out/${file} is missing. Run \`npm run build\`.`);
      process.exit(1);
    }
    return requiresOf(file)
      .filter((name) => !(file !== "extension.js" && name === "../extension.js"))
      .filter((name) => !name.startsWith(".") && !isBuiltin(name) && name !== "vscode")
      .map((name) => `${name} (out/${file})`);
  });

  if (unresolved.length > 0) {
    console.error("Unbundled external require(s):", unresolved);
    console.error("The extension must bundle all deps except `vscode`. Check the esbuild build.");
    process.exit(1);
  }

  console.log("Bundle OK — only Node builtins + `vscode` are external.");
  checkDesktopBudgets();
  checkEagerCore();
}

// Desktop budgets in bytes, minified: each is its measurement plus 5%, rounded up to the whole KiB (docs/design/bundle-architecture.md
// section 4, rules 3 and 4), with one comment line of target, measurement and date; the history of raises is in git. A feature PR does
// not raise a budget. A page is small because ELK, the diagram engine and markdown-it are shared: a page over budget is usually one that
// bundled its own copy (see `sharedElk` and the runtimes in build.mjs).
const DESKTOP_BUDGETS = {
  page: 64 * 1024, // fallback for a page not named below (no measurement); name a new page here
  "architecture.js": 14 * 1024, // target: stay under it; 12.7 KiB measured, 9 Dec 2026
  "component.js": 11 * 1024, // target: stay under it; 10.2 KiB measured, 9 Dec 2026
  "contractDiff.js": 9 * 1024, // target: stay under it; 8.2 KiB measured, 9 Dec 2026
  "deployment.js": 33 * 1024, // target: stay under it; 30.8 KiB measured, 9 Dec 2026
  "docview.js": 6 * 1024, // target: stay under it; 4.9 KiB measured, 9 Dec 2026
  "domain.js": 31 * 1024, // target: stay under it; 28.9 KiB measured, 9 Dec 2026
  "explainview.js": 2 * 1024, // target: stay under it; 1.6 KiB measured, 9 Dec 2026
  "model-diff.js": 8 * 1024, // target: stay under it; 7.0 KiB measured, 2 Jan 2027 (#441)
  "refinedExplorer.js": 3 * 1024, // target: stay under it; 2.7 KiB measured, 9 Dec 2026
  "sendRequest.js": 9 * 1024, // target: stay under it; 8.3 KiB measured, 9 Dec 2026
  "state.js": 18 * 1024, // target: stay under it; 16.8 KiB measured, 9 Dec 2026
  "timing.js": 22 * 1024, // target: stay under it; 20.2 KiB measured, 9 Dec 2026
  "webview.js": 23 * 1024, // target: stay under it; 21.1 KiB measured, 2 Jan 2027
  "wireContract.js": 10 * 1024, // target: stay under it; 9.5 KiB measured, 9 Dec 2026
  "runtime-diagram.js": 92 * 1024, // target: stay under it; 87.1 KiB measured, 2 Jan 2027 (#441)
  "runtime-markdown.js": 103 * 1024, // target: stay under it; 97.3 KiB measured, 9 Dec 2026
  "elk.js": 1535 * 1024, // target: stay under it (the one shared copy); 1461.4 KiB measured, 9 Dec 2026
  "extension.js": 697 * 1024, // target: ~700 KiB; 663.5 KiB measured, 9 Dec 2026
  "features/approvals.js": 13 * 1024, // target: stay under it; 11.9 KiB measured, 9 Dec 2026
  "features/chatParticipant.js": 20 * 1024, // target: stay under it; 18.5 KiB measured, 9 Dec 2026
  "features/debug.js": 12 * 1024, // target: stay under it; 11.2 KiB measured, 9 Dec 2026
  "features/dependencies.js": 12 * 1024, // target: stay under it; 10.6 KiB measured, 9 Dec 2026
  "features/deploy.js": 61 * 1024, // target: stay under it; 57.6 KiB measured, 9 Dec 2026
  "features/deploymentDiagram.js": 32 * 1024, // target: stay under it; 29.6 KiB measured, 9 Dec 2026
  "features/devServer.js": 18 * 1024, // target: stay under it; 17.1 KiB measured, 9 Dec 2026
  "features/doctor.js": 10 * 1024, // target: stay under it; 8.6 KiB measured, 9 Dec 2026
  "features/edgeCases.js": 22 * 1024, // target: stay under it; 20.7 KiB measured, 9 Dec 2026
  "features/emittedOutput.js": 9 * 1024, // target: stay under it; 8.3 KiB measured, 9 Dec 2026
  "features/faults.js": 10 * 1024, // target: stay under it; 8.7 KiB measured, 1 Jan 2027
  "features/fileDecorations.js": 9 * 1024, // target: stay under it; 8.5 KiB measured, 9 Dec 2026
  "features/livePanels.js": 20 * 1024, // target: stay under it; 18.9 KiB measured, 9 Dec 2026
  "features/lmArchitecture.js": 4 * 1024, // target: stay under it; 3.3 KiB measured, 9 Dec 2026
  "features/lmBook.js": 8 * 1024, // target: stay under it; 7.0 KiB measured, 9 Dec 2026
  "features/lmTools.js": 10 * 1024, // target: stay under it; 9.0 KiB measured, 9 Dec 2026
  "features/modelDiff.js": 44 * 1024, // target: stay under it; 41.6 KiB measured, 2 Jan 2027 (#441)
  "features/notebook.js": 64 * 1024, // target: stay under it; 60.3 KiB measured, 9 Dec 2026
  "features/openapi.js": 4 * 1024, // target: stay under it; 2.9 KiB measured, 9 Dec 2026
  "features/platformLimits.js": 13 * 1024, // target: stay under it; 11.7 KiB measured, 9 Dec 2026
  "features/productionWatch.js": 41 * 1024, // target: stay under it; 39.0 KiB measured, 9 Dec 2026
  "features/projectTree.js": 45 * 1024, // target: stay under it; 42.5 KiB measured, 9 Dec 2026
  "features/queryImpact.js": 29 * 1024, // target: stay under it; 26.9 KiB measured, 9 Dec 2026
  "features/refinedExplorer.js": 8 * 1024, // target: stay under it; 7.3 KiB measured, 9 Dec 2026
  "features/renameContract.js": 19 * 1024, // target: stay under it; 17.5 KiB measured, 9 Dec 2026
  "features/revert.js": 14 * 1024, // target: stay under it; 12.7 KiB measured, 9 Dec 2026
  "features/scenario.js": 66 * 1024, // target: stay under it; 61.9 KiB measured, 9 Dec 2026
  "features/testing.js": 37 * 1024, // target: stay under it; 34.5 KiB measured, 9 Dec 2026
  "features/virtualServer.js": 10 * 1024, // target: stay under it; 9.3 KiB measured, 9 Dec 2026
  total: 3246 * 1024, // target: ~3050 KiB; 3091.1 KiB measured, 9 Dec 2026
};

/** The core's module list from `scripts/build.mjs`, and what `scripts/eager-modules.json` allows. */
function checkEagerCore() {
  const metaFile = new URL("../.bundle-meta/extension.json", import.meta.url);
  if (!existsSync(metaFile)) {
    console.error(".bundle-meta/extension.json is missing. Run `npm run build` (a `--watch` build does not write it).");
    process.exit(1);
  }
  const meta = JSON.parse(readFileSync(metaFile, "utf8"));
  const allow = JSON.parse(readFileSync(new URL("./eager-modules.json", import.meta.url), "utf8"));
  const problems = checkEagerModules(meta, allow, DESKTOP_BUDGETS["extension.js"]);
  for (const file of staleEagerEntries(meta, allow)) console.log(`note: ${file} is no longer in the core; remove it from scripts/eager-modules.json.`);
  if (problems.length > 0) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
  console.log(`eager modules OK — ${Object.keys(allow).length} listed in scripts/eager-modules.json.`);
}

function checkDesktopBudgets() {
  let failed = false;
  const fail = (msg) => {
    console.error(msg);
    failed = true;
  };
  if (existsSync(out("mermaid.js"))) {
    fail("out/mermaid.js exists: Mermaid is no longer part of the extension (model-diagrams slice 6). Delete it, or find what builds it.");
  }
  const files = [
    ...readdirSync(out("")).filter((f) => f.endsWith(".js")),
    ...(existsSync(out("features")) ? readdirSync(out("features")).filter((f) => f.endsWith(".js")).map((f) => `features/${f}`) : []),
  ];
  for (const { name } of featureBundles) {
    if (!files.includes(`features/${name}.js`)) fail(`out/features/${name}.js is missing: it is a lazy feature (scripts/lazy-features.mjs).`);
  }
  let total = 0;
  for (const file of files.sort()) {
    const size = statSync(out(file)).size;
    total += size;
    // A feature bundle must name its own budget: the page default is for webview pages.
    if (file.startsWith("features/") && !(file in DESKTOP_BUDGETS)) fail(`out/${file} has no budget in DESKTOP_BUDGETS.`);
    const budget = DESKTOP_BUDGETS[file] ?? DESKTOP_BUDGETS.page;
    if (size > budget) fail(`over budget — out/${file}: ${(size / 1024).toFixed(0)} KiB (budget ${(budget / 1024).toFixed(0)} KiB)`);
  }
  const line = `desktop bundles: ${(total / 1024).toFixed(0)} KiB in ${files.length} files (budget ${(DESKTOP_BUDGETS.total / 1024).toFixed(0)} KiB)`;
  if (total > DESKTOP_BUDGETS.total) fail(`over budget — ${line}`);
  if (failed) process.exit(1);
  console.log(line);
}

// Budgets in bytes. The bundles are minified; the wasm is a `--release` build; wasm-opt -Oz shrinks it
// further when binaryen is installed, but the budget holds without it so a machine lacking wasm-opt still packages.
// The `src/` modules outside `src/web/` that the web build shares with the desktop (17 on
// 8 Dec 2026, 18 with `webviewRuntimesCore.ts` since #368; #333). `src/web/extension.ts` is a separate entry that must not import `lazyFeature.ts`
// (it `require`s `out/features/`), so no module on this list may reach it. A module joining the list is
// a reviewed line; `scripts/build-web.mjs` writes `.bundle-meta/web-extension.json` for the check.
const WEB_SHARED_MODULES = [
  "src/bookSearchCore.ts",
  "src/diagramHost.ts",
  "src/domainModelCore.ts",
  "src/inlineDoc.ts",
  "src/inlineDocRendering.ts",
  "src/lmBook.ts",
  "src/lmBookWebCore.ts",
  "src/lmRender.ts",
  "src/lmToolsCore.ts",
  "src/notebookFileCore.ts",
  "src/notebookSerializer.ts",
  "src/playgroundCommands.ts",
  "src/playgroundLink.ts",
  "src/projectRoots.ts",
  "src/projectRootsCore.ts",
  "src/sequenceMessages.ts",
  "src/webviewHost.ts",
  "src/webviewRuntimesCore.ts", // pure (no `vscode`): names the runtime scripts a page loads; webviewHost reaches it (#368)
];

const WEB_BUDGETS = {
  "web/extension.js": 465 * 1024, // target: stay under it; 442.4 KiB measured, 9 Dec 2026
  "web/server.js": 206 * 1024, // target: stay under it; 195.6 KiB measured, 9 Dec 2026
  "web/node-worker.js": 1 * 1024, // target: stay under it; 0.7 KiB measured, 9 Dec 2026
  "web/bynk_wasm_bg.wasm": 25600 * 1024, // target: stay under it; 24490.9 KiB measured, 9 Dec 2026; an upstream artefact (`fetch:wasm`), kept at 25 MiB, not measurement plus 5% (maintainer, 9 Dec 2026)
};

function checkWeb() {
  let failed = false;
  const fail = (msg) => {
    console.error(msg);
    failed = true;
  };

  const extra = requiresOf("web/extension.js").filter((name) => name !== "vscode");
  if (extra.length > 0) {
    fail(`out/web/extension.js requires more than \`vscode\`: ${JSON.stringify(extra)}`);
  }
  const workerRequires = requiresOf("web/server.js");
  if (workerRequires.length > 0) {
    fail(`out/web/server.js must not require anything: ${JSON.stringify(workerRequires)}`);
  }

  // #272: the shim runs in a worker thread: Node builtins only, and no `vscode` (a thread has no host API).
  const shimBad = requiresOf("web/node-worker.js").filter((n) => !builtinModules.includes(n.replace(/^node:/, "")));
  if (shimBad.length > 0) fail(`out/web/node-worker.js requires more than Node builtins: ${JSON.stringify(shimBad)}`);

  const webMeta = new URL("../.bundle-meta/web-extension.json", import.meta.url);
  if (!existsSync(webMeta)) fail(".bundle-meta/web-extension.json is missing. Run `npm run build:web`.");
  else for (const p of checkWebShared(JSON.parse(readFileSync(webMeta, "utf8")), WEB_SHARED_MODULES)) fail(p);

  for (const [file, budget] of Object.entries(WEB_BUDGETS)) {
    const size = statSync(out(file)).size;
    const line = `out/${file}: ${(size / 1024).toFixed(0)} KiB (budget ${(budget / 1024).toFixed(0)} KiB)`;
    if (size > budget) fail(`over budget — ${line}`);
    else console.log(line);
  }

  if (failed) process.exit(1);
  console.log("Web bundle OK — self-contained and within budget.");
}

// With `--package` it checks what `vsce package` would ship (#39). The VSIX
// must hold only the bundles under `out/` (the extension, its webview
// bundles, and the web build) and no sources, compiled test output or repo
// tooling (anything outside the top-level entries below): `npm test` compiles the pure modules to `out/src/`, which a stale
// `.vscodeignore` would silently ship.
function checkPackage() {
  const files = execFileSync("npx", ["--no", "vsce", "ls", "--no-dependencies"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  })
    .split(/\r?\n/)
    .filter(Boolean);
  const allowedOut = /^out\/(?:[\w-]+\.js|features\/[\w-]+\.js|web\/.+)$/;
  const shipped = /^(?:out|assets|snippets|syntaxes|themes|walkthroughs)\/|^(?:package\.json|README\.md|CHANGELOG\.md|LICENSE(?:-\w+)?(?:\.md)?|language-configuration\.json)$/;
  const stray = files.filter((f) => !shipped.test(f) || (f.startsWith("out/") && !allowedOut.test(f)));
  if (stray.length > 0) {
    console.error(`The VSIX would ship ${stray.length} stray file(s):`);
    for (const f of stray.slice(0, 20)) console.error(`  ${f}`);
    if (stray.length > 20) console.error(`  … and ${stray.length - 20} more`);
    console.error("Exclude them in .vscodeignore.");
    process.exit(1);
  }
  if (!files.includes("out/extension.js")) {
    console.error("The VSIX would not ship out/extension.js. Run `npm run build` first.");
    process.exit(1);
  }
  // #326: a lazy feature is `require`d from beside `extension.js` on first use; one missing
  // from the VSIX would fail then, not at activation.
  const missing = featureBundles.map((f) => `out/features/${f.name}.js`).filter((f) => !files.includes(f));
  if (missing.length > 0) {
    console.error(`The VSIX would not ship the lazy feature bundle(s): ${missing.join(", ")}. Check .vscodeignore and \`npm run build\`.`);
    process.exit(1);
  }
  console.log(`Package OK — ${files.length} files, no stray build output.`);
}

if (process.argv.includes("--package")) {
  checkPackage();
} else if (process.argv.includes("--web")) {
  checkWeb();
} else {
  checkNode();
}
