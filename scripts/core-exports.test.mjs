// The shared core's named exports (#333, slice 1): what the probe reads from a feature, what the core's
// entry exports, and the refusals (a default import, a name the core does not export, a form the probe
// cannot read). Run with `npm run test:contract`.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import * as esbuild from "esbuild";

import { coreEntrySource, mergeUsage, missingFromCore, parseSharedImports, probeFeatureImports } from "./core-exports.mjs";

const P = "bynk-core:";
const names = (...n) => ({ names: new Set(n), whole: false });

test("parseSharedImports reads named, aliased and multi-line imports", () => {
  const used = parseSharedImports(
    [
      `import { a, b as c } from "${P}src/x.ts";`,
      `import {\n  d,\n  e as f\n} from "${P}src/y.ts";`,
      `import { g } from "${P}src/x.ts";`,
      `import { h } from "./not-shared.js";`,
    ].join("\n"),
  );
  assert.deepEqual([...used.get("src/x.ts").names].sort(), ["a", "b", "g"]);
  assert.deepEqual([...used.get("src/y.ts").names].sort(), ["d", "e"]);
  assert.equal(used.get("src/x.ts").whole, false);
  assert.equal(used.size, 2);
});

test("parseSharedImports treats a namespace, export * and a dynamic import as the whole module", () => {
  const used = parseSharedImports(
    [`import * as ns from "${P}src/a.ts";`, `export * from "${P}src/b.ts";`, `export * as c from "${P}src/c.ts";`, `await import("${P}src/d.ts");`, `__require("${P}src/e.ts");`].join("\n"),
  );
  for (const f of ["a", "b", "c", "d", "e"]) assert.equal(used.get(`src/${f}.ts`).whole, true, f);
});

test("parseSharedImports refuses a default import of a shared module", () => {
  for (const text of [`import d from "${P}src/x.ts";`, `import d, { a } from "${P}src/x.ts";`, `import { default as d } from "${P}src/x.ts";`, `export { default } from "${P}src/x.ts";`]) {
    assert.throws(() => parseSharedImports(text), /default export of the shared module src\/x\.ts/, text);
  }
});

test("parseSharedImports fails closed on a use it cannot read", () => {
  assert.throws(() => parseSharedImports(`const m = "${P}src/x.ts";`), /cannot read as an import/);
});

test("parseSharedImports notes a bare import without names", () => {
  const used = parseSharedImports(`import "${P}src/x.ts";`);
  assert.equal(used.get("src/x.ts").names.size, 0);
});

test("mergeUsage unions the names over the features", () => {
  const merged = mergeUsage([new Map([["src/x.ts", names("a")]]), new Map([["src/x.ts", names("b")], ["src/y.ts", { names: new Set(), whole: true }]])]);
  assert.deepEqual([...merged.get("src/x.ts").names].sort(), ["a", "b"]);
  assert.equal(merged.get("src/y.ts").whole, true);
});

test("coreEntrySource exports the names used, as live getters, and nothing else", () => {
  const src = coreEntrySource(
    ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"],
    new Map([["src/a.ts", names("one", "two")], ["src/b.ts", { names: new Set(), whole: true }], ["src/c.ts", names()]]),
  );
  assert.match(src, /^export \* from "\.\/src\/extension\.ts";/);
  assert.match(src, /import \{ one as m0_0, two as m0_1 \} from "\.\/src\/a\.ts";/);
  assert.match(src, /"src\/a\.ts": \{ get "one"\(\) \{ return m0_0; \}, get "two"\(\) \{ return m0_1; \} \}/);
  assert.match(src, /import \* as m1 from "\.\/src\/b\.ts";/);
  assert.match(src, /"src\/c\.ts": \{\}/);
  assert.doesNotMatch(src, /src\/d\.ts/);
});

test("missingFromCore accepts what the core exports and refuses a name it does not", () => {
  const exported = new Map([["src/x.ts", names("a", "b")]]);
  assert.deepEqual(missingFromCore("scenario", new Map([["src/x.ts", names("a")]]), exported), []);
  assert.deepEqual(missingFromCore("scenario", new Map(), exported), []);
  const problems = missingFromCore("scenario", new Map([["src/x.ts", names("a", "zz")]]), exported);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /lazy feature scenario takes `zz` from src\/x\.ts, which the core does not export/);
  assert.match(missingFromCore("scenario", new Map([["src/q.ts", names("a")]]), exported)[0], /does not export it/);
  assert.match(missingFromCore("scenario", new Map([["src/x.ts", { names: new Set(), whole: true }]]), exported)[0], /whole module/);
  // A module the core exports whole serves any name.
  assert.deepEqual(missingFromCore("f", new Map([["src/x.ts", names("zz")]]), new Map([["src/x.ts", { names: new Set(), whole: true }]])), []);
});

