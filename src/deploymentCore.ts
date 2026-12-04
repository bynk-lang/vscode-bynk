// The data model of the deployment diagram (#219, slice 1: docs/design/
// deployment-diagram.md, sections 2 to 4): a list of Workers, each with typed
// bindings and triggers, the edges between them, the orphans, and what the plan
// refused or warned about. Pure and total: no `vscode` import, no Node import,
// so the web bundle can carry it (the web build offers no diagram, but the core
// stays portable).
//
// Every fact comes from the plan or from `[deploy.workers.<key>]` groups in
// `bynk.toml`; nothing is guessed. Where the plan lacks a fact (an older `bynk`),
// `capabilities` says so and the field stays absent, never invented.
//
// Secrets are names only. The plan has no value field, `parseDeployPlan` reads a
// secret field by field, and `Binding` has no value-like field, so none can reach
// the model, the drawing or an export.

import {
  type DeployPlan,
  type PlanCapabilities,
  type PlanEntry,
  type ContextPlan,
  planCapabilities,
} from "./deployPlan";
import type { BundleSize } from "./workerSizeCore";
import type { WorkerAssets } from "./workerAssetsCore";
import { scriptName, type WorkerGroup } from "./workerGroups";

/** The first `bynk` release whose plan reports each Worker's contexts, triggers
 *  and queue roles (bynk-lang/bynk#3786), from the compiler's release notes
 *  (`reference/releases/v0-874-0`: "`bynk deploy --plan` reports each Worker's
 *  contexts and triggers … and each queue's role"). */
export const MEMBERS_MIN_BYNK = "v0.874.0";
/** The first release whose plan reports each Worker bundle's size
 *  (bynk-lang/bynk#3792; `v0-870-0`: "`bynk deploy --plan --format json` report[s]
 *  each Worker bundle's raw and gzip sizes"). */
export const SIZE_MIN_BYNK = "v0.870.0";

/** The message for a plan too old to draw, or `undefined` when it can be drawn.
 *  Nothing partial is shown: a Worker without its contexts is the misleading
 *  picture the design rules out. `found` is the `bynk` version when the caller
 *  knows it. */
export function diagramUnavailableMessage(caps: PlanCapabilities, found?: string): string | undefined {
  if (caps.members && caps.triggers) return undefined;
  return (
    `Show Deployment Diagram needs bynk ${MEMBERS_MIN_BYNK} or later (the plan reports each Worker's contexts and triggers)` +
    (found ? `; this is ${found}` : "") +
    `. Update the bynk toolchain, or point bynk.bynkPath at a newer bynk.`
  );
}

/** Why a Worker has no size badge. Sizes are also absent when Wrangler could not
 *  bundle, so this is a note, never an error. */
export function sizeUnavailableNote(caps: PlanCapabilities): string {
  return caps.size
    ? "No size: bynk could not bundle this Worker (see the plan's warnings)."
    : `No size: needs bynk ${SIZE_MIN_BYNK} or later, and an installed Wrangler.`;
}

export type BindingKind = "kv" | "do" | "queue" | "secret" | "service" | "foreign" | "r2" | "d1" | "other";

/** A resource, queue, secret name or service binding on a Worker. */
export interface Binding {
  kind: BindingKind;
  /** KV binding, Durable Object class, queue, secret or target Worker; for
   *  `other`, what the plan calls it. */
  name: string;
  /** The plan's own `action` (`create`, `reuse`, `set`, `keep`, …), when it has one. */
  action?: string;
  /** A queue's `consume` or `produce` (or an event queue's own role); absent
   *  when the plan carries none. */
  role?: string;
  /** A secret's origin (`declared`, `supplied`, `managed`, or one a later
   *  compiler adds): kept as the plan's text. */
  origin?: string;
  /** For `other`, the plan's list name (`r2`, `d1`, …). */
  list?: string;
  /** The remaining plan text, flattened, for a tooltip. */
  detail: string;
}

export interface Trigger {
  kind: "cron" | "route" | "domain" | "workersDev";
  text: string;
}

export interface DeployWorker {
  /** The deployed Worker name, environment-qualified: the key every source shares. */
  id: string;
  /** 1-based position in the upload order, when the plan lists it. */
  uploadOrder?: number;
  /** The `[deploy.workers.<key>]` group, when one holds exactly these members.
   *  A group of one context is a group; the plan alone could not say so. */
  group?: { key: string; scriptName: string };
  /** `deploy` the first time, `redeploy` after. There is no Worker-level create
   *  or delete: deletion appears only as an orphan. */
  action: string;
  /** The contexts the Worker holds, in manifest order. */
  contexts: string[];
  bindings: Binding[];
  triggers: Trigger[];
  /** False when the Worker reads secrets the compiler cannot name: the secret
   *  list is not everything it needs, and the drawing must say so. */
  secretsComplete: boolean;
  /** Typed, optional extensions; later issues add facets, not fields. */
  facets: Facets;
}

