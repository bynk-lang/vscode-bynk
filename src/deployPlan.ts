// The dependency-free core of plan-first deploy (#2101): the `bynk deploy
// --dry-run --format json` plan, the argument lists the editor runs, the
// environments recorded in `bynk.deploy.lock`, and the plan view's markup. No
// `vscode` import, so the unit tests compile against it directly (see
// tsconfig.test.json); `deploy.ts` wires it to the editor.
//
// The editor never passes `--yes` (DECISION A: the driver's own prompt is the
// final gate) or `--prune` (DECISION B), and never handles a secret value
// (DECISION C: only a `--secrets-file` path). `deployArgs` is the one place the
// argument list is built, so those three rules are enforced, and tested, here.

import { escapeHtml } from "./escapeHtml";
import { type BundleSize, parseBundleSize, planScope, type WorkerSize } from "./workerSizeCore";
import { parseWorkerAssets, type WorkerAssets } from "./workerAssetsCore";

export interface PlanKv {
  binding: string;
  action: string;
  namespace: string;
}
export interface PlanQueue {
  action: string;
  queue: string;
  /** `consume` or `produce` (bynk v0.874.0 and later): one entry per queue, and
   *  a queue the Worker both consumes and sends to reads `consume`. Absent from
   *  an older plan, where it is not guessed. */
  role?: string;
}
/** One of event delivery's own queues (bynk #3898): `role` is `event delivery`
 *  or `event dead letters`. */
export interface PlanEventQueue {
  action: string;
  queue: string;
  role: string;
}
export interface PlanDurableObject {
  class: string;
  storage: string;
  reconciledBy: string;
  /** The `@jurisdiction` the class is pushed under, when it has one. */
  jurisdiction?: string;
}
/** `declared` (required: an actor's auth secret), `read` (read, but optional),
 *  `supplied` (named by the user), `managed` (an edge key `bynk` mints). */
export interface PlanSecret {
  name: string;
  origin: string;
  action: string;
  /** What the run does if a `keep` secret turns out to be missing (`mint`). The
   *  plan has no value field, and neither does this type: names only. */
  onMissing?: string;
}
export interface PlanForeignService {
  binding: string;
  worker: string;
}
/** What makes a Worker run (bynk v0.874.0 and later, #3786). `routes` and
 *  `customDomains` are filled only from a `[deploy.workers.<key>]` group's own
 *  entry, so an ungrouped context reports none. `workersDev` is absent when the
 *  config leaves it to Wrangler's default: three states, not two. */
export interface PlanTriggers {
  crons: string[];
  routes: string[];
  customDomains: string[];
  workersDev?: boolean;
  /** The queues the Worker consumes, as their account names. */
  queueConsumers: string[];
}
/** A binding of a kind the extension does not model first-class (`r2`, `d1`,
 *  `vectorize`, `hyperdrive`, `ratelimits`, `datasets`, `stored_secrets`,
 *  `ai_search`, `mtls_certificates`, `containers`, or one a later compiler adds):
 *  its list's name, what it is called, its action, and the plan's own other text
 *  fields flattened. A field that could hold a secret value is never copied. */
export interface PlanOtherBinding {
  /** The plan's list name, such as `r2`. */
  kind: string;
  name: string;
  action?: string;
  /** Compiler-supplied free text: escape it (`escapeHtml`, or `textContent`)
   *  wherever it is drawn, never put it in markup as it is. */
  detail: string;
}
export interface ContextPlan {
  worker: string;
  /** `deploy` the first time, `redeploy` after. */
  action: string;
  kv: PlanKv[];
  queues: PlanQueue[];
  durableObjects: PlanDurableObject[];
  secrets: PlanSecret[];
  /** False when the context reads secrets the compiler cannot name, so
   *  `secrets` is not everything it needs. */
  secretsComplete: boolean;
  bindsTo: string[];
  foreignServices: PlanForeignService[];
  /** The contexts the Worker holds (bynk v0.874.0 and later, #3786). */
  contexts?: string[];
  /** What makes the Worker run (bynk v0.874.0 and later); absent from an older plan. */
  triggers?: PlanTriggers;
  /** Event delivery's own queues, when the Worker has any (bynk #3898). */
  eventQueues?: PlanEventQueue[];
  /** Bindings of kinds not modelled above, when there are any. */
  otherBindings?: PlanOtherBinding[];
  /** The bundle `bynk` measured for the Worker (bynk v0.870.0 and later, #3792);
   *  absent when the toolchain does not report it, `wrangler` could not bundle
   *  the Worker, or what it sent was malformed. */
  size?: BundleSize;
  /** The static assets the Worker uploads (bynk v0.902.12 and later, #4965). Absent when
   *  it has none AND from an older plan: the plan cannot tell the two apart. */
  assets?: WorkerAssets;
}
/** An orphan of a kind beyond `kv`, `workers` and `queues` (`r2`, `vectorize`,
 *  `d1`, `hyperdrive`, and later ones): reported only, like every orphan. */
