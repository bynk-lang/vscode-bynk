// #266, slice 3 of the deployment diagram (#219): the pure overlay. Which drift
// and which plan action each Worker shows, the "not planned yet" skeleton, which
// Worker a refusal names, the stale rule, and what the page is (and is not) handed.
// No editor. The plan is the real v0.884.8 one from slice 1 (staging: the group
// `core` with shop.orders and shop.catalogue, and `shop-payment` on its own); the
// ledger is built here in the driver's format (see test/fixtures/deploy.lock).

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { parseDeployPlan, planOutcomeKeepingPlan } from "../../src/deployPlan";
import { buildDeploymentModel } from "../../src/deploymentCore";
import { pageAction, payloadForOutcome, untrustedPayload } from "../../src/deploymentDiagramCore";
import {
  DRIFT_VIEWS,
  driftGlyph,
  driftText,
  isStale,
  isWithin,
  marksStale,
  MAX_SKELETON_WORKERS,
  type OverlayInputs,
  OverlayFeed,
  overlayFor,
  refusedWorkers,
  skeletonModel,
  withOverlay,
  workerDrift,
  readLedger,
  refusalNamesOf,
} from "../../src/deploymentOverlayCore";
import type { CdService } from "../../src/webview/contractDiffTypes";
import type { WorkerGroup } from "../../src/workerGroups";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
const FULL = fs.readFileSync(path.join(FIX, "deploy-plan-v0884.json"), "utf8");
const SUBJECT_REFUSAL = fs.readFileSync(path.join(FIX, "deploy-plan-agent-move-refusal.json"), "utf8");

const GROUPS: WorkerGroup[] = [{ key: "core", contexts: ["shop.orders", "shop.catalogue"], name: "acme-core" }];
const LOCK = `version = 1

[environments.staging.workers.core]
deployed = true
contexts = ["shop.orders", "shop.catalogue"]

[environments.staging.workers.core.contracts]
place = "cccccccccccccccc"

[environments.staging.workers.shop-payment]
deployed = true

[environments.staging.workers.shop-payment.contracts]
authorise = "aaaaaaaaaaaaaaaa"

[environments.other.workers.shop-payment]
deployed = false
`;

const row = (context: string, over: Partial<CdService> = {}): CdService => ({
  environment: "staging",
  context,
  service: "svc",
  status: "changed",
  live: "a",
  current: "b",
  loc: null,
  ...over,
});

const model = buildDeploymentModel(parseDeployPlan(FULL), GROUPS);
const core = model.workers.find((w) => w.id === "core-staging");
const payment = model.workers.find((w) => w.id === "shop-payment-staging");
if (!core || !payment) throw new Error("the fixture's Workers");
const inputs = (over: Partial<OverlayInputs> = {}): OverlayInputs => ({ lock: LOCK, drift: [], groups: GROUPS, ...over });
/** `lock` null: no `bynk.deploy.lock` at all (an `undefined` would take the default). */
const drift = (w: typeof core, rows: CdService[] | null, lock: string | null = LOCK) =>
  workerDrift(w, "staging", readLedger(lock ?? undefined, "staging"), rows);

