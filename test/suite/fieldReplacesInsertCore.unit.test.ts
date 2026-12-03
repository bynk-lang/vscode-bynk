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
    ["a type left open", "  a: Map[String,", /multi-line/],
    ["a refinement ending in an operator", "  a: Int where self >", /next line/],
    ["a refinement ending in &&", "  a: Int where self > 0 &&", /next line/],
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

  it("starts from the line of the name, not the next line's content", () => {
    const text = "  a: Int,\n  b: Map[String,\n    Int],\n";
    const r = fieldReplacesInsertion(text, text.indexOf("a:"), "old");
    assert.ok(r.ok && text.slice(0, r.offset) === "  a: Int");
    const b = fieldReplacesInsertion(text, text.indexOf("b:"), "old");
    assert.ok(!b.ok, "the second field is multi-line");
  });
});
