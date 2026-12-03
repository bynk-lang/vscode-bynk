// The pure half of the deployment diagram's plan and drift overlay (#266, slice 3
// of #219; docs/design/deployment-diagram.md, 4.3 to 4.5 and 7): what the ledger
// (`bynk.deploy.lock`) and the contract diff say about each Worker, the "not
// planned yet" skeleton the groups and the ledger draw before a plan lands, the
// ghosts of what the ledger holds and the manifest does not, which Worker a
// refusal names, and when a plan is stale.
//
// No `vscode` import and no Node import (the web bundle can carry it, though the
// web build offers no diagram). Two axes, never merged into one colour (4.3): the
// plan's `action` (what the next deploy does) and ledger drift (what is live
// against the working tree). Every state has a glyph and text as well as a tint.
//
// Every string here is the project's or the compiler's own. It reaches the page as
// data and the DOM as text; nothing here builds markup.

import type { PlanEntry } from "./deployPlan";
import { entryWorker } from "./deployPlan";
import { contextFromWorker, sameContext, workerKey } from "./contextNames";
import type { DeployWorker, DeploymentModel } from "./deploymentCore";
import type { DeploymentPayload } from "./deploymentDiagramCore";
import {
  driftLabel,
  type DriftState,
  type LedgerEnvironment,
  parseDeployLock,
  serviceDrift,
  type WorkerRecord,
  worstDrift,
} from "./ledgerDriftCore";
import type { CdService } from "./webview/contractDiffTypes";
import { scriptName, type WorkerGroup } from "./workerGroups";

/** A Worker's drift as the diagram shows it: the Environments view's own states,
 *  plus the two the view says in words (`not deployed`, `drift unknown`). */
export type DriftView = DriftState | "not-deployed" | "unknown";

const GLYPH: Record<DriftView, string> = {
  "in-sync": "✓",
  compatible: "≈",
  breaking: "✗",
  changed: "≠",
  added: "+",
  removed: "−",
  "not-deployed": "○",
  unknown: "?",
};

/** The words for a drift state: the Environments view's (`driftLabel`), so the
 *  two views never disagree. */
export function driftText(d: DriftView): string {
  return d === "not-deployed" ? "not deployed" : d === "unknown" ? "drift unknown" : driftLabel(d);
}

export const driftGlyph = (d: DriftView): string => GLYPH[d];

/** Every state the legend lists, in the order it lists them. */
export const DRIFT_VIEWS: readonly DriftView[] = [
  "in-sync",
  "compatible",
  "breaking",
  "changed",
  "added",
  "removed",
  "not-deployed",
  "unknown",
];

export interface WorkerOverlay {
  /** The Worker's id in the model the overlay is for. */
  id: string;
  drift: DriftView;
  /** `glyph label`, one string the page draws as text. */
  text: string;
}

/** What the ledger and the contract diff add to a drawing. */
export interface DeploymentOverlay {
  /** Whether `bynk.deploy.lock` was read, is absent (nothing deployed yet) or
   *  could not be read. */
  ledger: "read" | "none" | "unreadable";
  /** False when the language server could not give a contract diff: every
   *  deployed Worker then says "drift unknown", and the diagram still draws. */
  driftKnown: boolean;
  workers: WorkerOverlay[];
  /** The Workers a refusal names (`entryWorker`), outlined on the page. */
  refused: string[];
}

/** What the overlay is computed from: all of it cheap and local. */
export interface OverlayInputs {
  /** `bynk.deploy.lock`'s text; `undefined` when there is none. */
  lock: string | undefined;
  /** The contract diff's service rows; `null` when it could not be had. */
  drift: CdService[] | null;
  /** The manifest's `[deploy.workers.<key>]` groups. */
  groups: readonly WorkerGroup[];
}

export type LedgerView = { kind: "read"; env: LedgerEnvironment | undefined } | { kind: "none" } | { kind: "unreadable" };

/** The ledger's record of `environment`: `read` with the environment (or
 *  `undefined` when the ledger does not record it: nothing deployed there). */
