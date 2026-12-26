// #209: `expect` lines in notebook cells, the pure part: finding them, reading
// the failure `bynk eval` reports (v0.639.1: the first one only), and running a
// cell again with each failed one blanked to learn every outcome.

import * as assert from "assert";

import { NOTHING_LEFT, nativeOutcomes, decodeEval, analyseCell, blankExpects, buildSnippet, rerunNote, decodeExpectFailure, expectDiagnostics, expectJson, expectations, matchFailure, renderExpectations, runWithExpectations, type EvalResult } from "../../src/notebookCore";
import { handlerSource } from "../../src/notebookHandlerCore";

const CELL = ["let a = discount(2000, 25)", "expect a == 1500", "expect a > 99999", "expect a", "  >= 3", "a"].join("\n");

/** What `bynk eval` v0.639.1 printed for a failed `expect`. */
const failure = (expr: string, detail = "", file = "src/shop/money.eval.bynk:2:8"): EvalResult => ({
  kind: "error",
  errorKind: "runtime",
  message: `${expr}${detail ? `\n${detail}` : ""}\n  at ${file}`,
  diagnostics: [],
});
const value = (v: unknown, type = "Int"): EvalResult => ({ kind: "value", value: v, type, diagnostics: [] });

describe("expect lines: finding them (#209)", () => {
  it("lists the top-level expects with their lines, a multi-line one as one", () => {
    assert.deepStrictEqual(
      expectations(CELL).map((e) => [e.line, e.end]),
      [
        [1, 1],
        [2, 2],
        [3, 4],
      ],
    );
  });
  it("leaves out an expect inside another statement, and the header's lines", () => {
    assert.deepStrictEqual(expectations("stub A.b(_) returns 1\nlet x = if true {\n  expect 1 == 1\n  2\n} else { 3 }\nx"), []);
  });
  it("blanks the given expects and keeps every line where it was", () => {
    const es = expectations(CELL);
    const out = blankExpects(CELL, [es[1], es[2]]);
    assert.deepStrictEqual(out.split("\n"), ["let a = discount(2000, 25)", "expect a == 1500", "", "", "", "a"]);
    assert.strictEqual(blankExpects(CELL, []), CELL);
  });
  it("does not carry an earlier cell's expects into a later one", () => {
    const snippet = buildSnippet(
      [
        { source: "let a = 1\nexpect a == 1\nlet b = a + 1\nexpect b == 2", unit: "u", ran: true },
        { source: "b", unit: "u", ran: false },
      ],
      1,
      "u",
    );
    assert.strictEqual(snippet.text, "let a = 1\nlet b = a + 1\nb");
  });
});

describe("expect lines: reading a failure (#209)", () => {
  it("reads the expect, the values compared and drops the position", () => {
    const f = decodeExpectFailure("expect a > 10000\n  expected: a > 10000\n  actual:   1500 > 10000\n  at src/shop/money.eval.bynk:2:8");
    assert.deepStrictEqual(f, { header: "expect a > 10000", detail: "expected: a > 10000\nactual:   1500 > 10000" });
  });
  it("reads an `is` expect, which has no values", () => {
    assert.deepStrictEqual(decodeExpectFailure("expect r is NotFound\n  at tests/todos.bynk:9:8"), { header: "expect r is NotFound", detail: "" });
  });
  it("reads an expect that spans lines", () => {
    const f = decodeExpectFailure("expect a ==\n  7\n  expected: a ==\n  7\n  actual:   1500 == 7\n  at src/m.eval.bynk:2:8");
    assert.strictEqual(f?.header, "expect a ==\n  7");
  });
  it("is not an expect failure for any other error", () => {
    assert.strictEqual(decodeExpectFailure("Mailer.send is not stubbed"), undefined);
    assert.strictEqual(decodeExpectFailure("an expectation was not met"), undefined);
  });
  it("matches the failure to its expect by text, not by the line in the synthetic file", () => {
    const es = expectations(CELL);
    assert.strictEqual(matchFailure({ header: "expect a > 99999", detail: "" }, es, -1), es[1]);
    assert.strictEqual(matchFailure({ header: "expect a\n  >= 3", detail: "" }, es, -1), es[2]);
    assert.strictEqual(matchFailure({ header: "expect nothing like it", detail: "" }, es, -1), undefined);
  });
  it("matches an expect that has a comment, which the message does not quote", () => {
    const es = expectations('expect a > 1 // floor\nexpect b == "//x" // why\nexpect c ==  // mid\n  3');
    assert.strictEqual(matchFailure({ header: "expect a > 1", detail: "" }, es, -1), es[0]);
    assert.strictEqual(matchFailure({ header: 'expect b == "//x"', detail: "" }, es, -1), es[1]);
    assert.strictEqual(matchFailure({ header: "expect c ==\n  3", detail: "" }, es, -1), es[2]);
  });
  it("matches the first one after the previous failure when the text is repeated", () => {
    const es = expectations("expect f() == 1\nexpect f() == 1\nexpect f() == 1");
    assert.strictEqual(matchFailure({ header: "expect f() == 1", detail: "" }, es, -1), es[0]);
    assert.strictEqual(matchFailure({ header: "expect f() == 1", detail: "" }, es, 0), es[1]);
  });
});

