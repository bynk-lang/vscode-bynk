// node --test scripts/eager-modules.test.mjs
//
// The eager-module allowlist (#333, slice 0): a module newly reachable from the core, one that
// outgrows its allowance, and allowances that overrun the budget all fail, with a message that says
// what to do. The first case builds a real bundle, so it proves the build's metafile sees an eager import.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import * as esbuild from "esbuild";

import { checkEagerModules, checkWebShared, staleEagerEntries } from "./eager-check.mjs";
import { coreKeeps, lazyFeatures } from "./lazy-features.mjs";

const read = (p) => JSON.parse(fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8"));

/** Bundle a scratch project with these `src/` files the way the core is built, and return its module list. */
async function coreOf(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bynk-eager-"));
  try {
    fs.mkdirSync(path.join(dir, "src"));
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, "src", name), text);
    const result = await esbuild.build({
      absWorkingDir: dir,
      entryPoints: ["src/extension.ts"],
      bundle: true,
      minify: true,
      metafile: true,
      write: false,
      platform: "node",
      format: "cjs",
      outfile: "out/extension.js",
      logLevel: "silent",
    });
    const output = Object.values(result.metafile.outputs).find((o) => Object.keys(o.inputs).length > 0);
    return { modules: Object.fromEntries(Object.entries(output.inputs).map(([f, v]) => [f, v.bytesInOutput])) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const body = (n) => `export const ${n} = ${JSON.stringify("x".repeat(400))};\n`;
const allow = { "src/extension.ts": { kib: 2, reason: "activation entry" } };
const BUDGET = 100 * 1024;

test("a bundle that holds only listed modules passes", async () => {
  const meta = await coreOf({ "extension.ts": 'import { a } from "./a";\nconsole.log(a);\n', "a.ts": body("a") });
  assert.deepEqual(checkEagerModules(meta, { ...allow, "src/a.ts": { kib: 2, reason: "shell" } }, BUDGET), []);
});

test("a deliberately added eager import fails, naming the module and what to do", async () => {
  const before = { "extension.ts": 'import { a } from "./a";\nconsole.log(a);\n', "a.ts": body("a") };
  const listed = { ...allow, "src/a.ts": { kib: 2, reason: "shell" } };
  assert.deepEqual(checkEagerModules(await coreOf(before), listed, BUDGET), []);

  // The same project with one more eager import, as a feature PR would add it.
  const after = { ...before, "extension.ts": 'import { a } from "./a";\nimport { feature } from "./newFeature";\nconsole.log(a, feature);\n', "newFeature.ts": body("feature") };
  const problems = checkEagerModules(await coreOf(after), listed, BUDGET);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /new eager module src\/newFeature\.ts/);
  assert.match(problems[0], /lazyFeature/);
  assert.match(problems[0], /scripts\/eager-modules\.json/);
});

test("a listed module over its allowance fails", async () => {
  const meta = await coreOf({ "extension.ts": 'import { a } from "./a";\nconsole.log(a);\n', "a.ts": `export const a = ${JSON.stringify("y".repeat(3000))};\n` });
  const problems = checkEagerModules(meta, { ...allow, "src/a.ts": { kib: 1, reason: "shell" } }, BUDGET);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /src\/a\.ts is \d+\.\d KiB, over its allowance of 1 KiB/);
});

test("allowances that add up to more than the budget fail", () => {
  const meta = { modules: { "src/extension.ts": 100 } };
  const problems = checkEagerModules(meta, { "src/extension.ts": { kib: 60, reason: "a" }, "src/x.ts": { kib: 50, reason: "b" } }, 100 * 1024);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /add up to 110 KiB, over the extension\.js budget of 100 KiB/);
});

test("an entry without a reason or an allowance fails", () => {
  const meta = { modules: { "src/extension.ts": 100 } };
  assert.equal(checkEagerModules(meta, { "src/extension.ts": { kib: 1, reason: " " } }, BUDGET).length, 1);
  assert.equal(checkEagerModules(meta, { "src/extension.ts": { reason: "x" } }, BUDGET).length, 1);
});

test("packages and the core entry are not held to the list; a stale entry is reported, not failed", () => {
  const meta = { modules: { "src/extension.ts": 100, "node_modules/semver/index.js": 5000, "bynk-core-entry:bynk-core-entry": 900 } };
  const listed = { "src/extension.ts": { kib: 1, reason: "entry" }, "src/gone.ts": { kib: 1, reason: "left the core" } };
  assert.deepEqual(checkEagerModules(meta, listed, BUDGET), []);
  assert.deepEqual(staleEagerEntries(meta, listed), ["src/gone.ts"]);
});

test("the committed list is well formed and fits the extension.js budget", () => {
  const list = read("scripts/eager-modules.json");
  const total = Object.values(list).reduce((sum, e) => sum + e.kib, 0);
  assert.ok(Object.keys(list).every((f) => /^src\/.+\.ts$/.test(f)));
  assert.deepEqual(checkEagerModules({ modules: {} }, list, 970 * 1024), []);
  assert.ok(total < 970, `${total} KiB of allowances`);
});

test("the web build refuses a shared module that reaches lazyFeature, and one that is not listed", () => {
  const listed = ["src/inlineDoc.ts"];
  const meta = (...files) => ({ modules: Object.fromEntries(files.map((f) => [f, 10])) });
  assert.deepEqual(checkWebShared(meta("src/web/extension.ts", "src/inlineDoc.ts", "node_modules/x/y.js"), listed), []);
  assert.match(checkWebShared(meta("src/inlineDoc.ts", "src/lazyFeature.ts"), listed)[0], /must not import `lazyFeature`/);
  assert.match(checkWebShared(meta("src/inlineDoc.ts", "src/newShared.ts"), listed)[0], /src\/newShared\.ts is new in the web bundle/);
});

test("every module the core keeps for the lazy bodies exists, is allowed in the core, and is not itself a feature entry (#333, slice 3)", () => {
  const list = read("scripts/eager-modules.json");
  const entries = new Set(lazyFeatures.map((f) => f.entry));
  for (const file of coreKeeps) {
    assert.ok(fs.existsSync(new URL(`../${file}`, import.meta.url)), `${file} exists`);
    assert.ok(list[file], `${file} is kept in the core, so scripts/eager-modules.json must say why`);
    assert.ok(!entries.has(file), `${file} is a lazy feature's entry: it cannot also be the core's`);
  }
  assert.equal(new Set(coreKeeps).size, coreKeeps.length, "no module is listed twice");
});
