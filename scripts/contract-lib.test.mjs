// node --test scripts/contract-lib.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  GOLDEN_FIXTURES,
  GOLDEN_SHAPES,
  goldenFixtureFiles,
  goldenMismatches,
  grammarPatterns,
  legendMismatches,
  parseSums,
  releaseTarget,
  toolSchemaMismatches,
  missingKeywords,
  snippetSkeletons,
  stripSnippetPlaceholders,
  unionLiterals,
  WIRE_TYPES,
  wireMismatches,
  wholeWordPresent,
  wrapForParse,
} from "./contract-lib.mjs";

test("whole-word matching respects word boundaries", () => {
  assert.ok(wholeWordPresent('"match": "\\\\b(if|else)\\\\b"', "else"));
  assert.ok(!wholeWordPresent("elsewhere", "else"));
  assert.ok(!wholeWordPresent("my_else", "else"));
  assert.ok(wholeWordPresent("(a|else|b)", "else"));
});

test("a reserved keyword the grammar lacks is reported", () => {
  const contract = { reservedKeywords: ["if", "invariant"] };
  const grammar = (re) => ({ patterns: [{ name: "keyword.control", match: re }] });
  assert.deepEqual(missingKeywords(contract, grammar("\\b(if|else)\\b")), ["invariant"]);
  assert.deepEqual(missingKeywords(contract, grammar("\\b(if|invariant)\\b")), []);
});

test("only pattern regexes count, not keys or scope names", () => {
  const grammar = {
    repository: { x: { name: "keyword.control.invariant", patterns: [{ begin: "\\(", end: "\\)", match: "foo" }] } },
  };
  assert.equal(grammarPatterns(grammar), "\\(\n\\)\nfoo");
  assert.deepEqual(missingKeywords({ reservedKeywords: ["invariant", "match"] }, grammar), ["invariant", "match"]);
});

test("a regex word boundary is not part of the word", () => {
  const grammar = { match: "\\bself\\b" };
  assert.deepEqual(missingKeywords({ reservedKeywords: ["self"] }, grammar), []);
});

test("SHA256SUMS parses sha256sum output", () => {
  const h = "a".repeat(64);
  assert.deepEqual(parseSums(`${h}  bynk-x86_64-unknown-linux-gnu\nnot a line\n${"b".repeat(64)}  SHA256SUMS\n`), {
    "bynk-x86_64-unknown-linux-gnu": h,
    SHA256SUMS: "b".repeat(64),
  });
});

test("only published platform/arch pairs get a target", () => {
  assert.equal(releaseTarget("linux", "x64"), "x86_64-unknown-linux-gnu");
  assert.equal(releaseTarget("darwin", "arm64"), "aarch64-apple-darwin");
  assert.equal(releaseTarget("win32", "x64"), "x86_64-pc-windows-msvc.exe");
  assert.equal(releaseTarget("linux", "s390x"), undefined);
  assert.equal(releaseTarget("darwin", "ia32"), undefined);
});

const contract = {
  semanticTokens: { customTypes: ["agent", "actor"], customModifiers: ["refined"] },
};
const pkg = (types, mods) => ({
  contributes: {
    semanticTokenTypes: types.map((id) => ({ id })),
    semanticTokenModifiers: mods.map((id) => ({ id })),
  },
});

test("the legend check passes when package.json mirrors the server", () => {
  assert.deepEqual(legendMismatches(contract, pkg(["actor", "agent"], ["refined"])), []);
});

test("the legend check reports both directions", () => {
  const out = legendMismatches(contract, pkg(["agent", "stale"], ["refined"]));
  assert.equal(out.length, 2);
  assert.match(out.join("\n"), /emits `actor` but package\.json does not declare it/);
  assert.match(out.join("\n"), /declares `stale` but the server does not emit it/);
});

test("placeholders strip to a skeleton", () => {
  assert.equal(stripSnippetPlaceholders("context ${1:my.orders}\n\n$0"), "context my.orders\n\n");
  assert.equal(stripSnippetPlaceholders("x ${1|a,b,c|} y"), "x a y");
  // A bare tab stop closing an expression block becomes `()`; elsewhere, empty.
  assert.equal(stripSnippetPlaceholders("fn f() -> Unit {\n  $0\n}"), "fn f() -> Unit {\n  ()\n}");
  assert.equal(stripSnippetPlaceholders("fn f(${1}) {\n  $0\n}"), "fn f() {\n  \n}");
});

