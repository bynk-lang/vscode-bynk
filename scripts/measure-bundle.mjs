// Measures where the extension's bytes go (#333). Re-run it before and after any bundle change:
//
//   node scripts/measure-bundle.mjs            build with metafiles, print the report
//   node scripts/measure-bundle.mjs --json     the same numbers as JSON (for diffing two runs)
//   node scripts/measure-bundle.mjs --activation   also run `activate()` against a stub host and
//                                              report what executed (see `measureActivation`)
//   node scripts/measure-bundle.mjs --without=projectTree.ts,devServer.ts   what leaves the core
//                                              if nothing eager imported those modules
//   node scripts/measure-bundle.mjs --reuse    read the metafiles of the last run, no rebuild
//
// It runs `scripts/build.mjs` with `BYNK_METAFILE_DIR` set, which writes one esbuild metafile per
// bundle, then reads them. Sizes are the minified output's `bytesInOutput` per input file, so they
// are what the parser sees, not the source size. Nothing here is shipped. CI runs it with `--activation`
// as the last step of the build job, for the log only (it never fails the build).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const args = new Set(process.argv.slice(2));
const metaDir = path.join(os.tmpdir(), "bynk-bundle-meta");
// `--child-load <file>`: time `require(file)` against the stub (run in a fresh process per sample).
const childAt = process.argv.indexOf("--child-load");
if (childAt > 0) {
  const file = path.resolve(process.argv[childAt + 1]);
  const { vscode } = makeVscode();
  const Module = createRequire(import.meta.url)("node:module");
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === "vscode" ? vscode : load.call(this, request, ...rest);
  };
  const t = process.hrtime.bigint();
  createRequire(import.meta.url)(file);
  console.log(Number(process.hrtime.bigint() - t) / 1e6);
  process.exit(0);
}
const kib = (n) => (n / 1024).toFixed(1);
const pad = (s, n) => String(s).padStart(n);

if (!args.has("--reuse")) {
  // Old metafiles of a renamed or removed bundle would be read as if they were current.
  rmSync(metaDir, { recursive: true, force: true });
  execFileSync(process.execPath, ["scripts/build.mjs"], {
    cwd: root,
    env: { ...process.env, BYNK_METAFILE_DIR: metaDir },
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/** Every member of `vscode` the sources name: `vscode.X`, and `import { X } from "vscode"`. */
function vscodeNames() {
  const names = new Set();
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(path.join(dir, e.name));
      else if (e.name.endsWith(".ts")) {
        const text = readFileSync(path.join(dir, e.name), "utf8");
        for (const m of text.matchAll(/\bvscode\.(\w+)/g)) names.add(m[1]);
        for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"vscode"/g)) for (const n of m[1].split(",")) names.add(n.replace(/\btype\b/, "").trim().split(/\s+as\s+/)[0]);
      }
    }
  };
  walk(path.join(root, "src"));
  names.delete("");
  return names;
}

/** A permissive stand-in for the `vscode` module, with the names `code` uses as real own keys. */
function makeVscode() {
  const proxy = () => {
    const target = function () {};
    const p = new Proxy(target, {
      get: (_, key) => (key === Symbol.toPrimitive ? () => "" : key === "then" ? undefined : key === "length" ? 0 : proxy()),
      apply: () => proxy(),
      construct: () => proxy(),
      set: () => true,
      has: () => true,
    });
    return p;
  };
  // esbuild's `__toESM` copies the module's own keys, so the stub needs real own properties:
  // every `vscode.X` the bundle names, as a permissive proxy, under the few real values below.
  // The names come from the sources, so minified output (which renames the namespace) works too.
  const named = vscodeNames();
  const real = (overrides) => {
    const base = {};
    for (const k of named) base[k] = proxy();
    return new Proxy(Object.assign(base, overrides), { get: (t, k) => (k in t ? t[k] : proxy()) });
  };
  const vscode = real({
    workspace: real({
      workspaceFolders: [{ uri: { scheme: "file", fsPath: root, path: root, toString: () => `file://${root}` }, name: "ws", index: 0 }],
      textDocuments: [],
      notebookDocuments: [],
      getConfiguration: () => ({
        // Never resolve or download a real `bynk-lsp`: an unresolvable explicit path makes
        // `ensureServer` report "no server", so the pass is the same on every machine.
        get: (k, d) => (k === "executablePath" ? path.join(root, "no-such-bynk-lsp") : d),
        has: () => false,
        inspect: () => undefined,
        update: async () => {},
      }),
      findFiles: async () => [],
      isTrusted: true,
    }),
    window: real({ visibleTextEditors: [], tabGroups: real({ all: [] }), activeTextEditor: undefined }),
    extensions: real({ getExtension: () => undefined, all: [] }),
    env: real({ remoteName: undefined, appName: "Visual Studio Code", uiKind: 1 }),
    version: "1.100.0",
  });
  return { vscode, proxy };
}

