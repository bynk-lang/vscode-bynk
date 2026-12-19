// bynk#5500: the `sql` string prefix. As with html-fragment-grammar.unit.test.ts there is no
// tokenizer harness, so this pins the declarative contract of the `sql"…"` / `sql"""…"""` rules:
// their regexes, scopes, order and includes. The `"""sql` tag rules are pinned by
// tagged-strings-grammar.unit.test.ts and must stay as they are.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

// out/test/suite -> the extension root.
const ROOT = path.resolve(__dirname, "../../..");

interface Rule {
  begin?: string;
  end?: string;
  while?: string;
  contentName?: string;
  patterns?: Rule[];
  repository?: Record<string, Rule>;
  beginCaptures?: Record<string, { name?: string }>;
  endCaptures?: Record<string, { name?: string }>;
}

const grammar = JSON.parse(fs.readFileSync(path.join(ROOT, "syntaxes/bynk.tmLanguage.json"), "utf8")) as Rule;
const strings = grammar.repository!["strings"].patterns!;

// The html rules come first (0, 1), then these two.
const multiLine = strings[2];
const oneLine = strings[3];
const BODY = "meta.embedded.block.sql meta.embedded.sql-string.bynk meta.interpolated.bynk";

describe("sql string prefix grammar (bynk#5500)", () => {
  it("sits directly after the html rules and ahead of r\"\"\"sql", () => {
    assert.strictEqual(multiLine.beginCaptures?.["1"]?.name, "string.quoted.triple.sql-string.bynk");
    assert.strictEqual(oneLine.beginCaptures?.["1"]?.name, "string.quoted.double.sql-string.bynk");
    assert.match(strings[4].begin ?? "", /\\br\(/, 'the raw `r"""sql` rule follows');
  });

  it("opens only on a glued sql prefix", () => {
    const one = new RegExp(oneLine.begin!);
    const multi = new RegExp(multiLine.begin!);
    assert.ok(one.test('let q = sql"select \\(id)"'));
    assert.ok(multi.test('let q = sql"""'));
    assert.ok(multi.test('let q = sql"""  \t'));
    assert.ok(!multi.test('sql""" x'), "text after the opening line is not an opening");
    assert.ok(!one.test("let sql = 1"), "an identifier named sql");
    assert.ok(!one.test('sql "x"'), "sql then a space stays an identifier");
    assert.ok(!one.test('mysql"x"'), "\\b: only a whole word");
    assert.ok(!multi.test('"""sql'), 'a `"""sql` language tag is the tagged rule, not this one');
  });

  it("scopes the body as embedded SQL with Bynk holes", () => {
    for (const r of [multiLine.patterns![0], oneLine]) {
      assert.strictEqual(r.contentName, BODY);
      assert.deepStrictEqual(
        r.patterns!.map((p) => (p as { include?: string }).include),
        ["#string-escape", "#interpolation", "#sql-strings", "source.sql"],
      );
    }
  });

  it("ends the one-line form at the first quote and the multi-line form at the closing line", () => {
    assert.strictEqual(oneLine.end, '"');
    assert.strictEqual(new RegExp(multiLine.end!).exec('  """')?.[1], '"""');
    const inner = multiLine.patterns![0];
    for (const re of [inner.begin!, inner.while!].map((x) => new RegExp(x))) {
      assert.ok(!re.test('  """'));
      assert.ok(re.test("  select 1"));
    }
  });
});
