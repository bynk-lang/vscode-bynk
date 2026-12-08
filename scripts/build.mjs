// Build the extension: the Node entry (`out/extension.js`) and one browser
// bundle per webview (entry points are found by `// @webview-entry`; see
// webview-entries.mjs).
//
//   node scripts/build.mjs            minified, once
//   node scripts/build.mjs --watch    unminified, with sourcemaps, rebuilt on change
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as esbuild from "esbuild";

import { coreEntrySource, mergeUsage, missingFromCore, probeFeatureImports } from "./core-exports.mjs";
import { duplicatedState } from "./duplicated-state.mjs";
import { coreKeeps, lazyFeatures } from "./lazy-features.mjs";
import { onDemandBundles } from "./server-bundles.mjs";
import { webviewEntries } from "./webview-entries.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const watch = process.argv.includes("--watch");

// Everything built to `out/features/`: the lazy features and the on-demand bundles (#272).
const featureBundles = [...lazyFeatures, ...onDemandBundles];
const views = webviewEntries();
if (views.length === 0) throw new Error("no `// @webview-entry` files in src/webview/");

// `BYNK_METAFILE_DIR=<dir>` also writes each bundle's esbuild metafile to `<dir>/<bundle>.json`
// (`scripts/measure-bundle.mjs` sets it and reads them back). Unset, the build is unchanged.
const metafileDir = process.env.BYNK_METAFILE_DIR;
const common = { absWorkingDir: root, bundle: true, minify: !watch, sourcemap: watch, ...(metafileDir && { metafile: true }) };

// The core's own metafile is always kept (not in `--watch`, which builds unminified): the eager-module
// check in `scripts/check-bundle.mjs` reads `.bundle-meta/extension.json` (git-ignored, not shipped).
const writeCoreMeta = !watch;

// Model-diagrams slice 6: the pages that lay out with ELK share the one copy
// in `out/elk.js` (the `elk` entry, `src/webview/vendor-elk.ts`) instead of
// bundling their own. Their `import ELK from "elkjs/lib/elk.bundled.js"`
// resolves to the global that script sets; the host loads it first
// (`vendorScripts` in `livePanel.ts`, and the model diff's page). Mermaid is no
// longer a dependency: the views draw with the diagram engine, and "Copy as
// Mermaid" only writes text.
const sharedElk = {
  name: "shared-elk",
  setup(build) {
    build.onResolve({ filter: /^elkjs\/lib\/elk\.bundled\.js$/ }, () => ({ path: "elk", namespace: "bynk-shared-elk" }));
    build.onLoad({ filter: /.*/, namespace: "bynk-shared-elk" }, () => ({
      contents: "export default globalThis.__BYNK_ELK__;",
      loader: "js",
    }));
  },
};

// #333, slice 10: the pages also share the diagram engine and `markdown-it`, each built once as a
// script the host loads before the page (`src/webviewRuntimesCore.ts` is the table of which page
// needs which). A page takes them from a global, exactly as it takes ELK:
//   - `out/runtime-diagram.js` holds `src/diagram/*` and the other modules the pages share with it
//     (`sharedModules`), as `globalThis.__BYNK_DIAGRAM__`, keyed by source path;
//   - `out/runtime-markdown.js` holds `markdown-it` and what it needs, as `__BYNK_MARKDOWN_IT__`.
// A page that finds its global missing shows an error in place of the view and stops (`runtimeGuard`).
const RUNTIME_GLOBALS = { elk: "__BYNK_ELK__", diagram: "__BYNK_DIAGRAM__", markdown: "__BYNK_MARKDOWN_IT__" };
const RUNTIME_FILES = { elk: "elk.js", diagram: "runtime-diagram.js", markdown: "runtime-markdown.js" };
const RUNTIME_ORDER = ["elk", "diagram", "markdown"];

/** The diagram engine's modules, which the pages share through the diagram runtime when two or more of them
 *  use one, and whatever else those modules import (`sharedRuntimes`). `src/webview/live.ts` stays in the pages:
 *  it is small (10.5 KiB), and sharing it would make the pages that draw nothing (the contract diff, the wire
 *  contract, Send Request, the documentation) load the whole engine. */
const sharedCandidates = (file) => file.startsWith("src/diagram/");