describe("workerDrift: the ledger and the contract diff against a plan's Worker (#266)", () => {
  it("is in sync with no differing contract, and says so in words and a glyph", () => {
    assert.strictEqual(drift(payment, []), "in-sync");
    assert.strictEqual(driftText("in-sync"), "in sync");
    assert.strictEqual(driftGlyph("in-sync"), "✓");
  });

  it("maps each contract-diff state to the Environments view's own words", () => {
    const cases: [Partial<CdService>, string][] = [
      [{ compat: { verdict: "compatible", reasons: [] } }, "compatible change"],
      [{ compat: { verdict: "breaking", reasons: [] } }, "breaking change"],
      [{ compat: null }, "contract changed"],
      [{}, "contract changed"], // a bynk-lsp older than bynk#2485 has no `compat` at all
      [{ status: "added" }, "new service"],
      [{ status: "removed" }, "service removed"],
    ];
    for (const [over, words] of cases) {
      assert.strictEqual(driftText(drift(payment, [row("shop.payment", over)])), words);
    }
  });

  it("takes the worst of a group's members", () => {
    const rows = [
      row("shop.orders", { compat: { verdict: "compatible", reasons: [] } }),
      row("shop.catalogue", { compat: { verdict: "breaking", reasons: [] } }),
    ];
    assert.strictEqual(drift(core, rows), "breaking");
  });

  it("ignores another Worker's rows and another environment's", () => {
    assert.strictEqual(drift(payment, [row("shop.orders", { compat: { verdict: "breaking", reasons: [] } })]), "in-sync");
    assert.strictEqual(drift(payment, [row("shop.payment", { environment: "other", compat: { verdict: "breaking", reasons: [] } })]), "in-sync");
  });

  it("is not deployed when the ledger has no successful push of it, or no record, or no environment, or no lock", () => {
    assert.strictEqual(drift(payment, [], LOCK.replace("[environments.staging.workers.shop-payment]\ndeployed = true", "[environments.staging.workers.shop-payment]\ndeployed = false")), "not-deployed");
    assert.strictEqual(drift(payment, [], 'version = 1\n\n[environments.staging.workers.core]\ndeployed = true\n'), "not-deployed");
    assert.strictEqual(drift(payment, [], "version = 1\n\n[environments.elsewhere.workers.core]\ndeployed = true\n"), "not-deployed");
    assert.strictEqual(drift(payment, [], null), "not-deployed");
    assert.strictEqual(driftText("not-deployed"), "not deployed");
  });

  it("says drift unknown, and still knows what is deployed, without a contract diff", () => {
    assert.strictEqual(drift(payment, null), "unknown");
    assert.strictEqual(drift(core, null), "unknown");
    assert.strictEqual(drift(payment, null, null), "not-deployed");
    assert.strictEqual(driftText("unknown"), "drift unknown");
  });

  it("reads an unreadable ledger as unknown, never as in sync", () => {
    assert.strictEqual(drift(payment, [], "this is not a ledger"), "unknown");
  });

  it("joins a group by its key, not by the plan's id, and an ungrouped Worker by its context", () => {
    assert.ok(core.group, "the plan Worker is a group");
    assert.strictEqual(drift(core, []), "in-sync", "ledger Worker `core`, plan Worker `core-staging`");
    const renamed = { ...core, group: undefined };
    // No group named: the ledger's record that holds exactly these members.
    assert.strictEqual(drift(renamed, []), "in-sync");
    assert.strictEqual(drift({ ...renamed, contexts: ["shop.orders"] }, []), "not-deployed");
  });

  it("has a glyph and words for every state: never colour alone", () => {
    assert.strictEqual(DRIFT_VIEWS.length, 8);
    for (const d of DRIFT_VIEWS) {
      assert.ok(driftGlyph(d).length > 0 && driftText(d).length > 0, d);
    }
    assert.strictEqual(new Set(DRIFT_VIEWS.map(driftGlyph)).size, DRIFT_VIEWS.length, "glyphs are distinct");
  });
});

describe("overlayFor (#266)", () => {
  it("gives each Worker its drift as glyph and words, and records what was read", () => {
    const o = overlayFor(model, inputs({ drift: [row("shop.payment", { status: "added" })] }));
    assert.strictEqual(o.ledger, "read");
    assert.strictEqual(o.driftKnown, true);
    assert.deepStrictEqual(o.workers.map((w) => [w.id, w.text]), [
      ["core-staging", "✓ in sync"],
      ["shop-payment-staging", "+ new service"],
    ]);
  });

  it("without the language server: drift unknown, and it still draws", () => {
    const o = overlayFor(model, inputs({ drift: null }));
    assert.strictEqual(o.driftKnown, false);
    assert.ok(o.workers.every((w) => w.text === "? drift unknown"));
    assert.strictEqual(overlayFor(model, inputs({ lock: undefined })).ledger, "none");
    assert.strictEqual(overlayFor(model, inputs({ lock: "garbage" })).ledger, "unreadable");
  });

  it("a Worker id is data, not a key: __proto__ and constructor survive", () => {
    const odd = { ...model, workers: [{ ...payment, id: "__proto__" }, { ...payment, id: "constructor" }] };
    const o = overlayFor(odd, inputs());
    assert.deepStrictEqual(o.workers.map((w) => w.id), ["__proto__", "constructor"]);
  });
});

