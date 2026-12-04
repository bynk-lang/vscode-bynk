// #227 slice 2: where the replaces clause goes on a single-line field.

import * as assert from "assert";
import { fieldReplacesInsertion } from "../../src/fieldReplacesInsertCore";

/** Insert at the first `name:` of `line` (after any `store` or brace). */
function apply(line: string, old = "old"): string | { refused: string } {
  const at = line.search(/[A-Za-z_][A-Za-z0-9_]*\s*:/);
  const r = fieldReplacesInsertion(line, at < 0 ? line.search(/\S/) : at, old);
  return r.ok ? line.slice(0, r.offset) + r.text + line.slice(r.offset) : { refused: r.reason };
}

describe("fieldReplacesInsertion (#227, design 4.5)", () => {
  const accepted: [string, string][] = [
    ["event field with a trailing comma", "  orderId: String,"],
    ["last field, no comma", "  orderId: String"],
    ["a nested generic type", "  a: Map[String, List[Int]],"],
    ["an optional sum with parens and commas inside", "  a: Option[|Leaf|Node(left: @1, right: @1, value: Int)],"],
    ["a where refinement with >=", "  a: Int where self >= 0,"],
    ["a where refinement with ==", "  a: Int where self == 1,"],
    ["a where refinement with !=", "  a: String where self != \"\","],
    ["a where refinement with <= and a string holding a comma", "  a: String where self != \",\","],
    ["an initialiser", "  a: Int = 5,"],
    ["a store-style Cell", "  store a: Cell[String]"],
    ["a trailing line comment", "  a: Int, // note"],
    ["a comment without a comma", "  a: Int // note"],
    ["a one-line record", "{ a: Int }"],
    ["a one-line record with two fields", "a: Int, b: String }"],
  ];
  for (const [label, line] of accepted) {
    it(`accepts ${label}`, () => {
      const out = apply(line);
      assert.strictEqual(typeof out, "string", JSON.stringify(out));
    });
  }

  it("writes the clause at the end of the type, before the comma, the initialiser or the comment", () => {
    assert.strictEqual(apply("  orderId: String,"), "  orderId: String replaces old,");
    assert.strictEqual(apply("  orderId: String"), "  orderId: String replaces old");
    assert.strictEqual(apply("  a: Map[String, List[Int]],"), "  a: Map[String, List[Int]] replaces old,");
    assert.strictEqual(apply("  a: Int where self >= 0,"), "  a: Int where self >= 0 replaces old,");
    assert.strictEqual(apply("  a: Int where self == 1,"), "  a: Int where self == 1 replaces old,");
    assert.strictEqual(apply("  a: String where self != \",\","), '  a: String where self != "," replaces old,');
    assert.strictEqual(apply("  a: Int = 5,"), "  a: Int replaces old = 5,");
    assert.strictEqual(apply("  store a: Cell[String]"), "  store a: Cell[String] replaces old");
    assert.strictEqual(apply("  a: Int, // note"), "  a: Int replaces old, // note");
    assert.strictEqual(apply("  a: Int // note"), "  a: Int replaces old // note");
    assert.strictEqual(apply("{ a: Int }"), "{ a: Int replaces old }");
    assert.strictEqual(apply("a: Int, b: String }"), "a: Int replaces old, b: String }");
    assert.strictEqual(apply("  a: Option[|Leaf|Node(left: @1)],"), "  a: Option[|Leaf|Node(left: @1)] replaces old,");
  });

  const refused: [string, string, RegExp][] = [
    ["a type left open at the end of the text", "  a: Map[String,", /left open/],
    ["a refinement ending in an operator at the end of the text", "  a: Int where self >", /continues/],
    ["a refinement ending in && at the end of the text", "  a: Int where self > 0 &&", /continues/],
    ["an existing clause", "  a: Int replaces b,", /already/],
    ["a where refinement together with an initialiser", "  a: Int where self >= 0 = 5,", /not certain/],
    ["a block comment", "  a: Int /* x */,", /block comment/],
    ["a string left open", '  a: String where self != "x', /string/],
    ["no colon (not a field)", "  fn a() -> Int {", /not a `name: Type`/],
    ["no type", "  a:", /no type/],
  ];
  for (const [label, line, why] of refused) {
    it(`refuses ${label}`, () => {
      const out = apply(line);
      assert.ok(typeof out === "object" && why.test(out.refused), JSON.stringify(out));
    });
  }

  it("refuses an old name that is not an identifier", () => {
    for (const bad of ["", "a b", "x-y", "1a", "a;"]) {
      assert.ok(typeof apply("  a: Int,", bad) === "object", bad);
    }
  });

  it("starts from the name, so one field's clause never lands in the next", () => {
    const text = "  a: Int,\n  b: Map[String,\n    Int],\n";
    const r = fieldReplacesInsertion(text, text.indexOf("a:"), "old");
    assert.ok(r.ok && text.slice(0, r.offset) === "  a: Int");
    const b = fieldReplacesInsertion(text, text.indexOf("b:"), "old");
    assert.ok(b.ok && text.slice(0, b.offset) === "  a: Int,\n  b: Map[String,\n    Int]", "the second field is placed after its closing bracket");
  });
});