function sharedDiagram(shared) {
  const set = new Set(shared);
  return {
    name: "shared-diagram",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData?.sharedDiagram || args.kind === "entry-point" || args.namespace !== "file") return undefined;
        const resolved = await build.resolve(args.path, { importer: args.importer, namespace: args.namespace, resolveDir: args.resolveDir, kind: args.kind, pluginData: { sharedDiagram: true } });
        if (resolved.errors.length > 0 || !set.has(rel(resolved.path))) return resolved.errors.length > 0 ? resolved : undefined;
        return { path: rel(resolved.path), namespace: "bynk-shared-diagram" };
      });
      build.onLoad({ filter: /.*/, namespace: "bynk-shared-diagram" }, (args) => ({
        loader: "js",
        contents: `module.exports = (globalThis.${RUNTIME_GLOBALS.diagram} || {})[${JSON.stringify(args.path)}];`,
      }));
    },
  };
}

const sharedMarkdown = {
  name: "shared-markdown",
  setup(build) {
    build.onResolve({ filter: /^markdown-it$/ }, () => ({ path: "markdown-it", namespace: "bynk-shared-markdown" }));
    build.onLoad({ filter: /.*/, namespace: "bynk-shared-markdown" }, () => ({
      contents: `export default globalThis.${RUNTIME_GLOBALS.markdown};`,
      loader: "js",
    }));
  },
};

/** Pages that are useful without their shared scripts: the model diff's tables and row clicks are drawn by the
 *  host and wired by the page, and only its diagrams need ELK and the engine. */
const SOFT_PAGES = new Set(["model-diff"]);

/** Run first in a page: if a script the page needs did not load, say so in the view and stop. A soft page
 *  (`SOFT_PAGES`) does not stop: it gets `globalThis.__BYNK_MISSING_RUNTIMES__`, the files that did not load,
 *  and says so where it would have drawn. Neither overwrites a page without a `#root`: the message goes
 *  first, ahead of what the host rendered. */
function runtimeGuard(needs, soft) {
  if (needs.length === 0) return undefined;
  const files = needs.map((n) => RUNTIME_FILES[n]);
  const message = `Bynk: this view could not load ${files.join(" and ")}, so it cannot be shown. Close it and open it again; if it keeps happening, reinstall the extension.`;
  if (soft) {
    const missing = needs.map((n) => `globalThis.${RUNTIME_GLOBALS[n]}?null:${JSON.stringify(RUNTIME_FILES[n])}`);
    return { js: `globalThis.__BYNK_MISSING_RUNTIMES__=[${missing.map((m) => `(${m})`).join(",")}].filter(Boolean);` };
  }
  const checks = needs.map((n) => `globalThis.${RUNTIME_GLOBALS[n]}`).join("&&");
  return {
    js: `if(!(${checks})){var e=document.getElementById("root");if(e)e.textContent=${JSON.stringify(message)};else{e=document.createElement("p");e.textContent=${JSON.stringify(message)};document.body.prepend(e)}throw new Error(${JSON.stringify(message)})}`,
  };
}

const nodeOptions = {
  ...common,
  external: ["vscode"],
  format: "cjs",
  platform: "node",
  target: "node18",
};

// #326: the large, rarely used features are their own bundles under `out/features/`,
// each loaded with `require` on first use (`src/lazyFeature.ts`). A module that both
// the core and a feature import must be one instance (a module's state, such as
// `scratchProblems`, is shared between them), so a feature bundle does not carry a
// copy of what the core already holds: it takes it from the core, which exports those
// modules as `__bynkCore`. That takes three steps: build the core and the features
// once to see which modules both hold, build the core again exporting those, and build
// the features with those imports pointing at the core's exports.
const rel = (file) => path.relative(root, path.resolve(root, file)).split(path.sep).join("/");
// The bundle's output, not a source map's (which lists no inputs): watch builds map their sources.
const inputsOf = (result) =>
  new Set(Object.keys(Object.values(result.metafile.outputs).find((o) => Object.keys(o.inputs).length > 0)?.inputs ?? {}));