export function readLedger(lock: string | undefined, environment: string): LedgerView {
  if (lock === undefined) return { kind: "none" };
  try {
    return { kind: "read", env: parseDeployLock(lock).find((e) => e.name === environment) };
  } catch {
    return { kind: "unreadable" };
  }
}

const sameMembers = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/** The ledger's record of the Worker a model Worker stands for. A group is the
 *  record under its key; a Worker holding one context is the record under that
 *  context's Worker-directory key; a Worker that holds several contexts and is no
 *  group the manifest names is the record that holds exactly those. The ledger's
 *  key is not the plan's id (`shop-payment`, not `shop-payment-staging`). */
export function recordOf(w: DeployWorker, env: LedgerEnvironment): WorkerRecord | undefined {
  const key = w.group?.key ?? (w.contexts.length === 1 ? workerKey(w.contexts[0]) : undefined);
  const byKey = key === undefined ? undefined : env.workers.find((r) => r.worker === key);
  if (byKey) return byKey;
  if (w.contexts.length > 1) return env.workers.find((r) => r.contexts !== undefined && sameMembers(r.contexts, w.contexts));
  return undefined;
}

/** One Worker's drift. Deployed-or-not comes from the ledger; how its contracts
 *  stand comes from the contract diff, and is unknown without one. */
export function workerDrift(
  w: DeployWorker,
  environment: string,
  ledger: LedgerView,
  drift: readonly CdService[] | null,
): DriftView {
  if (ledger.kind === "none") return "not-deployed";
  if (ledger.kind === "unreadable") return "unknown";
  const record = ledger.env ? recordOf(w, ledger.env) : undefined;
  if (!record || !record.deployed) return "not-deployed";
  if (drift === null) return "unknown";
  const rows = drift.filter((r) => r.environment === environment && w.contexts.some((c) => sameContext(c, r.context)));
  return worstDrift(rows.map(serviceDrift));
}

/** The Workers of `model` a refusal names, by id: the entry's `worker`, or the
 *  Worker holding its `context`. An entry naming none, or one the model does not
 *  hold, outlines nothing (the banner still lists it). */
export function refusedWorkers(refusals: readonly PlanEntry[], model: DeploymentModel): string[] {
  const ids = new Set(model.workers.map((w) => w.id));
  const shape = { contexts: model.workers.map((w) => ({ worker: w.id, contexts: w.contexts })) };
  const out = new Set<string>();
  for (const e of refusals) {
    const id = entryWorker(e, shape);
    if (id !== undefined && ids.has(id)) out.add(id);
  }
  return [...out];
}

/** What refusals name, reduced to their `worker` and `context` (bounded): what the
 *  host keeps so a refusal can be resolved against whatever is drawn. Nothing else
 *  of an entry's `subject` is kept. */
export function refusalNamesOf(refusals: readonly PlanEntry[], max = 50): PlanEntry[] {
  const out: PlanEntry[] = [];
  for (const e of refusals) {
    const s = e.subject;
    if (!s || out.length >= max) continue;
    const subject: Record<string, string> = {};
    if (typeof s.worker === "string") subject.worker = s.worker.slice(0, 200);
    if (typeof s.context === "string") subject.context = s.context.slice(0, 200);
    if (Object.keys(subject).length > 0) out.push({ code: "", message: "", subject });
  }
  return out;
}

/** The overlay for a model. */
export function overlayFor(model: DeploymentModel, inputs: OverlayInputs, refused: readonly string[] = []): DeploymentOverlay {
  const ledger = readLedger(inputs.lock, model.environment);
  return {
    ledger: ledger.kind,
    driftKnown: inputs.drift !== null,
    workers: model.workers.map((w): WorkerOverlay => {
      const drift = workerDrift(w, model.environment, ledger, inputs.drift);
      return { id: w.id, drift, text: `${driftGlyph(drift)} ${driftText(drift)}` };
    }),
    refused: [...refused],
  };
}

// ---- The skeleton ------------------------------------------------------------

/** Most Workers a skeleton draws; the rest are left out rather than the payload
 *  growing without bound. */
export const MAX_SKELETON_WORKERS = 200;

