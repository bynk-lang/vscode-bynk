// #264, slice 1 of the deployment diagram (#219): the plan parser's additions and
// the pure data model (src/deploymentCore.ts). No UI yet.
//
// Where the fixtures come from (test/fixtures/deploy-plan-*.json):
//  - deploy-plan-v0884.json, deploy-plan-v0884-no-size.json and
//    deploy-plan-refusal-minimal.json are the REAL output of `bynk` v0.884.8 for
//    test/fixtures/deploy-plan-project (`bynk deploy --dry-run --format json
//    --env staging`); the first with Wrangler installed in the project, the
//    second without it (so no sizes), the third after breaking the manifest.
//  - deploy-plan-every-kind.json is the compiler's own golden plan at tag v0.884.8
//    (`bynk/src/deploy/fixtures/every_kind.plan.json`, its `default` document),
//    byte for byte: every binding kind and orphan kind the compiler prints.
//  - deploy-plan.json is the older plan this repository already carried, from a
//    `bynk` before #3786: the "old CLI" case.
// The one derived document is the refused-with-a-plan one, built below from two of
// the real ones: v0.884.8's `--dry-run` never prints a full plan beside a refusal
// (its plan-time refusal needs a real deploy), so the shape cannot be captured.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import {
  OTHER_BINDING_LISTS,
  PLAN_CONTEXT_KEYS,
  parseDeployPlan,
  planCapabilities,
  planOutcome,
  planOutcomeKeepingPlan,
  type DeployPlan,
} from "../../src/deployPlan";
import {
  MEMBERS_MIN_BYNK,
  SIZE_MIN_BYNK,
  buildDeploymentModel,
  diagramUnavailableMessage,
  sizeUnavailableNote,
} from "../../src/deploymentCore";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
const text = (name: string): string => fs.readFileSync(path.join(FIX, name), "utf8");
const json = (name: string): Record<string, unknown> => JSON.parse(text(name)) as Record<string, unknown>;

const FULL = text("deploy-plan-v0884.json");
const NO_SIZE = text("deploy-plan-v0884-no-size.json");
const EVERY_KIND = text("deploy-plan-every-kind.json");
const OLD = text("deploy-plan.json");
const REFUSAL_MINIMAL = text("deploy-plan-refusal-minimal.json");

const worker = (plan: DeployPlan, id: string) => {
  const w = buildDeploymentModel(plan).workers.find((x) => x.id === id);
  assert.ok(w, `a Worker ${id}`);
  return w;
};

describe("parseDeployPlan: a v0.884.8 plan (#264)", () => {
  const plan = parseDeployPlan(FULL);

  it("reads each Worker's members, triggers, queue roles and size", () => {
    const core = plan.contexts.find((c) => c.worker === "core-staging");
    const pay = plan.contexts.find((c) => c.worker === "shop-payment-staging");
    assert.deepStrictEqual(core?.contexts, ["shop.orders", "shop.catalogue"]);
    assert.deepStrictEqual(core?.triggers, { crons: [], routes: ["shop.example.com/*"], customDomains: [], queueConsumers: [] });
    assert.deepStrictEqual(pay?.triggers?.crons, ["0 2 * * *"]);
    assert.deepStrictEqual(pay?.triggers?.queueConsumers, ["payment-intake-staging"]);
    assert.deepStrictEqual(pay?.queues, [{ action: "create", queue: "payment-intake-staging", role: "consume" }]);
    assert.ok((pay?.size?.rawBytes ?? 0) > 0);
    assert.ok((pay?.size?.gzipBytes ?? 0) > 0);
    assert.ok((pay?.size?.largestModules.length ?? 0) > 0);
  });

  it("reads the environment's trace sample", () => {
    assert.strictEqual(plan.traceSample, 0.1);
  });

  it("reads every capability from the keys", () => {
    assert.deepStrictEqual(planCapabilities(plan), { members: true, triggers: true, queueRoles: true, size: true });
  });

  it("has no size, and says so, when Wrangler could not bundle", () => {
    const p = parseDeployPlan(NO_SIZE);
    assert.deepStrictEqual(planCapabilities(p), { members: true, triggers: true, queueRoles: true, size: false });
    assert.ok(p.contexts.every((c) => c.size === undefined));
  });
});