describe("skeletonModel: the groups and the ledger before any plan (#266, question 12)", () => {
  it("draws the manifest's groups, the ledger's Workers and the working tree's own contexts, and nothing else", () => {
    const sk = skeletonModel("staging", inputs({ drift: [row("shop.billing")] }));
    assert.strictEqual(sk.source, "skeleton");
    assert.deepStrictEqual(sk.workers.map((w) => w.id), ["core", "shop-payment", "shop-billing"]);
    assert.deepStrictEqual(sk.workers[0].contexts, ["shop.orders", "shop.catalogue"]);
    assert.strictEqual(sk.workers[0].group?.key, "core");
    assert.deepStrictEqual(sk.workers[1].contexts, ["shop.payment"]);
    assert.deepStrictEqual(sk.workers[2].contexts, ["shop.billing"]);
    for (const w of sk.workers) {
      assert.strictEqual(w.action, "", "no plan, so no action");
      assert.deepStrictEqual([w.bindings, w.triggers], [[], []]);
    }
    assert.deepStrictEqual([sk.edges, sk.orphans, sk.refusals, sk.warnings, sk.order], [[], [], [], [], []]);
  });

  it("is an empty drawing, not an error, when nothing is declared or recorded", () => {
    const sk = skeletonModel("staging", { lock: undefined, drift: null, groups: [] });
    assert.deepStrictEqual(sk.workers, []);
  });

  it("keeps a group the ledger recorded and the manifest no longer names", () => {
    const sk = skeletonModel("staging", inputs({ groups: [] }));
    const group = sk.workers.find((w) => w.id === "core");
    assert.deepStrictEqual(group?.contexts, ["shop.orders", "shop.catalogue"]);
    assert.strictEqual(group?.group?.key, "core");
  });

  it("is bounded", () => {
    const many = Array.from({ length: MAX_SKELETON_WORKERS + 50 }, (_, i) => row(`ctx.n${i}`));
    assert.strictEqual(skeletonModel("staging", inputs({ drift: many })).workers.length, MAX_SKELETON_WORKERS);
  });

  it("gets the same drift as a plan's Worker would", () => {
    const i = inputs({ drift: [row("shop.payment", { compat: { verdict: "breaking", reasons: [] } })] });
    const o = overlayFor(skeletonModel("staging", i), i);
    assert.deepStrictEqual(o.workers.map((w) => w.text), ["✓ in sync", "✗ breaking change"]);
  });
});

describe("refusedWorkers: which Worker a refusal names (#266, #276)", () => {
  const entry = (subject?: Record<string, string | string[]>) => ({ code: "c", message: "m", ...(subject ? { subject } : {}) });

  it("takes a named Worker, or the Worker holding the named context", () => {
    assert.deepStrictEqual(refusedWorkers([entry({ worker: "shop-payment-staging" })], model), ["shop-payment-staging"]);
    assert.deepStrictEqual(refusedWorkers([entry({ context: "shop.catalogue" })], model), ["core-staging"]);
  });

  it("outlines nothing for a refusal that names no Worker, an unknown one, or no subject", () => {
    assert.deepStrictEqual(refusedWorkers([entry(), entry({ environment: "staging" }), entry({ worker: "nowhere" }), entry({ context: "no.such" })], model), []);
  });

  it("lists each Worker once, in the order met", () => {
    const r = refusedWorkers([entry({ context: "shop.payment" }), entry({ worker: "core-staging" }), entry({ worker: "shop-payment-staging" })], model);
    assert.deepStrictEqual(r, ["shop-payment-staging", "core-staging"]);
  });
});

