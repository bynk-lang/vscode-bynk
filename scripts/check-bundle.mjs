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

// Desktop budgets in bytes, minified: one line each with its target, its measurement and the date
// (the history of raises is in git). A feature PR does not raise a budget; see
// docs/design/bundle-architecture.md section 4. A page is small because ELK, the diagram engine and
// markdown-it are shared: a page over budget is usually one that bundled its own copy (see `sharedElk`
// and the runtimes in build.mjs).
const DESKTOP_BUDGETS = {
  // A page not named below. The ten pages that share the diagram engine, ELK and markdown-it (#333,
  // slice 10) have their own budget: the measurement plus 5%, 8 Dec 2026.
  page: 64 * 1024, // target: stay under it
  "architecture.js": 14 * 1024, // target: stay under it; 12.5 KiB measured, 8 Dec 2026
  "component.js": 11 * 1024, // target: stay under it; 10.0 KiB measured, 8 Dec 2026
  "deployment.js": 33 * 1024, // target: stay under it; 30.6 KiB measured, 8 Dec 2026
  "docview.js": 5 * 1024, // target: stay under it; 4.7 KiB measured, 8 Dec 2026
  "domain.js": 31 * 1024, // target: stay under it; 28.7 KiB measured, 8 Dec 2026
  "explainview.js": 2 * 1024, // target: stay under it; 1.3 KiB measured, 8 Dec 2026
  "model-diff.js": 5 * 1024, // target: stay under it; 3.9 KiB measured, 8 Dec 2026
  "state.js": 18 * 1024, // target: stay under it; 16.6 KiB measured, 8 Dec 2026
  "timing.js": 22 * 1024, // target: stay under it; 20.0 KiB measured, 8 Dec 2026
  "webview.js": 37 * 1024, // target: stay under it; 35.0 KiB measured, 8 Dec 2026
  // The scripts the pages load first (`src/webviewRuntimesCore.ts`): `src/diagram/*` and what only it
  // needs, and `markdown-it` with its dependencies. Each was a copy in every page that used it.
  "runtime-diagram.js": 75 * 1024, // target: stay under it; 71.1 KiB measured, 8 Dec 2026
  "runtime-markdown.js": 103 * 1024, // target: stay under it; 97.3 KiB measured, 8 Dec 2026
  "elk.js": 1792 * 1024, // target: 1536 KiB budget at slice 11; 1461.4 KiB measured, 8 Dec 2026
  "extension.js": 970 * 1024, // target: ~700 KiB, budget 740 at slice 11; 968.7 KiB measured, 8 Dec 2026
  // #333 slice 4: the measurement plus 5%, 8 Dec 2026.
  "features/approvals.js": 12 * 1024, // target: stay under it; 10.9 KiB measured, 8 Dec 2026
  "features/debug.js": 12 * 1024, // target: stay under it; 11.2 KiB measured, 8 Dec 2026
  // #333 slice 5: the measurement plus 5%, 8 Dec 2026.
  "features/edgeCases.js": 18 * 1024, // target: stay under it; 16.2 KiB measured, 8 Dec 2026
  "features/refinedExplorer.js": 8 * 1024, // target: stay under it; 7.3 KiB measured, 8 Dec 2026
  "features/devServer.js": 18 * 1024, // target: stay under it; 17.0 KiB measured, 8 Dec 2026
  "features/livePanels.js": 20 * 1024, // target: stay under it; 18.8 KiB measured, 8 Dec 2026 (Send Request and the agent state view)
  "features/platformLimits.js": 13 * 1024, // target: stay under it; 11.7 KiB measured, 8 Dec 2026
  "features/deploy.js": 56 * 1024, // target: stay under it; 52.7 KiB measured, 8 Dec 2026 (the measurement plus 5%)
  "features/productionWatch.js": 40 * 1024, // target: stay under it; 37.6 KiB measured, 8 Dec 2026
  "features/projectTree.js": 42 * 1024, // target: stay under it; 39.9 KiB measured, 8 Dec 2026 (the measurement plus 5%)
  "features/chatParticipant.js": 20 * 1024, // target: stay under it; 18.3 KiB measured, 8 Dec 2026
  "features/openapi.js": 4 * 1024, // target: stay under it; 2.9 KiB measured, 8 Dec 2026
  "features/queryImpact.js": 26 * 1024, // target: stay under it; 24.5 KiB measured, 8 Dec 2026 (the measurement plus 5%; the Query and Impact views)
  // #333 slice 7: the measurement plus 5%, 8 Dec 2026 (each a body whose shell stays in the core).
  "features/dependencies.js": 9 * 1024, // target: stay under it; 7.6 KiB measured, 8 Dec 2026
  "features/doctor.js": 10 * 1024, // target: stay under it; 8.6 KiB measured, 8 Dec 2026
  "features/emittedOutput.js": 9 * 1024, // target: stay under it; 8.3 KiB measured, 8 Dec 2026
  "features/fileDecorations.js": 9 * 1024, // target: stay under it; 8.5 KiB measured, 8 Dec 2026
  "features/lmTools.js": 10 * 1024, // target: stay under it; 9.0 KiB measured, 8 Dec 2026
  "features/renameContract.js": 19 * 1024, // target: stay under it; 17.5 KiB measured, 8 Dec 2026 (the contract-aware rename; the middleware is a shell)
  "features/revert.js": 14 * 1024, // target: stay under it; 12.5 KiB measured, 8 Dec 2026
  "features/deploymentDiagram.js": 32 * 1024, // target: stay under it; 29.5 KiB measured, 8 Dec 2026
  "features/lmBook.js": 8 * 1024, // target: stay under it; 7.0 KiB measured, 8 Dec 2026
  "features/lmArchitecture.js": 6 * 1024, // target: stay under it; 3.3 KiB measured, 8 Dec 2026
  "features/modelDiff.js": 24 * 1024, // target: stay under it; 20.0 KiB measured, 8 Dec 2026
  "features/notebook.js": 52 * 1024, // target: stay under it; 48.1 KiB measured, 8 Dec 2026
  // #333 slice 8: the scenario-only code of scenarioCore and scenarioPromoteCore moved here from the core (maintainer approved, 8 Dec 2026).
  "features/scenario.js": 65 * 1024, // target: stay under it; 61.7 KiB measured, 8 Dec 2026
  "features/testing.js": 36 * 1024, // target: stay under it; 32.6 KiB measured, 8 Dec 2026
  // #272: loaded only for a virtual folder; since slice 9 (#333) it runs on the core's language client.
  "features/virtualServer.js": 10 * 1024, // target: stay under it; 9.3 KiB measured, 8 Dec 2026
  total: 3840 * 1024, // target: ~3050 KiB, budget 3200 at slice 11; 3045.4 KiB measured, 8 Dec 2026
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

// Budgets in bytes. The bundles are minified; the wasm is a `--release` build.
// wasm-opt -Oz shrinks it further when binaryen is installed, but the budget
// holds without it so a machine lacking wasm-opt still packages. Raise a budget
// deliberately, in the PR that needs it.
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
  "web/extension.js": 600 * 1024,
  "web/server.js": 400 * 1024,
  "web/node-worker.js": 8 * 1024, // #272: the desktop worker thread's shim
  "web/bynk_wasm_bg.wasm": 25 * 1024 * 1024, // v0.884.8 is ~22.5 MiB (v0.562.0 was ~16 MiB)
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