describe("parseDeployPlan: an older plan (#264)", () => {
  it("yields every capability false and throws nothing", () => {
    const plan = parseDeployPlan(OLD);
    assert.deepStrictEqual(planCapabilities(plan), { members: false, triggers: false, queueRoles: false, size: false });
    assert.strictEqual(plan.traceSample, undefined);
    assert.ok(plan.contexts.every((c) => c.triggers === undefined && c.contexts === undefined));
    assert.ok(plan.contexts.flatMap((c) => c.queues).every((q) => q.role === undefined));
  });

  it("builds a model from it, without inventing members, triggers or roles", () => {
    const model = buildDeploymentModel(parseDeployPlan(OLD));
    assert.ok(model.workers.length > 0);
    for (const w of model.workers) {
      assert.deepStrictEqual(w.contexts, []);
      assert.deepStrictEqual(w.triggers, []);
      assert.deepStrictEqual(w.facets, {});
      assert.ok(w.bindings.filter((b) => b.kind === "queue").every((b) => b.role === undefined));
    }
    assert.ok(model.edges.every((e) => e.kind !== "queue"));
  });

  it("says which bynk is needed, once, and draws nothing partial", () => {
    const caps = planCapabilities(parseDeployPlan(OLD));
    const message = diagramUnavailableMessage(caps, "v0.700.0");
    assert.match(message ?? "", new RegExp(`needs bynk ${MEMBERS_MIN_BYNK.replace(/\./g, "\\.")} or later`));
    assert.match(message ?? "", /this is v0\.700\.0/);
    assert.strictEqual(diagramUnavailableMessage(planCapabilities(parseDeployPlan(FULL))), undefined);
  });

  it("names the release for sizes, which Wrangler's absence also explains", () => {
    assert.match(sizeUnavailableNote({ members: true, triggers: true, queueRoles: true, size: false }), new RegExp(SIZE_MIN_BYNK.replace(/\./g, "\\.")));
    assert.match(sizeUnavailableNote({ members: true, triggers: true, queueRoles: true, size: true }), /warnings/);
  });

  it("records the releases from the compiler's release notes", () => {
    assert.strictEqual(MEMBERS_MIN_BYNK, "v0.874.0");
    assert.strictEqual(SIZE_MIN_BYNK, "v0.870.0");
  });
});