describe("fieldReplacesInsertion across lines (#227, slice 3)", () => {
  /** Insert at the first `name:` of `text`. */
  const place = (text: string, old = "old"): string | { refused: string } => {
    const at = text.search(/[A-Za-z_][A-Za-z0-9_]*\s*:/);
    const r = fieldReplacesInsertion(text, at, old);
    return r.ok ? text.slice(0, r.offset) + r.text + text.slice(r.offset) : { refused: r.reason };
  };

  const accepted: [string, string, string][] = [
    ["a type that closes on a later line", "  a: Map[String,\n    Int],\n  b: Int,\n", "  a: Map[String,\n    Int] replaces old,\n  b: Int,\n"],
    ["a nested type over three lines", "  a: Map[\n    String,\n    List[Int]\n  ],\n}\n", "  a: Map[\n    String,\n    List[Int]\n  ] replaces old,\n}\n"],
    ["a refinement continued by a trailing operator", "  a: String where self != \"\" &&\n    self != \"x\",\n  b: Int,\n", "  a: String where self != \"\" &&\n    self != \"x\" replaces old,\n  b: Int,\n"],
    ["a where on the next line", "  a: String\n    where self != \"\",\n  b: Int,\n", "  a: String\n    where self != \"\" replaces old,\n  b: Int,\n"],
    ["no comma, the next line is another field", "  a: Int\n  b: Int\n", "  a: Int replaces old\n  b: Int\n"],
    ["no comma, the next line is the closing brace", "  a: Int\n}\n", "  a: Int replaces old\n}\n"],
    ["no comma, the next line is an annotated field", "  a: Int\n  @name(\"x\") b: Int\n", "  a: Int replaces old\n  @name(\"x\") b: Int\n"],
    ["no comma, the next line is a store field", "  store a: Cell[Int]\n  store b: Cell[Int]\n", "  store a: Cell[Int] replaces old\n  store b: Cell[Int]\n"],
    ["a comment between the field and the next one", "  a: Int // note\n  // about b\n  b: Int\n", "  a: Int replaces old // note\n  // about b\n  b: Int\n"],
    ["a blank line before the next field", "  a: Int\n\n  b: Int\n", "  a: Int replaces old\n\n  b: Int\n"],
    ["the end of the text", "  a: Int\n", "  a: Int replaces old\n"],
    ["an initialiser on a later line's type", "  a: Map[String,\n    Int] = {},\n", "  a: Map[String,\n    Int] replaces old = {},\n"],
    ["a line comment that mentions replaces inside the type", "  a: Map[String, // replaces the old map\n    Int],\n  b: Int,\n", "  a: Map[String, // replaces the old map\n    Int] replaces old,\n  b: Int,\n"],
    ["a line comment that mentions where beside an initialiser", "  a: Map[String, // where it came from\n    Int] = {},\n", "  a: Map[String, // where it came from\n    Int] replaces old = {},\n"],
    ["a line comment with a bracket and a comma", "  a: Map[String, // (a, b]\n    Int],\n  b: Int,\n", "  a: Map[String, // (a, b]\n    Int] replaces old,\n  b: Int,\n"],
    ["CRLF line ends", "  a: Map[String,\r\n    Int],\r\n  b: Int,\r\n", "  a: Map[String,\r\n    Int] replaces old,\r\n  b: Int,\r\n"],
  ];
  for (const [label, text, want] of accepted) {
    it(`places the clause for ${label}`, () => assert.strictEqual(place(text), want));
  }

  const refused: [string, string, RegExp][] = [
    ["a next line that starts with an operator", "  a: Int\n    && b,\n  c: Int,\n", /not certain/],
    ["a next line that starts with an initialiser", "  a: Int\n    = 5,\n  c: Int,\n", /not certain/],
    ["a next line of a shape it does not know", "  a: Int\n  something odd here\n", /not certain/],
    ["a block comment on a later line", "  a: Map[String,\n    /* x */ Int],\n", /block comment/],
    ["a string left open on a later line", "  a: String where self != \"x\n  b: Int,\n", /string/],
    ["a type that never closes", "  a: Map[String,\n    Int,\n  b: Int,\n", /left open/],
    ["an existing clause on a later line", "  a: Map[String,\n    Int] replaces b,\n", /already/],
    ["a where together with an initialiser across lines", "  a: Int\n    where self >= 0\n    = 5,\n", /not certain/],
  ];
  for (const [label, text, why] of refused) {
    it(`refuses ${label}`, () => {
      const out = place(text);
      assert.ok(typeof out === "object" && why.test(out.refused), JSON.stringify(out));
    });
  }
});