/** One Worker's live and rollback target versions, as `bynk revert --dry-run`
 *  reports them (#222). Text from the CLI, shown as text. */
export interface WorkerVersions {
  live: string;
  target?: string;
}

/** The typed, optional facets a Worker node can carry (design 3.3). `size` is plan
 *  data; `versions` arrives from an overlay (`deploymentFacetsCore.ts`). #223 adds
 *  its error count here later. */
export interface Facets {
  size?: BundleSize;
  /** The Worker's static assets, from the plan; absent is unknown or none, never "no assets". */
  assets?: WorkerAssets;
  versions?: WorkerVersions;
  /** #226: the change in `size.rawBytes` since the measurement before; an overlay's, from the
   *  size history (`sizeTrendFacets`). Absent when there is no earlier measurement. */
  sizeTrend?: number;
}

export interface DeployEdge {
  from: string;
  to: string;
  /** `service`: `from` calls `to` through a Service Binding. `queue`: `from`
   *  sends to a queue `to` consumes. */
  kind: "service" | "queue";
  /** The queue's name for a queue edge; empty for a service binding. */
  label: string;
}

/** A ledger entry the environment no longer declares. Reported only: the
 *  extension never passes `--prune`. Never connected to anything. */
export interface DeployOrphan {
  /** `worker`, `kv`, `queue`, or the plan's list name (`r2`, `d1`, …). */
  kind: string;
  name: string;
  /** The Worker it belonged to, when the plan says. */
  worker?: string;
  /** An orphaned group's members, when the plan says. */
  contexts?: string[];
  detail: string;
}

export interface DeploymentModel {
  environment: string;
  /** Upload order, dependencies first. */
  order: string[];
  capabilities: PlanCapabilities;
  workers: DeployWorker[];
  edges: DeployEdge[];
  orphans: DeployOrphan[];
  refusals: PlanEntry[];
  warnings: PlanEntry[];
  /** The fraction of requests recorded as traces, when the environment samples. */
  traceSample?: number;
  /** `plan`: drawn from a plan. `skeleton`: the groups and the ledger before any
   *  plan (#266): Workers and their contexts only. */
  source: "plan" | "skeleton";
}

const sameMembers = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && [...a].sort().join("\n") === [...b].sort().join("\n");

/** The group that holds exactly `members`: the manifest says a Worker is a
 *  group, the plan says what it holds, and the two must agree. A group whose
 *  members differ from the plan's (the manifest changed since the plan, say) is
 *  not claimed for the Worker. */
function groupOf(members: readonly string[], groups: readonly WorkerGroup[]): DeployWorker["group"] {
  const g = groups.find((x) => sameMembers(x.contexts, members));
  return g ? { key: g.key, scriptName: scriptName(g) } : undefined;
}

/** The binding lists that have a chip of their own; any other list is a generic
 *  chip. The one place that says so (#269). */
export function ownChipKind(list: string): "r2" | "d1" | undefined {
  return list === "r2" || list === "d1" ? list : undefined;
}

function bindingsOf(c: ContextPlan, byWorker: ReadonlySet<string>): Binding[] {
  const out: Binding[] = [];
  for (const k of c.kv) out.push({ kind: "kv", name: k.binding, action: k.action, detail: k.namespace });
  for (const d of c.durableObjects) {
    out.push({
      kind: "do",
      name: d.class,
      detail: [d.storage, d.jurisdiction ? `jurisdiction ${d.jurisdiction}` : "", d.reconciledBy ? `reconciled by ${d.reconciledBy}` : ""]
        .filter((x) => x !== "")
        .join(", "),
    });
  }
  for (const q of c.queues) {
    out.push({ kind: "queue", name: q.queue, action: q.action, ...(q.role !== undefined ? { role: q.role } : {}), detail: "" });
  }
  for (const q of c.eventQueues ?? []) out.push({ kind: "queue", name: q.queue, action: q.action, role: q.role, detail: "event delivery" });
  for (const s of c.secrets) {
    out.push({
      kind: "secret",
      name: s.name,
      action: s.action,
      origin: s.origin,
      detail: s.onMissing ? `${s.origin}; ${s.onMissing} if missing` : s.origin,
    });
  }
  for (const w of c.bindsTo) out.push({ kind: "service", name: w, detail: byWorker.has(w) ? "" : "not in this plan" });
  for (const f of c.foreignServices) {
    out.push({ kind: "foreign", name: f.worker, detail: `as ${f.binding}; not created by bynk` });
  }
  for (const o of c.otherBindings ?? []) {
    // R2 and D1 have their own chips (#269); the plan's `r2` and `d1` lists name them.
    const own = ownChipKind(o.kind);
    if (own) {
      out.push({ kind: own, name: o.name, ...(o.action !== undefined ? { action: o.action } : {}), detail: o.detail });
      continue;
    }
    out.push({ kind: "other", name: o.name, ...(o.action !== undefined ? { action: o.action } : {}), list: o.kind, detail: o.detail });
  }
  return out;
}