/** `{ name: "features/testing.js", size, inputs: { file: bytes } }` for every bundle built. */
function loadBundles() {
  return readdirSync(metaDir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => {
      const name = f.slice(0, -5).replace(/__/g, "/");
      const meta = JSON.parse(readFileSync(path.join(metaDir, f), "utf8"));
      const out = Object.entries(meta.outputs).find(([, o]) => Object.keys(o.inputs).length > 0);
      const inputs = Object.fromEntries(Object.entries(out?.[1].inputs ?? {}).map(([k, v]) => [k, v.bytesInOutput]));
      const size = statSync(path.join(root, "out", name)).size;
      return { name, size, inputs, meta };
    });
}

/** `node_modules/@scope/pkg/...` is `@scope/pkg`; our own files are `src` (or `src/webview`); the rest `other`. */
function groupOf(file) {
  const m = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file);
  if (m) return m[1];
  if (file.startsWith("src/webview/")) return "src/webview";
  if (file.startsWith("src/")) return "src";
  return `other:${file.split(":")[0]}`;
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const byGroup = (inputs) => {
  const g = new Map();
  for (const [f, b] of Object.entries(inputs)) g.set(groupOf(f), (g.get(groupOf(f)) ?? 0) + b);
  return [...g].sort((a, b) => b[1] - a[1]);
};

const bundles = loadBundles();
const isNode = (b) => b.name === "extension.js" || b.name.startsWith("features/");
const nodeBundles = bundles.filter(isNode);
const pages = bundles.filter((b) => !isNode(b));
const report = { bundles: {}, duplicates: {}, activation: undefined };

// --- 1. per bundle: size, source modules, packages ----------------------------------------------
for (const b of bundles) {
  const attributed = sum(Object.values(b.inputs));
  report.bundles[b.name] = {
    bytes: b.size,
    attributed,
    // The wrapper, `__toESM`/`__commonJS` helpers and the shared-core stubs: bytes no input owns.
    overhead: b.size - attributed,
    modules: Object.entries(b.inputs).sort((a, c) => c[1] - a[1]).map(([file, bytes]) => ({ file, bytes })),
    groups: byGroup(b.inputs).map(([group, bytes]) => ({ group, bytes })),
  };
}

