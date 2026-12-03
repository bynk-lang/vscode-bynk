// #226: each Worker's bundle size against Cloudflare's Worker-size limit.
//
// Since 4 September 2026 Cloudflare checks only the *uncompressed* bundle, 64 MiB
// on every plan; the 3 MB (Free) and 10 MB (Paid) compressed limits are gone
// (https://developers.cloudflare.com/changelog/post/2026-09-04-increased-worker-size-limit/).
// So the size compared with the limit is `raw_bytes`, the limit is one number, and
// nothing here reads `bynk.platform.plan`. `gzip_bytes` is shown for reference only.
//
// Dependency-free (no `vscode` import), so the unit tests compile against it
// directly. The sizes are `bynk`'s: `bynk build --format json` and `bynk deploy
// --dry-run --format json` (`--plan` is its alias) report them per Worker since
// bynk-lang/bynk#3792 (v0.884.8), from Wrangler's own dry-run bundle:
//
//   { "raw_bytes": 3500, "gzip_bytes": 1200,
//     "limit_bytes": 3145728,            // optional; v0.884.8 never sends it
//     "largest_modules": [{ "name": "src/a.js", "bytes": 900 }, …] }  // at most five
//
// The extension never measures a bundle itself: Wrangler bundles further, so the
// numbers would be wrong. `gzip_bytes` is `bynk`'s approximation of the compressed
// upload; it is no longer a limit, so it appears only in a tooltip. `raw_bytes` is the
// total of every file Wrangler writes, which is what its "Total Upload" counts, so the
// extension says "about" where it shows one.
//
// A size that is missing or malformed is dropped, never read as zero: a Worker
// with no size is *unmeasured*, and nothing here lets that read as within the limit.

import { DEFAULT_PLAN, limitOf } from "./platformLimitsCore";

const KIB = 1024;
const MIB = 1024 * 1024;

/** The share of the limit past which a Worker is *near* it (amber). */
export const NEAR_RATIO = 0.8;
/** The modules the tooltip names. */
export const MODULES_SHOWN = 5;

export interface LargestModule {
  name: string;
  bytes: number;
}

/** A bundle size as `bynk` reports it. */
export interface BundleSize {
  rawBytes: number;
  gzipBytes: number;
  /** The limit the CLI itself reported, when it does. */
  limitBytes?: number;
  largestModules: LargestModule[];
}

/** One Worker's size. `worker` is the name the source gave: a Worker directory
 *  for a build, the deployed Worker name for a plan. `contexts` are the contexts
 *  it holds, when the source says (a plan does). */
export interface WorkerSize extends BundleSize {
  worker: string;
  contexts: string[];
}

const isBytes = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** A bundle size from the CLI's `size` object; `undefined` when it is absent or
 *  malformed (a byte count that is not a non-negative integer, say). A bad module
 *  entry is dropped on its own, since it is only a tooltip line. */
export function parseBundleSize(raw: unknown): BundleSize | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = rec(raw);
  if (!isBytes(o.raw_bytes) || !isBytes(o.gzip_bytes)) return undefined;
  const modules: LargestModule[] = [];
  if (Array.isArray(o.largest_modules)) {
    for (const m of o.largest_modules) {
      const r = rec(m);
      if (typeof r.name === "string" && r.name !== "" && isBytes(r.bytes)) modules.push({ name: r.name, bytes: r.bytes });
    }
  }
  modules.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
  const size: BundleSize = { rawBytes: o.raw_bytes, gzipBytes: o.gzip_bytes, largestModules: modules.slice(0, MODULES_SHOWN) };
  if (isBytes(o.limit_bytes) && o.limit_bytes > 0) size.limitBytes = o.limit_bytes;
  return size;
}

/** What `bynk build --format json` came to. */
export type BuildSizes =
  | { kind: "sizes"; workers: WorkerSize[]; /** Workers the report names without a size (Wrangler could not bundle them). */ unmeasured: string[] }
  | { kind: "none"; reason: string };

/** The sizes in `bynk build --format json`'s stdout (one JSON document). A
 *  toolchain without the report prints something else, or has no `--format` on
 *  `build`, so anything that is not a report with Workers is `none`. */
