// #227 slice 3: the quick fix that deletes a settled `replaces` clause.

import * as assert from "assert";
import {
  diagnosticCodeText,
  isSettledDiagnostic,
  settledClauseDeletion,
  REPLACES_SETTLED_CODE,
} from "../../src/replacesSettledCore";

/** A text with the diagnostic's range marked `«…»`; returns the text without the marks and the offsets. */
function marked(s: string): { text: string; start: number; end: number } {
  const start = s.indexOf("«");
  const end = s.indexOf("»") - 1;
  return { text: s.replace("«", "").replace("»", ""), start, end };
}

/** Apply the deletion for the marked range, or return the refusal. */
function apply(s: string): string | { refused: string } {
  const m = marked(s);
  const r = settledClauseDeletion(m.text, m.start, m.end);
  return r.ok ? m.text.slice(0, r.start) + m.text.slice(r.end) : { refused: r.reason };
}

describe("settledClauseDeletion (#227, slice 3)", () => {
  const cases: [string, string, string][] = [
    ["a Cell store field", "  store owner: Cell[String] replaces «customer»\n  on call ping() -> Effect[Int] { 1 }\n", "  store owner: Cell[String]\n  on call ping() -> Effect[Int] { 1 }\n"],
    ["a Map with a nested type", "  store m: Map[String, List[Int]] replaces «old»\n", "  store m: Map[String, List[Int]]\n"],
    ["an initialiser after the clause", "  store n: Cell[Int] replaces «was» = 0\n", "  store n: Cell[Int] = 0\n"],
    ["an annotation before the clause", "  store n: Map[String, Int] @indexed(by: x) replaces «was»\n", "  store n: Map[String, Int] @indexed(by: x)\n"],
    ["tabs and several spaces", "  store n: Cell[Int] \t replaces \t «was»\n", "  store n: Cell[Int]\n"],
    ["a trailing comment", "  store n: Cell[Int] replaces «was» // keep\n", "  store n: Cell[Int] // keep\n"],
    ["the end of the text", "  store n: Cell[Int] replaces «was»", "  store n: Cell[Int]"],
    ["CRLF", "  store n: Cell[Int] replaces «was»\r\n  store m: Cell[Int]\r\n", "  store n: Cell[Int]\r\n  store m: Cell[Int]\r\n"],
    ["an old name with digits and underscores", "  store n: Cell[Int] replaces «old_name2»\n", "  store n: Cell[Int]\n"],
  ];
  for (const [label, text, want] of cases) {
    it(`deletes exactly the clause and its leading whitespace: ${label}`, () => {
      assert.strictEqual(apply(text), want);
    });
  }

  it("leaves everything else byte-identical", () => {
    const body = "context shop\n\nagent Cart {\n  key id: String\n  store owner: Cell[String] replaces customer\n  store other: Cell[Int] = 1\n}\n";
    const marked1 = body.replace("customer", "«customer»");
    const out = apply(marked1);
    assert.strictEqual(out, body.replace(" replaces customer", ""));
    assert.ok(typeof out === "string" && out.length === body.length - " replaces customer".length);
  });

  const refused: [string, string, RegExp][] = [
    ["an empty range", "store a: Cell[Int] replaces «»b", /not in the text/],
    ["a range that is not an identifier", "store a: «Cell[»Int] replaces b", /identifier/],
    ["a range that starts inside a word", "store a: Cell[Int] replaces b«c»", /inside a word/],
    ["a range that ends inside a word", "store a: Cell[Int] replaces «b»c", /inside a word/],
    ["a name not after replaces", "store a: Cell[Int] other «b»", /not `replaces`/],
    ["no space between replaces and the name", "store a: Cell[Int] replaces«b»", /inside a word/],
    ["replaces part of a longer word", "store a: Cell[Int] xreplaces «b»", /longer word/],
    ["replaces not set off from the type", "store a: Cell[Int]replaces «b»", /not set off/],
    ["replaces on its own line", "store a: Cell[Int]\n  replaces «b»", /own line/],
    ["replaces at the start of the text", "replaces «b»", /not set off/],
  ];
  for (const [label, text, why] of refused) {
    it(`refuses ${label}`, () => {
      const out = apply(text);
      assert.ok(typeof out === "object" && why.test(out.refused), JSON.stringify(out));
    });
  }

  it("refuses a range outside the text", () => {
    const r = settledClauseDeletion("store a: Cell[Int] replaces b", 100, 101);
    assert.ok(!r.ok && /not in the text/.test(r.reason));
  });
});

describe("the settled diagnostic (#227, slice 3)", () => {
  it("is recognised by its code and its source, whichever form the code has", () => {
    assert.strictEqual(diagnosticCodeText("x"), "x");
    assert.strictEqual(diagnosticCodeText({ value: "x", target: {} }), "x");
    assert.strictEqual(diagnosticCodeText(3), "3");
    assert.strictEqual(diagnosticCodeText(undefined), undefined);
    assert.strictEqual(diagnosticCodeText({ value: {} }), undefined);
    assert.ok(isSettledDiagnostic(REPLACES_SETTLED_CODE, "bynk-lsp"));
    assert.ok(isSettledDiagnostic({ value: REPLACES_SETTLED_CODE, target: {} }, "bynk-lsp"));
  });
  it("is not offered for another code, another source or none", () => {
    assert.ok(!isSettledDiagnostic("bynk.field.replaces_needed", "bynk-lsp"));
    assert.ok(!isSettledDiagnostic(REPLACES_SETTLED_CODE, "other"));
    assert.ok(!isSettledDiagnostic(REPLACES_SETTLED_CODE, "bynk"), "the source is bynk-lsp, as the real server sends it");
    assert.ok(!isSettledDiagnostic(REPLACES_SETTLED_CODE, undefined));
    assert.ok(!isSettledDiagnostic(undefined, "bynk-lsp"));
  });
});