// --- 2. duplicates: an input bundled into more than one output ----------------------------------
// The cost of a duplicate is every copy but the largest (one copy has to exist somewhere). The
// shared-core stubs (`bynk-core:` namespace) are not copies: they are the lazy features' route to
// the core's instance.
function duplicates(set) {
  const seen = new Map();
  for (const b of set) {
    for (const [file, bytes] of Object.entries(b.inputs)) {
      if (!seen.has(file)) seen.set(file, []);
      seen.get(file).push({ bundle: b.name, bytes });
    }
  }
  const rows = [...seen]
    .filter(([, copies]) => copies.length > 1)
    .map(([file, copies]) => ({
      file,
      copies: copies.length,
      bundles: copies.map((c) => c.bundle),
      cost: sum(copies.map((c) => c.bytes)) - Math.max(...copies.map((c) => c.bytes)),
    }))
    .sort((a, c) => c.cost - a.cost);
  const perGroup = new Map();
  for (const r of rows) perGroup.set(groupOf(r.file), (perGroup.get(groupOf(r.file)) ?? 0) + r.cost);
  return { rows, total: sum(rows.map((r) => r.cost)), byGroup: [...perGroup].sort((a, c) => c[1] - a[1]) };
}
report.duplicates.node = duplicates(nodeBundles);
report.duplicates.pages = duplicates(pages.filter((p) => p.name !== "elk.js"));

// --- 2b. what only one module keeps in the core (dominator subtrees) ---------------------------
// Moving a module out of the core saves its own bytes plus every module only it reaches. That is
// the module's dominator subtree in the import graph from `src/extension.ts`. The core's entry
// also names the 50-odd modules the lazy features share (`__bynkCore`), which would make every
// one of them reachable from the root, so that edge is left out: this is the graph as the eager
// code sees it, and a module still shared with a lazy feature is counted where the eager code
// reaches it.
function dominators() {
  const core = bundles.find((b) => b.name === "extension.js");
  const graph = core.meta.inputs;
  const size = core.inputs;
  const entry = "src/extension.ts";
  const succ = (f) => (graph[f]?.imports ?? []).map((i) => i.path).filter((p) => graph[p] && p !== "bynk-core-entry:bynk-core-entry");
  // Reverse post-order, then the iterative algorithm of Cooper, Harvey and Kennedy.
  const order = [], seen = new Set();
  const dfs = (n) => { seen.add(n); for (const m of succ(n)) if (!seen.has(m)) dfs(m); order.push(n); };
  dfs(entry);
  const rpo = order.reverse();
  const idx = new Map(rpo.map((n, i) => [n, i]));
  const preds = new Map(rpo.map((n) => [n, []]));
  for (const n of rpo) for (const m of succ(n)) preds.get(m).push(n);
  const idom = new Map([[entry, entry]]);
  const intersect = (a, b) => {
    while (a !== b) {
      while (idx.get(a) > idx.get(b)) a = idom.get(a);
      while (idx.get(b) > idx.get(a)) b = idom.get(b);
    }
    return a;
  };
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of rpo.slice(1)) {
      const ps = preds.get(n).filter((p) => idom.has(p));
      let d = ps[0];
      for (const p of ps.slice(1)) d = intersect(p, d);
      if (idom.get(n) !== d) { idom.set(n, d); changed = true; }
    }
  }
  const own = new Map(rpo.map((n) => [n, size[n] ?? 0]));
  const sub = new Map(own);
  for (const n of [...rpo].reverse()) if (n !== entry) sub.set(idom.get(n), sub.get(idom.get(n)) + sub.get(n));
  const parent = (n) => idom.get(n);
  return rpo
    .filter((n) => n.startsWith("src/") && n !== entry)
    .map((n) => ({ file: n, own: own.get(n), subtree: sub.get(n), by: parent(n) }))
    .sort((a, b) => b.subtree - a.subtree);
}
report.dominators = dominators();

