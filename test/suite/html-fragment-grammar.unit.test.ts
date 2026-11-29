// #3927 (bynk#4717): typed HTML. The extension has no tokenizer harness (see
// tagged-strings-grammar.unit.test.ts), so this pins the declarative contract:
// the contextual `template` keyword, the `html"…"` / `html"""…"""` rules, and
// the injection grammar for template files — their regexes, scopes, order and
// the package.json wiring. The scopes were also checked by tokenising real
// samples with vscode-textmate (see the pull request).

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

// out/test/suite -> the extension root.
const ROOT = path.resolve(__dirname, "../../..");

interface Rule {
  begin?: string;
  match?: string;
  end?: string;
  while?: string;
  name?: string;
  include?: string;
  contentName?: string;
  patterns?: Rule[];
  repository?: Record<string, Rule>;
  injectionSelector?: string;
  scopeName?: string;
  captures?: Record<string, { name?: string }>;
  beginCaptures?: Record<string, { name?: string }>;
  endCaptures?: Record<string, { name?: string }>;
}

const readJson = <T>(rel: string): T => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8")) as T;
const grammar = readJson<Rule>("syntaxes/bynk.tmLanguage.json");
const injection = readJson<Rule>("syntaxes/bynk.template-injection.tmLanguage.json");
const strings = grammar.repository!["strings"].patterns!;

const FRAGMENT = "meta.embedded.html-fragment.bynk";
const oneLine = strings[1];
const multiLine = strings[0];

describe("typed HTML grammar (#3927)", () => {
  describe("`template` keyword", () => {
    const rule = findKeyword();
    function findKeyword(): Rule {
      for (const entry of Object.values(grammar.repository as Record<string, { patterns?: Rule[] }>)) {
        const r = entry.patterns?.find((p) => (p.match ?? "").startsWith("\\btemplate\\b"));
        if (r) return r;
      }
      throw new Error("no template rule");
    }
    const re = new RegExp(rule.match!);

    it("is a declaration keyword", () => assert.strictEqual(rule.name, "keyword.declaration.bynk"));
    it("matches `template page: Page = \"page.html\"`", () => {
      assert.ok(re.test('template page: Page = "page.html"'));
      assert.ok(re.test("template page_2 : Page"));
    });
    it("leaves an identifier named template alone", () => {
      for (const src of ["let template = 1", "template(x)", "template.x", "template Page:", "let x = template"]) {
        assert.ok(!re.test(src), src);
      }
    });
  });

  describe("html strings", () => {
    it("are the first two string rules, ahead of r\"\"\"sql", () => {
      assert.strictEqual(multiLine.beginCaptures?.["1"]?.name, "string.quoted.triple.html-fragment.bynk");
      assert.strictEqual(oneLine.beginCaptures?.["1"]?.name, "string.quoted.double.html-fragment.bynk");
      assert.match(strings[2].begin ?? "", /sql/);
    });

    it("open only on a glued html prefix", () => {
      const one = new RegExp(oneLine.begin!);
      const multi = new RegExp(multiLine.begin!);
      assert.ok(one.test('let h = html"<p>\\(name)</p>"'));
      assert.ok(multi.test('let h = html"""'));
      assert.ok(multi.test('let h = html"""  \t'));
      assert.ok(!multi.test('html""" x'), "text after the opening line is not an opening");
      assert.ok(!one.test("let html = 1"), "an identifier named html");
      assert.ok(!one.test('html "x"'), "html then a space stays an identifier");
      assert.ok(!one.test('myhtml"x"'), "\\b: only a whole word");
      assert.ok(!multi.test('"""html'), 'a `"""html` language tag is the tagged rule, not this one');
    });

    it("scopes the body as an embedded HTML fragment with holes", () => {
      const inner = multiLine.patterns![0];
      for (const r of [inner, oneLine]) {
        assert.strictEqual(
          r.contentName,
          `meta.embedded.block.html ${FRAGMENT} meta.interpolated.bynk`,
          "the scopes of a \"\"\"html body plus the fragment marker",
        );
        assert.deepStrictEqual(
          r.patterns!.map((p) => p.include),
          ["#string-escape", "#interpolation", "text.html.basic"],
        );
      }
    });

    it("ends the one-line form at the first quote and the multi-line form at the closing line", () => {
      assert.strictEqual(oneLine.end, '"');
      const end = new RegExp(multiLine.end!);
      assert.strictEqual(end.exec('  """')?.[1], '"""');
      const inner = multiLine.patterns![0];
      for (const re of [inner.begin!, inner.while!].map((x) => new RegExp(x))) {
        assert.ok(!re.test('  """'));
        assert.ok(re.test("  <p>x</p>"));
      }
    });
  });

  describe("template-file injection grammar", () => {
    it("injects into text.html.basic", () => {
      assert.match(injection.injectionSelector ?? "", /^L:text\.html\.basic/);
      assert.strictEqual(injection.scopeName, "text.html.bynk.template");
      const pkg = readJson<{ contributes: { grammars: { scopeName: string; path: string; injectTo?: string[] }[] } }>("package.json");
      const entry = pkg.contributes.grammars.find((g) => g.scopeName === injection.scopeName);
      assert.deepStrictEqual(entry?.injectTo, ["text.html.basic"]);
      assert.strictEqual(entry?.path, "./syntaxes/bynk.template-injection.tmLanguage.json");
    });

    it("scopes a placeholder like the main grammar's interpolation, on one line", () => {
      const holes = injection.repository!["placeholder"].patterns!;
      const hole = holes.find((p) => p.name === "meta.embedded.interpolation.bynk")!;
      const main = grammar.repository!["interpolation"];
      assert.strictEqual(hole.name, main.name);
      assert.strictEqual(hole.captures?.["1"]?.name, main.beginCaptures?.["0"]?.name);
      assert.strictEqual(hole.captures?.["3"]?.name, main.endCaptures?.["0"]?.name);
      assert.ok(!hole.begin && !hole.end, "a match rule, so an unbalanced `\\(` cannot leak past its line");
      const re = new RegExp(hole.match!);
      assert.strictEqual(re.exec("<h1>\\(title)</h1>")?.[2], "title");
      assert.strictEqual(re.exec("\\( user.name )")?.[2], "user.name");
      assert.ok(!re.test("/\\((\\d+)/"), "a JS regex group is not a placeholder");
      const escaped = new RegExp(holes[0].match!);
      assert.strictEqual(escaped.exec("\\\\(not)")?.[0], "\\\\", "an escaped backslash comes first");
    });

    it("leaves embedded JS, CSS and comments alone", () => {
      for (const s of ["source.js", "source.css", "comment"]) assert.match(injection.injectionSelector ?? "", new RegExp(` - ${s}`));
    });
  });
});