export interface PlanOtherOrphan {
  kind: string;
  worker: string;
  binding?: string;
  /** Compiler-supplied free text: escape it wherever it is drawn. */
  detail: string;
}
export interface PlanOrphans {
  kv: { worker: string; binding?: string }[];
  workers: string[];
  queues: string[];
  /** Orphans of the other kinds, when there are any. */
  other?: PlanOtherOrphan[];
  /** An orphaned Worker group's members, by its script name, when the plan says. */
  workerContexts?: Record<string, string[]>;
}
/** One refusal or warning of a plan (bynk #3797): a stable `code`, the human
 *  `message`, and the flag that overrides a refusal, when one does. Both text
 *  fields are the driver's own and are never reworded. */
export interface PlanEntry {
  code: string;
  message: string;
  override?: string;
  /** The facts the entry is about, flat beside `code` in the plan (bynk's
   *  `subject`: `worker`, `context`, `environment`, `path`, `table`, `capability`,
   *  `capabilities`, `shared`, `from`, …; the keys vary by code). Only strings and
   *  arrays of strings are kept; `code`, `message` and `override` are never subject.
   *  Absent when the entry has none. Compiler-supplied free text: escape it wherever
   *  it is drawn. */
  subject?: Record<string, string | string[]>;
}
export interface DeployPlan {
  environment: string;
  /** Upload order, dependencies first. */
  order: string[];
  contexts: ContextPlan[];
  orphans: PlanOrphans;
  /** Absent from a driver that predates #3797: read as empty. */
  refusals?: PlanEntry[];
  warnings?: PlanEntry[];
  /** The fraction of requests the environment's Workers record a trace for
   *  (`trace_sample`, bynk #3790); absent unless above zero. */
  traceSample?: number;
}

const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

/** The `refusals` or `warnings` list of a plan document: entries with a string
 *  `code` and `message`. A malformed entry is kept as far as it goes (a missing
 *  `code` reads as empty) so a refusal is never dropped for its shape. */
export function parsePlanEntries(v: unknown): PlanEntry[] {
  return arr(v).map((e): PlanEntry => {
    const r = rec(e);
    const subject = parseSubject(r);
    return {
      code: str(r.code),
      message: str(r.message),
      ...(typeof r.override === "string" ? { override: r.override } : {}),
      ...(subject !== undefined ? { subject } : {}),
    };
  });
}

const ENTRY_OWN_KEYS: readonly string[] = ["code", "message", "override"];

/** An entry's subject: every key beside `code`, `message` and `override` whose
 *  value is a string or a list of strings (the rest is dropped, never guessed at).
 *  Undefined when nothing survives. */
function parseSubject(r: Record<string, unknown>): Record<string, string | string[]> | undefined {
  const out: Record<string, string | string[]> = Object.create(null) as Record<string, string | string[]>;
  let any = false;
  for (const [k, v] of Object.entries(r)) {
    if (ENTRY_OWN_KEYS.includes(k)) continue;
    if (typeof v === "string") out[k] = v;
    else if (Array.isArray(v) && v.every((x) => typeof x === "string")) out[k] = [...(v as string[])];
    else continue;
    any = true;
  }
  return any ? { ...out } : undefined;
}

/** The Worker a refusal or warning names: its `worker`, else the Worker of the
 *  plan `model` that holds its `context`; undefined when it names neither or the
 *  context is held by no Worker. Pure; does not read the entry's message. */
export function entryWorker(
  entry: PlanEntry,
  model?: { contexts: readonly { worker: string; contexts?: readonly string[] }[] },
): string | undefined {
  const s = entry.subject;
  if (!s) return undefined;
  if (typeof s.worker === "string" && s.worker !== "") return s.worker;
  if (typeof s.context === "string" && s.context !== "" && model) {
    const holder = model.contexts.find((c) => c.contexts?.includes(s.context as string));
    if (holder) return holder.worker;
  }
  return undefined;
}

