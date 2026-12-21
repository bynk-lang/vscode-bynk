// bynk-lang/bynk#5540: a `par { … }` and a `.race(…)` arrive as blocks of kind `Par` and `Race`, one
// branch per binding or operand. Both are drawn as a UML `par` fragment, not as an `alt`.

import * as assert from "assert";

import { toSequenceDiagram } from "../../src/diagram/sequence/adapter";
import type { FragmentEvent } from "../../src/diagram/sequence/ir";
import { toMermaid } from "../../src/webview/mermaid-gen";
import type { AltKind, SequenceModel } from "../../src/webview/types";

const R = (line: number, character = 0) => ({ start: { line, character }, end: { line, character: character + 4 } });

function model(kind: AltKind, labels: string[]): SequenceModel {
  return {
    participants: [
      { id: 0, kind: "Entry", name: "quote", range: null },
      { id: 1, kind: "Capability", name: "Prices", range: R(3), key: null },
    ],
    messages: labels.map((label, i) => ({ from: 0, to: 1, kind: "Call" as const, label, range: R(5 + i), block: 0, callee: null, repeated: null })),
    blocks: [{ id: 0, kind, depth: 0, branches: labels.map((label, i) => ({ label, messageIds: [i], reply: null, range: R(5 + i) })), range: R(4), parent: null, parentBranch: null }],
  };
}

const fragment = (m: SequenceModel): FragmentEvent | undefined =>
  toSequenceDiagram(m).events.find((e): e is FragmentEvent => e.type === "fragment");

describe("sequence par fragment (bynk#5540)", () => {
  for (const kind of ["Par", "Race"] as const) {
    it(`draws a ${kind} block as par, one operand per branch`, () => {
      const f = fragment(model(kind, ["a", "b", "c"]));
      assert.strictEqual(f?.operator, "par");
      assert.deepStrictEqual(f.operands.map((o) => o.guard), ["a", "b", "c"]);
    });

    it(`draws a one-branch ${kind} as par, not opt`, () => {
      assert.strictEqual(fragment(model(kind, ["a"]))?.operator, "par");
    });

    it(`copies a ${kind} as a Mermaid par, its branches separated by "and"`, () => {
      const { text } = toMermaid(model(kind, ["a", "b"]));
      assert.match(text, /^ {4}par a$/m);
      assert.match(text, /^ {4}and b$/m);
      assert.doesNotMatch(text, /else|alt/);
    });
  }
});