test("scaffolds are wrapped by kind", () => {
  assert.equal(wrapForParse("context", "context a"), "context a");
  assert.match(wrapForParse("type", "type T = Int"), /^context Scaffold\n\ntype T = Int\n$/);
  assert.match(wrapForParse("on http", "on http(x) {}"), /^context Scaffold\n\nservice Scaffold \{/);
  assert.match(wrapForParse("case", "x"), /^suite Scaffold \{\n/);
});

test("the real snippet catalogue yields a skeleton per snippet", () => {
  const snippets = JSON.parse(
    fs.readFileSync(new URL("../snippets/bynk.json", import.meta.url), "utf8"),
  );
  const skeletons = snippetSkeletons(snippets);
  assert.equal(skeletons.length, Object.keys(snippets).length);
  for (const [, source] of skeletons) assert.doesNotMatch(source, /\$\d|\$\{/);
});

test("golden fixtures: equal ones pass, whatever the key order", () => {
  const goldens = { doctor: { a: 1, b: [2] }, migrateStatus: { classes: [] } };
  const same = { doctor: { b: [2], a: 1 }, migrateStatus: { classes: [] } };
  assert.deepEqual(goldenMismatches({ goldens }, same), []);
});

test("golden fixtures: a differing copy names its file", () => {
  const goldens = { doctor: { a: 1 }, migrateStatus: { classes: [] } };
  const out = goldenMismatches({ goldens }, { doctor: { a: 2 }, migrateStatus: { classes: [] } });
  assert.equal(out.length, 1);
  assert.ok(out[0].includes(GOLDEN_FIXTURES.doctor));
});

test("golden fixtures: a missing key is reported, an older contract is skipped", () => {
  assert.match(goldenMismatches({ goldens: { doctor: {} } }, { doctor: {} }).join(), /no `goldens\.migrateStatus`/);
  assert.equal(goldenMismatches({}, {}), null);
});

const olderStatus = { classes: [{ class: "a.B", version: 1 }] };
const newerStatus = { classes: [{ class: "a.B", version: 1, pending: null }], errors: [] };

test("golden fixtures: a migrateStatus golden with pending/errors answers to the newer fixture", () => {
  assert.equal(goldenFixtureFiles({ goldens: { migrateStatus: olderStatus } }).migrateStatus, GOLDEN_FIXTURES.migrateStatus);
  assert.equal(goldenFixtureFiles({ goldens: { migrateStatus: newerStatus } }).migrateStatus, GOLDEN_SHAPES.migrateStatus.newerFixture);
  assert.equal(goldenFixtureFiles({ goldens: { migrateStatus: { classes: [], errors: [] } } }).migrateStatus, GOLDEN_SHAPES.migrateStatus.newerFixture);
  assert.equal(goldenFixtureFiles({}).migrateStatus, GOLDEN_FIXTURES.migrateStatus);
});

test("golden fixtures: each shape is compared exactly with its own fixture", () => {
  const doctor = { a: 1 };
  // The newer golden against the newer fixture passes; against the older fixture it fails.
  assert.deepEqual(goldenMismatches({ goldens: { doctor, migrateStatus: newerStatus } }, { doctor, migrateStatus: newerStatus }), []);
  const out = goldenMismatches({ goldens: { doctor, migrateStatus: newerStatus } }, { doctor, migrateStatus: olderStatus });
  assert.equal(out.length, 1);
  assert.ok(out[0].includes(GOLDEN_SHAPES.migrateStatus.newerFixture));
  // The older golden is not excused by a close-enough newer fixture.
  assert.equal(goldenMismatches({ goldens: { doctor, migrateStatus: olderStatus } }, { doctor, migrateStatus: newerStatus }).length, 1);
});

// -- language-model tool inputs (#299) ---------------------------------------

const bookContract = {
  languageModelTools: {
    bynk_search_book: {
      oneOf: [["query"], ["section"]],
      properties: {
        detail: { enum: ["full", "titles"], type: "string" },
        query: { type: "string" },
        releases: { type: "boolean" },
        section: { type: "string" },
      },
      required: [],
    },
  },
};
const bookPkg = (inputSchema) => ({ contributes: { languageModelTools: [{ name: "bynk_search_book", inputSchema }] } });
const bookSchema = () => ({
  type: "object",
  properties: {
    query: { type: "string", description: "x" },
    section: { type: "string" },
    detail: { type: "string", enum: ["full", "titles"] },
    releases: { type: "boolean" },
  },
});

test("the tool check passes when package.json mirrors the toolchain's inputs", () => {
  assert.deepEqual(toolSchemaMismatches(bookContract, bookPkg(bookSchema())), []);
});

test("the tool check checks nothing for a contract that predates the tool schemas", () => {
  assert.equal(toolSchemaMismatches({}, bookPkg({ type: "object", properties: { query: { type: "string" } }, required: ["query"] })), null);
});

test("the tool check reports a missing field, a stale one, a changed enum and a required field", () => {
  const schema = bookSchema();
  delete schema.properties.section;
  schema.properties.stale = { type: "string" };
  schema.properties.detail.enum = ["full"];
  schema.required = ["query"];
  const out = toolSchemaMismatches(bookContract, bookPkg(schema)).join("\n");
  assert.match(out, /takes `section` but package\.json's inputSchema does not declare it/);
  assert.match(out, /declares `stale` but the toolchain does not take it/);
  assert.match(out, /bynk_search_book\.detail: `enum`/);
  assert.match(out, /required is \["query"\] in package\.json, \[\] in the toolchain/);
});

test("the tool check reports a tool package.json does not declare", () => {
  const out = toolSchemaMismatches(bookContract, { contributes: { languageModelTools: [] } });
  assert.match(out.join("\n"), /`bynk_search_book` is not declared in package\.json/);
});

test("the shipped package.json matches the tool's schema as the compiler pins it", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.deepEqual(toolSchemaMismatches(bookContract, pkg), []);
});

test("the literals of a union type are read from source", () => {
  assert.deepEqual(unionLiterals('export type CdClass = "a" | "b" | "c";', "CdClass"), ["a", "b", "c"]);
  assert.deepEqual(unionLiterals('/** doc */\nexport type CdClass =\n  | "a"\n  | "b";', "CdClass"), ["a", "b"]);
  assert.equal(unionLiterals("export type Other = string;", "CdClass"), null);
  assert.equal(unionLiterals(fs.readFileSync("src/webview/contractDiffTypes.ts", "utf8"), "CdClass").includes("unknown"), true);
});

test("a wire value the extension does not type, or types without the server sending it, is reported", () => {
  const contract = (values) => ({ lspWire: { contractDiff: { changeClass: values } } });
  const all = ["compatible", "breaking", "unknown"];
  assert.deepEqual(wireMismatches(contract(all), "changeClass", "CdClass", all), []);
  const missing = wireMismatches(contract(all), "changeClass", "CdClass", ["compatible", "breaking"]);
  assert.equal(missing.length, 1);
  assert.match(missing[0], /sends `unknown`/);
  assert.match(wireMismatches(contract(["compatible"]), "changeClass", "CdClass", ["compatible", "breaking"])[0], /has `breaking`/);
});

test("a contract without lspWire is skipped; one with it but no list, or an unreadable type, fails closed", () => {
  assert.equal(wireMismatches({}, "changeClass", "CdClass", ["a"]), null);
  assert.equal(wireMismatches({ lspWire: {} }, "changeClass", "CdClass", ["a"]).length, 1);
  assert.equal(wireMismatches({ lspWire: { contractDiff: { changeClass: ["a"] } } }, "changeClass", "CdClass", null).length, 1);
  // The other list is checked on its own: a contract with one list and not the other fails the other.
  assert.equal(wireMismatches({ lspWire: { contractDiff: { changeClass: ["a"] } } }, "serviceStatus", "CdServiceStatus", ["a"]).length, 1);
});

test("the extension's own types match the main contract's wire lists as recorded here", () => {
  const src = fs.readFileSync("src/webview/contractDiffTypes.ts", "utf8");
  for (const { type, file } of WIRE_TYPES) {
    assert.equal(file, "src/webview/contractDiffTypes.ts");
    assert.ok(unionLiterals(src, type)?.includes("unknown"), `${type} has unknown`);
  }
});