describe("parseDeployPlan: every kind the compiler prints (#264)", () => {
  const raw = json("deploy-plan-every-kind.json") as { contexts: Record<string, unknown>[]; orphans: Record<string, unknown> };
  const plan = parseDeployPlan(EVERY_KIND);

  it("keeps the binding kinds it does not model as `other`, by their list", () => {
    const shop = plan.contexts.find((c) => c.worker === "shop");
    const lists = new Set(shop?.otherBindings?.map((b) => b.kind));
    for (const kind of ["r2", "vectorize", "d1", "hyperdrive", "ratelimits", "datasets", "stored_secrets", "ai_search", "mtls_certificates", "containers"]) {
      assert.ok(lists.has(kind), `${kind} is kept`);
    }
    const r2 = shop?.otherBindings?.find((b) => b.kind === "r2" && b.name === "R2_ARCHIVE");
    assert.strictEqual(r2?.action, "recreate");
    assert.match(r2?.detail ?? "", /bucket shop-archive/);
    assert.match(r2?.detail ?? "", /jurisdiction eu/);
  });

  it("keeps every entry of every known list, whatever field names it", () => {
    for (const rawCtx of raw.contexts) {
      const parsed = plan.contexts.find((c) => c.worker === rawCtx.worker);
      for (const kind of OTHER_BINDING_LISTS) {
        const entries = (rawCtx[kind] as unknown[] | undefined) ?? [];
        assert.strictEqual(parsed?.otherBindings?.filter((b) => b.kind === kind).length ?? 0, entries.length, `${rawCtx.worker}.${kind}`);
      }
    }
  });

  it("keeps orphans beyond kv, workers and queues, and an orphaned group's members", () => {
    const kinds = new Set(plan.orphans.other?.map((o) => o.kind));
    assert.deepStrictEqual([...kinds].sort(), ["d1", "hyperdrive", "r2", "vectorize"]);
    assert.deepStrictEqual(plan.orphans.workerContexts, { "gone-core": ["gone", "gone.admin"] });
  });

  it("reads a Durable Object's jurisdiction when it has one", () => {
    const withJ = parseDeployPlan(JSON.stringify({ environment: "e", contexts: [{ worker: "w", durable_objects: [{ class: "A", storage: "sqlite", reconciled_by: "Cloudflare", jurisdiction: "eu" }, { class: "B", storage: "sqlite", reconciled_by: "Cloudflare" }] }] }));
    assert.deepStrictEqual(withJ.contexts[0].durableObjects.map((d) => d.jurisdiction), ["eu", undefined]);
  });

  // The golden test of open question 7: a key the compiler adds that the model
  // does not know fails here, so that someone looks at it.
  const unknownKeys = (c: Record<string, unknown>): string[] => {
    const known = new Set([...PLAN_CONTEXT_KEYS, ...OTHER_BINDING_LISTS]);
    return Object.keys(c).filter((k) => !known.has(k));
  };

  it("flags a Worker key that is in no list, even one the parser skips as no binding", () => {
    // `renames` has no `binding`/`class`, so the parser leaves it out of the bindings;
    // the golden check below is what makes someone look at it.
    assert.deepStrictEqual(unknownKeys({ worker: "w", r2: [], renames: [{ from: "a", to: "b" }], frobnicators: [] }), ["renames", "frobnicators"]);
  });

  it("knows every key the compiler prints for a Worker, and for the orphans", () => {
    for (const c of raw.contexts) {
      assert.deepStrictEqual(unknownKeys(c), [], "a new key on a Worker's plan");
    }
    const knownOrphans = new Set(["kv", "workers", "queues", "worker_contexts", "r2", "vectorize", "d1", "hyperdrive"]);
    for (const key of Object.keys(raw.orphans)) assert.ok(knownOrphans.has(key), `a new orphan kind: ${key}`);
    for (const key of Object.keys(raw).filter((k) => !["environment", "refusals", "warnings", "orphans", "order", "contexts", "trace_sample", "shared_with_default", "moves"].includes(k))) {
      assert.fail(`a new top-level key: ${key}`);
    }
  });
});