/** The groups the manifest names, then a group the ledger recorded for a Worker the
 *  manifest no longer (or not yet) names: its members as of the last push. */
function groupsWithLedger(manifest: readonly WorkerGroup[], workers: readonly WorkerRecord[]): WorkerGroup[] {
  const out = [...manifest];
  for (const w of workers) {
    if (w.contexts && w.contexts.length > 0 && !out.some((g) => g.key === w.worker)) {
      out.push({ key: w.worker, contexts: w.contexts, ...(w.script && w.script !== w.worker ? { name: w.script } : {}) });
    }
  }
  return out;
}

const bare = (id: string, contexts: string[], group?: WorkerGroup): DeployWorker => ({
  id,
  ...(group ? { group: { key: group.key, scriptName: scriptName(group) } } : {}),
  // No plan, so no action: the page says "not planned yet" in its place.
  action: "",
  contexts,
  bindings: [],
  triggers: [],
  secretsComplete: true,
  facets: {},
});

/** What the groups and the ledger draw before the first plan (design question 12,
 *  decided (a)): each Worker the manifest, the ledger or the working tree names,
 *  with its contexts and nothing else. No bindings, triggers or edges: the plan
 *  alone knows them, and a skeleton does not guess. `source: "skeleton"`. */
export function skeletonModel(environment: string, inputs: OverlayInputs): DeploymentModel {
  const ledger = readLedger(inputs.lock, environment);
  const env = ledger.kind === "read" ? ledger.env : undefined;
  const records = env?.workers ?? [];
  const groups = groupsWithLedger(inputs.groups, records);
  const rows = (inputs.drift ?? []).filter((r) => r.environment === environment);

  const workers: DeployWorker[] = [];
  const seen = new Set<string>();
  const add = (w: DeployWorker): void => {
    if (!seen.has(w.id) && workers.length < MAX_SKELETON_WORKERS) {
      seen.add(w.id);
      workers.push(w);
    }
  };
  for (const g of groups) {
    const record = records.find((r) => r.worker === g.key);
    add(bare(g.key, [...new Set([...g.contexts, ...(record?.contexts ?? [])])], g));
  }
  for (const r of [...records].sort((a, b) => a.worker.localeCompare(b.worker))) {
    add(bare(r.worker, r.contexts && r.contexts.length > 0 ? r.contexts : [contextFromWorker(r.worker)]));
  }
  // A context the working tree has and neither the manifest's groups nor the ledger name.
  for (const key of [...new Set(rows.map((r) => workerKey(r.context, groups)))].sort()) {
    add(bare(key, [...new Set(rows.filter((r) => workerKey(r.context, groups) === key).map((r) => r.context))]));
  }
  return {
    environment,
    order: [],
    capabilities: { members: false, triggers: false, queueRoles: false, size: false },
    workers,
    edges: [],
    orphans: [],
    refusals: [],
    warnings: [],
    source: "skeleton",
  };
}

// ---- Putting it together -----------------------------------------------------

/** A notice under which the skeleton stays drawn: a plan that is running, was
 *  cancelled, failed or was refused with no plan. An older `bynk` (`unavailable`)
 *  and an untrusted workspace draw nothing: no plan facts are shown partially,
 *  and nothing about the project is read before trust. */
const SKELETON_UNDER: ReadonlySet<string> = new Set(["planning", "failed", "cancelled", "refused"]);

/** `base` (what a plan, or the lack of one, came to) with the live overlay: the
 *  plan's drawing with its drift and any refused Workers, or the skeleton under
 *  the notice, and the stale flag. Pure, so a ledger change recomputes it with no
 *  plan. */