/** The lists of a Worker's plan entry that are bindings of a kind this module
 *  does not model first-class: kept as `otherBindings`, never dropped. */
export const OTHER_BINDING_LISTS: readonly string[] = [
  "r2",
  "vectorize",
  "d1",
  "hyperdrive",
  "ratelimits",
  "datasets",
  "stored_secrets",
  "ai_search",
  "mtls_certificates",
  "containers",
];
/** Every other key of a Worker's plan entry that is modelled above, or is
 *  advisory text and not a binding, so it must not read as one. The golden
 *  test over the compiler's `every_kind` plan fails when the compiler adds a key
 *  in none of these lists, so that a new kind is looked at, not silently drawn. */
export const PLAN_CONTEXT_KEYS: readonly string[] = [
  "worker",
  "contexts",
  "triggers",
  "size",
  "kv",
  "queues",
  "event_queues",
  "durable_objects",
  "secrets",
  "secrets_complete",
  "action",
  "binds_to",
  "foreign_services",
  // Advisory lists about a push, not bindings.
  "durable_objects_renamed",
  "durable_objects_deleted",
  "durable_objects_jurisdiction_changed",
  "consumer_detaches",
  "email_addresses",
  "removed_email_addresses",
  "email_unclaimed",
  "email_left_in_place",
];
const ORPHAN_KEYS = ["kv", "workers", "queues", "worker_contexts"];
/** A field whose name says it may hold a secret: never copied into a detail line,
 *  though no list the compiler sends carries one (`Hyperdrive` is "never the
 *  connection string"). */
const SECRETISH = /(^|_)(value|values|token|password|passwd|credentials?|connection_string|api_key|private_key)$/i;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/** One list entry as a line of text: its scalar fields and lists of strings as
 *  `key value`, in the plan's order, leaving out `skip` and any secret-like field. */
function detailOf(r: Record<string, unknown>, skip: readonly string[]): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(r)) {
    if (skip.includes(k) || SECRETISH.test(k)) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") parts.push(`${k} ${String(v)}`);
    else if (Array.isArray(v) && v.every((x) => typeof x === "string") && v.length > 0) {
      // A count and the names, so a long list reads as long (D1 `migrations`).
      parts.push(k === "migrations" ? `${k} ${v.length}: ${v.join(", ")}` : `${k} ${v.join(", ")}`);
    }
  }
  return parts.join(", ");
}

/** What a list entry is called: its binding, else its class, else its name. */
const nameOf = (r: Record<string, unknown>): string => str(r.binding) || str(r.class) || str(r.name);

/** The bindings of a Worker's entry that are of a kind not modelled first-class:
 *  the known lists, then any other list of objects the entry carries, so a kind a
 *  later compiler adds is kept as `other`. */
function otherBindingsOf(r: Record<string, unknown>): PlanOtherBinding[] {
  const out: PlanOtherBinding[] = [];
  const keys = Object.keys(r).filter((k) => OTHER_BINDING_LISTS.includes(k) || !PLAN_CONTEXT_KEYS.includes(k));
  for (const kind of keys) {
    const list = r[kind];
    if (!Array.isArray(list)) continue;
    const known = OTHER_BINDING_LISTS.includes(kind);
    for (const item of list) {
      if (!isObj(item)) continue;
      // An unknown list is a binding only if its entries name one (`binding` or
      // `class`): an advisory list of another shape (`{from, to, …}`) would be a
      // nameless chip. It stays out of the bindings; the golden test is how a new
      // kind is noticed.
      if (!known && typeof item.binding !== "string" && typeof item.class !== "string") continue;
      const action = typeof item.action === "string" ? item.action : undefined;
      out.push({ kind, name: nameOf(item), ...(action !== undefined ? { action } : {}), detail: detailOf(item, ["binding", "class", "action"]) });
    }
  }
  return out;
}

function parseTriggers(v: unknown): PlanTriggers | undefined {
  if (!isObj(v)) return undefined;
  const strings = (x: unknown): string[] => arr(x).filter((s): s is string => typeof s === "string");
  return {
    crons: strings(v.crons),
    routes: strings(v.routes),
    customDomains: strings(v.custom_domains),
    ...(typeof v.workers_dev === "boolean" ? { workersDev: v.workers_dev } : {}),
    queueConsumers: strings(v.queue_consumers),
  };
}

