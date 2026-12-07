// #299: the pure part of `bynk_search_book`.

import * as assert from "assert";

import { NEEDS_NEWER_BYNK, bookArgs, bookRunOutcome, bookSearchRequest, usesBookSearchV2 } from "../../src/bookSearchCore";

describe("bookSearchRequest (#299)", () => {
  it("takes a query alone, as before", () => {
    const req = bookSearchRequest({ query: "  refined types " });
    assert.deepStrictEqual(req, { kind: "search", query: "refined types", detail: "full", releases: false });
    assert.strictEqual(usesBookSearchV2(req), false);
    assert.deepStrictEqual(bookArgs(req), ["book", "--search=refined types"]);
  });

  it("takes detail and releases with a query", () => {
    const req = bookSearchRequest({ query: "erase", detail: "titles", releases: true });
    assert.deepStrictEqual(bookArgs(req), ["book", "--search=erase", "--detail=titles", "--releases"]);
    assert.strictEqual(usesBookSearchV2(req), true);
  });

  it("takes a section alone", () => {
    const req = bookSearchRequest({ section: " reference/agents#erase " });
    assert.deepStrictEqual(req, { kind: "section", section: "reference/agents#erase" });
    assert.deepStrictEqual(bookArgs(req), ["book", "--section=reference/agents#erase"]);
    assert.strictEqual(usesBookSearchV2(req), true);
  });

  it("joins each value with `=`, so a leading dash is never a flag", () => {
    assert.deepStrictEqual(bookArgs(bookSearchRequest({ query: "--releases" })), ["book", "--search=--releases"]);
  });

  it("refuses neither, both and blank", () => {
    for (const input of [{}, { query: "  " }, { section: "" }]) {
      assert.throws(() => bookSearchRequest(input), /Give `query` \(words to search for\) or `section`/);
    }
    assert.throws(() => bookSearchRequest({ query: "a", section: "b#c" }), /`query` or `section`, not both/);
  });

  it("refuses detail and releases beside a section, and a bad detail or releases", () => {
    assert.throws(() => bookSearchRequest({ section: "a#b", detail: "titles" }), /go with `query`, not `section`/);
    assert.throws(() => bookSearchRequest({ section: "a#b", detail: "full" }), /go with `query`, not `section`/);
    assert.throws(() => bookSearchRequest({ section: "a#b", releases: true }), /go with `query`, not `section`/);
    assert.throws(() => bookSearchRequest({ query: "a", detail: "long" }), /"full" or "titles"/);
    assert.throws(() => bookSearchRequest({ query: "a", releases: "yes" as unknown as boolean }), /true or false/);
    assert.throws(() => bookSearchRequest({ query: 3 as unknown as string }), /`query` must be a string/);
  });
});

describe("bookRunOutcome (#299)", () => {
  const search = bookSearchRequest({ query: "agent" });
  const titles = bookSearchRequest({ query: "agent", detail: "titles" });
  const section = bookSearchRequest({ section: "reference/agents#erase" });
  const unknownFlag = (flag: string) => ({ code: 2, stdout: "", stderr: `error: unexpected argument '${flag}' found\n` });

  it("returns the Book's own answer", () => {
    assert.deepStrictEqual(bookRunOutcome(titles, { code: 0, stdout: "# Bynk Book: 1 title(s)\n", stderr: "" }), {
      kind: "answer",
      text: "# Bynk Book: 1 title(s)\n",
    });
  });

  it("fails closed with `needs a newer bynk` for a bynk that rejects the new fields", () => {
    assert.deepStrictEqual(bookRunOutcome(titles, unknownFlag("--detail")), { kind: "refused", message: NEEDS_NEWER_BYNK });
    assert.deepStrictEqual(bookRunOutcome(section, unknownFlag("--section")), { kind: "refused", message: NEEDS_NEWER_BYNK });
    assert.match(NEEDS_NEWER_BYNK, /needs a newer bynk/);
  });

  it("a bynk with no `book` subcommand at all fails closed for the new fields, and a plain query still falls back", () => {
    const noBook = { code: 2, stdout: "", stderr: "error: unrecognized subcommand 'book'\n\nUsage: bynk [OPTIONS] <COMMAND>\n" };
    for (const req of [titles, section, bookSearchRequest({ query: "x", releases: true })]) {
      assert.deepStrictEqual(bookRunOutcome(req, noBook), { kind: "refused", message: NEEDS_NEWER_BYNK });
    }
    assert.deepStrictEqual(bookRunOutcome(search, noBook), { kind: "hosted" });
  });

  it("does not read a plain query's failure as a missing field", () => {
    assert.deepStrictEqual(bookRunOutcome(search, unknownFlag("--search")), { kind: "hosted" });
  });

  it("falls back to the hosted Book when the build has no bundle", () => {
    const none = { code: 2, stdout: "", stderr: "error: no Book bundled in this build of `bynk`. Read it at https://bynk-lang.org/book/\n" };
    for (const req of [search, titles, section]) assert.deepStrictEqual(bookRunOutcome(req, none), { kind: "hosted" });
  });

  it("hands an unknown section id to the model as the toolchain worded it", () => {
    const out = bookRunOutcome(section, { code: 1, stdout: "", stderr: "error: No section `x` in the Bynk Book. Find ids with a search.\n" });
    assert.deepStrictEqual(out, { kind: "refused", message: "No section `x` in the Bynk Book. Find ids with a search." });
  });

  it("falls back for a run that says nothing useful, as before", () => {
    assert.deepStrictEqual(bookRunOutcome(search, { code: 1, stdout: "", stderr: "" }), { kind: "hosted" });
  });
});
