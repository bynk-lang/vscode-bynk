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
// With `--web` it checks the web extension (#2102) instead: the browser entry
// may require only `vscode`, the worker nothing at all (a browser has no Node
// builtins to fall back on), and the two bundles and the wasm module stay within
// their size budgets (DECISION C).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";

import { lazyFeatures } from "./lazy-features.mjs";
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
}

// Desktop budgets in bytes, minified. Raise one deliberately, in the PR that
// needs it. A page is small because ELK, the diagram engine and markdown-it are
// shared: a page over budget is usually one that bundled its own copy (see
// `sharedElk` and the runtimes in build.mjs).
const DESKTOP_BUDGETS = {
  // A page not named below. The ten pages that share the diagram engine, ELK and markdown-it (#333,
  // slice 10) have their own budget: the measurement plus 5%, 8 December 2026.
  page: 64 * 1024,
  "architecture.js": 14 * 1024, // 12.5 KiB
  "component.js": 11 * 1024, // 10.0 KiB
  "deployment.js": 33 * 1024, // 30.6 KiB
  "docview.js": 5 * 1024, // 4.7 KiB: markdown-it is in `runtime-markdown.js`
  "domain.js": 31 * 1024, // 28.7 KiB
  "explainview.js": 2 * 1024, // 1.3 KiB: markdown-it is in `runtime-markdown.js`
  "model-diff.js": 5 * 1024, // 3.9 KiB
  "state.js": 18 * 1024, // 16.6 KiB
  "timing.js": 22 * 1024, // 20.0 KiB
  "webview.js": 37 * 1024, // 35.0 KiB
  // The scripts the pages load first (`src/webviewRuntimesCore.ts`): `src/diagram/*` and what only it
  // needs, and `markdown-it` with its dependencies. Each was a copy in every page that used it.
  "runtime-diagram.js": 75 * 1024, // 71.1 KiB
  "runtime-markdown.js": 103 * 1024, // 97.3 KiB
  "elk.js": 1792 * 1024, // elkjs 0.12 is ~1.45 MiB
  // 1032 KiB (was 1024): the deployment diagram's overlay (#266) adds ~5 KiB of host
  // logic (skeleton, drift, stale rules and watchers); main was 1021 KiB.
  // 1040 KiB (was 1032): the diagram's hooks for #222 and #226 (#268) add ~5.5 KiB of host
  // logic (the versions overlay, the revert action's guards, and the revert preset
  // validation that closes a gap in `bynk.revert`); main was 1031 KiB.
  // 1056 KiB (was 1040): contract-aware rename (#227, slice 1) adds ~13 KiB of host logic
  // (the classifier and lock reader from slice 0 now reach the bundle, the modal copy, the
  // rename middleware); main was 1038 KiB.
  // 1064 KiB (was 1056): field `replaces` in the rename (#227, slice 2) adds ~8 KiB of host
  // logic (the single-line insertion scan, the `bynk/lockedSymbol` reader and its
  // decision table, the field offer); main was 1056 KiB.
  // 1072 KiB (was 1064): writing the migration step (#228, slice 1) adds ~7 KiB of host
  // logic (the state classifier, the action picker and its edit guards, the hole finder,
  // the lock reader, the pending rows and the command); main was 1064 KiB.
  // 1074 KiB (was 1072): the accepted and recorded states of the migration step (#228, slice 2)
  // add ~1.5 KiB of host logic (the per-class tracker and its two messages, and the loop
  // that reads each class's state on a refresh); main was 1072 KiB.
  // 1076 KiB (was 1074): the locked-shape document for a server without the step action
  // (#228, slice 3), the code-action retry and the read-order guard add ~1.5 KiB of host
  // logic; main was 1074 KiB.
  // 1088 KiB (was 1076): Rename with replaces and Compare Stored Shape (#228, slice 4) add
  // host logic (the strict readers of the diagnostic's data and of `bynk/agentShape`, the
  // offer rules, the insertion lookup, the diff documents and the two commands); the branch
  // measured 1083 KiB in CI, with main under its 1076 KiB budget.
  // 1112 KiB (was 1088): the production watch (#223/#224, slice 1) adds ~22 KiB of host logic
  // (the event parser, redaction, groups and stream core from slice 0 now reach the bundle, with
  // the session, the hub, the consent text and the status bar), all in `tailHub.ts`,
  // `tailSession.ts` and the `tail*Core.ts` modules so it is easy to move out later. Main is
  // 1087 KiB and the branch merged with it 1109 KiB; 1096 and 1104 KiB were not enough.
  // 1120 KiB (was 1112): the production errors on the Problems panel, a code lens and a tree
  // (#223, slice 2) add ~8 KiB of host logic (`tailProblemsCore.ts`, `tailProblems.ts`); main is
  // 1110 KiB and the branch 1118 KiB. The tail code stays in its own modules, easy to move out later.
  // 1128 KiB (was 1120): the domain model (#220, slice 2) adds ~1.5 KiB of host logic (the
  // command, the panel's request and the capability check; the page parses the answer, so the
  // core stays out of the host); main is about 1119 KiB and the branch merged with it 1120.4 KiB.
  // 1136 KiB (was 1128): production request traces in the sequence overlay and the timing diagram
  // (#224, slice 4) add ~9 KiB of host logic (the two trace stores and their keys, the source filter,
  // the sampling reader and its notes, the traces command); main is 1119 KiB and the branch merged
  // with it 1128.2 KiB, just over. The tail code stays in its own modules, easy to move out later.
  // #326: the large, rarely used features moved out of `extension.js` into `out/features/`, each
  // loaded with `require` on first use (`src/lazyFeature.ts`), so `extension.js` is the budget of
  // what every session parses. The feature bundles are budgeted below, each with ~10% to grow
  // before its next raise; the total stays where it was, so the split cannot hide growth.
  // Slice 1 moves the model diff, the deployment diagram, the notebook and request scenarios:
  // `extension.js` 1136 KiB (1043.6 KiB measured) to 1052 KiB.
  // Slice 2 moves the @bynk chat participant's handler, Revert and Export OpenAPI: 1052 KiB to
  // 1026 KiB (1018.4 KiB measured). Only what VS Code can do without loading a feature moves:
  // a feature with a tree view, a status bar item, a provider or an exported API others read
  // keeps that part eager, which is why most of the remaining bundle is not splittable by a stub.
  // Slice 3 moves the production watch's hub, sessions, status bar item and commands (the
  // Problems entries, lens and tree stay eager over an idle hub): 1026 KiB to 998 KiB (991.0 KiB
  // measured), 12.3% below the 1130 KiB this started from. Testing, the project tree and the other
  // refactors are in #333.
  // Testing (#333) moves its run, debug and coverage handlers, discovery, seeds and commands out; the
  // controller, its profiles and the discovery triggers stay eager: 998 KiB to 970 KiB (968.0 KiB
  // measured, from 997.0 KiB). The room it freed is kept, not spent: the next raise is deliberate.
  "extension.js": 970 * 1024,
  // 40 KiB (was 30): the watch's slice 6 (#328) adds event-time ordering and de-duplication, overload
  // spans, one run for several Workers and the new tail fields: 26.8 KiB to 35.2 KiB measured. It is
  // lazy, so `extension.js` is not the budget it grows (996.6 KiB, 0.8 KiB more, for `requestTraceCore`'s fields).
  "features/productionWatch.js": 40 * 1024,
  "features/chatParticipant.js": 20 * 1024, // 18.3 KiB measured
  "features/openapi.js": 4 * 1024, // 2.9 KiB
  "features/revert.js": 14 * 1024, // 12.5 KiB
  "features/deploymentDiagram.js": 32 * 1024, // 29.5 KiB measured (23.6 KiB when split; main has grown it)
  "features/lmBook.js": 8 * 1024, // the hosted Book search (#299), loaded only when the installed bynk has no Book bundle
  "features/lmArchitecture.js": 6 * 1024, // `bynk_get_architecture`'s context and event expansion (#344), loaded only when one is given
  "features/modelDiff.js": 24 * 1024, // 20.0 KiB
  "features/notebook.js": 52 * 1024, // 47.4 KiB
  "features/scenario.js": 32 * 1024, // 28.5 KiB
  "features/testing.js": 36 * 1024, // 32.7 KiB measured: the Test Explorer's handlers, discovery and commands (#333)
  // #272: the wasm language server's client for virtual folders on desktop. Loaded only when a
  // workspace folder is virtual, so `extension.js` does not grow for it (the browser language
  // client, the project reader and the worker host live here).
  "features/virtualServer.js": 448 * 1024, // 409 KiB measured: the browser language client duplicates the core's Node one
  // 3840 KiB (was 3584): `features/virtualServer.js` (#272) adds ~409 KiB to the package; the
  // sessions that load it are the ones with a virtual folder, and `extension.js` is unchanged.
  total: 3840 * 1024,
};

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