describe("parseDeployPlan: odd documents (#264)", () => {
  const odd = (context: object, top: object = {}): DeployPlan =>
    parseDeployPlan(JSON.stringify({ environment: "e", contexts: [{ worker: "w", ...context }], ...top }));

  it("keeps an unknown binding list as `other`, and an unknown field harms nothing", () => {
    const plan = odd({ frobnicators: [{ binding: "FROB", action: "create", colour: "red", sizes: ["a", "b"] }], mystery: 7, nested: { a: 1 } }, { future: true });
    assert.deepStrictEqual(plan.contexts[0].otherBindings, [{ kind: "frobnicators", name: "FROB", action: "create", detail: "colour red, sizes a, b" }]);
    const w = worker(plan, "w");
    assert.deepStrictEqual(w.bindings.filter((b) => b.kind === "other").map((b) => [b.name, b.list]), [["FROB", "frobnicators"]]);
  });

  it("leaves an unknown advisory list, whose entries name no binding, out of the bindings", () => {
    const plan = odd({ renames: [{ from: "A", to: "B", already_applied: true }], frobnicators: [{ binding: "F" }, { colour: "red" }], classes: [{ class: "C" }] });
    assert.deepStrictEqual(plan.contexts[0].otherBindings?.map((b) => [b.kind, b.name]), [["frobnicators", "F"], ["classes", "C"]]);
    assert.ok(odd({ renames: [{ from: "A", to: "B" }] }).contexts[0].otherBindings === undefined);
    // A known list is kept whatever its entries hold.
    assert.strictEqual(odd({ r2: [{ bucket: "b" }] }).contexts[0].otherBindings?.length, 1);
  });

  it("never copies a field that could hold a secret value into a detail", () => {
    const plan = odd({ frobnicators: [{ binding: "F", value: "hunter2", api_key: "k", connection_string: "postgres://u:p@h", token: "t", note: "ok" }] });
    const detail = plan.contexts[0].otherBindings?.[0].detail;
    assert.strictEqual(detail, "note ok");
    assert.ok(!JSON.stringify(buildDeploymentModel(plan)).includes("hunter2"));
  });

  it("reads a secret by its names only: a value the plan never carries cannot reach the model", () => {
    const plan = odd({ secrets: [{ name: "STRIPE_KEY", origin: "supplied", action: "set", value: "sk_live_123", secret: "sk_live_456", on_missing: "mint" }] });
    assert.deepStrictEqual(plan.contexts[0].secrets, [{ name: "STRIPE_KEY", origin: "supplied", action: "set", onMissing: "mint" }]);
    const model = buildDeploymentModel(plan);
    const s = model.workers[0].bindings.find((b) => b.kind === "secret");
    assert.deepStrictEqual(Object.keys(s ?? {}).sort(), ["action", "detail", "kind", "name", "origin"]);
    assert.ok(!JSON.stringify(model).includes("sk_live"));
  });

  it("no field of the whole model, for every fixture, is named like a secret value", () => {
    const names = new Set<string>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") {
        for (const [k, x] of Object.entries(v)) {
          names.add(k);
          walk(x);
        }
      }
    };
    for (const t of [FULL, NO_SIZE, EVERY_KIND, OLD]) walk(buildDeploymentModel(parseDeployPlan(t)));
    for (const n of names) assert.ok(!/^(value|values|token|password|credential|credentials|secretValue)$/i.test(n), `a value-like field: ${n}`);
  });

  it("reads event queues, a queue without a role, and a non-boolean workers_dev", () => {
    const plan = odd({
      event_queues: [{ action: "create", queue: "ev-q", role: "event delivery" }, { action: "create", queue: "ev-dlq", role: "event dead letters" }],
      queues: [{ action: "reuse", queue: "q", role: 5 }],
      triggers: { crons: ["* * * * *", 7], routes: [], custom_domains: [], workers_dev: "yes", queue_consumers: [] },
    });
    assert.deepStrictEqual(plan.contexts[0].eventQueues?.map((q) => q.role), ["event delivery", "event dead letters"]);
    assert.strictEqual(plan.contexts[0].queues[0].role, undefined);
    assert.deepStrictEqual(plan.contexts[0].triggers, { crons: ["* * * * *"], routes: [], customDomains: [], queueConsumers: [] });
    const w = worker(plan, "w");
    assert.deepStrictEqual(w.bindings.filter((b) => b.kind === "queue").map((b) => b.name), ["q", "ev-q", "ev-dlq"]);
  });

  it("reads workers_dev as three states", () => {
    const state = (workers_dev?: boolean) =>
      worker(odd({ triggers: { crons: [], routes: [], custom_domains: [], queue_consumers: [], ...(workers_dev === undefined ? {} : { workers_dev }) } }), "w").triggers;
    assert.deepStrictEqual(state(true), [{ kind: "workersDev", text: "on" }]);
    assert.deepStrictEqual(state(false), [{ kind: "workersDev", text: "off" }]);
    assert.deepStrictEqual(state(undefined), []);
  });

  it("drops a trace sample that is not above zero or not a number", () => {
    for (const bad of [0, -1, "0.1", null, Number.NaN]) assert.strictEqual(odd({}, { trace_sample: bad }).traceSample, undefined);
    assert.strictEqual(odd({}, { trace_sample: 0.25 }).traceSample, 0.25);
  });

  it("is lenient about a Worker with nothing in it, and still throws for text that is not a plan", () => {
    assert.doesNotThrow(() => parseDeployPlan(JSON.stringify({ contexts: [{}, 3, null] })));
    assert.deepStrictEqual(planCapabilities(parseDeployPlan(JSON.stringify({ contexts: [] }))), { members: false, triggers: false, queueRoles: false, size: false });
    assert.throws(() => parseDeployPlan("bynk: refusing"));
    assert.throws(() => parseDeployPlan(REFUSAL_MINIMAL));
  });
});