// `--without a.ts,b.ts`: the minified bytes that would leave the core if nothing eager imported
// those modules (an upper bound for making them lazy: a feature's eager shell stays). It counts
// every module that becomes unreachable, so overlapping candidates are not added twice.
function without(list) {
  const core = bundles.find((b) => b.name === "extension.js");
  const graph = core.meta.inputs;
  const cut = new Set(list);
  const reach = (skip) => {
    const seen = new Set(["src/extension.ts"]), stack = ["src/extension.ts"];
    while (stack.length) for (const i of graph[stack.pop()]?.imports ?? []) {
      if (!graph[i.path] || i.path === "bynk-core-entry:bynk-core-entry" || skip.has(i.path) || seen.has(i.path)) continue;
      seen.add(i.path); stack.push(i.path);
    }
    return seen;
  };
  const all = reach(new Set()), kept = reach(cut);
  const gone = [...all].filter((f) => !kept.has(f));
  return { requested: list, bytes: sum(gone.map((f) => core.inputs[f] ?? 0)), modules: gone.map((f) => ({ file: f, bytes: core.inputs[f] ?? 0 })).sort((a, b) => b.bytes - a.bytes) };
}
const withoutArg = process.argv.find((a) => a.startsWith("--without="));
if (withoutArg) {
  const r = without(withoutArg.slice(10).split(",").map((f) => (f.startsWith("src/") ? f : `src/${f}`)));
  console.log(`${kib(r.bytes)} KiB leave the core, ${r.modules.length} modules:`);
  for (const m of r.modules) console.log(`${pad(kib(m.bytes), 9)} KiB  ${m.file}`);
  process.exit(0);
}

