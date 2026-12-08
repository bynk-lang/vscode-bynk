// bynk-lang/bynk#5157: the test `seed` statement, in one of two forms:
// `seed Orders(…) raw "…"` or `seed Orders(…) at 5 { … }` (`raw` and `at` are alternatives).
// `seed`, `raw` and `at` are CONTEXTUAL: keywords only where the statement puts them, ordinary
// names everywhere else (`let seed = 7`, `seed.next()`, `f(raw)`, `at + 1`). The three rules are
// the ones `@bynk-lang/site-theme` 0.4.6 added to its grammar, kept identical so the Book and the
// editor colour the same words. As with by-contextual-grammar.unit.test.ts there is no tokenizer
// harness, so this pins the rules' regexes.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

// out/test/suite -> the extension root.
const ROOT = path.resolve(__dirname, "../../..");

interface Rule {
  match?: string;
  name?: string;
  patterns?: Rule[];
  captures?: Record<string, { name?: string }>;
}

const grammar = JSON.parse(
  fs.readFileSync(path.join(ROOT, "syntaxes/bynk.tmLanguage.json"), "utf8"),
) as { repository: Record<string, Rule> };
const keywords = grammar.repository["keywords"].patterns ?? [];

const SEED = String.raw`^\s*(seed)\b(?=\s+[A-Za-z_][A-Za-z0-9_.]*\s*\()`;
const RAW = String.raw`(?<=\))\s+(raw)\b(?=\s*(?:r#*"|"|$))`;
const AT = String.raw`(?<=\))\s+(at)\b(?=\s+[0-9]+\s*(?:\{|$))`;

const rule = (re: string) => keywords.find((r) => r.match === re);
const hits = (re: string, line: string) =>
  [...line.matchAll(new RegExp(re, "g"))].map((m) => m[1]);

describe("the test `seed` statement's words", () => {
  for (const [word, re] of [
    ["seed", SEED],
    ["raw", RAW],
    ["at", AT],
  ] as const) {
    it(`${word} has a keyword rule, coloured as a control keyword`, () => {
      const r = rule(re);
      assert.ok(r, `a keyword rule matches ${re}`);
      assert.strictEqual(r?.captures?.["1"]?.name, "keyword.control.bynk");
    });
  }

  describe("seed is a keyword only opening a seed statement", () => {
    for (const line of [
      "seed Orders(1)",
      "  seed shop.Orders(1, 2)",
      "seed a.b.C (x)",
      "    seed Orders(1) raw \"x\"",
    ]) {
      it(line, () => assert.deepStrictEqual(hits(SEED, line), ["seed"]));
    }
    for (const line of [
      "let seed = 7",
      "seed.next()",
      "seed = 3",
      "f(seed)",
      "x seed Orders(1)",
      "seed + 1",
      "seed",
      "seed Orders",
    ]) {
      it(`not in: ${line}`, () => assert.deepStrictEqual(hits(SEED, line), []));
    }
  });

  describe("raw is a keyword only straight after the instance's `)`", () => {
    for (const line of [
      "seed Orders(1) raw \"x\"",
      "seed Orders(1) raw",
      "seed Orders(1)   raw   \"x\"",
      // A raw string literal payload (`r"…"`, `r#"…"#`, `r"""json`): JSON is full of quotes.
      'seed Orders(1) raw r"{\\"id\\":1}"',
      'seed Orders(1) raw r#"{"id":1}"#',
      'seed Orders(1) raw r"""json',
    ]) {
      it(line, () => assert.deepStrictEqual(hits(RAW, line), ["raw"]));
    }
    for (const line of [
      "f(raw)",
      "let raw = 1",
      "x.raw(1)",
      "raw \"x\"",
      "f(x) raw + 1",
      "seed Orders(1) rawness \"x\"",
    ]) {
      it(`not in: ${line}`, () => assert.deepStrictEqual(hits(RAW, line), []));
    }
  });

  describe("at is a keyword only straight after the instance's `)`, before an integer", () => {
    for (const line of ["seed Orders(1) at 5 {", "seed Orders(1) at 5"]) {
      it(line, () => assert.deepStrictEqual(hits(AT, line), ["at"]));
    }
    for (const line of [
      "at + 1",
      "f(x) at + 1",
      "let at = 3",
      "f(at)",
      "seed Orders(1) at x",
      "seed Orders(1) attach 5",
    ]) {
      it(`not in: ${line}`, () => assert.deepStrictEqual(hits(AT, line), []));
    }
  });
});
