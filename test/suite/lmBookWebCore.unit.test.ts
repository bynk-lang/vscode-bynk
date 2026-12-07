// #10: the pure part of the web `bynk_search_book` (src/lmBookWebCore.ts): the one fixed
// fetch, the in-memory session cache, the fail-closed paths, and the answer (the same S1
// rules as the desktop fallback: tiers, section ids, `detail`, `section`, `releases`).

import * as assert from "assert";

import { bookSearchRequest } from "../../src/bookSearchCore";
import { bookSourceNote } from "../../src/lmBook";
import {
  BookSession,
  BookUnreachableError,
  type FetchLike,
  HOSTED_BOOK_URL,
  MAX_BOOK_CHARS,
  answerBook,
  loadHostedBook,
} from "../../src/lmBookWebCore";

const rule = "# " + "─".repeat(70);
const page = (source: string, body: string) => `${rule}\n# Source: ${source}\n${rule}\n\n${body}\n`;
const BUNDLE =
  "Bynk Book v0.909.1\n\n" +
  page("book/guides/agents/index.md", "# Agents\n\nAn agent holds state per key. Erase it with erase.\n\n## Erasing an instance\n\nUse erase to delete the instance.") +
  page("reference/agents.md", "# Agents\n\n## Erasing an instance {#erase}\n\n`self.erase()` deletes state.") +
  page("reference/releases/v0-900.md", "# v0.900\n\n## Changes\n\nerase erase erase erase erase arrived.");

/** A stub `fetch` answering with `body`, recording what it was asked. */
function stubFetch(body: string, status = 200): FetchLike & { calls: Array<{ url: string; init: Parameters<FetchLike>[1] }> } {
  const calls: Array<{ url: string; init: Parameters<FetchLike>[1] }> = [];
  const f = (async (url, init) => {
    calls.push({ url, init });
    return { ok: status >= 200 && status < 300, status, text: async () => body };
  }) as FetchLike & { calls: typeof calls };
  f.calls = calls;
  return f;
}

const failing = (e: unknown): FetchLike => async () => {
  throw e;
};