// The whole path against a real build: a shared module with state, a feature that imports it by name.
function fixture(files) {
  const dir = mkdtempSync(path.join(tmpdir(), "bynk-core-exports-"));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  return dir;
}
const probe = (dir, entry, shared) =>
  probeFeatureImports({ absWorkingDir: dir, bundle: true, platform: "node", entryPoints: [entry], outfile: "out/f.js" }, shared, (f) => path.relative(dir, path.resolve(dir, f)).split(path.sep).join("/"));

test("probeFeatureImports finds the names a feature takes, through a re-export and an alias", async () => {
  const dir = fixture({
    "src/state.ts": "export let count = 0; export function bump() { count++; } export const unused = 1;",
    "src/mid.ts": 'export { bump as tick } from "./state";',
    "src/feature.ts": 'import { count } from "./state"; import { tick } from "./mid"; export const run = () => { tick(); return count; };',
  });
  try {
    const used = await probe(dir, "src/feature.ts", ["src/state.ts"]);
    assert.deepEqual([...used.get("src/state.ts").names].sort(), ["bump", "count"]);
    assert.ok(![...used.get("src/state.ts").names].includes("unused"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a feature with a default import of a shared module fails the probe", async () => {
  const dir = fixture({
    "src/state.ts": "export default { n: 1 }; export const a = 1;",
    "src/feature.ts": 'import state from "./state"; export const run = () => state.n;',
  });
  try {
    await assert.rejects(probe(dir, "src/feature.ts", ["src/state.ts"]), /default export of the shared module src\/state\.ts/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a stateful module stays one instance, and a live binding stays live, through the generated entry", async () => {
  const dir = fixture({
    "src/state.ts": "export let count = 0; export function bump() { count++; } export const unused = 'UNUSED_MARKER';",
    "src/extension.ts": 'import { bump } from "./state"; export const activate = () => bump();',
    "src/feature.ts": 'import { count, bump } from "./state"; export const run = () => { bump(); return count; };',
  });
  try {
    const shared = ["src/state.ts"];
    const used = await probe(dir, "src/feature.ts", shared);
    const entry = {
      name: "entry",
      setup(build) {
        build.onResolve({ filter: /^entry$/ }, () => ({ path: "entry", namespace: "entry" }));
        build.onLoad({ filter: /.*/, namespace: "entry" }, () => ({ loader: "js", resolveDir: dir, contents: coreEntrySource(shared, used) }));
      },
    };
    const core = await esbuild.build({ absWorkingDir: dir, entryPoints: ["entry"], bundle: true, platform: "node", format: "cjs", write: false, plugins: [entry], logLevel: "silent" });
    // The unused export is gone from the core; the used ones are exported by name.
    assert.doesNotMatch(core.outputFiles[0].text, /UNUSED_MARKER/);
    const coreModule = { exports: {} };
    new Function("module", "exports", "require", core.outputFiles[0].text)(coreModule, coreModule.exports, () => ({}));
    const exported = coreModule.exports.__bynkCore["src/state.ts"];
    assert.deepEqual(Object.keys(exported).sort(), ["bump", "count"]);
    coreModule.exports.activate();
    assert.equal(exported.count, 1, "the core's own call is seen through the export (one instance)");
    exported.bump();
    assert.equal(exported.count, 2, "a binding the module reassigns stays live");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a feature that takes a name the core does not export is refused when the feature builds", async () => {
  // What `checkCoreNames` in build.mjs does: probe the built feature again and compare with the core's exports.
  const dir = fixture({
    "src/state.ts": "export const a = 1; export const b = 2;",
    "src/feature.ts": 'import { a } from "./state"; export const run = () => a;',
  });
  try {
    const shared = ["src/state.ts"];
    const exported = await probe(dir, "src/feature.ts", shared);
    assert.deepEqual(missingFromCore("late", await probe(dir, "src/feature.ts", shared), exported), [], "accepted: it takes only what was probed");
    // The feature then starts to take `b`, which the core was built without.
    writeFileSync(path.join(dir, "src/feature.ts"), 'import { a, b } from "./state"; export const run = () => a + b;');
    const problems = missingFromCore("late", await probe(dir, "src/feature.ts", shared), exported);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /lazy feature late takes `b` from src\/state\.ts, which the core does not export/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("coreEntrySource keeps __bynkPackages next to __bynkCore (slice 9)", () => {
  const src = coreEntrySource(["src/a.ts"], new Map([["src/a.ts", names("one")]]), [{ name: "vscode-languageclient", id: "p0" }]);
  assert.match(src, /import \* as p0 from "vscode-languageclient";/);
  assert.match(src, /export const __bynkPackages = \{ "vscode-languageclient": p0 \};/);
  assert.match(coreEntrySource([], new Map()), /export const __bynkPackages = \{  \};/);
});