function triggersOf(c: ContextPlan): Trigger[] {
  const t = c.triggers;
  if (!t) return [];
  return [
    ...t.crons.map((text): Trigger => ({ kind: "cron", text })),
    ...t.routes.map((text): Trigger => ({ kind: "route", text })),
    ...t.customDomains.map((text): Trigger => ({ kind: "domain", text })),
    // Absent is Wrangler's default: no entry, not "off".
    ...(t.workersDev !== undefined ? [{ kind: "workersDev", text: t.workersDev ? "on" : "off" } as Trigger] : []),
  ];
}

/** The model of a plan. Pure and total: any `DeployPlan` yields a model, and an
 *  old plan yields `capabilities` all false with the facts it lacks absent.
 *  `groups` are the manifest's `[deploy.workers.<key>]` groups. */
export function buildDeploymentModel(plan: DeployPlan, groups: readonly WorkerGroup[] = []): DeploymentModel {
  const capabilities = planCapabilities(plan);
  const ids = new Set(plan.contexts.map((c) => c.worker));
  const position = new Map(plan.order.map((w, i) => [w, i + 1] as const));

  const workers = plan.contexts.map((c): DeployWorker => {
    const members = c.contexts ?? [];
    const group = members.length > 0 ? groupOf(members, groups) : undefined;
    const uploadOrder = position.get(c.worker);
    return {
      id: c.worker,
      ...(uploadOrder !== undefined ? { uploadOrder } : {}),
      ...(group ? { group } : {}),
      action: c.action,
      contexts: members,
      bindings: bindingsOf(c, ids),
      triggers: triggersOf(c),
      secretsComplete: c.secretsComplete,
      facets: { ...(c.size ? { size: c.size } : {}), ...(c.assets ? { assets: c.assets } : {}) },
    };
  });

  const edges: DeployEdge[] = [];
  for (const c of plan.contexts) {
    for (const to of c.bindsTo) if (ids.has(to)) edges.push({ from: c.worker, to, kind: "service", label: "" });
  }
  // A queue edge needs the roles: with none there is no arrow rather than a guess.
  if (capabilities.queueRoles) {
    for (const p of plan.contexts) {
      for (const pq of p.queues.filter((q) => q.role === "produce")) {
        for (const k of plan.contexts) {
          if (k.worker === p.worker) continue;
          if (k.queues.some((q) => q.queue === pq.queue && q.role === "consume")) {
            edges.push({ from: p.worker, to: k.worker, kind: "queue", label: pq.queue });
          }
        }
      }
    }
  }

  const o = plan.orphans;
  const orphans: DeployOrphan[] = [
    ...o.workers.map((name): DeployOrphan => {
      const contexts = o.workerContexts?.[name];
      return { kind: "worker", name, ...(contexts ? { contexts } : {}), detail: "" };
    }),
    ...o.kv.map((k): DeployOrphan => ({ kind: "kv", name: k.binding ?? "KV", worker: k.worker, detail: "" })),
    ...o.queues.map((name): DeployOrphan => ({ kind: "queue", name, detail: "" })),
    ...(o.other ?? []).map(
      (x): DeployOrphan => ({ kind: x.kind, name: x.binding ?? x.detail, worker: x.worker, detail: x.detail }),
    ),
  ];

  return {
    environment: plan.environment,
    order: [...plan.order],
    capabilities,
    workers,
    edges,
    orphans,
    refusals: [...(plan.refusals ?? [])],
    warnings: [...(plan.warnings ?? [])],
    ...(plan.traceSample !== undefined ? { traceSample: plan.traceSample } : {}),
    source: "plan",
  };
}
