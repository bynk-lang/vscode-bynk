// #208: the short labels of sequence-diagram messages, built from the server's
// structured arguments (`head`, `args`), and their fallbacks.

import * as assert from "assert";

import { toSequenceDiagram } from "../../src/diagram/sequence/adapter";
import type { MessageEvent } from "../../src/diagram/sequence/ir";
import { layoutSequence, type PlacedMessage } from "../../src/diagram/sequence/layout";
import { fixedMeasurer } from "../../src/diagram/measure";
import { hasShortLabels, messageLabel, parseArguments } from "../../src/sequenceLabelCore";
import { toMermaid } from "../../src/webview/mermaid-gen";
import type { Message, SequenceModel } from "../../src/webview/types";

const R = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 4 } });
const arg = (text: string, param: string | null, simple: boolean) => ({ text, param, simple });

const RAW = 'Raw(Bytes.fromUtf8(render(x)), "text/html")';
const raw = {
  label: RAW,
  head: "Raw",
  args: [arg("Bytes.fromUtf8(render(x))", "body", false), arg('"text/html"', "contentType", true)],
};

describe("messageLabel", () => {
  it("keeps simple arguments as written", () => {
    assert.strictEqual(messageLabel({ label: "find(order.id)", head: "find", args: [arg("order.id", "id", true)] }, false), "find(order.id)");
    assert.strictEqual(messageLabel({ label: "now()", head: "now", args: [] }, false), "now()");
    assert.strictEqual(messageLabel({ label: "Ok(view)", head: "Ok", args: [arg("view", "value", true)] }, false), "Ok(view)");
  });

  it("shows a complex argument as its parameter name, a simple one as written", () => {
    assert.strictEqual(messageLabel(raw, false), 'Raw(body, "text/html")');
  });

  it("shows … for a complex argument whose parameter is unresolved", () => {
    const m = { label: "Raw(f(x), g(y))", head: "Raw", args: [arg("f(x)", null, false), arg("g(y)", "b", false)] };
    assert.strictEqual(messageLabel(m, false), "Raw(…, b)");
    assert.strictEqual(messageLabel({ ...m, args: [arg("f(x)", undefined as unknown as null, false), arg("g(y)", "b", false)] }, false), "Raw(…, b)");
  });

  it("keeps a receiver before the head and shows it in full labels mode", () => {
    const m = { label: "Monitor(t.name).history(since + 1)", head: "history", args: [arg("since + 1", "since", false)] };
    assert.strictEqual(messageLabel(m, false), "Monitor(t.name).history(since)");
    assert.strictEqual(messageLabel(m, true), "Monitor(t.name).history(since + 1)");
  });

  it("finds the arguments after the head when the head also appears earlier", () => {
    const m = { label: "hit(1).hit(a.b(c))", head: "hit", args: [arg("a.b(c)", "x", false)] };
    assert.strictEqual(messageLabel(m, false), "hit(1).hit(x)");
  });

  it("handles a record's fields", () => {
    const m = { label: "Point { x: 1, y: f(2) }", head: "Point", args: [arg("1", "x", true), arg("f(2)", "y", false)] };
    // The field's name is already written there: `y: y` would pass for source.
    assert.strictEqual(messageLabel(m, false), "Point { x: 1, y: … }");
    // A call's parameter name is not written in the label, so it is shown.
    assert.strictEqual(messageLabel({ label: "g(y: 1, f(2))", head: "g", args: [arg("y: 1", null, false), arg("f(2)", "y", false)] }, false), "g(…, y)");
  });

  it("tells whether any message has a short form", () => {
    assert.strictEqual(hasShortLabels([{ label: "now()" }, raw]), true);
    assert.strictEqual(hasShortLabels([{ label: "now()" }, { label: "find(a)", head: "find", args: [arg("a", "id", true)] }]), false);
    assert.strictEqual(hasShortLabels([{ label: RAW, head: "Raw", args: "bad" }]), false);
    assert.strictEqual(hasShortLabels([]), false);
  });

  it("returns the source text in full mode", () => {
    assert.strictEqual(messageLabel(raw, true), RAW);
  });

  it("keeps today's label when the server sends no head or args", () => {
    assert.strictEqual(messageLabel({ label: RAW }, false), RAW);
    assert.strictEqual(messageLabel({ label: RAW, head: "Raw" }, false), RAW);
    assert.strictEqual(messageLabel({ label: RAW, args: raw.args }, false), RAW);
  });

  const malformed: Array<[string, unknown]> = [
    ["not an array", "body"],
    ["an object", { text: "x" }],
    ["null", null],
    ["a null entry", [null]],
    ["a string entry", ["x"]],
    ["a missing text", [{ param: "p", simple: true }]],
    ["an empty text", [arg("", "p", true)]],
    ["a numeric text", [{ text: 1, param: "p", simple: true }]],
    ["a non-boolean simple", [{ text: "x", param: "p", simple: "yes" }]],
    ["a missing simple", [{ text: "x", param: "p" }]],
    ["a numeric param", [{ text: "x", param: 3, simple: false }]],
    ["an empty param", [{ text: "x", param: "", simple: false }]],
    ["one good and one bad entry", [arg("Bytes.fromUtf8(render(x))", "body", false), { text: 5 }]],
    ["too many entries", Array.from({ length: 300 }, () => arg("x", "p", true))],
  ];
  for (const [name, args] of malformed) {
    it(`ignores malformed args (${name}) and keeps today's label`, () => {
      assert.strictEqual(parseArguments(args), null);
      assert.strictEqual(messageLabel({ label: RAW, head: "Raw", args }, false), RAW);
    });
  }

  it("ignores a head that is not a non-empty string", () => {
    for (const head of [undefined, null, "", 7, {}]) assert.strictEqual(messageLabel({ label: RAW, head, args: raw.args }, false), RAW);
  });

  it("keeps the label when the arguments are not in it, in order (fail closed)", () => {
    // The server truncated or reworded the label: do not guess.
    assert.strictEqual(messageLabel({ label: "Raw(…)", head: "Raw", args: raw.args }, false), "Raw(…)");
    assert.strictEqual(messageLabel({ label: 'Raw("text/html", Bytes.fromUtf8(render(x)))', head: "Raw", args: raw.args }, false), 'Raw("text/html", Bytes.fromUtf8(render(x)))');
    assert.strictEqual(messageLabel({ label: "other(a)", head: "Raw", args: [arg("a", "p", false)] }, false), "other(a)");
    assert.strictEqual(messageLabel({ label: "Raw(a) trailing", head: "Raw", args: [arg("a", "p", false)] }, false), "Raw(a) trailing");
  });
});

