// The pure half of the deployment diagram's hooks for #222 and #226 (slice 5 of
// #219; docs/design/deployment-diagram.md, 3.1 to 3.3 and 7): the Worker size
// badge and its thresholds, the `OverlayProvider` that adds facets to Worker
// nodes, the version facet read from `bynk revert --dry-run`, which Workers the
// page may ask to revert, and the preset a revert is started with.
//
// No `vscode` import and no Node import. Every string is the CLI's or the
// project's own and reaches the page as data and the DOM as text.

import { workerKey } from "./contextNames";
import type { DeployWorker, DeploymentModel, Facets, WorkerVersions } from "./deploymentCore";
import { clip } from "./deploymentDiagramCore";
import { readLedger, recordOf } from "./deploymentOverlayCore";
import { limitOf, DEFAULT_PLAN } from "./platformLimitsCore";
import type { RevertPlan } from "./revertCore";
import { type BudgetState, type BundleSize, type ScopeHistory, classify, formatBytes, formatPercent, formatTrend, MODULES_SHOWN, trendOf } from "./workerSizeCore";

// ---- Size ----------------------------------------------------------------------

/** Whether a plan's `limit_bytes` replaces the table's limit. **Off**: bynk v0.884.8
 *  never sets it, and what it will mean (compressed or uncompressed) is a question
 *  with the compiler. The path stays so that turning it on is this one value. */
export const TRUST_PLAN_LIMIT_BYTES = false;

/** The limit the diagram compares `rawBytes` with: the table's single 64 MiB row, or
 *  the plan's own `limit_bytes` when `trustPlan` (see `TRUST_PLAN_LIMIT_BYTES`) and it
 *  is a usable number. `undefined` when there is no usable limit at all. */
export function diagramSizeLimit(size: BundleSize, trustPlan: boolean = TRUST_PLAN_LIMIT_BYTES): number | undefined {
  const planned = trustPlan && typeof size.limitBytes === "number" && Number.isFinite(size.limitBytes) && size.limitBytes > 0 ? size.limitBytes : undefined;
  const limit = planned ?? limitOf("workerSize", DEFAULT_PLAN) ?? undefined;
  return typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? limit : undefined;
}

export interface SizeBadge {
  /** `3.2 MiB / 64 MiB`: the uncompressed bundle against the limit. */
  text: string;
  state: BudgetState;
  /** The state in words as well as colour (amber and red are never alone). */
  stateText: string;
  /** Tooltip lines: uncompressed against the limit, gzip for reference, the largest modules. */
  tooltip: string[];
}

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** The badge for a Worker's size, or `undefined` when there is no usable size or no
 *  limit to compare with: the drawing then has no badge, never "0" or "NaN". Amber
 *  past 80 % of the limit, red past the limit, by `rawBytes`. */
export function sizeBadge(size: BundleSize | undefined, trustPlan: boolean = TRUST_PLAN_LIMIT_BYTES, trend?: number): SizeBadge | undefined {
  if (!size || !isCount(size.rawBytes)) return undefined;
  const limit = diagramSizeLimit(size, trustPlan);
  if (limit === undefined) return undefined;
  const state = classify(size.rawBytes, limit);
  const tooltip = [
    `Uncompressed: about ${formatBytes(size.rawBytes)} of ${formatBytes(limit)} (${formatPercent(size.rawBytes / limit)})`,
  ];
  if (isCount(size.gzipBytes)) tooltip.push(`Compressed (not limited): about ${formatBytes(size.gzipBytes)}`);
  if (typeof trend === "number" && Number.isSafeInteger(trend)) tooltip.push(formatTrend(trend));
  if (state === "over") tooltip.push("Over the limit: Cloudflare refuses the upload.");
  else if (state === "near") tooltip.push("Past 80% of the limit.");
  const modules = (Array.isArray(size.largestModules) ? size.largestModules : []).filter((m) => m && typeof m.name === "string" && isCount(m.bytes));
  if (modules.length > 0) {
    tooltip.push("Largest modules:");
    for (const m of modules.slice(0, MODULES_SHOWN)) tooltip.push(`  ${clip(m.name, 200)}: ${formatBytes(m.bytes)}`);
  }
  return {
    text: `${formatBytes(size.rawBytes)} / ${formatBytes(limit)}`,
    state,
    stateText: state === "over" ? "over the limit" : state === "near" ? "past 80% of the limit" : "within the limit",
    tooltip,
  };
}

/** Each Worker's size trend (#226), from the size history: the change in its uncompressed
 *  size since the measurement before the latest. Only for a Worker whose latest recorded
 *  size is the very size the drawing shows: a plan that was not recorded (one context, or
 *  one Worker) would otherwise be compared with an older measurement and say a change that
 *  is not the drawing's. A Worker with no earlier measurement has no entry. */