describe("fieldReplacesInsertion on a store field (#227, bynk-lang/bynk#4980)", () => {
  const place = (text: string, old = "old"): string | { refused: string } => {
    const at = text.search(/[A-Za-z_][A-Za-z0-9_]*\s*:/);
    const r = fieldReplacesInsertion(text, at, old, { store: true });
    return r.ok ? text.slice(0, r.offset) + r.text + text.slice(r.offset) : { refused: r.reason };
  };

  const accepted: [string, string, string][] = [
    ["a Cell with an initialiser", "  store total: Cell[Int] = 0\n  store b: Cell[Int]\n", "  store total: Cell[Int] replaces old = 0\n  store b: Cell[Int]\n"],
    ["a two-parameter Map", "  store seen: Map[String, Int]\n  key id: String\n", "  store seen: Map[String, Int] replaces old\n  key id: String\n"],
    ["a Cache after its @ttl", "  store hits: Cache[String, Int] @ttl(5.minutes)\n}\n", "  store hits: Cache[String, Int] @ttl(5.minutes) replaces old\n}\n"],
    ["a Log after its @retain", "  store trail: Log[Int] @retain(30.days)\n  store b: Cell[Int]\n", "  store trail: Log[Int] @retain(30.days) replaces old\n  store b: Cell[Int]\n"],
    ["a Map after its @indexed, before a comment", "  store orders: Map[String, Order] @indexed(by: customer) // by customer\n}\n", "  store orders: Map[String, Order] @indexed(by: customer) replaces old // by customer\n}\n"],
    ["a Set at the end of the text", "  store tags: Set[String]", "  store tags: Set[String] replaces old"],
  ];
  for (const [label, text, want] of accepted) {
    it(`places the clause after ${label}`, () => assert.strictEqual(place(text), want));
  }

  const refused: [string, string, RegExp][] = [
    ["an annotation on the next line, which may belong to this field", "  store hits: Cache[String, Int]\n  @ttl(5.minutes)\n}\n", /annotation starts the next line/],
    ["an existing clause", "  store owner: Cell[String] replaces customer\n}\n", /already has a replaces/],
    ["a block comment", "  store a: Cell[Int] /* x */\n}\n", /block comment/],
    ["a type left open", "  store a: Map[String,\n", /left open/],
    ["an old name that is not an identifier", "  store a: Cell[Int]\n", /plain identifier/],
  ];
  for (const [label, text, why] of refused) {
    it(`refuses ${label}`, () => {
      const out = place(text, label.startsWith("an old name") ? "not ident" : "old");
      assert.ok(typeof out === "object" && why.test(out.refused), JSON.stringify(out));
    });
  }

  it("the annotation refusal is only for a store field: a record field's next-line annotation still ends it", () => {
    const text = "  a: Int\n  @note\n  b: Int\n";
    const r = fieldReplacesInsertion(text, 2, "old");
    assert.ok(r.ok);
  });
});