async function sharedWithCore() {
  const probe = (options) => esbuild.build({ ...options, sourcemap: false, write: false, metafile: true, logLevel: "silent" });
  // `coreKeeps` (`scripts/lazy-features.mjs`) are modules no eager code uses but several bodies share: the probe
  // counts them as the core's, as the final core's entry then exports the names the bodies take from them.
  const coreProbe = {
    contents: ["src/extension.ts", ...coreKeeps].map((file, i) => `export * as m${i} from ${JSON.stringify(`./${file}`)};`).join("\n"),
    resolveDir: root,
    loader: "ts",
  };
  const core = inputsOf(await probe({ ...nodeOptions, stdin: coreProbe, outfile: "out/extension.js" }));
  const shared = new Set();
  const features = new Map();
  for (const { name, entry, conditions } of featureBundles) {
    if (core.has(entry)) throw new Error(`${entry} is in the core bundle: src/extension.ts reaches it other than as a type, so \`out/features/${name}.js\` would not be lazy`);
    const feature = inputsOf(await probe({ ...nodeOptions, ...(conditions && { conditions }), entryPoints: [entry], outfile: `out/features/${name}.js` }));
    // Only our own modules are shared: a package is duplicated, since the core would export it
    // wrapped for ESM (`__toESM`), which breaks a package whose `module.exports` is a function.
    for (const file of feature) if (core.has(file) && file.startsWith("src/")) shared.add(file);
    features.set(name, feature);
  }
  // A module two bodies both bundle, and the core does not hold, is a copy in each; for one with state of its own
  // (a module-level `Map`, `let` or emitter) that is two stores, and one body never sees what the other wrote.
  for (const message of duplicatedState(features, core)) throw new Error(message);
  return [...shared].sort();
}

/**
 * What each feature takes from the shared modules, by name (`scripts/core-exports.mjs`): the core exports those
 * names and no others, so the rest of a shared module is tree-shaken. Worked out from the feature's own
 * source, never listed by hand. Throws (failing the build) on a default import of a shared module.
 */
async function sharedUsage(shared) {
  const perFeature = new Map();
  for (const { name, entry, conditions } of featureBundles) {
    perFeature.set(name, await probeFeatureImports({ ...nodeOptions, ...(conditions && { conditions }), entryPoints: [entry], outfile: `out/features/${name}.js` }, shared, rel));
  }
  return { perFeature, usage: mergeUsage(perFeature.values()) };
}

/** The core's entry: `extension.ts` plus, as `__bynkCore`, the names the features take from the modules they share with it. */
function coreEntry(shared, usage) {
  const pkgs = corePackageNames.map((name, i) => ({ name, id: `p${i}` }));
  return {
    name: "bynk-core-entry",
    setup(build) {
      build.onResolve({ filter: /^bynk-core-entry$/ }, () => ({ path: "bynk-core-entry", namespace: "bynk-core-entry" }));
      build.onLoad({ filter: /.*/, namespace: "bynk-core-entry" }, () => ({ resolveDir: root, loader: "js", contents: coreEntrySource(shared, usage, pkgs) }));
    },
  };
}

/**
 * `--watch` only: `shared` and the core's exports are fixed at start-up, but a feature is rebuilt when it changes
 * and may then take a name the core was built without, which would fail when the feature is first used. After
 * each rebuild, read what the feature takes again and fail the build if the core does not export a name of it.
 * A one-shot build reads the same sources `sharedUsage` just read, so it cannot differ and does not run this.
 */
function checkCoreNames({ name, entry, conditions }, usage) {
  return {
    name: "bynk-check-core-names",
    setup(build) {
      build.onEnd(async (result) => {
        if (result.errors.length > 0) return;
        const used = await probeFeatureImports({ ...nodeOptions, ...(conditions && { conditions }), entryPoints: [entry], outfile: `out/features/${name}.js` }, shared, rel);
        const problems = missingFromCore(name, used, usage);
        if (problems.length > 0) throw new Error(problems.join("\n")); // a thrown error fails the build; one pushed to `result.errors` does not
      });
    },
  };
}

/** In a feature bundle, an import of a shared module is the core's instance of it, and an import of
 *  a package named in `packages` (specifier to the core's package) is the core's copy of that package. */
function fromCore(shared, packages = {}) {
  const set = new Set(shared);
  return {
    name: "bynk-from-core",
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => {
        const from = packages[args.path];
        if (from === undefined || args.kind === "entry-point") return undefined;
        return { path: from, namespace: "bynk-core-package" };
      });
      build.onLoad({ filter: /.*/, namespace: "bynk-core-package" }, (args) => ({
        loader: "js",
        contents: `module.exports = require("../extension.js").__bynkPackages[${JSON.stringify(args.path)}];`,
      }));
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData?.fromCore || args.kind === "entry-point" || args.namespace !== "file") return undefined;
        const resolved = await build.resolve(args.path, { importer: args.importer, namespace: args.namespace, resolveDir: args.resolveDir, kind: args.kind, pluginData: { fromCore: true } });
        if (resolved.errors.length > 0 || !set.has(rel(resolved.path))) return resolved.errors.length > 0 ? resolved : undefined;
        return { path: rel(resolved.path), namespace: "bynk-core" };
      });
      build.onLoad({ filter: /.*/, namespace: "bynk-core" }, (args) => ({
        loader: "js",
        contents: `module.exports = require("../extension.js").__bynkCore[${JSON.stringify(args.path)}];`,
      }));
    },
  };
}