export function sizeTrendFacets(model: DeploymentModel, history: ScopeHistory | undefined): Map<string, Partial<Facets>> {
  const out = new Map<string, Partial<Facets>>();
  if (!history) return out;
  for (const w of model.workers) {
    const shown = w.facets.size;
    const recorded = history.latest.workers.find((x) => x.worker === w.id);
    if (!shown || !recorded || recorded.rawBytes !== shown.rawBytes) continue;
    const trend = trendOf(history, w.id);
    if (trend !== undefined) out.set(w.id, { sizeTrend: trend });
  }
  return out;
}

// ---- Overlay providers ---------------------------------------------------------

/** Something that adds facets to Worker nodes without a plan (design 3.3): #222's
 *  versions today, #223's error counts later. It answers for the model on show,
 *  keyed by the model's Worker ids, and says when its answer changes. `size` is
 *  plan data and never an overlay: `mergeFacets` ignores it from a provider. */
export interface OverlayProvider {
  facets(model: DeploymentModel): ReadonlyMap<string, Partial<Facets>>;
  onDidChange(listener: () => void): { dispose(): void };
}

/** `model` with every provider's facets merged into its Workers. Later providers
 *  win on a key two share. A facet for a Worker the model does not hold is dropped;
 *  the plan's `size` is never replaced. Pure: `model` is not changed. */
export function mergeFacets(model: DeploymentModel, providers: readonly OverlayProvider[]): DeploymentModel {
  if (providers.length === 0) return model;
  const answers = providers.map((p) => p.facets(model));
  return {
    ...model,
    workers: model.workers.map((w) => {
      let facets: Facets = w.facets;
      for (const a of answers) {
        const extra = a.get(w.id);
        if (!extra) continue;
        const { size: _size, assets: _assets, ...rest } = extra;
        facets = { ...facets, ...rest };
      }
      return facets === w.facets ? w : { ...w, facets };
    }),
  };
}

// ---- Versions (#222) -----------------------------------------------------------

/** The ledger's key for a model Worker, as `recordOf` reads it. */
const keyOf = (w: DeployWorker): string | undefined => w.group?.key ?? (w.contexts.length === 1 ? workerKey(w.contexts[0]) : undefined);

/** The live and target version of each model Worker the dry run reports: matched by
 *  the Worker's own key (a group's key, or a context's Worker directory) or by its
 *  script name. A Worker the dry run does not report has no entry. */
export function versionsFromRevertPlan(plan: RevertPlan, model: DeploymentModel): Map<string, WorkerVersions> {
  const out = new Map<string, WorkerVersions>();
  for (const w of model.workers) {
    const key = keyOf(w);
    const r = plan.workers.find((x) => x.worker === w.id || x.script === w.id || (key !== undefined && x.worker === key));
    if (!r || r.liveVersion === "") continue;
    out.set(w.id, { live: clip(r.liveVersion, 200), ...(r.targetVersion !== "" ? { target: clip(r.targetVersion, 200) } : {}) });
  }
  return out;
}

/** What "Show versions" came to, for the page. */
export interface VersionsNote {
  kind: "running" | "ok" | "credentials" | "failed" | "refused";
  text: string;
}

export const VERSIONS_BUTTON_TITLE = "Asks Cloudflare for the live versions (runs `bynk revert --dry-run`; needs your Cloudflare credentials)";

export const VERSIONS_NEED_CREDENTIALS =
  "Versions need Cloudflare credentials: set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID where bynk can read them. The extension never reads, stores or asks for them.";

/** One line for a node: `live v2 → target v1`, or `live v2` with no target. */
export function versionsLine(v: WorkerVersions): string {
  return v.target !== undefined ? `live ${v.live} → target ${v.target}` : `live ${v.live}`;
}

// ---- Which Workers the page may revert -----------------------------------------

/** The ids of the model's Workers `bynk.deploy.lock` records as deployed in the
 *  environment on show (as a group key, or as a context's Worker), whatever the
 *  drift says: drift comes from the language server and can be unknown. Empty when
 *  the ledger is absent, unreadable, or does not record the environment: fail
 *  closed. `bynk revert --dry-run` still refuses anything else. */
export function revertibleWorkers(model: DeploymentModel, lock: string | undefined): string[] {
  const ledger = readLedger(lock, model.environment);
  if (ledger.kind !== "read" || !ledger.env) return [];
  const env = ledger.env;
  return model.workers.filter((w) => recordOf(w, env)?.deployed === true).map((w) => w.id);
}

/** The preset `bynk.revert` is started with for `workerId`: a group by its key
 *  (`--worker`), a Worker holding one context by that context. The page names
 *  neither: the host derives them from the model it drew. `undefined` for a Worker
 *  the model does not hold, or one that is neither (several contexts, no group). */
export function revertPresetFor(
  workerId: string,
  model: DeploymentModel,
  environment: string,
): { environment: string; worker: string; contexts: string[] } | { environment: string; context: string } | undefined {
  if (model.environment !== environment) return undefined;
  const w = model.workers.find((x) => x.id === workerId);
  if (!w) return undefined;
  if (w.group) return { environment, worker: w.group.key, contexts: [...w.contexts] };
  if (w.contexts.length === 1) return { environment, context: w.contexts[0] };
  return undefined;
}