function parseOrphans(v: unknown): PlanOrphans {
  const orphans = rec(v);
  const other: PlanOtherOrphan[] = [];
  for (const kind of Object.keys(orphans).filter((k) => !ORPHAN_KEYS.includes(k))) {
    for (const item of arr(orphans[kind])) {
      if (!isObj(item)) continue;
      other.push({
        kind,
        worker: str(item.worker),
        ...(typeof item.binding === "string" ? { binding: item.binding } : {}),
        detail: detailOf(item, ["worker", "binding"]),
      });
    }
  }
  const wc = rec(orphans.worker_contexts);
  const workerContexts: Record<string, string[]> = {};
  for (const [w, members] of Object.entries(wc)) workerContexts[w] = arr(members).filter((m): m is string => typeof m === "string");
  return {
    kv: arr(orphans.kv).map((k) => {
      const r = rec(k);
      return typeof r.binding === "string" ? { worker: str(r.worker), binding: r.binding } : { worker: str(r.worker) };
    }),
    workers: arr(orphans.workers).map((w) => str(w)),
    queues: arr(orphans.queues).map((q) => str(q)),
    ...(other.length > 0 ? { other } : {}),
    ...(Object.keys(workerContexts).length > 0 ? { workerContexts } : {}),
  };
}

/** Parse the dry-run plan. Lenient: unknown fields are ignored and a missing
 *  list reads as empty, so a driver that adds to the plan does not break the
 *  view. Throws only when the text is not a JSON object with `contexts`. */