// In `--watch` this is worked out once, at startup: a module that becomes shared later is copied into
// the feature bundle (and the check above does not run again) until watch is restarted.
const shared = await sharedWithCore();
const { usage: coreUsage } = await sharedUsage(shared);
// The packages the core holds that a feature takes from it by name. Sharing a package is safe only when
// its `module.exports` is an object (the core exports it wrapped for ESM, which breaks a function).
const corePackageNames = [...new Set(featureBundles.flatMap((f) => Object.values(f.corePackages ?? {})))].sort();

const pageOptions = (entry, name) => ({
  ...common,
  entryPoints: [entry],
  outfile: path.posix.join("out", `${name}.js`),
  format: "iife",
  platform: "browser",
  target: "es2022",
});
const pageViews = views.filter((v) => v.name !== "elk");

/** The pages' shared runtimes (slice 10): which modules the diagram runtime holds, and which runtimes each page needs. */
async function sharedRuntimes() {
  const probe = (options) => esbuild.build({ ...options, sourcemap: false, write: false, metafile: true, logLevel: "silent" });
  const inputs = new Map();
  for (const { entry, name } of pageViews) {
    inputs.set(name, inputsOf(await probe({ ...pageOptions(entry, name), plugins: [sharedElk, sharedMarkdown] })));
  }
  const pageCount = new Map();
  for (const files of inputs.values()) for (const file of files) pageCount.set(file, (pageCount.get(file) ?? 0) + 1);
  const modules = new Set([...pageCount].filter(([file, n]) => n > 1 && sharedCandidates(file)).map(([file]) => file));
  // The runtime also holds what its modules import. A module in both the runtime and a page would be two
  // instances, so everything of ours the runtime reaches is shared too.
  for (;;) {
    const held = inputsOf(await probe({ ...pageOptions("bynk-runtime-diagram", "runtime-diagram"), plugins: [diagramEntry([...modules].sort()), sharedElk] }));
    const before = modules.size;
    for (const file of held) if (file.startsWith("src/")) modules.add(file);
    if (modules.size === before) break;
  }
  const shared = [...modules].sort();
  const needs = new Map(
    [...inputs].map(([name, files]) => [
      name,
      RUNTIME_ORDER.filter((r) => (r === "elk" ? [...files].some((f) => f.startsWith("bynk-shared-elk:")) : r === "markdown" ? [...files].some((f) => f.startsWith("bynk-shared-markdown:")) : [...files].some((f) => modules.has(f)))),
    ]),
  );
  return { shared, needs };
}

/** The diagram runtime's entry: its modules, published as one global keyed by source path. */
function diagramEntry(files) {
  return {
    name: "bynk-diagram-entry",
    setup(build) {
      build.onResolve({ filter: /^bynk-runtime-diagram$/ }, () => ({ path: "bynk-runtime-diagram", namespace: "bynk-diagram-entry" }));
      build.onLoad({ filter: /.*/, namespace: "bynk-diagram-entry" }, () => ({
        resolveDir: root,
        loader: "js",
        contents: [
          ...files.map((file, i) => `import * as m${i} from ${JSON.stringify("./" + file)};`),
          `globalThis.${RUNTIME_GLOBALS.diagram} = { ${files.map((file, i) => `${JSON.stringify(file)}: m${i}`).join(", ")} };`,
        ].join("\n"),
      }));
    },
  };
}

const markdownEntry = {
  name: "bynk-markdown-entry",
  setup(build) {
    build.onResolve({ filter: /^bynk-runtime-markdown$/ }, () => ({ path: "bynk-runtime-markdown", namespace: "bynk-markdown-entry" }));
    build.onLoad({ filter: /.*/, namespace: "bynk-markdown-entry" }, () => ({
      resolveDir: root,
      loader: "js",
      contents: `import markdownIt from "markdown-it";\nglobalThis.${RUNTIME_GLOBALS.markdown} = markdownIt;`,
    }));
  },
};

