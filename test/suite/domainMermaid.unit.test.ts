// #220, slice 4: "Copy as Mermaid" for the domain model (src/diagram/structure/domainMermaid.ts).
//
// The syntax it writes was checked against Mermaid 11.4.1's own parser, which is not a dependency of this
// repository (Mermaid left the extension in model-diagrams slice 6). To repeat the check, in a scratch
// directory: `npm i mermaid@11.4.1 jsdom`, give `globalThis` a jsdom `window`, `document` and `navigator`,
// then `await mermaid.parse(text)` for `test/fixtures/domain-model.mmd` and for `domainMermaid` of the
// hostile model below. Both parsed when this was written. What is asserted here is the structure the
// parser needs: one generated id per class, one annotation, one member per line, and no member that can
// end or start a block, open a tag, or be read as a generic, a classifier or a comment.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { classText, domainMermaid } from "../../src/diagram/structure/domainMermaid";
import { MAX_LINES } from "../../src/diagram/structure/domain";
import { parseTypeModel, type DomainModel } from "../../src/domainModelCore";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
function modelOf(raw: unknown): DomainModel {
  const r = parseTypeModel(raw);
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.model;
}
const REAL_MODEL = modelOf(JSON.parse(fs.readFileSync(path.join(FIX, "type-model.json"), "utf8")));
const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } };
function entry(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const i = id.lastIndexOf(".");
  return { id, unit: id.slice(0, i), name: id.slice(i + 1), kind: "record", fields: [], variants: [], references: [], boundary: { wire: false, store: [] }, loc: { uri: "file:///p/a.bynk", range }, extent: { uri: "file:///p/a.bynk", range }, ...over };
}
const all = (): boolean => true;

describe("Copy as Mermaid for the domain model (#220)", () => {
  it("writes the real model as a classDiagram: the golden file", () => {
    assert.strictEqual(domainMermaid(REAL_MODEL, all), fs.readFileSync(path.join(FIX, "domain-model.mmd"), "utf8"));
  });

  it("has a class per visible type with a generated id, one annotation line, and one member per line", () => {
    const lines = domainMermaid(REAL_MODEL, all).split("\n");
    assert.strictEqual(lines[0], "classDiagram");
    const classes = lines.filter((l) => l.startsWith("  class "));
    assert.strictEqual(classes.length, REAL_MODEL.types.size);
    assert.ok(classes.every((l, i) => l.startsWith(`  class c${i}["`) && l.endsWith('"] {')));
    const order = lines.findIndex((l) => l.includes("shop.orders.Order\"]"));
    assert.deepStrictEqual(lines.slice(order, order + 7), [
      '  class c5["shop.orders.Order"] {',
      "    <<record · wire · locked: event · stored>>",
      "    id: OrderId",
      "    lines: Lines",
      "    next: Option[Order]",
      "    box: Box[Line]",
      "  }",
    ]);
    assert.ok(lines.includes("  c5 --> c0 : box∶ 1 of Box"), "Order --> Line");
    assert.ok(!lines.some((l) => /^  (c\d+) --> \1$/.test(l)), "no self-edge");
  });

  it("says the same as the picture: only the open units' types, and only edges between them", () => {
    const orders = domainMermaid(REAL_MODEL, (u) => u === "shop.orders");
    assert.ok(!orders.includes("shop.catalog.Line"));
    assert.ok(orders.includes('class c0["shop.orders.Age"]'));
    assert.ok(![...orders.matchAll(/c(\d+) --> c(\d+)/g)].some(([, a, b]) => Number(a) > 8 || Number(b) > 8), "every edge is between two drawn classes");
    const none = domainMermaid(REAL_MODEL, () => false);
    assert.strictEqual(none, 'classDiagram\n  class c0["No types are open: open a unit, or filter, then copy again"]\n');
  });

  it("bounds a long compartment and says how many it left out", () => {
    const fields = Array.from({ length: MAX_LINES + 3 }, (_, i) => ({ name: `f${i}`, type: "Int", default: false }));
    const text = domainMermaid(modelOf({ types: [entry("a.W", { fields })], units: ["a"] }), all);
    assert.strictEqual(text.split("\n").filter((l) => l.startsWith("    f")).length, MAX_LINES);
    assert.ok(text.includes("    … and 3 more"));
  });

  it("an unknown kind is written with the server's word", () => {
    assert.ok(domainMermaid(modelOf({ types: [entry("a.N", { kind: "newkind" })], units: ["a"] }), all).includes("<<newkind>>"));
  });

  it("writes event stereotypes and field multiplicities when the server supplies them", () => {
    const model = modelOf({
      units: ["a"],
      types: [
        entry("a.Order", {
          event: true,
          fields: [{ name: "lines", type: "List[Line]", default: false, targets: [{ id: "a.Line", multiplicity: "many" }] }],
          references: ["a.Line"],
        }),
        entry("a.Line"),
      ],
    });
    const text = domainMermaid(model, all);
    assert.ok(text.includes("<<event>>"));
    assert.ok(text.includes("  c0 --> c1 : lines∶ 0..∗"));
    assert.ok(!text.includes("lines: 0.."));
  });
});

