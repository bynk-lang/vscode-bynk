// ESM spike (#333, docs/design/esm-spike.md): build the core and the lazy features as ES modules
// with esbuild `splitting`, into a staged copy of the extension that VS Code can load.
//
//   node docs/design/esm-spike/build-esm.mjs --stage <dir> [--entry=esm|cjs-stub] [--ext=js|mjs]
//                                            [--no-banner] [--inject] [--no-split] [--minify=false]
//
// It changes nothing under `src/` or `out/`: `lazyFeature.ts` is rewritten in memory by a plugin
// (see `esmLazyFeature`), and the staged extension gets its own `package.json`.
//
//   --entry=esm       `main` is the ESM core itself (default)
//   --entry=cjs-stub  `main` is a CommonJS stub that `import()`s the ESM core
//   --ext=js          `.js` files, with `"type": "module"` in package.json (default)
//   --ext=mjs         `.mjs` files, no `"type"`
//   --no-banner       leave out the `require`/`__dirname` shim (to show what breaks without it)
//   --inject          (negative result: fails at activation) the shim as one injected module, not a banner in every file
//   --no-split        `splitting: false`: each entry carries its own copy of what it shares
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as esbuild from "esbuild";

import { lazyFeatures } from "../../../scripts/lazy-features.mjs";
import { onDemandBundles } from "../../../scripts/server-bundles.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const arg = (name, dflt) => {
  const i = process.argv.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return dflt;
  return process.argv[i].includes("=") ? process.argv[i].split("=")[1] : process.argv[i + 1];
};
const flag = (name) => process.argv.includes(`--${name}`);

// Refuse a stage that is, contains or lies inside the repository: it is deleted and rewritten.
function checkedStage(value, root) {
  if (!value || value.startsWith("--")) throw new Error("--stage <dir> is required: a scratch folder outside the repository");
  const dir = path.resolve(value);
  const down = path.relative(root, dir); // dir relative to the repo
  const up = path.relative(dir, root); // the repo relative to dir
  const within = (r) => r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
  if (within(down) || within(up)) throw new Error(`--stage ${dir} is the repository, inside it or above it; use a scratch folder elsewhere`);
  return dir;
}
const stage = checkedStage(arg("stage"), root);
const entryKind = arg("entry", "esm");
const ext = arg("ext", "js");
const splitting = !flag("no-split");
const minify = arg("minify", "true") !== "false";
const banner = !flag("no-banner") && !flag("inject");
const outExt = ext === "mjs" ? ".mjs" : ".js";

const inject = flag("inject"); // `require`/`__dirname` from one shared module (esbuild `inject`) instead of a banner in every file

// `virtualServer` resolves the browser language client (`conditions: ["browser"]`), so it is its own build.
const sameResolution = [...lazyFeatures, ...onDemandBundles.filter((b) => !b.conditions)];
const browserConditioned = onDemandBundles.filter((b) => b.conditions);

/** What `lazyFeature.ts` becomes in the ESM build: `requireFeature` and `load` for ESM. See the note, section 4. */
function esmLazyFeature() {
  const HELPERS = `
import { createRequire as __createRequire } from "node:module";
import { pathToFileURL as __pathToFileURL } from "node:url";
// The extension's folder comes from the host, not from \`__dirname\`: with \`splitting\` this module may
// sit in a chunk (out/chunks/), so \`import.meta.url\` is not the core's.
function __featureFile(name: string): string {
  const root = vscode.extensions.getExtension("bynk-lang.bynk-vscode")!.extensionPath;
  return path.join(root, "out", "features", \`\${name}${outExt}\`);
}
// Async: what \`LazyFeature.load\` awaits.
async function importFeature<M>(name: string): Promise<M> {
  return (await import(__pathToFileURL(__featureFile(name)).href)) as M;
}
`;
  const OLD_REQUIRE = 'return require(path.join(__dirname, "features", `${name}.js`)) as M;';
  const NEW_REQUIRE = "return __createRequire(__pathToFileURL(__featureFile(name)))(__featureFile(name)) as M; // require(esm): synchronous, Node 22.12+";
  const OLD_LOAD = "load: () => requireFeature<M>(options.name),";
  const NEW_LOAD = "load: () => importFeature<M>(options.name),";
  return {
    name: "esm-lazy-feature",
    setup(build) {
      build.onLoad({ filter: /src[\\/]lazyFeature\.ts$/ }, (args) => {
        let src = readFileSync(args.path, "utf8");
        for (const [a, b] of [[OLD_REQUIRE, NEW_REQUIRE], [OLD_LOAD, NEW_LOAD]]) {
          if (!src.includes(a)) throw new Error(`spike: lazyFeature.ts no longer contains ${JSON.stringify(a)}; update esmLazyFeature`);
          src = src.replace(a, b);
        }
        src = src.replace('import * as vscode from "vscode";', `import * as vscode from "vscode";${HELPERS}`);
        return { contents: src, loader: "ts", resolveDir: path.dirname(args.path) };
      });
    },
  };
}