export function parseDeployPlan(text: string): DeployPlan {
  const raw = JSON.parse(text) as unknown;
  const o = rec(raw);
  if (!Array.isArray(o.contexts)) throw new Error("not a `bynk deploy` plan (no `contexts`)");
  const refusals = parsePlanEntries(o.refusals);
  const warnings = parsePlanEntries(o.warnings);
  const traceSample = typeof o.trace_sample === "number" && Number.isFinite(o.trace_sample) && o.trace_sample > 0 ? o.trace_sample : undefined;
  return {
    ...(traceSample !== undefined ? { traceSample } : {}),
    ...(refusals.length > 0 ? { refusals } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    environment: str(o.environment, "default"),
    order: arr(o.order).map((w) => str(w)),
    orphans: parseOrphans(o.orphans),
    contexts: o.contexts.map((c): ContextPlan => {
      const r = rec(c);
      const size = parseBundleSize(r.size);
      const assets = parseWorkerAssets(r.assets);
      const triggers = parseTriggers(r.triggers);
      const other = otherBindingsOf(r);
      const eventQueues = arr(r.event_queues).map((q): PlanEventQueue => {
        const x = rec(q);
        return { action: str(x.action), queue: str(x.queue), role: str(x.role) };
      });
      return {
        ...(triggers ? { triggers } : {}),
        ...(eventQueues.length > 0 ? { eventQueues } : {}),
        ...(other.length > 0 ? { otherBindings: other } : {}),
        ...(Array.isArray(r.contexts) ? { contexts: r.contexts.filter((x): x is string => typeof x === "string") } : {}),
        ...(size ? { size } : {}),
        ...(assets ? { assets } : {}),
        worker: str(r.worker),
        action: str(r.action, "deploy"),
        kv: arr(r.kv).map((k) => {
          const x = rec(k);
          return { binding: str(x.binding), action: str(x.action), namespace: str(x.namespace) };
        }),
        queues: arr(r.queues).map((q) => {
          const x = rec(q);
          return typeof x.role === "string"
            ? { action: str(x.action), queue: str(x.queue), role: x.role }
            : { action: str(x.action), queue: str(x.queue) };
        }),
        durableObjects: arr(r.durable_objects).map((d) => {
          const x = rec(d);
          return {
            class: str(x.class),
            storage: str(x.storage),
            reconciledBy: str(x.reconciled_by),
            ...(typeof x.jurisdiction === "string" ? { jurisdiction: x.jurisdiction } : {}),
          };
        }),
        // Names only: a secret is read field by field, so a value the plan never
        // carries could not reach the model even if a later compiler added one.
        secrets: arr(r.secrets).map((s) => {
          const x = rec(s);
          return {
            name: str(x.name),
            origin: str(x.origin),
            action: str(x.action),
            ...(typeof x.on_missing === "string" ? { onMissing: x.on_missing } : {}),
          };
        }),
        secretsComplete: r.secrets_complete !== false,
        bindsTo: arr(r.binds_to).map((w) => str(w)),
        foreignServices: arr(r.foreign_services).map((f) => {
          const x = rec(f);
          return { binding: str(x.binding), worker: str(x.worker) };
        }),
      };
    }),
  };
}

/** What a plan's keys say the `bynk` that printed it could report, read from
 *  the presence of the keys and never from a version number, so a custom
 *  `bynk.bynkPath` is judged by what it printed. */
export interface PlanCapabilities {
  /** Every Worker lists its `contexts`. */
  members: boolean;
  /** Every Worker has a `triggers` object. */
  triggers: boolean;
  /** Every queue entry has a `role`. A plan with no queue entry carries no
   *  evidence either way, so it reads as `members`: both arrived together. */
  queueRoles: boolean;
  /** At least one Worker has a `size`. Absent too when Wrangler could not
   *  bundle, so this is "no size to show", not proof of an old `bynk`. */
  size: boolean;
}

export function planCapabilities(plan: DeployPlan): PlanCapabilities {
  const cs = plan.contexts;
  const members = cs.length > 0 && cs.every((c) => c.contexts !== undefined);
  const queues = cs.flatMap((c) => c.queues);
  return {
    members,
    triggers: cs.length > 0 && cs.every((c) => c.triggers !== undefined),
    queueRoles: queues.length > 0 ? queues.every((q) => q.role !== undefined) : members,
    size: cs.some((c) => c.size !== undefined),
  };
}

/** The Workers of a plan that came with a size, and the names of those that did not. */
export function planSizes(plan: DeployPlan): { measured: WorkerSize[]; unmeasured: string[] } {
  const measured: WorkerSize[] = [];
  const unmeasured: string[] = [];
  for (const c of plan.contexts) {
    if (c.size) measured.push({ worker: c.worker, contexts: c.contexts ?? [], ...c.size });
    else unmeasured.push(c.worker);
  }
  return { measured, unmeasured };
}

/** What a plan run puts in the size history (#226): the scope and the measured Workers, or
 *  `undefined` when nothing is recorded. Only a plan (never a refused, failed or cancelled
 *  run), only one for the whole environment (`planScope`), and only with at least one size.
 *  Shared by every caller that runs a plan: the readiness check, Show Deploy Plan and the
 *  deployment diagram. */
export function sizesToRecord(
  root: string,
  target: { environment: string; context?: string; worker?: string },
  outcome: PlanRunOutcome,
): { scope: string; workers: WorkerSize[] } | undefined {
  if (outcome.kind !== "plan") return undefined;
  const scope = planScope(root, target);
  const { measured } = planSizes(outcome.plan);
  return scope && measured.length > 0 ? { scope, workers: measured } : undefined;
}

/** What a deploy targets. */
export interface DeployTarget {
  environment: string;
  /** One context (dotted or worker-dir form); absent deploys the project.
   *  Never a member of a Worker group: `bynk deploy` refuses it. */
  context?: string;
  /** One Worker by its directory name: a `[deploy.workers.<key>]` group's key,
   *  which deploys the group's members together (`--worker`, bynk v0.636). */
  worker?: string;
  /** A dotenv-style `NAME=value` file. Only its path is handled. */
  secretsFile?: string;
}

/** The backstop for every argument list: the pickers and presets validate
 *  first, so no value can ever read as a flag such as `--yes` whatever the
 *  caller passed. */
function assertNames(target: { environment: string; context?: string; worker?: string }): void {
  if (!validEnvironmentName(target.environment)) {
    throw new Error(`not an environment name: ${JSON.stringify(target.environment)}`);
  }
  if (target.context !== undefined && !validContextName(target.context)) {
    throw new Error(`not a context name: ${JSON.stringify(target.context)}`);
  }
  if (target.worker !== undefined && !validContextName(target.worker)) {
    throw new Error(`not a Worker name: ${JSON.stringify(target.worker)}`);
  }
}

/** The `bynk deploy` argument list: the dry-run plan, or the real deploy. The
 *  two differ only in `--dry-run --format json`, so the deploy runs exactly
 *  what was previewed. Never `--yes`, never `--prune`. */
export function deployArgs(target: DeployTarget, mode: "plan" | "deploy"): string[] {
  assertNames(target);
  const args = ["deploy"];
  if (mode === "plan") args.push("--dry-run", "--format", "json");
  args.push("--env", target.environment);
  if (target.worker) args.push("--worker", target.worker);
  else if (target.context) args.push("--context", target.context);
  if (target.secretsFile) args.push("--secrets-file", target.secretsFile);
  return args;
}

/** The `bynk tail` argument list (#2546): stream a deployed Worker's logs.
 *  Names are checked as in `deployArgs`. */
export function tailArgs(target: { environment: string; context?: string; worker?: string }): string[] {
  assertNames(target);
  const args = ["tail", "--env", target.environment];
  // `bynk tail` has no `--worker` at v0.639.1 (`bynk/src/cli.rs` `Tail`): it
  // selects among the built Worker directories, so a group is named by its key
  // through `--context`, and a member's own name finds no Worker.
  const which = target.worker ?? target.context;
  if (which) args.push("--context", which);
  return args;
}

/** The environments a `bynk.deploy.lock` records (its `[environments.<name>]`
 *  tables), sorted, without duplicates. */
export function lockEnvironments(lockText: string): string[] {
  const names = new Set<string>();
  for (const m of lockText.matchAll(/^\s*\[\[?\s*environments\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))/gm)) {
    names.add(m[1] ?? m[2] ?? m[3]);
  }
  return [...names].filter(validEnvironmentName).sort();
}

/** Whether `name` is a usable environment name. The driver takes any string
 *  for `--env` (it only suffixes resource names with it), so this refuses just
 *  what would misread on the command line: an empty name, whitespace, and a
 *  leading `-`, which would read as a flag (`--env --yes`). */
export function validEnvironmentName(name: string): boolean {
  return /^[^\s-]\S*$/.test(name);
}

/** Whether `name` is a usable `--context` value: a dotted context name
 *  (`commerce.orders`) or its worker-dir form (`commerce-orders`). Never
 *  flag-like, so a preset can't put `--yes` after `--context`. */
export function validContextName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*(?:[.-][A-Za-z0-9_]+)*$/.test(name);
}

