// #299: the pure part of the `bynk_search_book` language-model tool. S1 of the
// agent-onboarding track (bynk-lang/bynk#5001) gave the tool, and `bynk book`,
// three optional fields (`detail`, `section`, `releases`) and made `query`
// optional, with exactly one of `query` and `section` required. This validates
// the input the same way the toolchain's own MCP tool does, builds the `bynk
// book` arguments, and reads what the run said: an older `bynk` rejects the new
// flags, and that is answered with "needs a newer bynk", never with a guess.

import type { BookDetail } from "./lmBook";

/** What a model may pass to `bynk_search_book`. */
export interface BookSearchInput {
  query?: string;
  section?: string;
  detail?: string;
  releases?: boolean;
}

/** A validated lookup: one search, or one section by id. */
export type BookSearchRequest =
  | { kind: "search"; query: string; detail: BookDetail; releases: boolean }
  | { kind: "section"; section: string };

/** Validate `input` as the toolchain's own tool does. Throws with a message the
 *  model can act on. */
export function bookSearchRequest(input: BookSearchInput): BookSearchRequest {
  const text = (v: unknown, name: string): string | undefined => {
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string") throw new Error(`\`${name}\` must be a string.`);
    return v.trim() || undefined;
  };
  const query = text(input.query, "query");
  const section = text(input.section, "section");
  const given = (v: unknown): boolean => v !== undefined && v !== null;
  let detail: BookDetail = "full";
  if (given(input.detail)) {
    if (input.detail !== "full" && input.detail !== "titles") throw new Error('`detail` must be "full" or "titles".');
    detail = input.detail;
  }
  if (given(input.releases) && typeof input.releases !== "boolean") throw new Error("`releases` must be true or false.");
  const releases = input.releases === true;
  if (section !== undefined && (given(input.detail) || releases)) {
    throw new Error("`detail` and `releases` go with `query`, not `section`.");
  }
  if ((query !== undefined) === (section !== undefined)) {
    throw new Error(
      query !== undefined
        ? "Give `query` or `section`, not both: one lookup per call."
        : 'Give `query` (words to search for) or `section` (an id from a `detail: "titles"` search).',
    );
  }
  return section !== undefined ? { kind: "section", section } : { kind: "search", query: query!, detail, releases };
}

/** Whether the request needs a field an older `bynk book` lacks. A plain query
 *  asks as it always did. */
export function usesBookSearchV2(req: BookSearchRequest): boolean {
  return req.kind === "section" || req.detail !== "full" || req.releases;
}

/** The arguments for `bynk book`. `=` joins each value, so a query or an id that
 *  starts with `-` is never read as a flag. */
export function bookArgs(req: BookSearchRequest): string[] {
  if (req.kind === "section") return ["book", `--section=${req.section}`];
  const args = ["book", `--search=${req.query}`];
  if (req.detail !== "full") args.push(`--detail=${req.detail}`);
  if (req.releases) args.push("--releases");
  return args;
}

/** The refusal for a `bynk` that does not know the fields. */
export const NEEDS_NEWER_BYNK =
  "Using `detail`, `section` or `releases` needs a newer bynk: the installed toolchain's `bynk book` does not take them. " +
  "Update the Bynk toolchain, or search with `query` alone.";

/** What a `bynk book` run says about the lookup. */
export type BookRunOutcome =
  /** The Book's own answer. */
  | { kind: "answer"; text: string }
  /** The toolchain has no Book (an old `bynk`, or a build without the bundle): read the hosted one. */
  | { kind: "hosted" }
  /** An error to hand to the model as it is. */
  | { kind: "refused"; message: string };

/** Read a finished `bynk book` run. Fails closed: a run that rejected the new
 *  flags is "needs a newer bynk", and is not answered from the hosted Book,
 *  whose text may describe another version. */
export function bookRunOutcome(
  req: BookSearchRequest,
  run: { code: number | null; stdout: string; stderr: string },
): BookRunOutcome {
  if (run.code === 0 && run.stdout.startsWith("# Bynk Book:")) return { kind: "answer", text: run.stdout };
  const said = run.stderr.trim();
  if (/no Book bundled/i.test(said)) return { kind: "hosted" };
  if (usesBookSearchV2(req) && /unexpected argument|unrecognized (?:option|argument|subcommand)|unknown (?:option|argument|subcommand)/i.test(said)) {
    return { kind: "refused", message: NEEDS_NEWER_BYNK };
  }
  // A section the Book does not have is the toolchain's error to report.
  if (req.kind === "section" && run.code !== 0 && said) {
    return { kind: "refused", message: said.replace(/^error:\s*/i, "") };
  }
  return { kind: "hosted" };
}