describe("expect lines: running until every one has an outcome (#209)", () => {
  /** A cell whose `fails` expects (by index) fail; the run stops at the first live one. */
  const cell = (fails: number[]) => {
    const es = expectations(CELL);
    const calls: number[][] = [];
    const attempt = async (blank: readonly (typeof es)[number][]) => {
      const blanked = new Set(blank);
      calls.push(es.map((e, i) => (blanked.has(e) ? i : -1)).filter((i) => i >= 0));
      const first = es.findIndex((e, i) => !blanked.has(e) && fails.includes(i));
      const result = first < 0 ? value(1500) : failure(es[first].text, `  expected: ${es[first].text}\n  actual:   (the values)`);
      return { result };
    };
    return { es, calls, attempt };
  };

  it("runs once when every expect holds", async () => {
    const { es, calls, attempt } = cell([]);
    const run = await runWithExpectations(es, attempt);
    assert.ok(run !== "cancelled");
    assert.deepStrictEqual(calls, [[]]);
    assert.strictEqual(rerunNote(run.runs), undefined);
    assert.deepStrictEqual(run.outcomes.map((o) => o.status), ["passed", "passed", "passed"]);
    assert.deepStrictEqual(run.last.result, value(1500));
  });
  it("runs again with the failed one blanked, to reach the value and the later expects", async () => {
    const { es, calls, attempt } = cell([1]);
    const run = await runWithExpectations(es, attempt);
    assert.ok(run !== "cancelled");
    assert.deepStrictEqual(calls, [[], [1]]);
    assert.deepStrictEqual(run.outcomes.map((o) => o.status), ["passed", "failed", "passed"]);
    assert.match(run.outcomes[1].detail ?? "", /expected: expect a > 99999/);
    assert.strictEqual(run.last.result.kind, "value");
  });
  it("reports every failure, one run each, and the expects before and after them", async () => {
    const { es, calls, attempt } = cell([0, 2]);
    const run = await runWithExpectations(es, attempt);
    assert.ok(run !== "cancelled");
    assert.deepStrictEqual(calls, [[], [0], [0, 2]]);
    assert.strictEqual(run.runs, 3);
    assert.match(rerunNote(run.runs) ?? "", /^Ran 3 times: .*stops at the first failed/);
    assert.deepStrictEqual(run.outcomes.map((o) => o.status), ["failed", "passed", "failed"]);
  });
  it("leaves the expects it never reached as not run when the cell then fails for its own reason", async () => {
    const es = expectations(CELL);
    let n = 0;
    const run = await runWithExpectations(es, async () => {
      n++;
      return { result: n === 1 ? failure(es[0].text) : ({ kind: "error", errorKind: "runtime", message: "Mailer.send is not stubbed", diagnostics: [] } as EvalResult) };
    });
    assert.ok(run !== "cancelled");
    assert.deepStrictEqual(run.outcomes.map((o) => o.status), ["failed", "not-run", "not-run"]);
    assert.match((run.last.result as { message: string }).message, /not stubbed/);
  });
  it("does not run a cell without expects more than once, whatever it answers", async () => {
    let n = 0;
    const run = await runWithExpectations([], async () => {
      n++;
      return { result: failure("expect x") };
    });
    assert.ok(run !== "cancelled");
    assert.strictEqual(n, 1);
    assert.deepStrictEqual(run.outcomes, []);
  });
  it("reports an expect failure it cannot place as the cell's own error", async () => {
    const es = expectations(CELL);
    const run = await runWithExpectations(es, async () => ({ result: failure("expect something else") }));
    assert.ok(run !== "cancelled");
    assert.deepStrictEqual(run.outcomes.map((o) => o.status), ["not-run", "not-run", "not-run"]);
  });
  it("has nothing left to run when every expect of an expects-only cell has failed", async () => {
    const src = "expect total == 1\nexpect total == 2 // two";
    const es = expectations(src);
    const sent: string[] = [];
    const run = await runWithExpectations(es, async (blank) => {
      const text = blankExpects(src, blank);
      if (analyseCell(text).body.length === 0) return { result: NOTHING_LEFT };
      sent.push(text);
      const first = es.find((e) => !blank.includes(e)) as (typeof es)[number];
      return { result: failure(first.text.split(" //")[0], `  expected: ${first.text}`) };
    });
    assert.ok(run !== "cancelled");
    assert.strictEqual(sent.length, 2, "the empty cell is not sent");
    assert.deepStrictEqual(run.outcomes.map((o) => o.status), ["failed", "failed"]);
    assert.strictEqual(run.last.result, NOTHING_LEFT);
    assert.strictEqual(run.runs, 3);
  });
  it("stops when cancelled", async () => {
    assert.strictEqual(await runWithExpectations(expectations(CELL), async () => "cancelled"), "cancelled");
  });
});