export function withOverlay(base: DeploymentPayload, inputs: OverlayInputs, stale = false): DeploymentPayload {
  // `refusalNames` is the host's: it never goes to the page, only the ids it resolves to.
  const { skeleton: _s, overlay: _o, planned: _p, stale: _st, refusalNames, ...rest } = base;
  const names = refusalNames ?? [];
  if (base.model) {
    return {
      ...rest,
      planned: true,
      ...(stale ? { stale: true } : {}),
      overlay: overlayFor(base.model, inputs, refusedWorkers(names, base.model)),
    };
  }
  if (base.notice && SKELETON_UNDER.has(base.notice.kind)) {
    const skeleton = skeletonModel(base.environment, inputs);
    // A refusal with no plan still names a Worker or context the skeleton may hold.
    return { ...rest, planned: false, skeleton, overlay: overlayFor(skeleton, inputs, refusedWorkers(names, skeleton)) };
  }
  return { ...rest, planned: false };
}

// ---- Stale -------------------------------------------------------------------

/** Whether the drawn plan is older than a source edit: an edit after the plan
 *  started (so one made while it ran counts too). With no plan there is nothing
 *  to be stale against. */
export function isStale(planStartedAt: number | undefined, lastEditAt: number | undefined): boolean {
  return planStartedAt !== undefined && lastEditAt !== undefined && lastEditAt > planStartedAt;
}

/** Whether a changed file marks the plan stale: a Bynk source file or the manifest
 *  (not under `node_modules` or the build's own `.bynk/`, judged by the part of the
 *  path inside the project `rootPath`, so a project that itself lives under a
 *  `.bynk/` directory is not shut out), or `bynk.schema.lock` when it is not the
 *  echo of a plan run (the diagram's own read-only plan writes and restores it).
 *  `bynk.deploy.lock` is the ledger: the overlay, not staleness. */
export function marksStale(fsPath: string, ownLockEcho: boolean, rootPath?: string): boolean {
  const p = fsPath.replace(/\\/g, "/");
  const root = rootPath?.replace(/\\/g, "/").replace(/\/+$/, "");
  const inside = root !== undefined && isWithin(root, p) ? p.slice(root.length) : p;
  if (/(^|\/)(node_modules|\.bynk)\//.test(inside)) return false;
  const base = p.slice(p.lastIndexOf("/") + 1);
  if (base === "bynk.schema.lock") return !ownLockEcho;
  return base === "bynk.toml" || base.endsWith(".bynk");
}

/** Whether `filePath` is `rootPath` or inside it (a watcher is workspace-wide; the
 *  diagram follows one project). Separator-aware, so `/a/shop` does not hold
 *  `/a/shop-two/x`. */
export function isWithin(rootPath: string, filePath: string): boolean {
  const r = rootPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const f = filePath.replace(/\\/g, "/");
  return f === r || f.startsWith(`${r}/`);
}

// ---- Feeding the overlay -----------------------------------------------------

/** Where the overlay's inputs come from, and in what order. The ledger and groups
 *  are local and fast; the contract diff is a request to the language server, which
 *  may be starting or busy with a first analysis and may never answer. So `quick`
 *  never waits for it (the drift as last known, `null` at first), and `refresh`
 *  does, with only the latest refresh's answer kept. Pure: the reads are injected. */
export class OverlayFeed {
  private seq = 0;
  /** The inputs as last read, or `undefined` before the first. */
  current: OverlayInputs | undefined;

  constructor(
    private readonly readLocal: () => Promise<Pick<OverlayInputs, "groups" | "lock">>,
    private readonly readDrift: (fresh: boolean) => Promise<CdService[] | null>,
  ) {}

  /** The ledger and groups now, with the drift as last known: never waits for the server. */
  async quick(): Promise<OverlayInputs> {
    const local = await this.readLocal();
    return (this.current = { ...local, drift: this.current?.drift ?? null });
  }

  /** Everything, drift included. Resolves to the inputs when this is still the latest
   *  refresh, and to `undefined` when a newer one has started (its answer wins). */
  async refresh(fresh: boolean): Promise<OverlayInputs | undefined> {
    const mine = ++this.seq;
    const [local, drift] = await Promise.all([this.readLocal(), this.readDrift(fresh)]);
    if (mine !== this.seq) return undefined;
    return (this.current = { ...local, drift });
  }

  /** Forget what was read (another project, or the panel closed): an answer still on
   *  its way is dropped too. */
  reset(): void {
    this.seq++;
    this.current = undefined;
  }
}