describe("web bynk_search_book: the hosted Book (#10)", () => {
  describe("loadHostedBook", () => {
    it("reads one fixed HTTPS URL, with no credentials and no redirect", async () => {
      const f = stubFetch(BUNDLE);
      const loaded = await loadHostedBook(f);
      assert.strictEqual(f.calls.length, 1);
      assert.strictEqual(f.calls[0].url, "https://bynk-lang.org/llms-full.txt");
      assert.strictEqual(HOSTED_BOOK_URL, f.calls[0].url);
      assert.ok(HOSTED_BOOK_URL.startsWith("https://"));
      assert.strictEqual(f.calls[0].init.redirect, "error");
      assert.strictEqual(f.calls[0].init.credentials, "omit");
      assert.strictEqual(loaded.source.kind, "web");
      assert.strictEqual(loaded.source.bookVersion, "0.909.1");
      assert.ok(loaded.book.sections.length > 0);
    });

    it("fails closed on a network or CORS error (a browser's `TypeError: Failed to fetch`)", async () => {
      await assert.rejects(() => loadHostedBook(failing(new TypeError("Failed to fetch"))), (e: unknown) => {
        assert.ok(e instanceof BookUnreachableError);
        assert.match((e as Error).message, /^Could not reach the hosted Book \(https:\/\/bynk-lang\.org\/llms-full\.txt\): Failed to fetch\./);
        assert.match((e as Error).message, /not a "no match"/);
        return true;
      });
    });

    it("fails closed on a non-2xx status, an empty body, a text that is no Book, and an oversized one", async () => {
      await assert.rejects(() => loadHostedBook(stubFetch("", 503)), /Could not reach the hosted Book .*HTTP 503/);
      await assert.rejects(() => loadHostedBook(stubFetch("")), /holds no Book sections/);
      await assert.rejects(() => loadHostedBook(stubFetch("<!doctype html><title>Not found</title>")), /holds no Book sections/);
      await assert.rejects(() => loadHostedBook(stubFetch("x".repeat(MAX_BOOK_CHARS + 1))), /far larger than the Book/);
    });

    it("fails closed when the body cannot be read", async () => {
      const f: FetchLike = async () => ({ ok: true, status: 200, text: async () => { throw new TypeError("network error"); } });
      await assert.rejects(() => loadHostedBook(f), BookUnreachableError);
    });

    it("is cancelled by its signal, before or during the fetch", async () => {
      const before = new AbortController();
      before.abort();
      await assert.rejects(() => loadHostedBook(stubFetch(BUNDLE), before.signal), /request was cancelled/);

      const during = new AbortController();
      const hang: FetchLike = (_url, init) =>
        new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      const pending = loadHostedBook(hang, during.signal);
      during.abort();
      await assert.rejects(() => pending, /request was cancelled/);
    });
  });

  describe("BookSession", () => {
    it("fetches once for the session, however many calls and however they overlap", async () => {
      const f = stubFetch(BUNDLE);
      const session = new BookSession(() => loadHostedBook(f));
      const [a, b] = await Promise.all([session.get(), session.get()]);
      const c = await session.get();
      assert.strictEqual(f.calls.length, 1);
      assert.strictEqual(a, b);
      assert.strictEqual(a, c);
    });

    it("does not keep a failure: the next call tries again", async () => {
      let n = 0;
      const f: FetchLike = async (url, init) => {
        n++;
        if (n === 1) throw new TypeError("Failed to fetch");
        return stubFetch(BUNDLE)(url, init);
      };
      const session = new BookSession(() => loadHostedBook(f));
      await assert.rejects(() => session.get(), BookUnreachableError);
      const loaded = await session.get();
      assert.ok(loaded.book.sections.length > 0);
      assert.strictEqual(n, 2);
    });

    it("lets one caller cancel without failing the others", async () => {
      const f = stubFetch(BUNDLE);
      const session = new BookSession(() => loadHostedBook(f));
      const abort = new AbortController();
      const cancelled = session.get(abort.signal);
      const other = session.get();
      abort.abort();
      await assert.rejects(() => cancelled, /request was cancelled/);
      assert.ok((await other).book.sections.length > 0);
      assert.strictEqual(f.calls.length, 1);
    });
  });

  describe("answerBook", () => {
    // The tool validates first (`bookSearchRequest`), then answers.
    const ask = (input: Parameters<typeof bookSearchRequest>[0], l: Awaited<ReturnType<typeof loadHostedBook>>) =>
      answerBook(bookSearchRequest(input), l);
    const loaded = async () => loadHostedBook(stubFetch(BUNDLE));

    it("answers a query from the Book, labelled as the hosted Book that follows the latest bynk", async () => {
      const text = ask({ query: "erase" }, await loaded());
      assert.match(text, /^# Bynk Book: \d+ result\(s\) for "erase"/);
      assert.match(text, /Source: the Bynk Book v0\.909\.1 from https:\/\/bynk-lang\.org\/llms-full\.txt\./);
      assert.match(text, /follows the latest bynk, not the version you run/);
      assert.ok(!text.includes("installed toolchain has no Book bundle"), "the desktop fallback's wording is not used");
      assert.ok(!text.includes("v0.900"), "release notes are left out by default");
    });

    it("searches release notes only when asked (`releases`)", async () => {
      assert.match(ask({ query: "erase", releases: true }, await loaded()), /reference\/releases\/v0-900\//);
    });

    it("lists titles with ids, then fetches a section by one of them", async () => {
      const l = await loaded();
      const titles = ask({ query: "erase", detail: "titles" }, l);
      assert.match(titles, /title\(s\) for "erase"/);
      const id = /`(reference\/agents#erase)`/.exec(titles)?.[1];
      assert.ok(id, titles);
      const section = ask({ section: id }, l);
      assert.match(section, /^# Bynk Book: Agents › Erasing an instance/);
      assert.match(section, /self\.erase\(\)/);
    });

    it("says plainly that a query matched nothing, which is not the failure message", async () => {
      const text = ask({ query: "zzzznotaword" }, await loaded());
      assert.match(text, /^# Bynk Book: no match for "zzzznotaword"/);
      assert.ok(!/Could not reach/.test(text));
    });

    it("refuses an unknown section id and an invalid input, as the toolchain's own tool does", async () => {
      const l = await loaded();
      assert.throws(() => ask({ section: "reference/agents#nope" }, l), /No section `reference\/agents#nope`/);
      assert.throws(() => ask({}, l), /Give `query` \(words to search for\) or `section`/);
      assert.throws(() => ask({ query: "a", section: "b#c" }, l), /not both/);
      assert.throws(() => ask({ section: "reference/agents#erase", detail: "titles" }, l), /go with `query`, not `section`/);
      assert.throws(() => ask({ query: "a", detail: "everything" }, l), /`detail` must be "full" or "titles"/);
    });
  });

  it("refuses a bad input without fetching, so offline it still gets the input's own error", () => {
    const f = failing(new TypeError("Failed to fetch"));
    const session = new BookSession(() => loadHostedBook(f));
    // What the tool does: validate, and only then ask the session for the Book.
    for (const input of [{}, { query: "a", section: "b#c" }, { query: "a", detail: "everything" }]) {
      assert.throws(() => bookSearchRequest(input), /Give `query`|not both|`detail` must be/);
    }
    return assert.rejects(() => session.get(), BookUnreachableError);
  });

  it("labels a web result so it cannot be taken for the installed toolchain's Book", () => {
    const web = bookSourceNote({ kind: "web", bookVersion: "0.909", installedVersion: undefined });
    assert.match(web, /^Source: the Bynk Book v0\.909 from https:\/\/bynk-lang\.org\/llms-full\.txt\./);
    assert.match(web, /follows the latest bynk, not the version you run/);
    // The two desktop labels are unchanged.
    assert.strictEqual(
      bookSourceNote({ kind: "installed", bookVersion: "0.909.1", installedVersion: "0.909.1" }),
      "Source: the Bynk Book v0.909.1, from the installed toolchain.",
    );
    assert.match(bookSourceNote({ kind: "hosted", bookVersion: "0.909", installedVersion: "0.909.1" }), /the installed toolchain has no Book bundle/);
  });
});