describe("withOverlay: a plan, or the lack of one, with the live overlay (#266)", () => {
  const planned = payloadForOutcome(planOutcomeKeepingPlan({ code: 0, stdout: FULL, stderr: "" }, false), "staging", GROUPS);

  it("a plan's drawing carries drift, and is planned", () => {
    const p = withOverlay(planned, inputs());
    assert.strictEqual(p.planned, true);
    assert.strictEqual(p.skeleton, undefined);
    assert.strictEqual(p.overlay?.workers.length, 2);
    assert.strictEqual(p.stale, undefined);
  });

  it("a ledger change recomputes the overlay and leaves the plan's own facts alone", () => {
    const before = withOverlay(planned, inputs());
    const after = withOverlay(planned, inputs({ lock: LOCK.replace("deployed = true", "deployed = false") }));
    assert.notDeepStrictEqual(before.overlay, after.overlay);
    assert.deepStrictEqual(before.model, after.model);
    assert.deepStrictEqual([before.refusals, before.warnings], [after.refusals, after.warnings]);
  });

  it("marks a stale plan, and only a plan: the flag is the host's, from a pure rule", () => {
    assert.strictEqual(withOverlay(planned, inputs(), true).stale, true);
    assert.strictEqual(withOverlay(planned, inputs(), false).stale, undefined);
  });

  it("keeps the skeleton under planning, cancelled, failed and refused-with-no-plan notices", () => {
    const bases = [
      payloadForOutcome({ kind: "cancelled" }, "staging"),
      payloadForOutcome({ kind: "failed", detail: "boom" }, "staging"),
      payloadForOutcome({ kind: "failed", detail: "", refusals: [{ code: "c", message: "m" }] }, "staging"),
    ];
    for (const b of bases) {
      const p = withOverlay(b, inputs());
      assert.strictEqual(p.planned, false);
      assert.strictEqual(p.model, undefined, "the plan's own model stays undefined");
      assert.strictEqual(p.skeleton?.source, "skeleton");
      assert.ok((p.overlay?.workers.length ?? 0) > 0);
      assert.ok(p.notice, "the notice is kept beside it");
    }
  });

  it("draws no skeleton for an older bynk, or before the workspace is trusted", () => {
    const older = payloadForOutcome(planOutcomeKeepingPlan({ code: 0, stdout: fs.readFileSync(path.join(FIX, "deploy-plan.json"), "utf8"), stderr: "" }, false), "staging");
    for (const b of [older, untrustedPayload("staging")]) {
      const p = withOverlay(b, inputs());
      assert.deepStrictEqual([p.skeleton, p.overlay, p.model], [undefined, undefined, undefined], b.notice?.kind);
    }
  });

  it("drops a previous overlay rather than stacking one on another", () => {
    const once = withOverlay(planned, inputs());
    const twice = withOverlay(once, inputs({ drift: null }));
    assert.strictEqual(twice.overlay?.driftKnown, false);
  });
});

describe("a refusal's subject never reaches the page (#276, #266)", () => {
  it("hands the page the Worker ids a refusal names, and no entry's subject", () => {
    const json = JSON.parse(FULL) as Record<string, unknown>;
    json.refusals = [{ code: "bynk.deploy.agent_move_refused", message: "m", worker: "shop-payment-staging", context: "shop.catalogue", from: "SUBJECT-ONLY-VALUE" }];
    const p = payloadForOutcome(planOutcomeKeepingPlan({ code: 1, stdout: JSON.stringify(json), stderr: "" }, false), "staging", GROUPS);
    const wire = JSON.stringify(withOverlay(p, inputs()));
    assert.ok(!wire.includes('"subject"'), "no subject key anywhere in the payload");
    assert.ok(!wire.includes("SUBJECT-ONLY-VALUE"), "the subject's values are not sent either");
    assert.ok(!wire.includes("refusalNames"), "the host's own field is dropped");
    assert.deepStrictEqual(withOverlay(p, inputs()).overlay?.refused, ["shop-payment-staging"]);
  });

  it("works from the compiler's own agent_move_refused shape (context only)", () => {
    const doc = JSON.parse(SUBJECT_REFUSAL) as Record<string, unknown>;
    const plan = { ...JSON.parse(FULL), refusals: doc.refusals, warnings: doc.warnings };
    const p = payloadForOutcome(planOutcomeKeepingPlan({ code: 1, stdout: JSON.stringify(plan), stderr: "" }, false), "staging", GROUPS);
    // `shop.orders` is held by `core-staging` in this plan.
    assert.deepStrictEqual(withOverlay(p, inputs()).overlay?.refused, ["core-staging"]);
    assert.ok(!JSON.stringify(withOverlay(p, inputs())).includes('"subject"'));
  });
});