describe("expect lines: showing them (#209)", () => {
  const es = expectations(CELL);
  const outcomes = [
    { expectation: es[0], status: "passed" as const },
    { expectation: es[1], status: "failed" as const, detail: "expected: a > 99999\nactual:   1500 > 99999" },
    { expectation: es[2], status: "not-run" as const },
  ];
  it("counts them and gives a line each, a failure with the values compared", () => {
    assert.strictEqual(
      renderExpectations(outcomes),
      ["Expectations: 1 passed, 1 failed, 1 not run", "", "✓ line 2  expect a == 1500", "✗ line 3  expect a > 99999", "    expected: a > 99999", "    actual:   1500 > 99999", "– line 4  expect a >= 3  (not reached)"].join("\n"),
    );
  });
  it("says nothing when none ran", () => {
    assert.strictEqual(renderExpectations(outcomes.map((o) => ({ ...o, status: "not-run" as const }))), "");
    assert.strictEqual(renderExpectations([]), "");
  });
  it("gives a failure as a diagnostic on the expect's own line, with the values", () => {
    const d = expectDiagnostics(outcomes, 3);
    assert.strictEqual(d.length, 1);
    assert.strictEqual(d[0].cell, 3);
    assert.strictEqual(d[0].at, 2);
    assert.strictEqual(d[0].severity, "error");
    assert.match(d[0].message, /^expect a > 99999 failed:\nexpected: a > 99999\nactual: {3}1500 > 99999$/);
  });
  it("gives them as JSON, lines counted from 1", () => {
    assert.deepStrictEqual(expectJson(outcomes), {
      expectations: [
        { line: 2, text: "expect a == 1500", status: "passed" },
        { line: 3, text: "expect a > 99999", status: "failed", detail: "expected: a > 99999\nactual:   1500 > 99999" },
        { line: 4, text: "expect a >= 3", status: "not-run" },
      ],
    });
  });
});