// --- 3. what activation executes (V8 block coverage over an unminified core) --------------------
// `activate()` runs against a stub `vscode` whose every member is a callable, constructible,
// indexable proxy, with a few real values where `activate` branches on them. V8's precise coverage
// says which byte ranges of the unminified core ran; esbuild's `// src/x.ts` section comments say
// which module owns each range. "Executed" is therefore what module top-levels and `activate()`
// and its synchronous callees run, not what a later command or event would run. It is a
// lower bound on what a session uses and an upper bound on what a session needs at start-up.
async function measureActivation() {
  const esbuild = await import("esbuild");
  const dir = mkdtempSync(path.join(os.tmpdir(), "bynk-activation-"));
  const outfile = path.join(dir, "extension.js");
  await esbuild.build({
    absWorkingDir: root,
    entryPoints: ["src/extension.ts"],
    outfile,
    bundle: true,
    minify: false,
    format: "cjs",
    platform: "node",
    target: "node18",
    external: ["vscode"],
    // Sections are marked `// src/x.ts` and `// node_modules/pkg/...` in unminified output.
    legalComments: "none",
    logLevel: "silent",
  });
  const code = readFileSync(outfile, "utf8");
  // Section markers, in order. A marker is a line comment at column 0 naming a source path.
  const marks = [...code.matchAll(/^\/\/ ((?:src|node_modules)\/[^\n]+)$/gm)].map((m) => ({ file: m[1], at: m.index }));

  const { vscode, proxy } = makeVscode();
  const Module = createRequire(import.meta.url)("node:module");
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === "vscode" ? vscode : load.call(this, request, ...rest);
  };

  const inspector = createRequire(import.meta.url)("node:inspector");
  const session = new inspector.Session();
  session.connect();
  const post = (m, p) => new Promise((res, rej) => session.post(m, p, (e, r) => (e ? rej(e) : res(r))));
  await post("Profiler.enable");
  await post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  const t0 = process.hrtime.bigint();
  const ext = createRequire(import.meta.url)(outfile);
  const tLoad = process.hrtime.bigint();
  const subscriptions = [];
  const store = () => ({ get: (_k, d) => d, update: async () => {}, keys: () => [], setKeysForSync() {} });
  let activateError;
  let timer;
  try {
    await Promise.race([
      ext.activate({
        subscriptions,
        extensionUri: vscode.Uri,
        extensionPath: root,
        globalStorageUri: { fsPath: dir, path: dir },
        storageUri: undefined,
        globalState: store(),
        workspaceState: store(),
        secrets: { get: async () => undefined, store: async () => {}, delete: async () => {}, onDidChange: () => ({ dispose() {} }) },
        extension: { packageJSON: JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) },
        environmentVariableCollection: proxy(),
        asAbsolutePath: (p) => path.join(root, p),
        extensionMode: 1,
      }),
      new Promise((_, rej) => (timer = setTimeout(() => rej(new Error("activate() did not settle in 10 s")), 10_000))),
    ]);
  } catch (e) {
    activateError = String(e?.stack ?? e).split("\n").slice(0, 4).join(" | ");
  }
  clearTimeout(timer);
  const tAct = process.hrtime.bigint();
  await new Promise((r) => setTimeout(r, 300));
  const { result } = await post("Profiler.takePreciseCoverage");
  session.disconnect();
  Module._load = load;

  const ours = result.find((s) => s.url.endsWith(path.basename(outfile)) && s.url.includes(dir.split(path.sep).pop()));
  if (!ours) throw new Error("no coverage for the core bundle");
  // Per-byte execution count: apply every range, outermost first, so the innermost wins.
  const ranges = ours.functions.flatMap((f) => f.ranges).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  const counts = new Uint32Array(code.length);
  for (const r of ranges) counts.fill(r.count, r.startOffset, Math.min(r.endOffset, code.length));
  const mods = new Map();
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].at, end = i + 1 < marks.length ? marks[i + 1].at : code.length;
    let ran = 0;
    for (let j = start; j < end; j++) if (counts[j] > 0) ran++;
    const m = mods.get(marks[i].file) ?? { total: 0, ran: 0 };
    m.total += end - start;
    m.ran += ran;
    mods.set(marks[i].file, m);
  }
  const rows = [...mods].map(([file, v]) => ({ file, total: v.total, ran: v.ran, never: v.total - v.ran })).sort((a, b) => b.never - a.never);
  // The unminified ranges scaled onto the minified bytes the budget counts: a module's minified
  // size times the fraction of it that never ran.
  const minified = report.bundles["extension.js"].modules;
  const minSize = new Map(minified.map((m) => [m.file, m.bytes]));
  for (const r of rows) {
    r.minified = minSize.get(r.file) ?? 0;
    r.minIdle = Math.round(r.minified * (r.total ? r.never / r.total : 0));
  }
  const idleBy = new Map();
  for (const r of rows) {
    const g = groupOf(r.file), v = idleBy.get(g) ?? { minified: 0, minIdle: 0 };
    v.minified += r.minified; v.minIdle += r.minIdle; idleBy.set(g, v);
  }
  // Cold `require()` of the shipped, minified core in a fresh process, median of 15.
  const samples = Array.from({ length: 15 }, () =>
    Number(execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--child-load", path.join(root, "out/extension.js")], { encoding: "utf8" })),
  ).sort((x, y) => x - y);
  return {
    minifiedRequireMs: { median: samples[7], min: samples[0], max: samples[14] },
    idleByGroup: [...idleBy].map(([group, v]) => ({ group, ...v })).sort((a, b) => b.minIdle - a.minIdle),
    unminifiedBytes: code.length,
    loadMs: Number(tLoad - t0) / 1e6,
    activateMs: Number(tAct - tLoad) / 1e6,
    activateError,
    executed: sum(rows.map((r) => r.ran)),
    neverExecuted: sum(rows.map((r) => r.never)),
    modules: rows,
  };
}
if (args.has("--activation")) report.activation = await measureActivation();

// --- output --------------------------------------------------------------------------------------
if (args.has("--json")) {
  await new Promise((done) => process.stdout.write(JSON.stringify(report, null, 1) + "\n", done));
  process.exit(0);
}

const TOP = Number(process.env.TOP ?? 25);
console.log("== bundle sizes (bytes on disk) ==");
for (const b of bundles) console.log(`${pad(kib(b.size), 9)} KiB  out/${b.name}`);
console.log(`${pad(kib(sum(bundles.map((b) => b.size))), 9)} KiB  total desktop`);
console.log(`${pad(kib(sum(nodeBundles.map((b) => b.size))), 9)} KiB  of which Node bundles (extension.js + features/)`);