describe("a refusal with no plan outlines the skeleton's Worker it names (#266 review)", () => {
  const refusedNoPlan = (subject: Record<string, string>) =>
    payloadForOutcome({ kind: "failed", detail: "", refusals: [{ code: "c", message: "m", subject }] }, "staging", GROUPS);

  it("by context, or by Worker id, among the skeleton's Workers", () => {
    const byContext = withOverlay(refusedNoPlan({ context: "shop.catalogue", from: "SUBJECT-ONLY-VALUE" }), inputs());
    assert.strictEqual(byContext.notice?.kind, "refused");
    assert.deepStrictEqual(byContext.overlay?.refused, ["core"]);
    assert.deepStrictEqual(withOverlay(refusedNoPlan({ worker: "shop-payment" }), inputs()).overlay?.refused, ["shop-payment"]);
    assert.ok(!JSON.stringify(byContext).includes("SUBJECT-ONLY-VALUE") && !JSON.stringify(byContext).includes('"subject"'));
  });

  it("outlines nothing when the refusal names nothing the skeleton holds", () => {
    assert.deepStrictEqual(withOverlay(refusedNoPlan({ context: "no.such" }), inputs()).overlay?.refused, []);
    assert.deepStrictEqual(withOverlay(refusedNoPlan({ environment: "staging" }), inputs()).overlay?.refused, []);
  });

  it("keeps only the worker and context of a subject, bounded", () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ code: "c", message: "m", subject: { worker: `w${i}`, path: "/secret/path" } }));
    const names = refusalNamesOf(many);
    assert.strictEqual(names.length, 50);
    assert.deepStrictEqual(names[0].subject, { worker: "w0" });
    assert.deepStrictEqual(refusalNamesOf([{ code: "c", message: "m", subject: { worker: "x".repeat(900) } }])[0].subject?.worker?.length, 200);
    assert.deepStrictEqual(refusalNamesOf([{ code: "c", message: "m" }, { code: "c", message: "m", subject: { path: "p" } }]), []);
  });
});

describe("isStale, marksStale, isWithin (#266)", () => {
  it("judges node_modules and .bynk by the path inside the project, so a project under ~/.bynk still goes stale", () => {
    const root = "/home/u/.bynk/examples/shop";
    assert.strictEqual(marksStale(`${root}/src/orders.bynk`, false, root), true);
    assert.strictEqual(marksStale(`${root}/bynk.toml`, false, root), true);
    assert.strictEqual(marksStale(`${root}/.bynk/build/x.bynk`, false, root), false, "the build's own directory, inside the project");
    assert.strictEqual(marksStale(`${root}/node_modules/d/a.bynk`, false, root), false);
    assert.strictEqual(marksStale("C:\\p\\.bynk\\ex\\src\\a.bynk", false, "C:\\p\\.bynk\\ex"), true);
    // Without a root (or outside it) the whole path is judged, as before.
    assert.strictEqual(marksStale(`${root}/src/orders.bynk`, false), false);
    assert.strictEqual(marksStale("/elsewhere/.bynk/x.bynk", false, root), false);
  });

  it("is stale only for an edit after the plan started, so an edit while it ran counts", () => {
    assert.strictEqual(isStale(undefined, 5), false, "no plan, nothing to be stale against");
    assert.strictEqual(isStale(10, undefined), false);
    assert.strictEqual(isStale(10, 9), false);
    assert.strictEqual(isStale(10, 10), false);
    assert.strictEqual(isStale(10, 11), true);
  });

  it("a source file, the manifest and a foreign schema lock mark it; the ledger and the build's own files do not", () => {
    for (const p of ["/p/src/shop/orders.bynk", "/p/bynk.toml", "C:\\p\\src\\a.bynk", "/p/bynk.schema.lock"]) {
      assert.strictEqual(marksStale(p, false), true, p);
    }
    assert.strictEqual(marksStale("/p/bynk.schema.lock", true), false, "the plan's own write, or its restore");
    for (const p of ["/p/bynk.deploy.lock", "/p/.bynk/build/x.bynk", "/p/node_modules/dep/a.bynk", "/p/README.md", "/p/src/a.txt", "/p/mybynk.toml"]) {
      assert.strictEqual(marksStale(p, false), false, p);
    }
  });

  it("holds a path to the project, separator-aware", () => {
    assert.strictEqual(isWithin("/a/shop", "/a/shop/src/x.bynk"), true);
    assert.strictEqual(isWithin("/a/shop/", "/a/shop"), true);
    assert.strictEqual(isWithin("/a/shop", "/a/shop-two/x.bynk"), false);
    assert.strictEqual(isWithin("C:\\a\\shop", "C:\\a\\shop\\x.bynk"), true);
  });
});

describe("the page may still ask for one thing: default deny (#266)", () => {
  it("the Plan… button needs no message of its own, and nothing the slice names is accepted", () => {
    assert.deepStrictEqual(pageAction({ type: "refresh" }), { kind: "refresh" });
    for (const m of [
      { type: "plan" },
      { type: "plan", environment: "--yes" },
      { type: "showPlan", environment: "staging" },
      { type: "selectEnvironment", name: "prod" },
      { type: "overlay", payload: {} },
      { type: "stale", value: false },
      { type: "refresh()" },
      { type: ["refresh"] },
      { type: "Refresh" },
    ]) {
      assert.strictEqual(pageAction(m), undefined, JSON.stringify(m));
    }
  });
});