describe("expect lines in a handler cell (#209)", () => {
  const CALL = 'let r <- api.POST("/todos", "x") by Visitor';
  it("observes the response of the call when expects follow it, the binding after them", () => {
    const { text, cell } = handlerSource(["// @handler", "stub Mailer.send(_) returns true", CALL, "expect r is Created(_)", "expect trace(Mailer.send).length() == 1"].join("\n"));
    const lines = text.split("\n");
    assert.deepStrictEqual(lines.slice(0, 5), ["// @handler", "stub Mailer.send(_) returns true", CALL, "expect r is Created(_)", "expect trace(Mailer.send).length() == 1"]);
    assert.deepStrictEqual(lines.slice(5), ["r"]);
    assert.strictEqual(cell.response, "r");
    assert.strictEqual(cell.appendedFrom, 5);
  });
  it("binds a bare call that the expects follow, keeping every line", () => {
    const { text, cell } = handlerSource(['api.POST("/todos", "x") by Visitor', "expect trace(Mailer.send).length() == 1"].join("\n"));
    assert.strictEqual(text.split("\n")[0], 'let response__ <- api.POST("/todos", "x") by Visitor');
    assert.strictEqual(text.split("\n")[1], "expect trace(Mailer.send).length() == 1");
    assert.deepStrictEqual([cell.response, cell.rewritten, cell.appendedFrom], ["response__", 0, 2]);
  });
  it("runs a cell of only expects as written", () => {
    assert.deepStrictEqual(handlerSource("expect 1 == 1\nexpect 2 == 2"), { text: "expect 1 == 1\nexpect 2 == 2", cell: {} });
  });
  it("does not shift an expect's line when the failed ones are blanked", () => {
    const src = ["stub Mailer.send(_) returns true", CALL, "expect r is NotFound", "expect r is Created(_)"].join("\n");
    const es = expectations(src);
    const { text } = handlerSource(blankExpects(src, [es[0]]));
    assert.deepStrictEqual(text.split("\n").slice(0, 4), ["stub Mailer.send(_) returns true", CALL, "", "expect r is Created(_)"]);
  });
});