for (const name of ["extension.js"]) {
  const b = report.bundles[name];
  console.log(`\n== ${name}: ${kib(b.bytes)} KiB; ${kib(b.overhead)} KiB is wrapper and shared-core stubs ==`);
  console.log("by group:");
  for (const g of b.groups.slice(0, 12)) console.log(`${pad(kib(g.bytes), 9)} KiB  ${g.group}`);
  console.log(`top ${TOP} modules:`);
  for (const m of b.modules.slice(0, TOP)) console.log(`${pad(kib(m.bytes), 9)} KiB  ${m.file}`);
}

console.log("\n== packages in every Node bundle (KiB) ==");
for (const b of nodeBundles) {
  const pk = report.bundles[b.name].groups.filter((g) => g.group !== "src");
  if (pk.length) console.log(`${b.name}: ${pk.slice(0, 5).map((g) => `${g.group} ${kib(g.bytes)}`).join(", ")}`);
}

console.log("\n== the other bundles' src vs packages (KiB) ==");
for (const b of pages) {
  const g = report.bundles[b.name].groups;
  console.log(`${pad(kib(b.size), 9)}  ${b.name.padEnd(22)} ${g.slice(0, 3).map((x) => `${x.group} ${kib(x.bytes)}`).join(", ")}`);
}

console.log("\n== what only one module keeps in the core: bytes that leave extension.js if it goes lazy ==");
console.log("(subtree = the module plus every module only it reaches, by import from src/extension.ts; own = its bytes)");
for (const r of report.dominators.slice(0, Number(process.env.TOP ?? 25)))
  console.log(`${pad(kib(r.subtree), 9)} KiB subtree  ${pad(kib(r.own), 6)} own  ${r.file}  (kept by ${r.by})`);

const show = (title, d) => {
  console.log(`\n== ${title}: ${kib(d.total)} KiB of duplicated code ==`);
  console.log("by group:", d.byGroup.slice(0, 6).map(([g, b]) => `${g} ${kib(b)}`).join(", ") || "none");
  for (const r of d.rows.slice(0, 15)) console.log(`${pad(kib(r.cost), 9)} KiB  ${r.file}  (${r.copies}: ${r.bundles.join(", ")})`);
};
show("duplicates across Node bundles", report.duplicates.node);
show("duplicates across webview pages (elk.js excluded: it is the shared copy)", report.duplicates.pages);

if (report.activation) {
  const a = report.activation;
  console.log(`\n== activation (stub host; unminified core ${kib(a.unminifiedBytes)} KiB) ==`);
  console.log(`minified out/extension.js require(): median ${a.minifiedRequireMs.median.toFixed(0)} ms (${a.minifiedRequireMs.min.toFixed(0)}-${a.minifiedRequireMs.max.toFixed(0)}) over 15 cold processes, stub host`);
  console.log(`unminified require() ${a.loadMs.toFixed(0)} ms, activate() ${a.activateMs.toFixed(0)} ms${a.activateError ? `, activate threw: ${a.activateError}` : ""}`);
  console.log(`executed ${kib(a.executed)} KiB, never executed ${kib(a.neverExecuted)} KiB (${((100 * a.neverExecuted) / (a.executed + a.neverExecuted)).toFixed(0)}%)`);
  console.log("minified KiB that never ran during activation, by group (idle of total):");
  for (const g of a.idleByGroup.slice(0, 8)) console.log(`${pad(kib(g.minIdle), 9)} of ${pad(kib(g.minified), 6)}  ${g.group}`);
  console.log(`  total idle ${kib(sum(a.idleByGroup.map((g) => g.minIdle)))} of ${kib(sum(a.idleByGroup.map((g) => g.minified)))} KiB`);
  console.log("our own largest modules, minified KiB (idle share during activation):");
  for (const r of a.modules.filter((m) => m.file.startsWith("src/")).sort((x, y) => y.minified - x.minified).slice(0, TOP))
    console.log(`${pad(kib(r.minified), 9)} KiB  ${String(Math.round((100 * r.never) / r.total)).padStart(3)}% idle  ${r.file}`);
}
process.exit(0);
