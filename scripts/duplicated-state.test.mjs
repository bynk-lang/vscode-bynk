// node --test scripts/duplicated-state.test.mjs
//
// The build's guard against module state copied into two lazy bodies (#333, slice 3): it fails closed on a
// stateful module two bodies bundle, and lets stateless ones, kept ones and the core's through.
import assert from "node:assert/strict";
import test from "node:test";

import { duplicatedState } from "./duplicated-state.mjs";

const SOURCES = {
  "src/testResults.ts": "const last = new Map<string, number>();\nexport const a = 1;\n",
  "src/counter.ts": "let n = 0;\nexport const next = () => ++n;\n",
  "src/emitter.ts": "const changed = new vscode.EventEmitter<void>();\n",
  "src/pure.ts": "export const double = (n: number) => n * 2;\nconst LIMIT = 5;\n",
};
const source = (f) => SOURCES[f];
const bodies = (entries) => new Map(Object.entries(entries).map(([k, v]) => [k, new Set(v)]));

test("a stateful module in two bodies and not in the core is refused, naming both", () => {
  for (const file of ["src/testResults.ts", "src/counter.ts", "src/emitter.ts"]) {
    const problems = duplicatedState(bodies({ deploy: [file], testing: [file] }), new Set(), source);
    assert.equal(problems.length, 1, file);
    assert.match(problems[0], new RegExp(`${file.replace(".", "\\.")} holds state of its own and is bundled into deploy, testing`));
    assert.match(problems[0], /coreKeeps/);
  }
});

test("a stateful module in one body, in the core, or a stateless one in two, passes", () => {
  assert.deepEqual(duplicatedState(bodies({ deploy: ["src/testResults.ts"], testing: [] }), new Set(), source), []);
  assert.deepEqual(duplicatedState(bodies({ deploy: ["src/testResults.ts"], testing: ["src/testResults.ts"] }), new Set(["src/testResults.ts"]), source), []);
  assert.deepEqual(duplicatedState(bodies({ deploy: ["src/pure.ts"], testing: ["src/pure.ts"] }), new Set(), source), []);
});

test("packages and modules it cannot read are not judged", () => {
  const files = ["node_modules/x/index.js", "src/virtual.ts"];
  assert.deepEqual(duplicatedState(bodies({ a: files, b: files }), new Set(), source), []);
});
