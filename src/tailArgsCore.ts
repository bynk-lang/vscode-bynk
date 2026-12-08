// #223/#224 slice 0 (docs/design/production-observability.md, 3.1 and P3): the one place the
// arguments of `bynk tail` are built. They are an allow-list: a setting can choose among
// known values and cannot add an argument, so no free text, header filter, search string, IP,
// path or secret reaches the command line. `--format json` is bynk's own flag and is never
// passed through to Wrangler (`bynk/src/tail.rs` `tail_args`).

export const WRANGLER_STATUSES = ["ok", "error", "canceled"] as const;
/** The event kinds `bynk tail --events` chooses between (bynk-lang/bynk#5050). `tail_started` is always written. */
export const TAIL_EVENT_KINDS = ["log", "exception", "request", "tail_info"] as const;
export type TailEventKind = (typeof TAIL_EVENT_KINDS)[number];
/** The most Workers one run names; the hub's limit is lower (`bynk.production.maxWorkers`). */
export const MAX_CONTEXTS = 32;
export const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

export interface TailArgsInput {
  /** The project root: an absolute path, passed as `bynk tail`'s `PATH`. */
  root: string;
  /** A `bynk deploy --env` environment name. */
  environment: string;
  /** The context (or a Worker group's member) to tail; required when the project has several. */
  context?: string;
  /** Several contexts in one run (`--context a,b`, bynk-lang/bynk#5048). One run is one build directory:
   *  on a `bynk` before v0.909.12 a second `bynk tail` on the same project would delete it under this one
   *  (bynk-lang/bynk#5112 gave each run a directory of its own), so a project's Workers are always one run
   *  per environment. Not with `context`. */
  contexts?: readonly string[];
  /** Which event kinds bynk writes (`--events`); empty or absent is all. The extension names the ones
   *  it uses, so that the rest never reach it (P3, P5). */
  events?: readonly TailEventKind[];
  /** Ask bynk for no free text (`--omit-text`): a log's text, an exception's message and a request
   *  fault's message are left out of what is written. */
  omitText?: boolean;
  /** Wrangler statuses to keep. Omitted, empty or exactly `["all"]` is the default: no filter, so
   *  the `bynk.production.status = all` setting can be passed straight through. `all` mixed with
   *  another status is refused as ambiguous (P3: `error` is an opt-in). */
  status?: readonly string[];
  /** HTTP verbs to keep; empty keeps all. */
  methods?: readonly string[];
  /** Wrangler's own message sampling, a number above 0 and up to 1. Makes counts undercount. */
  samplingRate?: number;
}

export type TailArgs = { ok: true; args: string[] } | { ok: false; reason: string };

/** A name that is one plain argument: no leading `-` (so it cannot be read as an option), no
 *  whitespace, quote, shell or path character. Environment names and contexts are identifiers. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

/** The `bynk tail` arguments for `input`, or the reason one is refused. */
export function buildTailArgs(input: TailArgsInput): TailArgs {
  if (input.root === "" || input.root.startsWith("-") || input.root.includes("\0")) {
    return { ok: false, reason: "the project path is not usable as an argument" };
  }
  if (!NAME.test(input.environment)) return { ok: false, reason: `"${input.environment}" is not an environment name` };
  if (input.context !== undefined && input.contexts !== undefined) return { ok: false, reason: "name one context or several, not both" };
  if (input.context !== undefined && !NAME.test(input.context)) {
    return { ok: false, reason: `"${input.context}" is not a context name` };
  }
  const contexts = input.contexts ?? (input.context !== undefined ? [input.context] : []);
  if (contexts.length > MAX_CONTEXTS) return { ok: false, reason: `at most ${MAX_CONTEXTS} Workers in one run` };
  for (const name of contexts) {
    if (!NAME.test(name)) return { ok: false, reason: `"${name}" is not a context name` };
  }
  if (new Set(contexts).size !== contexts.length) return { ok: false, reason: "a context is named twice" };
  const args = ["tail", input.root, "--env", input.environment];
  // `--context` takes a comma-separated list; a name has no comma (`NAME`), so the join is unambiguous.
  if (contexts.length > 0) args.push("--context", contexts.join(","));
  args.push("--format", "json");
  const events = input.events ?? [];
  for (const kind of events) {
    if (!(TAIL_EVENT_KINDS as readonly string[]).includes(kind)) return { ok: false, reason: `"${kind}" is not a tail event kind` };
  }
  if (events.length > 0) args.push("--events", [...new Set(events)].join(","));
  if (input.omitText) args.push("--omit-text");

  const wrangler: string[] = [];
  const statuses = input.status ?? [];
  if (statuses.includes("all") && statuses.length > 1) return { ok: false, reason: "`all` cannot be combined with another status" };
  for (const status of statuses.length === 1 && statuses[0] === "all" ? [] : statuses) {
    if (!(WRANGLER_STATUSES as readonly string[]).includes(status)) return { ok: false, reason: `"${status}" is not a tail status` };
    wrangler.push("--status", status);
  }
  for (const method of input.methods ?? []) {
    const upper = method.toUpperCase();
    if (!(HTTP_METHODS as readonly string[]).includes(upper)) return { ok: false, reason: `"${method}" is not an HTTP method` };
    wrangler.push("--method", upper);
  }
  if (input.samplingRate !== undefined) {
    const rate = input.samplingRate;
    if (!Number.isFinite(rate) || rate <= 0 || rate > 1) return { ok: false, reason: "the sampling rate must be above 0 and at most 1" };
    wrangler.push("--sampling-rate", String(rate));
  }
  if (wrangler.length > 0) args.push("--", ...wrangler);
  return { ok: true, args };
}

/** The refusal for a `bynk` that does not know the flags the extension always passes: it ends before it
 *  starts, with clap's "unexpected argument" on stderr. Never answered by dropping the flags (that would
 *  let log text and every event kind through), only by saying to update. */
export const NEEDS_NEWER_TAIL =
  "needs a newer bynk: this `bynk tail` does not take `--events` and `--omit-text`, and the production watch needs v0.909.1 or later (several Workers in one run, event time, overload). Update bynk, or point `bynk.bynkPath` at a newer one.";

/** `NEEDS_NEWER_TAIL` when `stderr` says `bynk tail` rejected one of the flags the extension passes. */
export function tailFlagRefusal(stderr: readonly string[]): string | undefined {
  return stderr.some((l) => /unexpected argument '(?:--events|--omit-text)/.test(l)) ? NEEDS_NEWER_TAIL : undefined;
}
