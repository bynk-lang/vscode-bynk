// #225: a call the server marks `repeated` sits in a `Loop` block (bynk-lang/bynk#3791), which the
// sequence diagram draws as a UML `loop` fragment: the same fragment drawing as `alt`, so its tab is
// keyboard-foldable and carries an accessible name.

import * as assert from "assert";

import { toSequenceDiagram } from "../../src/diagram/sequence/adapter";
import type { FragmentEvent } from "../../src/diagram/sequence/ir";
import { toMermaid } from "../../src/webview/mermaid-gen";
import type { SequenceModel, SequencePayload } from "../../src/webview/types";
import { setupDom, settle, type Dom } from "./domHarness";

const R = (line: number, character = 0) => ({ start: { line, character }, end: { line, character: character + 4 } });

function model(): SequenceModel {
  return {
    participants: [
      { id: 0, kind: "Entry", name: "checks", range: null },
      { id: 1, kind: "Capability", name: "Logger", range: R(3), key: null },
    ],
    messages: [
      { from: 0, to: 1, kind: "Call", label: "Logger.info(start)", range: R(5), block: null, callee: null, repeated: null },
      { from: 0, to: 1, kind: "Call", label: "Logger.info(t.name)", range: R(6, 30), block: 0, callee: null, repeated: { kind: "loop", over: "targets", range: R(6) } },
    ],
    blocks: [{ id: 0, kind: "Loop", depth: 0, branches: [{ label: "each of targets", messageIds: [1], reply: null, range: R(6) }], range: R(6), parent: null, parentBranch: null }],
  };
}

describe("sequence loop fragment (#225)", () => {
  it("makes a Loop block a loop fragment, even with one branch (not opt)", () => {
    const frag = toSequenceDiagram(model()).events.find((e): e is FragmentEvent => e.type === "fragment");
    assert.strictEqual(frag?.operator, "loop");
    assert.strictEqual(frag.operands.length, 1);
    assert.strictEqual(frag.operands[0].guard, "each of targets");
  });

  it("still draws a one-branch If as opt and a Break as break", () => {
    const m = model();
    m.blocks[0].kind = "If";
    const opt = toSequenceDiagram(m).events.find((e): e is FragmentEvent => e.type === "fragment");
    assert.strictEqual(opt?.operator, "opt");
    m.blocks[0].kind = "Break";
    const brk = toSequenceDiagram(m).events.find((e): e is FragmentEvent => e.type === "fragment");
    assert.strictEqual(brk?.operator, "break");
  });

  it("draws no loop for a model without a Loop block", () => {
    const m = model();
    m.blocks = [];
    m.messages[1].block = null;
    assert.ok(!toSequenceDiagram(m).events.some((e) => e.type === "fragment"));
  });

  it("copies a loop as a Mermaid loop", () => {
    assert.ok(toMermaid(model()).text.includes("loop each of targets"));
  });
});

describe("sequence loop fragment (jsdom)", () => {
  let dom: Dom;
  afterEach(() => dom.dispose());

  it("draws a loop fragment with an accessible name and folds with Space, as an alt does", async () => {
    const p: SequencePayload = { model: model(), uri: "file:///a.bynk" };
    dom = setupDom({ __BYNK_SEQUENCE_MODEL__: p });
    dom.load("main");
    await settle();
    assert.ok(dom.root.querySelector(".bynk-frag--loop"));
    const tab = dom.root.querySelector(".bynk-frag--loop .bynk-frag-tab") as Element;
    assert.strictEqual(tab.getAttribute("aria-label"), "loop fragment");
    assert.strictEqual(tab.getAttribute("aria-expanded"), "true");
    assert.ok(tab.hasAttribute("data-bynk-foldable"));
    const guard = dom.root.querySelector(".bynk-frag--loop .bynk-guard");
    assert.strictEqual(guard?.getAttribute("aria-label"), "loop branch [each of targets]");
    // Space on the tab folds it, hiding the call inside, exactly as for an alt.
    (dom.root.querySelector('[data-bynk-ref="b0"]') as Element).dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: " ", bubbles: true }));
    await settle();
    assert.strictEqual(dom.root.querySelector('[data-bynk-foldable="b0"]')?.getAttribute("aria-expanded"), "false");
    assert.ok(!dom.root.querySelector('[data-bynk-ref="m1"]'), "the folded loop hides its call");
  });
});