describe("buildDeploymentModel (#264)", () => {
  const full = parseDeployPlan(FULL);
  const groups = [{ key: "core", contexts: ["shop.orders", "shop.catalogue"], name: "acme-core" }];

  it("lists Workers with members, triggers, queue roles, size and upload order", () => {
    const model = buildDeploymentModel(full, groups);
    assert.strictEqual(model.environment, "staging");
    assert.strictEqual(model.source, "plan");
    assert.strictEqual(model.traceSample, 0.1);
    assert.deepStrictEqual(model.capabilities, { members: true, triggers: true, queueRoles: true, size: true });
    assert.deepStrictEqual(model.workers.map((w) => w.id), ["core-staging", "shop-payment-staging"]);
    assert.deepStrictEqual(model.order, ["core-staging", "shop-payment-staging"]);
    assert.deepStrictEqual(model.workers.map((w) => w.uploadOrder), [1, 2]);
    const pay = model.workers[1];
    assert.deepStrictEqual(pay.contexts, ["shop.payment"]);
    assert.deepStrictEqual(pay.triggers, [{ kind: "cron", text: "0 2 * * *" }]);
    assert.deepStrictEqual(
      pay.bindings.filter((b) => b.kind === "queue").map((b) => [b.name, b.role, b.action]),
      [["payment-intake-staging", "consume", "create"]],
    );
    assert.ok((pay.facets.size?.rawBytes ?? 0) > 0);
    assert.deepStrictEqual(model.workers[0].triggers, [{ kind: "route", text: "shop.example.com/*" }]);
  });

  it("holds a group's members in one Worker, marked with its group", () => {
    const core = buildDeploymentModel(full, groups).workers[0];
    assert.deepStrictEqual(core.contexts, ["shop.orders", "shop.catalogue"]);
    assert.deepStrictEqual(core.group, { key: "core", scriptName: "acme-core" });
    assert.strictEqual(buildDeploymentModel(full, groups).workers[1].group, undefined);
  });

  it("marks a group of one context as a group, which the plan alone cannot say", () => {
    const solo = [{ key: "pay", contexts: ["shop.payment"] }];
    const model = buildDeploymentModel(full, solo);
    assert.deepStrictEqual(model.workers[1].group, { key: "pay", scriptName: "pay" });
    assert.strictEqual(buildDeploymentModel(full).workers[1].group, undefined, "no manifest, no group");
  });

  it("does not claim a group whose members differ from the plan's", () => {
    const stale = [{ key: "core", contexts: ["shop.orders", "shop.catalogue", "shop.extra"] }];
    assert.strictEqual(buildDeploymentModel(full, stale).workers[0].group, undefined);
  });

  it("matches a group's members whatever their order", () => {
    const reordered = [{ key: "core", contexts: ["shop.catalogue", "shop.orders"] }];
    assert.strictEqual(buildDeploymentModel(full, reordered).workers[0].group?.key, "core");
  });

  it("draws every orphan, never as an edge", () => {
    const model = buildDeploymentModel(parseDeployPlan(EVERY_KIND));
    const by = (kind: string) => model.orphans.filter((o) => o.kind === kind);
    assert.deepStrictEqual(by("worker").map((o) => [o.name, o.contexts]), [["gone-core", ["gone", "gone.admin"]]]);
    assert.deepStrictEqual(by("kv").map((o) => [o.worker, o.name]), [["gone", "KV"], ["gone", "KV_CACHE"], ["shop", "KV_OLD"]]);
    assert.deepStrictEqual(by("queue").map((o) => o.name), ["old-jobs"]);
    assert.deepStrictEqual(by("r2").map((o) => o.name), ["R2_OLD", "R2_ARCHIVE"]);
    assert.strictEqual(by("vectorize").length, 3);
    assert.strictEqual(by("d1").length, 2);
    assert.strictEqual(by("hyperdrive").length, 3);
    for (const o of model.orphans) assert.ok(!model.edges.some((e) => e.from === o.name || e.to === o.name));
  });

  it("draws a service edge for each `binds_to`, from caller to callee", () => {
    const model = buildDeploymentModel(parseDeployPlan(EVERY_KIND));
    assert.deepStrictEqual(model.edges.filter((e) => e.kind === "service"), [{ from: "shop", to: "shop-cart", kind: "service", label: "" }]);
    const shop = model.workers.find((w) => w.id === "shop");
    assert.deepStrictEqual(shop?.bindings.filter((b) => b.kind === "service").map((b) => [b.name, b.detail]), [["shop-cart", ""]]);
  });

  it("keeps a service binding to a Worker outside the plan as a chip, with no edge", () => {
    const plan = parseDeployPlan(JSON.stringify({ environment: "e", contexts: [{ worker: "a", binds_to: ["elsewhere"] }] }));
    const model = buildDeploymentModel(plan);
    assert.deepStrictEqual(model.edges, []);
    assert.deepStrictEqual(model.workers[0].bindings.map((b) => [b.kind, b.name, b.detail]), [["service", "elsewhere", "not in this plan"]]);
  });

  it("draws a queue edge from each producer to each consumer of a queue, by role", () => {
    const plan = parseDeployPlan(
      JSON.stringify({
        environment: "e",
        contexts: [
          { worker: "p1", queues: [{ action: "reuse", queue: "jobs", role: "produce" }] },
          { worker: "p2", queues: [{ action: "reuse", queue: "jobs", role: "produce" }, { action: "reuse", queue: "other", role: "produce" }] },
          { worker: "c", queues: [{ action: "reuse", queue: "jobs", role: "consume" }] },
        ],
      }),
    );
    assert.deepStrictEqual(buildDeploymentModel(plan).edges, [
      { from: "p1", to: "c", kind: "queue", label: "jobs" },
      { from: "p2", to: "c", kind: "queue", label: "jobs" },
    ]);
  });

  it("draws the compiler's queue roles: the `intake` consumer has no producer, `shared-feed` links two Workers", () => {
    const model = buildDeploymentModel(parseDeployPlan(EVERY_KIND));
    assert.deepStrictEqual(model.edges.filter((e) => e.kind === "queue"), [{ from: "shop", to: "shop-cart", kind: "queue", label: "shared-feed" }]);
  });

  it("draws no queue edge, rather than guess, when the plan has no roles", () => {
    const plan = parseDeployPlan(JSON.stringify({ environment: "e", contexts: [{ worker: "p", queues: [{ action: "reuse", queue: "q" }] }, { worker: "c", queues: [{ action: "reuse", queue: "q" }] }] }));
    assert.deepStrictEqual(buildDeploymentModel(plan).edges, []);
  });

  it("lists foreign services, which are bound and never provisioned", () => {
    const shop = buildDeploymentModel(parseDeployPlan(EVERY_KIND)).workers.find((w) => w.id === "shop");
    const f = shop?.bindings.filter((b) => b.kind === "foreign");
    assert.deepStrictEqual(f?.map((b) => [b.name, b.detail]), [["payments-worker", "as PAYMENTS; not created by bynk"]]);
  });

  it("keeps a Worker's other bindings and its Durable Objects", () => {
    const shop = buildDeploymentModel(parseDeployPlan(EVERY_KIND)).workers.find((w) => w.id === "shop");
    const kinds = new Map<string, number>();
    for (const b of shop?.bindings ?? []) kinds.set(b.kind, (kinds.get(b.kind) ?? 0) + 1);
    assert.strictEqual(kinds.get("kv"), 3);
    assert.strictEqual(kinds.get("do"), 1);
    assert.ok((kinds.get("other") ?? 0) >= 10);
    assert.strictEqual(shop?.secretsComplete, true);
  });

  it("says when a Worker's secret list is not everything it reads", () => {
    const plan = parseDeployPlan(JSON.stringify({ environment: "e", contexts: [{ worker: "a", secrets_complete: false }] }));
    assert.strictEqual(buildDeploymentModel(plan).workers[0].secretsComplete, false);
  });

  it("is total: any plan gives a model, with copies, not the plan's own arrays", () => {
    const plan = parseDeployPlan(JSON.stringify({ contexts: [] }));
    const model = buildDeploymentModel(plan);
    assert.deepStrictEqual([model.workers, model.edges, model.orphans, model.refusals, model.warnings, model.order], [[], [], [], [], [], []]);
    assert.strictEqual(model.environment, "default");
    assert.strictEqual(model.traceSample, undefined);
  });
});

