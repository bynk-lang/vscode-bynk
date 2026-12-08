// Build the extension: the Node entry (`out/extension.js`) and one browser
// bundle per webview (entry points are found by `// @webview-entry`; see
// webview-entries.mjs).
//
//   node scripts/build.mjs            minified, once
//   node scripts/build.mjs --watch    unminified, with sourcemaps, rebuilt on change
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as esbuild from "esbuild";

import { lazyFeatures } from "./lazy-features.mjs";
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
  const core = inputsOf(await probe({ ...nodeOptions, entryPoints: ["src/extension.ts"], outfile: "out/extension.js" }));
  const shared = new Set();
  for (const { name, entry, conditions } of featureBundles) {
    if (core.has(entry)) throw new Error(`${entry} is in the core bundle: src/extension.ts reaches it other than as a type, so \`out/features/${name}.js\` would not be lazy`);
    const feature = inputsOf(await probe({ ...nodeOptions, ...(conditions && { conditions }), entryPoints: [entry], outfile: `out/features/${name}.js` }));
    // Only our own modules are shared: a package is duplicated, since the core would export it
    // wrapped for ESM (`__toESM`), which breaks a package whose `module.exports` is a function.
    for (const file of feature) if (core.has(file) && file.startsWith("src/")) shared.add(file);
  }
  return [...shared].sort();
}

/** The core's entry: `extension.ts` plus, as `__bynkCore`, every module a feature shares with it. */
function coreEntry(shared) {
  const names = shared.map((_, i) => `m${i}`);
  const pkgs = corePackageNames.map((name, i) => ({ name, id: `p${i}` }));
  return {
    name: "bynk-core-entry",
    setup(build) {
      build.onResolve({ filter: /^bynk-core-entry$/ }, () => ({ path: "bynk-core-entry", namespace: "bynk-core-entry" }));
      build.onLoad({ filter: /.*/, namespace: "bynk-core-entry" }, () => ({
        resolveDir: root,
        loader: "js",
        contents: [
          'export * from "./src/extension.ts";',
          ...shared.map((file, i) => `import * as ${names[i]} from ${JSON.stringify("./" + file)};`),
          `export const __bynkCore = { ${shared.map((file, i) => `${JSON.stringify(file)}: ${names[i]}`).join(", ")} };`,
          // Packages a feature takes from the core by name (`corePackages` in `server-bundles.mjs`).
          ...pkgs.map(({ name, id }) => `import * as ${id} from ${JSON.stringify(name)};`),
          `export const __bynkPackages = { ${pkgs.map(({ name, id }) => `${JSON.stringify(name)}: ${id}`).join(", ")} };`,
        ].join("\n"),
      }));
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
// The packages the core holds that a feature takes from it by name. Sharing a package is safe only when
// its `module.exports` is an object (the core exports it wrapped for ESM, which breaks a function).
const corePackageNames = [...new Set(featureBundles.flatMap((f) => Object.values(f.corePackages ?? {})))].sort();
const builds = [
  {
    ...nodeOptions,
    entryPoints: ["bynk-core-entry"],
    outfile: "out/extension.js",
    plugins: [coreEntry(shared)],
  },
  ...featureBundles.map(({ name, entry, conditions, corePackages }) => ({
    ...nodeOptions,
    ...(conditions && { conditions }),
    entryPoints: [entry],
    outfile: `out/features/${name}.js`,
    external: ["vscode", "../extension.js"],
    plugins: [fromCore(shared, corePackages)],
  })),
  ...views.map(({ entry, name }) => ({
    ...common,
    entryPoints: [entry],
    outfile: path.posix.join("out", `${name}.js`),
    format: "iife",
    platform: "browser",
    target: "es2022",
    plugins: name === "elk" ? [] : [sharedElk],
  })),
];

if (watch) {
  for (const options of builds) await (await esbuild.context(options)).watch();
  console.log(`watching out/extension.js, ${featureBundles.map((f) => `out/features/${f.name}.js`).join(", ")} and ${views.map((v) => `${v.name}.js`).join(", ")}`);
} else {
  const results = await Promise.all(builds.map((options) => esbuild.build(options)));
  if (metafileDir) {
    mkdirSync(metafileDir, { recursive: true });
    results.forEach((result, i) => {
      const outfile = path.relative(path.join(root, "out"), path.resolve(root, builds[i].outfile)).split(path.sep).join("/");
      const file = path.join(metafileDir, `${outfile.replace(/\//g, "__")}.json`);
      writeFileSync(file, JSON.stringify(result.metafile));
    });
  }
  console.log(`built out/extension.js, ${featureBundles.map((f) => `out/features/${f.name}.js`).join(", ")} and ${views.map((v) => `${v.name}.js`).join(", ")}`);
}