describe("classText (#220)", () => {
  it("turns what Mermaid reads as syntax into look-alikes, and leaves ordinary text alone", () => {
    assert.strictEqual(classText("lines: List[Line] = …"), "lines: List[Line] = …");
    assert.strictEqual(classText("x { y } <b> a~b~ c* d$ 50% 100%%"), "x ｛ y ｝ ‹b› a～b～ c∗ d＄ 50％ 100％％");
    assert.strictEqual(classText('say "hi"'), 'say "hi"', "a member keeps its quotes");
    assert.strictEqual(classText('say "hi"', true), "say ″hi″", "a label does not");
  });

  it("puts a zero-width space before a leading visibility mark, so it is no mark", () => {
    for (const lead of ["+", "-", "#"]) assert.strictEqual(classText(`${lead}x`), `\u200b${lead}x`);
    assert.strictEqual(classText("x-y"), "x-y");
  });

  it("makes one line of anything: breaks, control characters and line separators become a space", () => {
    assert.strictEqual(classText("a\nclass Evil"), "a class Evil");
    assert.strictEqual(classText("a\r\n\t\u2028\u2029b"), "a b");
    assert.strictEqual(classText("  padded  "), "padded");
  });

  it("clips by code point, so a surrogate pair is never split", () => {
    const out = classText("😀".repeat(500));
    assert.strictEqual(Array.from(out).length, 160);
    assert.ok(out.endsWith("…"));
    assert.ok(!/[\uD800-\uDBFF]$/.test(out));
  });
});

describe("Copy as Mermaid with hostile names (#220)", () => {
  const nasty = [
    '"><img src=x onerror=alert(1)>', "a\nclass Evil", "x }\n  class Z", "{ y }", "List~int~", "x *", "x $", "+x", "-x", "#x", "%% hi",
    "<<interface>>", "a\u2028b", "a;b", "😀".repeat(200), "`c`", "a | b", "\\",
  ];
  const types = nasty.map((s, i) =>
    entry(`u.T${i}`, {
      name: s,
      kind: i % 2 ? "sum" : "record",
      fields: [{ name: s, type: s, default: i % 3 === 0 }],
      variants: [{ name: s, fields: [{ name: s, type: s, default: false }] }],
      references: [`u.T${(i + 1) % nasty.length}`],
      boundary: { wire: true, locked: s, store: [`a.${s}.b`] },
    }),
  );
  const text = domainMermaid(modelOf({ types, units: ["u"] }), all);
  const lines = text.split("\n").filter((l) => l !== "");

  it("never lets a name start a line of Mermaid: every line is one of the shapes the exporter writes", () => {
    const shape = /^(classDiagram|  class c\d+\["[^"\n]*"\] \{|    <<[^\n]*>>|    [^\n]*|  \}|  c\d+ --> c\d+)$/;
    for (const l of lines) assert.ok(shape.test(l), JSON.stringify(l));
    assert.strictEqual(lines.filter((l) => l.startsWith("  class ")).length, nasty.length);
    assert.strictEqual(lines.filter((l) => l === "  }").length, nasty.length, "every block is closed once");
    // Nothing a name holds starts a statement: outside the four-space compartment every line is ours.
    const statements = lines.filter((l) => !l.startsWith("    "));
    assert.ok(statements.every((l) => l === "classDiagram" || l === "  }" || /^  class c\d+\["[^"\n]*"\] \{$/.test(l) || /^  c\d+ --> c\d+$/.test(l)));
  });

  it("no member line can end or start a block, open a tag, or be read as a generic, a classifier or a comment", () => {
    const members = lines.filter((l) => l.startsWith("    ") && !l.startsWith("    <<"));
    assert.ok(members.length > 0);
    for (const m of members) {
      assert.ok(!/[{}<>~%]/.test(m), JSON.stringify(m));
      assert.ok(!/[*$]$/.test(m), JSON.stringify(m));
      assert.ok(!/^ {4}[+\-#]/.test(m), JSON.stringify(m));
    }
    for (const l of lines.filter((x) => x.startsWith("    <<"))) {
      assert.ok(/^ {4}<<[^<>"]*>>$/.test(l), JSON.stringify(l));
    }
  });

  it("every id is generated and every edge joins two of them", () => {
    assert.ok(lines.filter((l) => l.includes("-->")).every((l) => /^ {2}c\d+ --> c\d+$/.test(l)));
    assert.ok(!text.includes("img src=x onerror") || !text.split("\n").some((l) => l.trimStart().startsWith("<img")), "markup is text inside a line, never a line");
  });
});