function model(messages: Message[]): SequenceModel {
  return {
    participants: [
      { id: 0, kind: "Actor", name: "Visitor", range: R(0) },
      { id: 1, kind: "Entry", name: "api", range: null },
    ],
    messages,
    blocks: [],
  };
}

const reply: Message = { from: 1, to: 0, kind: "Return", ...raw, range: R(3), block: null };
const older: Message = { from: 1, to: 0, kind: "Return", label: RAW, range: R(3), block: null };

describe("the sequence diagram's labels", () => {
  const message = (m: SequenceModel, full: boolean): MessageEvent =>
    toSequenceDiagram(m, { fullLabels: full }).events.find((e): e is MessageEvent => e.type === "message") as MessageEvent;

  it("draws the short label and keeps the source for the tooltip", () => {
    const e = message(model([reply]), false);
    assert.strictEqual(e.label, 'Raw(body, "text/html")');
    assert.strictEqual(e.source, RAW);
    const scene = layoutSequence(toSequenceDiagram(model([reply])), fixedMeasurer(6));
    const placed = scene.items.find((i): i is PlacedMessage => i.type === "message" && !i.found) as PlacedMessage;
    assert.strictEqual(placed.label.text, 'Raw(body, "text/html")');
    assert.strictEqual(placed.label.full, RAW);
  });

  it("draws the source text in full mode, with nothing extra for the tooltip", () => {
    const e = message(model([reply]), true);
    assert.strictEqual(e.label, RAW);
    assert.strictEqual(e.source, undefined);
  });

  it("draws an older server's message as it always did", () => {
    const e = message(model([older]), false);
    assert.strictEqual(e.label, RAW);
    assert.strictEqual(e.source, undefined);
  });
});

describe("Copy as Mermaid with short labels", () => {
  it("uses the short labels, and the source text with fullLabels", () => {
    const m = model([reply]);
    assert.ok(toMermaid(m).text.includes('P1-->>P0: Raw(body, "text/html")'));
    assert.ok(toMermaid(m, { fullLabels: true }).text.includes("Raw(Bytes.fromUtf8(render(x)), \"text/html\")"));
  });

  it("is unchanged for an older server", () => {
    assert.ok(toMermaid(model([older])).text.includes('Raw(Bytes.fromUtf8(render(x)), "text/html")'));
  });
});
