// #223/#224 slice 0: the redaction of Worker-authored text (P4, P6).

import * as assert from "assert";

import { MAX_MESSAGE_CHARS, redactMessage, redactPatterns, safeName, stripControl, truncateChars } from "../../src/tailRedactCore";

describe("redactPatterns", () => {
  const cases: Array<[string, string, string]> = [
    ["an email", "no account for ada@example.co.uk", "no account for ‹email›"],
    ["a uuid", "order 9f3a1c7e-1111-4222-8333-444455556666 missing", "order ‹id› missing"],
    ["a jwt", "bad token eyJhbGciOi.eyJzdWIiOiIx.SflKxwRJSMeKKF2QT4 given", "bad token ‹token› given"],
    ["a long hex run", "key 0123456789abcdef0123456789abcdef failed", "key ‹token› failed"],
    ["a long base64 run", "sig QUJDREVGR0hJSktMTU5PUFFSU1RVVldY== bad", "sig ‹token› bad"],
    ["a long digit run", "card 4111111111111111 declined", "card ‹number› declined"],
    ["a short number", "retry 3 of 5", "retry 3 of 5"],
    ["a plain sentence", "inventory is empty", "inventory is empty"],
  ];
  for (const [name, input, expected] of cases) {
    it(`redacts ${name}`, () => assert.strictEqual(redactPatterns(input), expected));
  }
});

describe("stripControl", () => {
  it("makes one line and removes terminal and bidi tricks", () => {
    assert.strictEqual(stripControl("a\nb\r\nc\td"), "a b c d");
    assert.strictEqual(stripControl("a\u001b[31mred\u0007b"), "a[31mredb");
    assert.strictEqual(stripControl("safe‮evil​"), "safeevil");
  });
});

describe("truncateChars and redactMessage", () => {
  it("cuts at a character, not a byte, and never splits a surrogate pair", () => {
    const text = "a".repeat(298) + "😀😀😀";
    const cut = truncateChars(text, 300);
    assert.strictEqual(Array.from(cut).length, 300);
    assert.ok(cut.endsWith("…"));
    assert.ok(!/[\ud800-\udbff]$/.test(cut.slice(0, -1)) || cut.slice(0, -1).endsWith("😀"));
    assert.strictEqual(truncateChars("short", 300), "short");
  });

  it("redacts before it truncates, so a secret at the cut is never half shown", () => {
    const secret = "tok" + "a1b2c3d4".repeat(5);
    const text = "x".repeat(MAX_MESSAGE_CHARS - 10) + " " + secret;
    const out = redactMessage(text);
    assert.ok(!out.includes("a1b2c3d4"), out);
    assert.ok(Array.from(out).length <= MAX_MESSAGE_CHARS);
  });

  it("never shows the fragment of a secret the input cap cut, and never cuts mid-word", () => {
    // One long run (redacted to a placeholder) then a card number that crosses the 4096th character.
    const text = "A".repeat(4090) + " 1234567890123456";
    const out = redactMessage(text);
    assert.ok(!/\d{3}/.test(out), out);
    assert.strictEqual(out, "‹token›");
    // A message that is one run with no whitespace at all is a placeholder, not a fragment.
    assert.strictEqual(redactMessage("B".repeat(10_000)), "‹token›");
    // Words before the cap are kept whole.
    assert.strictEqual(redactMessage("hello ".repeat(2000)).startsWith("hello hello"), true);
  });

  it("keeps nothing in hidden mode and survives a hostile megabyte", () => {
    assert.strictEqual(redactMessage("anything", "hidden"), "");
    const start = Date.now();
    const out = redactMessage("a-".repeat(500_000) + "@" + "9".repeat(10_000));
    assert.ok(Array.from(out).length <= MAX_MESSAGE_CHARS);
    assert.ok(Date.now() - start < 1000, "bounded work");
  });
});

describe("safeName", () => {
  it("passes an identifier and turns anything else into Error", () => {
    assert.strictEqual(safeName("TypeError"), "TypeError");
    assert.strictEqual(safeName("$odd_Name1"), "$odd_Name1");
    for (const bad of ["", "1x", "a b", "a-b", "x".repeat(65), "<b>", null, undefined]) assert.strictEqual(safeName(bad), "Error");
    assert.strictEqual(safeName("x".repeat(64)), "x".repeat(64));
  });
});