// The table the hosts load the runtimes by must say what the pages import (`src/webviewRuntimesCore.ts`).
// Like the shared sets above, this is checked once at startup: `--watch` does not re-check `PAGE_RUNTIMES`
// when a page starts importing another runtime, so restart it (or run a plain build) after such a change.
async function hostTable() {
  const built = await esbuild.build({ absWorkingDir: root, entryPoints: ["src/webviewRuntimesCore.ts"], bundle: true, format: "esm", write: false, logLevel: "silent" });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString("base64")}`);
}
const { shared: diagramShared, needs: pageNeeds } = await sharedRuntimes();
{
  const table = await hostTable();
  const wrong = pageViews.flatMap(({ name }) => {
    const have = RUNTIME_ORDER.filter((r) => (table.PAGE_RUNTIMES[`${name}.js`] ?? []).includes(r)).join(", ");
    const want = pageNeeds.get(name).join(", ");
    return have === want ? [] : [`${name}.js imports [${want}] but PAGE_RUNTIMES says [${have}]`];
  });
  const stale = Object.keys(table.PAGE_RUNTIMES).filter((page) => !pageViews.some((v) => `${v.name}.js` === page));
  for (const page of stale) wrong.push(`PAGE_RUNTIMES names ${page}, which is not a page`);
  for (const r of RUNTIME_ORDER) if (table.RUNTIME_SCRIPTS[r] !== RUNTIME_FILES[r]) wrong.push(`RUNTIME_SCRIPTS.${r} is ${table.RUNTIME_SCRIPTS[r]}, the build writes ${RUNTIME_FILES[r]}`);
  if (wrong.length > 0) throw new Error(`src/webviewRuntimesCore.ts is out of step with the pages:\n  ${wrong.join("\n  ")}`);
}

const builds = [
  {
    ...nodeOptions,
    entryPoints: ["bynk-core-entry"],
    outfile: "out/extension.js",
    plugins: [coreEntry(shared, coreUsage)],
    ...(writeCoreMeta && { metafile: true }),
  },
  ...featureBundles.map((feature) => ({
    ...nodeOptions,
    ...(feature.conditions && { conditions: feature.conditions }),
    entryPoints: [feature.entry],
    outfile: `out/features/${feature.name}.js`,
    external: ["vscode", "../extension.js"],
    plugins: [fromCore(shared, feature.corePackages), ...(watch ? [checkCoreNames(feature, coreUsage)] : [])],
  })),
  ...views.map(({ entry, name }) => ({
    ...pageOptions(entry, name),
    ...(name !== "elk" && { banner: runtimeGuard(pageNeeds.get(name), SOFT_PAGES.has(name)) }),
    plugins: name === "elk" ? [] : [sharedElk, sharedMarkdown, sharedDiagram(diagramShared)],
  })),
  { ...pageOptions("bynk-runtime-diagram", "runtime-diagram"), plugins: [diagramEntry(diagramShared), sharedElk] },
  { ...pageOptions("bynk-runtime-markdown", "runtime-markdown"), plugins: [markdownEntry] },
];

if (watch) {
  for (const options of builds) await (await esbuild.context(options)).watch();
  console.log(`watching out/extension.js, ${featureBundles.map((f) => `out/features/${f.name}.js`).join(", ")} and ${[...views.map((v) => v.name), "runtime-diagram", "runtime-markdown"].map((n) => `${n}.js`).join(", ")}`);
} else {
  const results = await Promise.all(builds.map((options) => esbuild.build(options)));
  // `{ bytes, modules: { "src/foo.ts": minified bytes } }`: every input of the core with its bytes in the output.
  const coreAt = builds.findIndex((b) => b.outfile === "out/extension.js");
  const coreOutput = Object.values(results[coreAt].metafile.outputs).find((o) => Object.keys(o.inputs).length > 0);
  const coreMeta = {
    bytes: statSync(path.join(root, "out/extension.js")).size,
    modules: Object.fromEntries(Object.entries(coreOutput?.inputs ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)).map(([file, v]) => [file, v.bytesInOutput])),
  };
  mkdirSync(path.join(root, ".bundle-meta"), { recursive: true });
  writeFileSync(path.join(root, ".bundle-meta/extension.json"), JSON.stringify(coreMeta, null, 1) + "\n");
  if (metafileDir) {
    mkdirSync(metafileDir, { recursive: true });
    results.forEach((result, i) => {
      const outfile = path.relative(path.join(root, "out"), path.resolve(root, builds[i].outfile)).split(path.sep).join("/");
      const file = path.join(metafileDir, `${outfile.replace(/\//g, "__")}.json`);
      writeFileSync(file, JSON.stringify(result.metafile));
    });
  }
  console.log(`built out/extension.js, ${featureBundles.map((f) => `out/features/${f.name}.js`).join(", ")} and ${[...views.map((v) => v.name), "runtime-diagram", "runtime-markdown"].map((n) => `${n}.js`).join(", ")}`);
}