describe("a refused plan (#264)", () => {
  const refusal = { code: "bynk.deploy.recreate_needs_yes", message: "would recreate bucket `b`; pass --yes", override: "--yes" };
  const warning = { code: "bynk.deploy.account_note", message: "a note" };
  // Built from two real documents: the real plan, and a refusal in the real entry shape.
  const refused = JSON.stringify({ ...json("deploy-plan-v0884.json"), refusals: [refusal], warnings: [warning] });

  it("keeps the plan beside the refusals, for a client that draws", () => {
    const o = planOutcomeKeepingPlan({ code: 1, stdout: refused, stderr: "x" }, false);
    assert.strictEqual(o.kind, "plan-refused");
    if (o.kind !== "plan-refused") return;
    assert.deepStrictEqual(o.refusals, [refusal]);
    assert.deepStrictEqual(o.warnings, [warning]);
    assert.strictEqual(o.plan.contexts.length, 2);
    const model = buildDeploymentModel(o.plan);
    assert.deepStrictEqual(model.refusals, [refusal]);
    assert.deepStrictEqual(model.warnings, [warning]);
    assert.strictEqual(model.workers.length, 2);
  });

  it("is never a plan to deploy, even when the exit says success", () => {
    assert.strictEqual(planOutcomeKeepingPlan({ code: 0, stdout: refused, stderr: "" }, false).kind, "plan-refused");
  });

  it("says exactly what `planOutcome` says, which Deploy… and the readiness check still call", () => {
    for (const result of [{ code: 1, stdout: refused, stderr: "x" }, { code: 0, stdout: refused, stderr: "" }]) {
      const kept = planOutcomeKeepingPlan(result, false);
      const plain = planOutcome(result, false);
      assert.strictEqual(plain.kind, "failed");
      if (kept.kind !== "plan-refused" || plain.kind !== "failed") return assert.fail("expected a refusal");
      assert.strictEqual(kept.detail, plain.detail);
      assert.deepStrictEqual(kept.refusals, plain.refusals);
      assert.deepStrictEqual(kept.warnings, plain.warnings);
      assert.ok(!("plan" in plain), "planOutcome's `failed` has no plan field");
    }
  });

  it("stays a plain failure for the real refusal document, which carries no plan", () => {
    const o = planOutcomeKeepingPlan({ code: 1, stdout: REFUSAL_MINIMAL, stderr: "bynk: error: invalid `[deploy.workers]`" }, false);
    assert.strictEqual(o.kind, "failed");
    assert.deepStrictEqual(o, planOutcome({ code: 1, stdout: REFUSAL_MINIMAL, stderr: "bynk: error: invalid `[deploy.workers]`" }, false));
    if (o.kind === "failed") assert.strictEqual(o.refusals?.[0].code, "bynk.deploy.project_undeployable");
  });

  it("leaves a clean plan, a cancellation and a crash as `planOutcome` has them", () => {
    assert.strictEqual(planOutcomeKeepingPlan({ code: 0, stdout: FULL, stderr: "" }, false).kind, "plan");
    assert.strictEqual(planOutcomeKeepingPlan({ code: 1, stdout: refused, stderr: "" }, true).kind, "cancelled");
    assert.deepStrictEqual(planOutcomeKeepingPlan({ code: 1, stdout: "", stderr: "boom" }, false), { kind: "failed", detail: "boom" });
    assert.strictEqual(planOutcomeKeepingPlan({ code: 1, stdout: JSON.stringify({ ...JSON.parse(FULL), refusals: [] }), stderr: "e" }, false).kind, "failed");
  });
});

describe("deploymentCore stays portable (#264)", () => {
  it("bundles for the browser: no Node import, no `vscode`", async () => {
    // The web bundle is esbuild with platform "browser" (scripts/build-web.mjs); a
    // Node built-in or `vscode` import anywhere in the closure fails it.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const esbuild = require("esbuild") as typeof import("esbuild");
    const result = await esbuild.build({
      entryPoints: [path.resolve(__dirname, "../../../src/deploymentCore.ts")],
      bundle: true,
      platform: "browser",
      write: false,
      logLevel: "silent",
      format: "esm",
      absWorkingDir: path.resolve(__dirname, "../../.."),
    });
    assert.deepStrictEqual(result.errors, []);
    const out = result.outputFiles[0].text;
    assert.ok(!/require\(["'](vscode|fs|path|child_process)["']\)/.test(out));
  });
});
