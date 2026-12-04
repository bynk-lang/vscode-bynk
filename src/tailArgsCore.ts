// #223/#224 slice 0 (docs/design/production-observability.md, 3.1 and P3): the one place the
// arguments of `bynk tail` are built. They are an allow-list: a setting can choose among
// known values and cannot add an argument, so no free text, header filter, search string, IP,
// path or secret reaches the command line. `--format json` is bynk's own flag and is never
// passed through to Wrangler (`bynk/src/tail.rs` `tail_args`).

export const WRANGLER_STATUSES = ["ok", "error", "canceled"] as const;
export const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

export interface TailArgsInput {
  /** The project root: an absolute path, passed as `bynk tail`'s `PATH`. */
  root: string;
  /** A `bynk deploy --env` environment name. */
  environment: string;
  /** The context (or a Worker group's member) to tail; required when the project has several. */
  context?: string;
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
  if (input.context !== undefined && !NAME.test(input.context)) {
    return { ok: false, reason: `"${input.context}" is not a context name` };
  }
  const args = ["tail", input.root, "--env", input.environment];
  if (input.context !== undefined) args.push("--context", input.context);
  args.push("--format", "json");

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