const BANNER = [
  'import { createRequire as __bynkCreateRequire } from "node:module";',
  'import { fileURLToPath as __bynkFileURLToPath } from "node:url";',
  'import { dirname as __bynkDirname } from "node:path";',
  "const require = __bynkCreateRequire(import.meta.url);",
  "const __filename = __bynkFileURLToPath(import.meta.url);",
  "const __dirname = __bynkDirname(__filename);",
].join("\n");

const out = path.join(stage, "out");
rmSync(stage, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
// A module that exports `require` (and `__dirname`, `__filename`): esbuild imports it into only the files that use them.
const injectShim = path.join(stage, "inject-shim.mjs");
writeFileSync(injectShim, [
  'import { createRequire } from "node:module";',
  'import { fileURLToPath } from "node:url";',
  'import { dirname } from "node:path";',
  "export const require = createRequire(import.meta.url);",
  "export const __filename = fileURLToPath(import.meta.url);",
  "export const __dirname = dirname(__filename);",
  "",
].join("\n"));

const common = {
  absWorkingDir: root,
  bundle: true,
  minify,
  format: "esm",
  platform: "node",
  target: "node18",
  external: ["vscode"],
  metafile: true,
  outdir: out,
  outExtension: { ".js": outExt },
  entryNames: "[dir]/[name]",
  chunkNames: "chunks/[name]-[hash]",
  plugins: [esmLazyFeature()],
  ...(banner && { banner: { js: BANNER } }),
  ...(inject && { inject: [injectShim] }),
  logLevel: "warning",
};

const entries = { extension: "src/extension.ts" };
for (const f of sameResolution) entries[`features/${f.name}`] = f.entry;

const main = await esbuild.build({ ...common, entryPoints: entries, splitting });
const metas = [{ label: "core + features", meta: main.metafile, conditioned: false }];
for (const f of browserConditioned) {
  // Its own build: the browser client is a different set of files, so nothing is shared with the core.
  const r = await esbuild.build({ ...common, entryPoints: { [`features/${f.name}`]: f.entry }, conditions: f.conditions, splitting: false, chunkNames: `chunks/${f.name}-[hash]` });
  metas.push({ label: f.name, meta: r.metafile, conditioned: true });
}
writeFileSync(path.join(stage, "metafile.json"), JSON.stringify(metas.map((m) => ({ label: m.label, ...m.meta }))));

// The staged extension: the repo's static files, the repo's webview pages (unchanged iife), and a package.json for the spike.
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
if (entryKind === "cjs-stub") {
  pkg.main = "./out/stub.js";
  delete pkg.type; // a CommonJS stub: no "type", `.js`
  if (ext === "js") {
    // the core is `.js` ESM, so the folder needs `"type": "module"` below it, and the stub must stay CommonJS: `.cjs`
    pkg.main = "./out/stub.cjs";
  }
  writeFileSync(
    path.join(out, ext === "js" ? "stub.cjs" : "stub.js"),
    [
      "// CommonJS stub: the extension host `require`s this and it `import()`s the ESM core.",
      'let core;',
      `exports.activate = async (context) => { core = await import("./extension${outExt}"); return core.activate(context); };`,
      "exports.deactivate = () => core?.deactivate?.();",
      "",
    ].join("\n"),
  );
} else {
  pkg.main = `./out/extension${outExt}`;
}
if (ext === "js") pkg.type = "module";
else delete pkg.type;
delete pkg.scripts; // not needed, and `vscode:prepublish` would build
writeFileSync(path.join(stage, "package.json"), JSON.stringify(pkg, null, 2));
for (const f of ["README.md", "LICENSE-MIT", "LICENSE-APACHE", "language-configuration.json"]) if (existsSync(path.join(root, f))) cpSync(path.join(root, f), path.join(stage, f));
for (const d of ["assets", "snippets", "syntaxes", "themes", "walkthroughs"]) if (existsSync(path.join(root, d))) cpSync(path.join(root, d), path.join(stage, d), { recursive: true });
// Webview pages and ELK: built by `npm run build`, unchanged by the spike (they are browser `iife`s).
for (const f of readdirSync(path.join(root, "out"))) {
  if (f.endsWith(".js") && f !== "extension.js") cpSync(path.join(root, "out", f), path.join(out, f));
}

// ---- the report ----
const KiB = (n) => (n / 1024).toFixed(1).padStart(8) + " KiB";
const files = [];
(function walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(m?js)$/.test(e.name) && /out[\\/](extension|features|chunks)/.test(p)) files.push(p);
  }
})(out);
const rel = (p) => path.relative(out, p).split(path.sep).join("/");
// The static-import closure of an output file: what loads when it does (`import()` edges are not followed).
const outputs = Object.fromEntries(metas.flatMap((m) => Object.entries(m.meta.outputs).map(([k, v]) => [path.relative(root, path.resolve(root, k)), v])));
function closure(file) {
  const seen = new Set();
  (function visit(f) {
    if (seen.has(f)) return;
    seen.add(f);
    for (const imp of outputs[f]?.imports ?? []) if (imp.kind === "import-statement" && !imp.external) visit(path.relative(root, path.resolve(root, imp.path)));
  })(file);
  return seen;
}
const sizeOf = (key) => statSync(path.join(root, key)).size;
const entryKeys = Object.entries(outputs).filter(([, o]) => o.entryPoint).map(([k]) => k);
const coreKey = entryKeys.find((k) => k.endsWith(`extension${outExt}`));
console.log(`staged ${entryKind} / ${ext} / splitting=${splitting} / banner=${banner} / minify=${minify} -> ${stage}`);
console.log("\n== output files ==");
for (const f of files.sort()) console.log(`${KiB(statSync(f).size)}  ${rel(f)}`);
const total = files.reduce((s, f) => s + statSync(f).size, 0);
console.log(`${KiB(total)}  total of the Node bundles (extension + features + chunks)`);
const core = closure(coreKey);
const coreBytes = [...core].reduce((s, k) => s + sizeOf(k), 0);
console.log(`\n== loaded at activation: ${rel(path.join(root, coreKey))} and the chunks it imports statically ==`);
for (const k of [...core].sort()) console.log(`${KiB(sizeOf(k))}  ${rel(path.join(root, k))}`);
console.log(`${KiB(coreBytes)}  eager total`);
console.log("\n== per lazy feature: its own file + chunks it needs that the core does not already load ==");
for (const k of entryKeys.filter((k) => k !== coreKey)) {
  const own = [...closure(k)].filter((c) => !core.has(c));
  console.log(`${KiB(own.reduce((s, c) => s + sizeOf(c), 0))}  ${rel(path.join(root, k))}  (${own.length} file${own.length === 1 ? "" : "s"})`);
}
// A feature entry's source module must not be in the core's eager closure (it would not be lazy).
const eagerInputs = new Set([...core].flatMap((k) => Object.keys(outputs[k]?.inputs ?? {})));
for (const f of sameResolution) if (eagerInputs.has(f.entry)) console.log(`!! ${f.entry} is in the eager closure: ${f.name} would not be lazy`);
// Module identity, the property `__bynkCore` exists for: in the one build that holds the core and the
// features, every `src/` module and every package file must be in exactly one output file. With
// `splitting` that is by construction (ESM evaluates a module once); with `--no-split` it is not.
const where = new Map();
for (const [file, o] of Object.entries(main.metafile.outputs)) {
  for (const input of Object.keys(o.inputs)) if (input.startsWith("src/")) where.set(input, [...(where.get(input) ?? []), rel(path.join(root, file))]);
}
const duplicated = [...where].filter(([, v]) => v.length > 1);
console.log(`\n== identity: ${where.size} src/ modules in the core+features build; ${duplicated.length} appear in more than one output file ==`);
for (const [k, v] of duplicated.slice(0, 8)) console.log(`   ${k}: ${v.join(", ")}`);
if (duplicated.length > 8) console.log(`   ... and ${duplicated.length - 8} more`);

