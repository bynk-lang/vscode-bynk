// bynk-lang/bynk#5540: a `par { … }` and a `.race(…)` arrive as blocks of kind `Par` and `Race`, one
// branch per binding or operand. Both are drawn as a UML `par` fragment, not as an `alt`.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { toSequenceDiagram } from "../../src/diagram/sequence/adapter";
import type { FragmentEvent, SequenceEvent } from "../../src/diagram/sequence/ir";
import { elementAt, rangesOf } from "../../src/diagram/sequence/render";
import { sequenceCoverage } from "../../src/modelCoverageCore";
import { messageForStep } from "../../src/requestTraceCore";
import { toMermaid } from "../../src/webview/mermaid-gen";
import { sameFile } from "../../src/webview/sequence-model";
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

// The model bynk v1.0.0-rc.26's server sends for a handler with a `par` whose second binding calls a
// helper that races two calls. It lists a nested block's messages in every branch around it, and
// gives a helper body's ranges a `source`, the file they are in (bynk-lang/bynk#4768).
const HANDLER = "file:///p/src/page.bynk";
const HELPER = "file:///p/src/helpers.bynk";
const captured = (): SequenceModel => JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../test/fixtures/sequence-par-helper.json"), "utf8")) as SequenceModel;

function events(list: SequenceEvent[]): SequenceEvent[] {
  return list.flatMap((e) => (e.type === "fragment" ? [e, ...e.operands.flatMap((o) => events(o.events))] : [e]));
}

describe("sequence diagram of nested blocks and helper functions", () => {
  it("draws every message once, in its innermost fragment", () => {
    const drawn = events(toSequenceDiagram(captured()).events).filter((e) => e.type === "message").map((e) => e.ref.id);
    assert.deepStrictEqual([...drawn].sort(), captured().messages.map((_, i) => `m${i}`).sort());
  });

  it("copies every call to Mermaid once", () => {
    const { text } = toMermaid(captured());
    assert.strictEqual(text.split("east").length - 1, 2, "the call, and the raced operand's label");
    assert.strictEqual((text.match(/->>/g) ?? []).length, captured().messages.filter((m) => m.kind === "Call").length + captured().messages.filter((m) => m.kind === "Return").length);
  });

  it("draws a helper's body as call, not opt", () => {
    const operators = events(toSequenceDiagram(captured()).events).flatMap((e) => (e.type === "fragment" ? [e.operator] : []));
    assert.deepStrictEqual(operators, ["par", "call", "par", "call"]);
    const { text } = toMermaid(captured());
    assert.doesNotMatch(text, /^ *opt /m);
    assert.match(text, /rect rgba/);
  });

  it("links a call in a helper to the helper's file, and keeps the cursor to the handler's", () => {
    const ranges = rangesOf(toSequenceDiagram(captured()));
    const inHelper = captured().messages.findIndex((m) => m.source === HELPER);
    const range = ranges.get(`m${inHelper}`);
    assert.strictEqual(range?.uri, HELPER);
    assert.strictEqual(ranges.get("b0")?.uri, undefined);
    assert.ok(range);
    assert.strictEqual(elementAt(new Map([["m9", range]]), new Map(), range.start, HANDLER), null);
    assert.strictEqual(elementAt(new Map([["m9", range]]), new Map(), range.start, HELPER), "m9");
  });

  it("does not read the handler file's coverage for lines in the helper's file", () => {
    const everything = Array.from({ length: 200 }, (_, i) => i + 1);
    const sc = sequenceCoverage(captured(), { ran: everything, missed: [], runAt: 0, scope: "", stale: false }, HANDLER);
    captured().messages.forEach((m, i) => {
      if (m.kind === "Call") assert.strictEqual(sc.messages[`m${i}`], m.source === HELPER ? "unmeasured" : "covered");
    });
  });

  it("matches a trace step to a call in the same file only", () => {
    const model = captured();
    const i = model.messages.findIndex((m) => m.source === HELPER && m.kind === "Call");
    const { start } = model.messages[i].range;
    assert.strictEqual(messageForStep(model, start, (m) => (m.source ?? HANDLER) === HELPER), i);
    assert.notStrictEqual(messageForStep(model, start, (m) => (m.source ?? HANDLER) === HANDLER), i);
  });

  it("names the helper the server did not walk into", () => {
    const m = model("Collapsed", []);
    m.blocks[0].helper = { name: "deep" };
    const note = toSequenceDiagram(m).events.find((e) => e.type === "note");
    assert.ok(note?.type === "note" && note.text.includes("deep"));
  });
});

describe("sameFile", () => {
  it("ignores how a character was escaped", () => {
    assert.ok(sameFile("file:///c%3A/a.bynk", "file:///c:/a.bynk"));
    assert.ok(!sameFile("file:///a.bynk", "file:///b.bynk"));
    assert.ok(!sameFile("file:///%", "file:///b.bynk"));
  });
});