export function parseBuildReport(text: string): BuildSizes {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { kind: "none", reason: NEEDS_NEWER };
  }
  const o = rec(doc);
  if (!Array.isArray(o.workers)) return { kind: "none", reason: NEEDS_NEWER };
  if (o.workers.length === 0) {
    return { kind: "none", reason: "the build made no Workers (set `target = \"workers\"` under `[build]`)" };
  }
  const workers: WorkerSize[] = [];
  const unmeasured: string[] = [];
  for (const w of o.workers) {
    const r = rec(w);
    if (typeof r.worker !== "string" || r.worker === "") continue;
    const size = parseBundleSize(r.size);
    if (size) workers.push({ worker: r.worker, contexts: [], ...size });
    else unmeasured.push(r.worker);
  }
  if (workers.length === 0) return { kind: "none", reason: "no Worker could be measured (is `wrangler` installed?)" };
  return { kind: "sizes", workers, unmeasured };
}

// ---------------------------------------------------------------------------
// Against the limit

export type BudgetState = "ok" | "near" | "over";

export interface WorkerBudget {
  size: WorkerSize;
  limit: number;
  /** `usedBytes / limit`. */
  ratio: number;
  state: BudgetState;
}

/** The Worker-size limit: the CLI's own, when it reports one (bynk v0.884.8 never does, and
 *  has not said which size it would apply to: it is taken as the limit on the uncompressed
 *  bundle, which is what is compared), else the table's (the
 *  same on both plans, so either column). 0, which reads every Worker as over, only if
 *  the table had no value. */
export function workerLimit(size: BundleSize): number {
  return size.limitBytes ?? limitOf("workerSize", DEFAULT_PLAN) ?? 0;
}

/** Whether a failed `bynk build --format json` failed because that `bynk` has no `--format`
 *  on `build` (clap's "unexpected argument '--format' found"): a toolchain that needs
 *  updating, not a broken build. */