describe("expect lines: a newer bynk eval reports every expect itself", () => {
  const es = expectations(CELL);
  // The cell is the whole snippet here: snippet line n is cell line n - 1.
  const snippet = { origins: CELL.split("\n").map((_, line) => ({ cell: 0, line })) };
  const native = [
    { line: 2, text: "expect a == 1500", passed: true },
    { line: 3, text: "expect a > 99999", passed: false, expected: "a > 99999", actual: "1500 > 99999" },
    { line: 4, text: "expect a >= 3", passed: true },
  ];

  it("decodes the expectations array, dropping what is malformed", () => {
    const r = decodeEval(JSON.stringify({ value: 1500, type: "Int", diagnostics: [], expectations: [...native, { line: "x" }, null] }), "", 0);
    assert.ok(r.kind === "value");
    assert.deepStrictEqual(r.expectations, native.map((n) => ({ expected: undefined, actual: undefined, ...n })));
    assert.strictEqual((decodeEval('{"value":1,"type":"Int","diagnostics":[]}', "", 0) as { expectations?: unknown }).expectations, undefined);
  });
  it("takes every outcome from one run, with the values compared", async () => {
    const calls: number[] = [];
    const run = await runWithExpectations(es, async (blank) => {
      calls.push(blank.length);
      return { result: { ...value(1500), expectations: native } as EvalResult, snippet };
    }, 0);
    assert.ok(run !== "cancelled");
    assert.deepStrictEqual(calls, [0]);
    assert.strictEqual(rerunNote(run.runs), undefined);
    assert.deepStrictEqual(run.outcomes.map((o) => o.status), ["passed", "failed", "passed"]);
    assert.strictEqual(run.outcomes[1].detail, "expected: a > 99999\nactual:   1500 > 99999");
  });
  it("fails an expect the report does not name, rather than passing it", () => {
    const out = nativeOutcomes(es, [{ line: 3, text: "expect a > 99999", passed: false }], snippet.origins);
    assert.deepStrictEqual(out.map((o) => o.status), ["failed", "failed", "failed"]);
    assert.match(out[0].detail ?? "", /did not report/);
    assert.deepStrictEqual(nativeOutcomes(es, [], snippet.origins).map((o) => o.status), ["failed", "failed", "failed"]);
  });
  it("keeps a failed entry that no expect can take, as a failure of its own", () => {
    const extra = [...native, { line: 5, text: "expect something else", passed: false, expected: "x", actual: "y" }];
    const out = nativeOutcomes(es, extra, snippet.origins, 0);
    assert.strictEqual(out.length, es.length + 1);
    assert.deepStrictEqual(out.map((o) => o.status), ["passed", "failed", "passed", "failed"]);
    assert.match(out[3].detail ?? "", /not matched to an `expect`/);
    assert.match(out[3].detail ?? "", /actual:   y/);
    assert.strictEqual(expectDiagnostics(out, 0).length, 2);
    assert.deepStrictEqual(out.map((o) => o.unattributed), [undefined, undefined, undefined, true]);
  });
  it("keeps an orphaned failure whose line is in another cell, on the first expect's line and not marked", () => {
    const elsewhere = [...native, { line: 5, text: "expect something else", passed: false }];
    const origins = [...snippet.origins.slice(0, 4), { cell: 7, line: 0 }];
    const out = nativeOutcomes(es, elsewhere, origins, 0);
    assert.deepStrictEqual(out.map((o) => o.status), ["passed", "failed", "passed", "failed"]);
    assert.strictEqual(out[3].expectation.line, es[0].line);
    assert.strictEqual(out[3].unattributed, true);
    assert.ok(out.slice(0, 3).every((o) => !o.unattributed));
  });
  it("does not turn a genuine runtime error into unreported-expect failures", async () => {
    const boom = { kind: "error", errorKind: "runtime", message: "division by zero", diagnostics: [] } as EvalResult;
    const run = await runWithExpectations(es, async () => ({ result: boom, snippet }), 0);
    assert.ok(run !== "cancelled");
    assert.strictEqual(run.last.result.kind, "error");
    assert.deepStrictEqual(run.outcomes.map((o) => o.status), ["not-run", "not-run", "not-run"]);
    assert.ok(run.outcomes.every((o) => o.detail === undefined));
  });
  it("still accepts a complete, all-passing report", () => {
    const ok = native.map((n) => ({ ...n, passed: true }));
    assert.deepStrictEqual(nativeOutcomes(es, ok, snippet.origins, 0).map((o) => o.status), ["passed", "passed", "passed"]);
  });
  it("ignores another cell's line, even with the same number and text", () => {
    const origins = [{ cell: 0, line: 0 }, { cell: 1, line: 1 }, { cell: 1, line: 2 }, { cell: 1, line: 3 }, { cell: 1, line: 4 }];
    // Cell 1 (the one run) has the expects; the report's lines 2-4 are its own.
    const out = nativeOutcomes(es, native, origins, 1);
    assert.deepStrictEqual(out.map((o) => o.status), ["passed", "failed", "passed"]);
    // The same report read for cell 0: its line 2 is cell 1's, so line matching fails and only text can place it.
    const byText = nativeOutcomes(es, native, [{ cell: 1, line: 1 }, { cell: 1, line: 1 }, { cell: 1, line: 2 }, { cell: 1, line: 3 }], 0);
    assert.deepStrictEqual(byText.map((o) => o.status), ["passed", "failed", "passed"]);
  });
  it("falls back to the text when the line does not map, and keeps a failure whose text is formatted differently", () => {
    const wrongLines = native.map((n) => ({ ...n, line: 99 }));
    assert.deepStrictEqual(nativeOutcomes(es, wrongLines, snippet.origins).map((o) => o.status), ["passed", "failed", "passed"]);
    const reworded = [{ line: 3, text: "expect  a>99999", passed: false, expected: "a > 99999", actual: "1500 > 99999" }];
    const out = nativeOutcomes(es, reworded, snippet.origins);
    assert.ok(out.some((o) => o.status === "failed"), JSON.stringify(out.map((o) => o.status)));
  });
});
