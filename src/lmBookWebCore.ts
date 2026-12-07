// #10: the pure part of `bynk_search_book` in the web extension (vscode.dev, github.dev).
// There is no `bynk` process in a browser, so the tool answers from the hosted Book only:
// it fetches `llms-full.txt` once, keeps the parsed text in memory for the session, and
// searches it with the same ranking and S1 rules as the desktop fallback (`lmBook.ts`:
// tiers, section ids, `detail`, `section`, `releases`). Nothing here imports `vscode`, so
// the unit tests compile against it directly; the tool itself is `web/lmBookWeb.ts`.
//
// It fails closed: a network, CORS, HTTP or parse failure is an error that says the Book
// could not be reached, never an empty result that reads as "nothing matched".

import { type BookSearchRequest } from "./bookSearchCore";
import { type BookSource, type ParsedBook, parseBook, renderBookSearch, renderBookSection } from "./lmBook";

/** The one URL the web tool reads. HTTPS only, and fixed: no input chooses it. */
export const HOSTED_BOOK_URL = "https://bynk-lang.org/llms-full.txt";

/** How long a fetch may take before it is given up, in milliseconds. */
export const FETCH_TIMEOUT_MS = 20_000;

/** The most characters of Book text accepted: the Book is about 2 MB, so this is a
 *  guard against a wrong response, not a limit it will meet. */
export const MAX_BOOK_CHARS = 16_000_000;

/** The minimal `fetch` the loader needs, so a test can stub it. */
export type FetchLike = (
  url: string,
  init: { signal: AbortSignal; redirect: "error"; credentials: "omit"; mode: "cors" },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** The Book could not be read. The message is for the model and the person. */
export class BookUnreachableError extends Error {
  constructor(detail: string) {
    super(
      `Could not reach the hosted Book (${HOSTED_BOOK_URL}): ${detail}. ` +
        "Nothing was searched, so this is not a \"no match\". Try again later, or read the Book at https://bynk-lang.org/book/.",
    );
    this.name = "BookUnreachableError";
  }
}

/** A Book text, parsed, with where it came from. */
export interface LoadedBook {
  book: ParsedBook;
  source: BookSource;
}

/** Fetch the hosted Book and parse it. Rejects with `BookUnreachableError` on any
 *  network or CORS failure, a non-2xx status, a timeout, a cancellation, or a text that
 *  holds no Book sections. An `AbortSignal` cancels it. */
export async function loadHostedBook(fetchImpl: FetchLike, cancel?: AbortSignal): Promise<LoadedBook> {
  const abort = new AbortController();
  const onCancel = (): void => abort.abort();
  if (cancel?.aborted) throw new BookUnreachableError("the request was cancelled");
  cancel?.addEventListener("abort", onCancel);
  const timeout = setTimeout(() => abort.abort(), FETCH_TIMEOUT_MS);
  try {
    // A redirect is refused: the Book is read from exactly one URL.
    const res = await fetchImpl(HOSTED_BOOK_URL, {
      signal: abort.signal,
      redirect: "error",
      credentials: "omit",
      mode: "cors",
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > MAX_BOOK_CHARS) throw new Error("the response is far larger than the Book");
    const book = parseBook(text);
    if (book.sections.length === 0) throw new Error("the response holds no Book sections");
    return { book, source: { kind: "web", bookVersion: book.version, installedVersion: undefined } };
  } catch (e) {
    if (e instanceof BookUnreachableError) throw e;
    const aborted = abort.signal.aborted;
    const detail = aborted
      ? cancel?.aborted
        ? "the request was cancelled"
        : `no answer within ${FETCH_TIMEOUT_MS / 1000} seconds`
      : e instanceof Error
        ? e.message
        : String(e);
    throw new BookUnreachableError(detail);
  } finally {
    clearTimeout(timeout);
    cancel?.removeEventListener("abort", onCancel);
  }
}

/** The Book, kept in memory for the session. Concurrent callers share one fetch; a
 *  failure is not kept, so the next call tries again. */
export class BookSession {
  private loaded: Promise<LoadedBook> | undefined;

  constructor(private readonly load: (cancel?: AbortSignal) => Promise<LoadedBook>) {}

  get(cancel?: AbortSignal): Promise<LoadedBook> {
    if (!this.loaded) {
      // One caller's cancellation must not fail the others', so the shared fetch is not cancelled by it.
      const attempt = this.load();
      this.loaded = attempt;
      attempt.catch(() => {
        if (this.loaded === attempt) this.loaded = undefined;
      });
    }
    return cancel ? raceCancel(this.loaded, cancel) : this.loaded;
  }
}

function raceCancel<T>(p: Promise<T>, cancel: AbortSignal): Promise<T> {
  if (cancel.aborted) return Promise.reject(new BookUnreachableError("the request was cancelled"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new BookUnreachableError("the request was cancelled"));
    cancel.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => cancel.removeEventListener("abort", onAbort));
  });
}

/** The tool's answer for a validated `req` (`bookSearchRequest`, which the caller runs
 *  before any fetch, so a bad input is refused whether or not the Book is reachable) over a
 *  loaded Book. Throws on an unknown section id. */
export function answerBook(req: BookSearchRequest, loaded: LoadedBook): string {
  return req.kind === "section"
    ? renderBookSection(loaded.book, req.section, loaded.source)
    : renderBookSearch(loaded.book, req.query, loaded.source, undefined, {
        detail: req.detail,
        releases: req.releases,
      });
}