/** The shell-free command line a reader would type, for display only. */
export function commandLine(args: string[]): string {
  return ["bynk", ...args.map((a) => (/^[\w./:=@-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`))].join(" ");
}

/** What a dry run came to: a plan to show, a refusal to report, or a
 *  cancellation to drop silently (the user pressed Cancel). */
export type PlanOutcome =
  | { kind: "plan"; plan: DeployPlan; warnings: string }
  | { kind: "failed"; detail: string; refusals?: PlanEntry[]; warnings?: PlanEntry[] }
  | { kind: "cancelled" };

/** An entry as the driver's stderr prints it. */
export const entryLine = (e: PlanEntry): string => {
  const line = e.code ? `${e.code}: ${e.message}` : e.message;
  return e.override ? `${line} (override: ${e.override})` : line;
};

/** The refusals and warnings of a refused run's stdout (#3797: `refusals` lists
 *  why, whether or not the plan was derived), or undefined when the text is not
 *  a JSON object with a non-empty `refusals` list. */
export function parseRefusal(stdout: string): { refusals: PlanEntry[]; warnings: PlanEntry[] } | undefined {
  try {
    const o = rec(JSON.parse(stdout) as unknown);
    const refusals = parsePlanEntries(o.refusals);
    return refusals.length > 0 ? { refusals, warnings: parsePlanEntries(o.warnings) } : undefined;
  } catch {
    return undefined;
  }
}

/** Classify a finished `bynk deploy --dry-run --format json` run. */
export function planOutcome(
  result: { code: number | null; stdout: string; stderr: string },
  cancelled: boolean,
): PlanOutcome {
  if (cancelled) return { kind: "cancelled" };
  if (result.code === 0) {
    try {
      const plan = parseDeployPlan(result.stdout);
      // Fail closed: a plan that lists refusals is never a plan to deploy, even
      // if the exit code said otherwise.
      if (!plan.refusals) return { kind: "plan", plan, warnings: result.stderr };
    } catch {
      /* fall through: report what the driver printed */
    }
  }
  // A refused run prints its document on stdout. It stays a failure, never a
  // plan to deploy, but names each refusal verbatim.
  const refused = parseRefusal(result.stdout);
  if (refused) {
    return {
      kind: "failed",
      // The refusals first, then what the driver printed besides (build errors,
      // hints, an unapproved-requirement note), which the approvals check reads.
      detail: [
        refused.refusals.map(entryLine).join("\n"),
        refused.warnings.length > 0 ? `Warnings:\n${refused.warnings.map(entryLine).join("\n")}` : "",
        result.stderr.trim(),
      ]
        .filter((t) => t !== "")
        .join("\n\n"),
      refusals: refused.refusals,
      ...(refused.warnings.length > 0 ? { warnings: refused.warnings } : {}),
    };
  }
  return { kind: "failed", detail: result.stderr || result.stdout };
}

/** What a dry run came to, for a caller that wants to draw a refused plan. It is
 *  `planOutcome`'s answer, except that a refused run whose stdout also carries a
 *  full plan
 *  is `plan-refused`: the same `detail`, `refusals` and `warnings` as the
 *  `failed` it would have been, and the parsed `plan` beside them. Never a `plan`:
 *  a refused plan is not one to deploy. A caller that does not draw (Deploy…,
 *  the readiness check) keeps calling `planOutcome`, whose answer is unchanged. */
export type PlanRunOutcome =
  | PlanOutcome
  | { kind: "plan-refused"; plan: DeployPlan; detail: string; refusals: PlanEntry[]; warnings?: PlanEntry[] };

/** NOTE: bynk v0.884.8's `--dry-run` never prints a full plan beside a refusal
 *  (its one plan-time refusal is made only on a real deploy), so `plan-refused`
 *  is for a future driver, or a real-deploy one. Today a refused dry run is the
 *  minimal document and comes back `failed`, exactly as from `planOutcome`. */
export function planOutcomeKeepingPlan(
  result: { code: number | null; stdout: string; stderr: string },
  cancelled: boolean,
): PlanRunOutcome {
  const o = planOutcome(result, cancelled);
  if (o.kind !== "failed" || !o.refusals) return o;
  try {
    return { ...o, kind: "plan-refused", refusals: o.refusals, plan: parseDeployPlan(result.stdout) };
  } catch {
    return o; // a refusal document with no plan (the minimal shape)
  }
}

/** The view's state after an attempt: the attempted target only when it
 *  produced a plan. A failed or cancelled refresh (say, after "Choose secrets
 *  file…") keeps the previous target and plan, so the view never shows a
 *  plan for a target it didn't plan. */
export function settledState<S>(previous: S | undefined, attempted: S, outcome: PlanOutcome): S | undefined {
  return outcome.kind === "plan" ? attempted : previous;
}

export interface PlanViewOptions {
  target: DeployTarget;
  /** Offer the Deploy button (Bynk: Deploy…); `false` for Show Deploy Plan. */
  canDeploy: boolean;
  /** Warnings the dry run printed on stderr, shown above the plan. */
  warnings?: string;
  /** #221: the readiness check's verdict, as a line above the plan with a way
   *  into its panel. Absent when the plan was not preceded by the check. */
  readiness?: { line: string; tone: "ready" | "warnings" | "blocked" };
}

const ORIGIN_NOTE: Record<string, string> = {
  declared: "required: give it a value with a secrets file, the environment, or the driver's prompt",
  read: "read by a handler; optional",
  supplied: "named by you",
  managed: "minted by bynk",
};

/** The plan view's body markup. Buttons carry `data-action`, which the host
 *  view's script posts back. Every CLI-supplied string is escaped. */
export function renderPlanHtml(plan: DeployPlan, opts: PlanViewOptions): string {
  const e = escapeHtml;
  const env = e(plan.environment);
  const out: string[] = [];
  out.push(`<header class="env"><h1>Deploy plan: <span class="env-name">${env}</span></h1>`);
  out.push(
    `<p class="scope">${opts.target.context ? `Context <code>${e(opts.target.context)}</code> only` : "Whole project"}` +
      (opts.target.secretsFile ? `, secrets from <code>${e(opts.target.secretsFile)}</code>` : "") +
      `</p></header>`,
  );
  if (opts.readiness) {
    out.push(
      `<p class="readiness ${opts.readiness.tone}">${e(opts.readiness.line)} ` +
        `<button class="link" data-action="readiness">Check Deploy Readiness</button></p>`,
    );
  }
  const warningText = [opts.warnings?.trim() ?? "", ...(plan.warnings ?? []).map(entryLine)].filter((t) => t !== "").join("\n");
  if (warningText) {
    out.push(`<section class="warnings"><h2>Warnings</h2><pre>${e(warningText)}</pre></section>`);
  }
  if (plan.order.length > 0) {
    out.push(
      `<section><h2>Order</h2><ol class="order">${plan.order.map((w) => `<li><code>${e(w)}</code></li>`).join("")}</ol></section>`,
    );
  }
  const orphanCount = plan.orphans.kv.length + plan.orphans.workers.length + plan.orphans.queues.length;
  if (orphanCount > 0) {
    const items = [
      ...plan.orphans.workers.map((w) => `<li>Worker <code>${e(w)}</code></li>`),
      ...plan.orphans.kv.map(
        (k) => `<li>KV namespace <code>${e(k.binding ?? "KV")}</code> of <code>${e(k.worker)}</code></li>`,
      ),
      ...plan.orphans.queues.map((q) => `<li>Queue <code>${e(q)}</code></li>`),
    ];
    out.push(
      `<section class="orphans"><h2>Orphans</h2><p>Recorded in <code>bynk.deploy.lock</code> but no longer declared. This deploy leaves them in place. To delete the KV namespaces and queues, run <code>bynk deploy --env ${env} --prune</code> in a terminal.</p><ul>${items.join("")}</ul></section>`,
    );
  }
  for (const c of plan.contexts) {
    const rows: string[] = [];
    for (const k of c.kv) rows.push(row(k.action, `KV <code>${e(k.binding)}</code> → <code>${e(k.namespace)}</code>`));
    for (const q of c.queues) rows.push(row(q.action, `queue <code>${e(q.queue)}</code>`));
    for (const d of c.durableObjects) {
      rows.push(row("advisory", `Durable Object <code>${e(d.class)}</code> (${e(d.storage)}; reconciled by ${e(d.reconciledBy)})`));
    }
    for (const s of c.secrets) {
      const note = ORIGIN_NOTE[s.origin] ?? s.origin;
      rows.push(
        row(s.action, `secret <code>${e(s.name)}</code> <span class="origin">${e(note)}</span>`, s.origin === "declared" ? "required" : ""),
      );
    }
    for (const f of c.foreignServices) {
      rows.push(row("bind", `foreign Worker <code>${e(f.worker)}</code> as <code>${e(f.binding)}</code> (not created by bynk)`));
    }
    if (c.bindsTo.length > 0) {
      rows.push(row("bind", `calls ${c.bindsTo.map((w) => `<code>${e(w)}</code>`).join(", ")}`));
    }
    const incomplete = c.secretsComplete
      ? ""
      : `<p class="incomplete">This context also reads secrets the compiler cannot name, so the list above is not everything it needs. Pass them with a secrets file.</p>`;
    out.push(
      `<section class="context"><h2><span class="action">${e(c.action)}</span> <code>${e(c.worker)}</code></h2><ul class="rows">${rows.join("")}</ul>${incomplete}</section>`,
    );
  }
  const buttons: string[] = [];
  if (opts.canDeploy) {
    buttons.push(`<button class="primary" data-action="deploy">Deploy to ${env}…</button>`);
  }
  buttons.push(`<button data-action="secretsFile">Choose secrets file…</button>`);
  buttons.push(`<button data-action="refresh">Refresh plan</button>`);
  out.push(`<footer class="actions">${buttons.join("")}</footer>`);
  if (opts.canDeploy) {
    out.push(
      `<p class="note">Deploy runs <code>${e(commandLine(deployArgs(opts.target, "deploy")))}</code> in a terminal. <code>bynk</code> asks you to confirm before it creates anything or publishes a Worker.</p>`,
    );
  }
  return out.join("\n");
}

function row(action: string, body: string, cls = ""): string {
  return `<li class="${cls}"><span class="action">${escapeHtml(action)}</span> ${body}</li>`;
}

export const PLAN_CSS = `
  .env { border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 12px; }
  .env-name { color: var(--vscode-editorWarning-foreground); }
  .action { display: inline-block; min-width: 6em; font-family: var(--vscode-editor-font-family); opacity: 0.8; }
  ul.rows { list-style: none; padding-left: 0; }
  ul.rows li { margin: 2px 0; }
  li.required { color: var(--vscode-editorWarning-foreground); }
  .origin { opacity: 0.75; font-size: 0.9em; }
  .orphans, .warnings, .incomplete { border-left: 3px solid var(--vscode-editorWarning-foreground); padding-left: 8px; }
  .warnings pre { white-space: pre-wrap; }
  footer.actions { margin-top: 16px; display: flex; gap: 8px; flex-wrap: wrap; }
  button { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: none; padding: 4px 12px; cursor: pointer; }
  button.primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  .note { opacity: 0.8; }
  .readiness { border-left: 3px solid var(--vscode-testing-iconPassed, var(--vscode-charts-green)); padding-left: 8px; }
  .readiness.warnings { border-left-color: var(--vscode-editorWarning-foreground); }
  .readiness.blocked { border-left-color: var(--vscode-errorForeground); }
  button.link { background: none; color: var(--vscode-textLink-foreground); padding: 0; text-decoration: underline; }
`;