/** A promise settled from outside, to hold the language server's answer back. */
const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};
const local = async () => ({ groups: GROUPS, lock: LOCK });
const BREAKING = [row("shop.payment", { compat: { verdict: "breaking" as const, reasons: [] } })];

describe("OverlayFeed: nothing paints or posts waits for the language server (#266 review)", () => {
  it("paints the skeleton at once while the contract diff never answers, then fills the drift in when it does", async () => {
    const server = deferred<CdService[] | null>();
    const feed = new OverlayFeed(local, () => server.promise);
    const planning = payloadForOutcome({ kind: "cancelled" }, "staging");
    const planningNotice = { ...planning, notice: { kind: "planning" as const, title: "Planning…", text: "…" } };

    // The first paint: the server has not answered, and is not waited for.
    const first = await feed.quick();
    const painted = withOverlay(planningNotice, first);
    assert.strictEqual(painted.skeleton?.source, "skeleton");
    assert.strictEqual(painted.notice?.kind, "planning");
    assert.strictEqual(painted.overlay?.driftKnown, false);
    assert.ok(painted.overlay?.workers.every((w) => w.text === "? drift unknown" || w.text === "○ not deployed"));
    assert.ok(painted.overlay?.workers.some((w) => w.text === "? drift unknown"), "a deployed Worker: drift unknown");

    // The refresh is still waiting on the server; the paint did not need it.
    let settled = false;
    const refreshing = feed.refresh(false).then((v) => ((settled = true), v));
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(settled, false, "still pending");

    // The server answers: the drift fills in.
    server.resolve(BREAKING);
    const filled = await refreshing;
    assert.ok(filled);
    const after = withOverlay(planningNotice, filled);
    assert.strictEqual(after.overlay?.driftKnown, true);
    assert.ok(after.overlay?.workers.some((w) => w.text === "✗ breaking change"));
  });

  it("keeps the drift last known across a quick read, so a landing plan does not flash drift unknown", async () => {
    const feed = new OverlayFeed(local, async () => BREAKING);
    await feed.refresh(false);
    const quick = await feed.quick();
    assert.strictEqual(quick.drift, BREAKING);
  });

  it("only the latest refresh's answer is used: a slower, older one is dropped", async () => {
    const slow = deferred<CdService[] | null>();
    const feed = new OverlayFeed(local, (fresh) => (fresh ? slow.promise : Promise.resolve(BREAKING)));
    const older = feed.refresh(true); // waits on the slow server
    const newer = await feed.refresh(false); // answers at once
    assert.strictEqual(newer?.drift, BREAKING);
    slow.resolve([]);
    assert.strictEqual(await older, undefined, "the older answer is dropped");
    assert.strictEqual(feed.current?.drift, BREAKING, "and did not overwrite the newer one");
  });

  it("forgets everything on reset, and drops an answer still on its way", async () => {
    const server = deferred<CdService[] | null>();
    const feed = new OverlayFeed(local, () => server.promise);
    const pending = feed.refresh(false);
    feed.reset();
    server.resolve(BREAKING);
    assert.strictEqual(await pending, undefined);
    assert.strictEqual(feed.current, undefined);
    assert.strictEqual((await feed.quick()).drift, null, "another project does not inherit the drift");
  });

  it("a server that fails or says nothing leaves drift unknown, not an error", async () => {
    const feed = new OverlayFeed(local, async () => null);
    assert.strictEqual((await feed.refresh(true))?.drift, null);
  });
});

describe("the overlay core stays portable (#266)", () => {
  it("src/deploymentOverlayCore.ts bundles for the browser: no Node import, no `vscode`", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const esbuild = require("esbuild") as typeof import("esbuild");
    const result = await esbuild.build({
      entryPoints: [path.resolve(__dirname, "../../../src/deploymentOverlayCore.ts")],
      bundle: true,
      platform: "browser",
      write: false,
      logLevel: "silent",
      format: "esm",
      absWorkingDir: path.resolve(__dirname, "../../.."),
    });
    assert.deepStrictEqual(result.errors, []);
    assert.ok(!/require\(["'](vscode|fs|path|child_process)["']\)/.test(result.outputFiles[0].text));
  });
});