export function rejectsFormatFlag(text: string): boolean {
  return /unexpected argument ['"`]?--format\b|unrecognized (?:option|argument)[^\n]*--format\b/i.test(text);
}

/** The scope a plan's sizes are recorded under, or `undefined` for a plan that covers
 *  only part of the environment (`--context`, `--worker`): its sizes are a subset, and
 *  recorded as the environment's they would hide every other Worker and break the trend.
 *  An empty context or Worker means the whole project, as `deployArgs` reads it. */
export function planScope(root: string, target: { environment: string; context?: string; worker?: string }): string | undefined {
  if (target.context || target.worker) return undefined;
  return scopeKey(root, "plan", target.environment);
}

/** The size that counts against the limit: the uncompressed bundle. */
export const usedBytes = (size: BundleSize): number => size.rawBytes;

/** Under 80% of the limit is `ok`, past 80% is `near`, past the limit is `over`.
 *  At the limit exactly is still `near`: Cloudflare refuses only a larger upload. */
export function classify(bytes: number, limit: number): BudgetState {
  if (!(limit > 0)) return "over"; // no usable limit: fail closed
  if (bytes > limit) return "over";
  return bytes > limit * NEAR_RATIO ? "near" : "ok";
}

export function budgetOf(size: WorkerSize): WorkerBudget {
  const limit = workerLimit(size);
  return { size, limit, ratio: limit > 0 ? usedBytes(size) / limit : Infinity, state: classify(usedBytes(size), limit) };
}

/** Every Worker's budget, the one using the most of its limit first. */
export function budgets(sizes: readonly WorkerSize[]): WorkerBudget[] {
  return sizes.map((s) => budgetOf(s)).sort((a, b) => b.ratio - a.ratio || a.size.worker.localeCompare(b.size.worker));
}

const RANK: Record<BudgetState, number> = { ok: 0, near: 1, over: 2 };
/** The worse of two states. */
export function worseState(a: BudgetState, b: BudgetState): BudgetState {
  return RANK[b] > RANK[a] ? b : a;
}

// ---------------------------------------------------------------------------
// Formatting

/** `512 B`, `120 KiB`, `1.5 KiB`, `2.87 MiB`: 1024-based, as the limits table reads Cloudflare's "MB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "unknown size";
  const sign = bytes < 0 ? "-" : "";
  const n = Math.abs(bytes);
  if (n < KIB) return `${sign}${n} B`;
  if (n < MIB) {
    const kib = n / KIB;
    return `${sign}${kib >= 100 ? Math.round(kib) : trim(kib.toFixed(1))} KiB`;
  }
  return `${sign}${trim((n / MIB).toFixed(2))} MiB`;
}

const trim = (s: string): string => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);

/** `87%`; `>999%` for an absurd ratio. */
export function formatPercent(ratio: number): string {
  if (!Number.isFinite(ratio) || ratio > 9.99) return ">999%";
  return `${Math.round(ratio * 100)}%`;
}

/** `+120 KiB since last build`, `-3 KiB since last build`, or `no change since last build`. */
export function formatTrend(delta: number): string {
  if (delta === 0) return "no change since last build";
  return `${delta > 0 ? "+" : ""}${formatBytes(delta)} since last build`;
}

/** One Worker's line: `shop-orders: about 2.1 MiB of 64 MiB (3%)`. */
export function budgetLine(b: WorkerBudget): string {
  return `${b.size.worker}: about ${formatBytes(usedBytes(b.size))} of ${formatBytes(b.limit)} (${formatPercent(b.ratio)})`;
}

/** The Worker's tooltip: size, its share of the limit, the trend, and the largest modules. */
export function workerTooltip(b: WorkerBudget, trend?: number): string[] {
  const lines = [
    `Uncompressed: about ${formatBytes(usedBytes(b.size))} of ${formatBytes(b.limit)} (${formatPercent(b.ratio)})`,
    `Compressed (not limited): about ${formatBytes(b.size.gzipBytes)}`,
  ];
  if (trend !== undefined) lines.push(formatTrend(trend));
  if (b.state === "over") lines.push("Over the limit: Cloudflare refuses the upload.");
  else if (b.state === "near") lines.push("Past 80% of the limit.");
  if (b.size.largestModules.length > 0) {
    lines.push("Largest modules:");
    for (const m of b.size.largestModules.slice(0, MODULES_SHOWN)) lines.push(`  ${m.name}: ${formatBytes(m.bytes)}`);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// The history (the trend), kept in workspace state

/** The sizes of one measurement, by Worker. */
export interface SizeSnapshot {
  /** Milliseconds since the epoch. */
  at: number;
  workers: WorkerSize[];
}

/** The latest measurement of a scope and the different one before it. */
export interface ScopeHistory {
  latest: SizeSnapshot;
  previous?: SizeSnapshot;
}

/** Scope (a project's build, or its plan for an environment) → history. */
export type SizeHistory = Record<string, ScopeHistory>;

/** A scope's key: where the sizes were measured. */
export const scopeKey = (root: string, source: "build" | "plan", environment?: string): string =>
  source === "build" ? `${root}|build` : `${root}|plan:${environment ?? "default"}`;

const sameSizes = (a: SizeSnapshot, b: SizeSnapshot): boolean =>
  a.workers.length === b.workers.length &&
  a.workers.every((w) => b.workers.some((x) => x.worker === w.worker && x.rawBytes === w.rawBytes));

/** Record a measurement. The one before is kept for the trend; measuring again
 *  with no change keeps what the trend already says, rather than reading "no change"
 *  after every rebuild of the same size. */
export function recordSnapshot(history: SizeHistory, key: string, snapshot: SizeSnapshot): SizeHistory {
  const current = history[key];
  if (snapshot.workers.length === 0) return history;
  if (!current) return { ...history, [key]: { latest: snapshot } };
  if (sameSizes(current.latest, snapshot)) return { ...history, [key]: { ...current, latest: snapshot } };
  return { ...history, [key]: { latest: snapshot, previous: current.latest } };
}

/** The change in a Worker's uncompressed size since the build before the latest;
 *  `undefined` when there was no earlier measurement of that Worker. */
export function trendOf(h: ScopeHistory | undefined, worker: string): number | undefined {
  const now = h?.latest.workers.find((w) => w.worker === worker);
  const before = h?.previous?.workers.find((w) => w.worker === worker);
  return now && before ? usedBytes(now) - usedBytes(before) : undefined;
}

/** A history from workspace state's raw value: what is malformed is dropped. */
export function readHistory(raw: unknown): SizeHistory {
  const out: SizeHistory = {};
  for (const [key, value] of Object.entries(rec(raw))) {
    const latest = readSnapshot(rec(value).latest);
    if (!latest) continue;
    const previous = readSnapshot(rec(value).previous);
    out[key] = previous ? { latest, previous } : { latest };
  }
  return out;
}

function readSnapshot(raw: unknown): SizeSnapshot | undefined {
  const o = rec(raw);
  if (typeof o.at !== "number" || !Number.isFinite(o.at) || !Array.isArray(o.workers)) return undefined;
  const workers: WorkerSize[] = [];
  for (const w of o.workers) {
    const r = rec(w);
    const size = parseBundleSize({ raw_bytes: r.rawBytes, gzip_bytes: r.gzipBytes, limit_bytes: r.limitBytes, largest_modules: Array.isArray(r.largestModules) ? r.largestModules.map((m) => ({ name: rec(m).name, bytes: rec(m).bytes })) : [] });
    if (typeof r.worker === "string" && r.worker !== "" && size) {
      workers.push({ worker: r.worker, contexts: Array.isArray(r.contexts) ? r.contexts.filter((c): c is string => typeof c === "string") : [], ...size });
    }
  }
  return workers.length > 0 ? { at: o.at, workers } : undefined;
}

// ---------------------------------------------------------------------------
// The status bar

export interface StatusModel {
  text: string;
  tone: BudgetState;
  tooltip: string[];
}

/** The status bar item for a measurement: the Worker using most of its limit,
 *  against that limit. `undefined` when there are no sizes (nothing is shown). */
export function statusModel(h: ScopeHistory | undefined, scopeLabel: string): StatusModel | undefined {
  if (!h || h.latest.workers.length === 0) return undefined;
  const all = budgets(h.latest.workers);
  const top = all[0];
  const over = all.filter((b) => b.state === "over").length;
  const tooltip = [`Worker size, ${scopeLabel}`, ...all.map((b) => `${stateMark(b.state)} ${budgetLine(b)}`)];
  const trend = trendOf(h, top.size.worker);
  if (trend !== undefined) tooltip.push(`${top.size.worker}: ${formatTrend(trend)}`);
  tooltip.push("Sizes are from the last measurement, not live. Run Bynk: Measure Worker Sizes to refresh.");
  return {
    text: `${formatBytes(usedBytes(top.size))} / ${formatBytes(top.limit)}${over > 1 ? ` (${over} over)` : ""}`,
    tone: top.state,
    tooltip,
  };
}

const stateMark = (s: BudgetState): string => (s === "over" ? "✗" : s === "near" ? "!" : "✓");

// ---------------------------------------------------------------------------
// The Environments view

/** The size to show on a Worker node: the one named like the Worker, else the one
 *  holding exactly the contexts the node stands for. */
export function sizeForWorker(
  sizes: readonly WorkerSize[],
  worker: string,
  contexts: readonly string[],
  same: (a: string, b: string) => boolean,
): WorkerSize | undefined {
  const named = sizes.find((s) => s.worker === worker);
  if (named) return named;
  if (contexts.length === 0) return undefined;
  return sizes.find((s) => s.contexts.length === contexts.length && s.contexts.every((c) => contexts.some((d) => same(c, d))));
}

// ---------------------------------------------------------------------------
// Deploy readiness

export interface SizeVerdict {
  status: "pass" | "fail" | "unavailable";
  summary: string;
  details: string[];
}

const NEEDS_NEWER = "Worker sizes need a newer bynk (v0.884.8 or later, bynk-lang/bynk#3792) and an installed `wrangler`";

/** The readiness check over the plan's Workers (the limit is the same on every plan). `measured` has the Workers that
 *  came with a size and `unmeasured` those that did not. Fail closed: a Worker over
 *  the limit fails the check, and one with no size is never counted as within it. */
export function sizeVerdict(measured: readonly WorkerSize[], unmeasured: readonly string[]): SizeVerdict {
  const all = budgets(measured);
  const over = all.filter((b) => b.state === "over");
  const hint = "Sizes are about: Wrangler's own dry-run bundle, the uncompressed total Cloudflare checks.";
  if (over.length > 0) {
    const names = over.map((b) => b.size.worker).join(", ");
    return {
      status: "fail",
      summary: `${over.length === 1 ? "a Worker is" : `${over.length} Workers are`} over the size limit: ${names}`,
      details: [...over.map(budgetLine), hint, "Cloudflare refuses a Worker over the limit. Trim the largest modules (the tooltip in the Environments view names them)."],
    };
  }
  if (all.length === 0) {
    return {
      status: "unavailable",
      summary: `not checked: ${NEEDS_NEWER}${unmeasured.length > 0 ? ` (no size for ${unmeasured.join(", ")})` : ""}`,
      details: [],
    };
  }
  if (unmeasured.length > 0) {
    return {
      status: "unavailable",
      summary: `not checked: no size for ${unmeasured.join(", ")}; ${NEEDS_NEWER}`,
      details: all.map(budgetLine),
    };
  }
  const top = all[0];
  return {
    status: "pass",
    summary: `${all.length === 1 ? "the Worker is" : `all ${all.length} Workers are`} within the limit; the largest is ${budgetLine(top)}`,
    details: [hint],
  };
}

export const SIZES_NEED_NEWER_BYNK = NEEDS_NEWER;
