// #265: the deployment diagram's IR, layout, drawing and page (jsdom), over the
// real plans from slice 1: layout determinism, a draw smoke per capability set,
// unknown binding kinds as generic chips, hostile names through parse → model →
// IR → layout → draw → page (always text, never markup), and the page's messages.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { parseDeployPlan, planOutcomeKeepingPlan } from "../../src/deployPlan";
import { buildDeploymentModel } from "../../src/deploymentCore";
import { payloadForOutcome, type DeploymentPayload } from "../../src/deploymentDiagramCore";
import { overlayFor, skeletonModel, withOverlay, type OverlayInputs } from "../../src/deploymentOverlayCore";
import { drawDeployment } from "../../src/diagram/deployment/draw";
import { toDiagram } from "../../src/diagram/deployment/ir";
import { GHOST_CAPTION, layoutDeployment, REFUSED_TEXT } from "../../src/diagram/deployment/layout";
import { fixedMeasurer } from "../../src/diagram/measure";
import { HOSTILE, setupDom, type Dom } from "./domHarness";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
const text = (name: string): string => fs.readFileSync(path.join(FIX, name), "utf8");
const FULL = text("deploy-plan-v0884.json");
const NO_SIZE = text("deploy-plan-v0884-no-size.json");
const EVERY_KIND = text("deploy-plan-every-kind.json");
const OLD = text("deploy-plan.json");
const measure = fixedMeasurer();

const modelOf = (json: string) => buildDeploymentModel(parseDeployPlan(json));
const sceneOf = (json: string) => layoutDeployment(toDiagram(modelOf(json)), measure);
const payloadOf = (json: string, code = 0): DeploymentPayload =>
  payloadForOutcome(planOutcomeKeepingPlan({ code, stdout: json, stderr: "" }, false), "staging");

/** Wait for `cond`, polling: ELK answers asynchronously. */
async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`timed out waiting for ${what}`);
}

describe("deployment IR (#265)", () => {
  it("has a node per Worker with its contexts, bindings and triggers", () => {
    const d = toDiagram(modelOf(FULL));
    assert.deepStrictEqual(d.nodes.map((n) => n.id), ["core-staging", "shop-payment-staging"]);
    const [core, payment] = d.nodes;
    assert.deepStrictEqual(core.contexts.map((c) => c.name), ["shop.orders", "shop.catalogue"], "a group's members, in one node");
    assert.deepStrictEqual([core.order, payment.order], [1, 2], "upload order");
    assert.strictEqual(core.chips.filter((c) => c.kind === "secret").length, 4, "secrets, by name");
    assert.ok(payment.chips.some((c) => c.kind === "queue" && c.text.includes("payment-intake-staging")));
    assert.ok(core.triggers.some((t) => t.kind === "route" && t.text === "shop.example.com/*"));
    assert.ok(payment.triggers.some((t) => t.kind === "cron" && t.text === "0 2 * * *"));
    assert.strictEqual(d.edges.length, 0, "this plan has no service binding or producer");
  });

  it("has the service and queue edges the plan implies", () => {
    const d = toDiagram(modelOf(EVERY_KIND));
    assert.ok(d.edges.some((e) => e.kind === "service"), "binds_to");
    assert.ok(d.edges.some((e) => e.kind === "queue" && e.label !== ""), "a producer to its consumer");
  });

  it("draws a binding kind the model does not know as a generic chip, naming its list", () => {
    const d = toDiagram(modelOf(EVERY_KIND));
    const other = d.nodes.flatMap((n) => n.chips).filter((c) => c.kind === "other");
    assert.ok(other.length > 0, "every_kind has vectorize, hyperdrive, … bindings");
    assert.ok(other.some((c) => /^vectorize: /.test(c.text)));
    assert.ok(other.every((c) => !/^(r2|d1): /.test(c.text)), "R2 and D1 are not generic chips any more");
  });

  // Source: the compiler's own golden plan, bynk-lang/bynk@v0.884.8
  // bynk/src/deploy/fixtures/every_kind.plan.json, as test/fixtures/deploy-plan-every-kind.json.
  it("draws R2 buckets and D1 databases as chips of their own, with a glyph, a word, a name and an action (#269)", () => {
    const chips = toDiagram(modelOf(EVERY_KIND)).nodes.flatMap((n) => n.chips);
    const r2 = chips.filter((c) => c.kind === "r2");
    const d1 = chips.filter((c) => c.kind === "d1");
    assert.ok(r2.length > 0 && d1.length > 0);
    assert.ok(r2.some((c) => c.text === "⚠ ▣ R2 bucket: R2_ARCHIVE · recreate (jurisdiction changed; old bucket kept)"), r2.map((c) => c.text).join("|"));
    assert.ok(r2.every((c) => /^(⚠ )?▣ R2 bucket: R2_\w+ · (create|reuse|recreate \(jurisdiction changed; old bucket kept\))$/.test(c.text)));
    assert.deepStrictEqual(r2.filter((c) => c.recreate === true).map((c) => c.text.includes("recreate")), [true], "only a recreate is tinted");
    assert.ok(d1.every((c) => /^▤ D1 database: D1_\w+ · (create|reuse)$/.test(c.text)));
    assert.match(r2.find((c) => c.text.includes("R2_ARCHIVE"))?.detail ?? "", /bucket shop-archive.*jurisdiction eu/);
    assert.match(d1.find((c) => c.text.includes("D1_ORDERS"))?.detail ?? "", /migrations 2: 0001_init\.sql, 0002_index\.sql/);
  });

  it("draws the R2 and D1 orphans as ghosts with the same word and glyph, never connected (#269)", () => {
    const d = toDiagram(modelOf(EVERY_KIND));
    const ghosts = d.ghosts.filter((g) => g.kind === "r2" || g.kind === "d1");
    assert.deepStrictEqual(ghosts.map((g) => g.text), [
      "▣ R2 bucket: R2_OLD (on shop)",
      "▣ R2 bucket: R2_ARCHIVE (on shop)",
      "▤ D1 database: D1_OLD (on shop)",
      "▤ D1 database: D1_ORDERS (on shop)",
    ]);
    assert.ok(ghosts.every((g) => !d.edges.some((e) => e.from === g.id || e.to === g.id)));
  });

  it("keeps a secret-looking field of an R2 or D1 entry out of the model and the drawing (#269)", () => {
    const plan = parseDeployPlan(
      JSON.stringify({
        environment: "e",
        contexts: [{
          worker: "w", action: "deploy", contexts: ["a"], triggers: { crons: [], routes: [], custom_domains: [], queue_consumers: [] },
          r2: [{ binding: "R2_X", action: "create", bucket: "b", token: "hunter2-token" }],
          d1: [{ binding: "D1_X", action: "create", database: "d", connection_string: "postgres://u:hunter2@h", api_key: "hunter2-key" }],
        }],
      }),
    );
    const diagram = toDiagram(buildDeploymentModel(plan));
    const all = JSON.stringify([buildDeploymentModel(plan), diagram]);
    assert.ok(!all.includes("hunter2"));
    assert.ok(all.includes("R2_X") && all.includes("D1_X"));
  });

  it("shows an action it does not know verbatim, with no recreate or warning styling (#269)", () => {
    const plan = parseDeployPlan(JSON.stringify({ environment: "e", contexts: [{ worker: "w", action: "deploy", contexts: ["a"], triggers: { crons: [], routes: [], custom_domains: [], queue_consumers: [] }, r2: [{ binding: "R2_X", action: "rename", bucket: "b" }], d1: [{ binding: "D1_X", action: "recreate", database: "d" }] }] }));
    const chips = toDiagram(buildDeploymentModel(plan)).nodes.flatMap((n) => n.chips);
    assert.deepStrictEqual(chips.map((c) => [c.text, c.recreate]), [["▣ R2 bucket: R2_X · rename", undefined], ["▤ D1 database: D1_X · recreate", undefined]]);
    assert.deepStrictEqual(chips.map((c) => c.label), ["R2 bucket binding: R2_X · rename", "D1 database binding: D1_X · recreate"]);
  });

  it("falls back to a generic chip for any other kind, and still draws a plan with no r2 or d1", () => {
    const plan = parseDeployPlan(JSON.stringify({ environment: "e", contexts: [{ worker: "w", action: "deploy", contexts: ["a"], triggers: { crons: [], routes: [], custom_domains: [], queue_consumers: [] }, frobnicators: [{ binding: "F", action: "create" }] }] }));
    const chips = toDiagram(buildDeploymentModel(plan)).nodes.flatMap((n) => n.chips);
    assert.deepStrictEqual(chips.map((c) => [c.kind, c.text]), [["other", "frobnicators: F · create"]]);
    assert.strictEqual(toDiagram(modelOf(OLD)).nodes.flatMap((n) => n.chips).filter((c) => c.kind === "r2" || c.kind === "d1").length, 0);
  });

  it("has queue edges from the roles, and none without them", () => {
    assert.ok(toDiagram(modelOf(EVERY_KIND)).edges.every((e) => e.from !== e.to));
    const old = toDiagram(modelOf(OLD));
    assert.ok(old.edges.every((e) => e.kind === "service"), "no role, no queue arrow");
  });

  it("flags a Worker whose secret list is not complete", () => {
    const j = JSON.parse(FULL) as { contexts: { secrets_complete?: boolean }[] };
    j.contexts[0].secrets_complete = false;
    const d = toDiagram(modelOf(JSON.stringify(j)));
    assert.ok(d.nodes.some((n) => n.secretsIncomplete));
  });
});

describe("deployment layout (#265)", () => {
  for (const [name, json] of [["full", FULL], ["no size", NO_SIZE], ["every kind", EVERY_KIND]] as const) {
    it(`is deterministic: ${name}, twice over`, async () => {
      assert.deepStrictEqual(await sceneOf(json), await sceneOf(json));
    });
  }

  it("places every Worker, with its rows inside its box, and a route for every edge", async () => {
    const scene = await sceneOf(FULL);
    const model = modelOf(FULL);
    assert.strictEqual(scene.workers.length, model.workers.length);
    assert.strictEqual(scene.edges.length, toDiagram(model).edges.length);
    for (const w of scene.workers) {
      const inside = (b: { x: number; y: number; w: number; h: number }): boolean =>
        b.x >= w.box.x && b.y >= w.box.y && b.x + b.w <= w.box.x + w.box.w && b.y + b.h <= w.box.y + w.box.h;
      for (const r of [...w.contexts, ...w.chips, ...w.triggers]) assert.ok(inside(r.box), `${r.text} is inside ${w.node.id}`);
    }
    for (const e of scene.edges) assert.ok(e.points.length >= 2);
    assert.ok(scene.width > 0 && scene.height > 0);
  });

  it("does not put two Workers on top of each other", async () => {
    const { workers } = await sceneOf(EVERY_KIND);
    for (const a of workers) {
      for (const b of workers) {
        if (a === b) continue;
        const apart = a.box.x + a.box.w <= b.box.x || b.box.x + b.box.w <= a.box.x || a.box.y + a.box.h <= b.box.y || b.box.y + b.box.h <= a.box.y;
        assert.ok(apart, `${a.node.id} and ${b.node.id} overlap`);
      }
    }
  });
});

describe("deployment drawing and page (#265)", () => {
  let dom: Dom;
  beforeEach(() => {
    dom = setupDom();
  });
  afterEach(() => dom.dispose());

  it("styles R2 and D1 chips and ghosts by their own classes (#269)", async () => {
    const d = toDiagram(modelOf(EVERY_KIND));
    const { body } = drawDeployment(await layoutDeployment(d, measure), { title: "t", fontFamily: "sans-serif" });
    assert.strictEqual(body.querySelectorAll(".bynk-dghost--r2").length, 2);
    assert.strictEqual(body.querySelectorAll(".bynk-dghost--d1").length, 2);
    assert.ok(body.querySelectorAll(".bynk-dchip--recreate.bynk-dchip--r2").length > 0, "a recreate has the warning class");
    const rec = body.querySelector(".bynk-dchip--recreate");
    assert.strictEqual(rec?.getAttribute("aria-label"), "R2 bucket binding: R2_ARCHIVE · recreate (jurisdiction changed; old bucket kept). The old bucket and its objects are left in place");
    assert.ok(!(rec?.getAttribute("aria-label") ?? "").includes("▣"), "the glyph is not read aloud");
    assert.strictEqual(body.querySelectorAll(".bynk-dghost--other").length, 0, "no ghost gets an `other` modifier");
    assert.ok(body.querySelectorAll(".bynk-dchip--r2").length > 0 && body.querySelectorAll(".bynk-dchip--d1").length > 0);
  });

  it("draws each capability set: Workers, upload badges, contexts, chips, triggers, arrows", async () => {
    for (const json of [FULL, NO_SIZE, EVERY_KIND]) {
      const scene = await sceneOf(json);
      const { body } = drawDeployment(scene, { title: "t", fontFamily: "sans-serif" });
      assert.strictEqual(body.querySelectorAll(".bynk-dnode").length, scene.workers.length);
      assert.strictEqual(body.querySelectorAll(".bynk-dedge").length, scene.edges.length);
      assert.ok(body.querySelectorAll(".bynk-dbadge").length > 0, "upload order badges");
      assert.ok(body.querySelectorAll(".bynk-dcontext").length > 0);
      assert.ok(body.querySelectorAll(".bynk-dchip").length > 0);
      assert.ok(body.querySelector("marker#bynk-deploy-arrow"));
    }
  });

  /** The plan with its names replaced by markup. */
  function hostilePlan(): string {
    const h = (s: string) => JSON.stringify(`${HOSTILE}${s}`).slice(1, -1);
    return FULL.split("core-staging").join(h("W"))
      .split("shop.orders").join(h("C"))
      .split("0 2 * * *").join(h("T"));
  }

  it("draws hostile names as text: no element or handler comes of them", async () => {
    const json = hostilePlan();
    const model = modelOf(json);
    const scene = await layoutDeployment(toDiagram(model), measure);
    const { body } = drawDeployment(scene, { title: HOSTILE, fontFamily: "sans-serif" });
    assert.strictEqual(body.querySelectorAll("img, script, iframe, foreignObject").length, 0);
    for (const el of Array.from(body.querySelectorAll("*"))) {
      for (const a of Array.from(el.attributes)) assert.ok(!/^on/i.test(a.name), `${el.tagName} has ${a.name}`);
    }
    const texts = Array.from(body.querySelectorAll("text")).map((t) => t.textContent ?? "");
    assert.ok(texts.some((t) => t.includes(HOSTILE)), "the hostile name is there, as text");
  });

  it("the page shows hostile names, refusal text and the notice as text only", async () => {
    const hostileRefusal = { code: `${HOSTILE}code`, message: `${HOSTILE}message`, override: HOSTILE };
    const j = JSON.parse(hostilePlan()) as Record<string, unknown>;
    j.refusals = [hostileRefusal];
    const payload = payloadOf(JSON.stringify(j), 1);
    assert.strictEqual(payload.notice?.kind, "refused");
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload, planning: false } });
    try {
      page.load("deployment");
      await until(() => page.root.querySelector(".bynk-dnode") !== null, "the drawing");
      assert.strictEqual(page.root.querySelectorAll("img, script, iframe").length, 0);
      for (const el of Array.from(page.root.querySelectorAll("*"))) {
        for (const a of Array.from(el.attributes)) assert.ok(!/^on/i.test(a.name), `${el.tagName} has ${a.name}`);
      }
      const refusals = page.root.querySelector(".bynk-deploy-refusals");
      assert.ok(refusals?.textContent?.includes(`${HOSTILE}code: ${HOSTILE}message`), "the refusal, verbatim");
      assert.ok(page.root.querySelector(".bynk-deploy-notice--refused"));
    } finally {
      page.dispose();
    }
  });

  it("an older bynk shows its message and draws nothing", () => {
    const payload = payloadOf(OLD);
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload } });
    try {
      page.load("deployment");
      assert.match(page.root.querySelector(".bynk-deploy-notice--unavailable")?.textContent ?? "", /needs bynk v0\.874\.0 or later/);
      assert.strictEqual(page.root.querySelectorAll(".bynk-dnode, svg").length, 0);
    } finally {
      page.dispose();
    }
  });

  it("every failure shows a message, never a blank page", () => {
    for (const payload of [
      payloadForOutcome({ kind: "failed", detail: "bynk: boom" }, "staging"),
      payloadForOutcome({ kind: "cancelled" }, "staging"),
      payloadForOutcome({ kind: "failed", detail: "", refusals: [{ code: "c", message: "m" }] }, "staging"),
    ]) {
      const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload } });
      try {
        page.load("deployment");
        assert.ok((page.root.textContent ?? "").trim().length > 20, JSON.stringify(payload.notice));
        assert.ok(page.root.querySelector(".bynk-deploy-notice"));
      } finally {
        page.dispose();
      }
    }
  });

  it("posts only `refresh`: from Refresh and from Retry, nothing else", () => {
    const payload = payloadForOutcome({ kind: "cancelled" }, "staging");
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload } });
    try {
      page.load("deployment");
      (page.root.querySelector("#bynk-deploy-retry") as HTMLButtonElement).click();
      (page.root.querySelector("#bynk-deploy-refresh") as HTMLButtonElement).click();
      assert.deepStrictEqual(page.posted, [{ type: "refresh" }, { type: "refresh" }]);
    } finally {
      page.dispose();
    }
  });

  it("offers no second plan while one runs, and takes the host's update in place", () => {
    const payload = payloadForOutcome({ kind: "cancelled" }, "staging");
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload, planning: true } });
    try {
      page.load("deployment");
      assert.strictEqual((page.root.querySelector("#bynk-deploy-refresh") as HTMLButtonElement).disabled, true);
      page.post({ type: "deployment", payload, planning: false });
      assert.strictEqual((page.root.querySelector("#bynk-deploy-refresh") as HTMLButtonElement).disabled, false);
    } finally {
      page.dispose();
    }
  });

  it("lists what bynk printed on stderr under Warnings, as text", async () => {
    const payload = { ...payloadOf(NO_SIZE), stderr: `warning: no bundle size for Worker\n${HOSTILE}` };
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload } });
    try {
      page.load("deployment");
      await until(() => page.root.querySelector(".bynk-deploy-legend") !== null, "the legend");
      const box = page.root.querySelector(".bynk-deploy-stderr");
      assert.ok(box?.textContent?.includes("no bundle size for Worker"));
      assert.ok(box?.textContent?.includes(HOSTILE), "as text");
      assert.strictEqual(page.root.querySelectorAll("img, script").length, 0);
      assert.doesNotMatch(page.root.querySelector(".bynk-deploy-legend")?.textContent ?? "", /No size/, "no size claim while sizes are not drawn");
    } finally {
      page.dispose();
    }
  });

  it("takes the minimap away when the next view has nothing to draw", async () => {
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload: payloadOf(FULL) } });
    try {
      page.load("deployment");
      await until(() => page.document.querySelector(".bynk-minimap") !== null, "the minimap");
      page.post({ type: "deployment", payload: payloadForOutcome({ kind: "cancelled" }, "staging"), planning: false });
      assert.strictEqual(page.document.querySelector(".bynk-minimap"), null);
    } finally {
      page.dispose();
    }
  });
});

// ---- #266: the plan and drift overlay ----------------------------------------

const GROUPS = [{ key: "core", contexts: ["shop.orders", "shop.catalogue"], name: "acme-core" }];
const LEDGER = `version = 1

[environments.staging.workers.core]
deployed = true
contexts = ["shop.orders", "shop.catalogue"]

[environments.staging.workers.shop-payment]
deployed = true
`;
const overlayInputs = (over: Partial<OverlayInputs> = {}): OverlayInputs => ({ lock: LEDGER, drift: [], groups: GROUPS, ...over });
const withOrphans = (json: string): string => {
  const j = JSON.parse(json) as { orphans: Record<string, unknown> };
  j.orphans = {
    kv: [{ worker: "old-api", binding: "CACHE" }],
    workers: ["old-worker"],
    queues: ["old-queue"],
    other: [{ kind: "r2", worker: "old-api", binding: "BUCKET", detail: "bucket old" }],
  };
  return JSON.stringify(j);
};

describe("a requested cancel is a cancel, whatever bynk printed (#219)", () => {
  // The old plan (no contexts or triggers) would be "too old to draw" if it were read.
  for (const [what, result] of [
    ["an old plan and exit 0", { code: 0, stdout: OLD, stderr: "" }],
    ["a full plan and exit 0", { code: 0, stdout: FULL, stderr: "" }],
    ["a full plan and a refusing exit", { code: 1, stdout: FULL, stderr: "" }],
    ["nothing and a signal exit", { code: null, stdout: "", stderr: "" }],
  ] as const) {
    it(`gives the cancelled notice for ${what}, never "unavailable"`, () => {
      const payload = payloadForOutcome(planOutcomeKeepingPlan(result, true), "staging");
      assert.strictEqual(payload.notice?.kind, "cancelled");
      assert.strictEqual(payload.model, undefined);
    });
  }

  it("still says the old plan is too old when nobody cancelled", () => {
    const payload = payloadForOutcome(planOutcomeKeepingPlan({ code: 0, stdout: OLD, stderr: "" }, false), "staging");
    assert.strictEqual(payload.notice?.kind, "unavailable");
  });
});

describe("ghosts: the ledger's orphans beside the drawing (#266)", () => {
  it("are placed in a column to the right, never among the Workers, with no edge", async () => {
    const model = modelOf(withOrphans(FULL));
    assert.strictEqual(model.orphans.length, 4);
    const scene = await layoutDeployment(toDiagram(model), measure);
    assert.strictEqual(scene.ghosts.length, 4);
    const rightOfWorkers = Math.max(...scene.workers.map((w) => w.box.x + w.box.w));
    for (const g of scene.ghosts) {
      assert.ok(g.box.x >= rightOfWorkers, "right of every Worker");
      assert.ok(g.box.x + g.box.w <= scene.width && g.box.y + g.box.h <= scene.height, "inside the scene");
    }
    for (const a of scene.ghosts) {
      for (const b of scene.ghosts) {
        if (a === b) continue;
        assert.ok(a.box.y + a.box.h <= b.box.y || b.box.y + b.box.h <= a.box.y, "ghosts do not overlap");
      }
    }
    const ghostIds = new Set(scene.ghosts.map((g) => g.ghost.id));
    for (const e of scene.edges) assert.ok(!ghostIds.has(e.edge.from) && !ghostIds.has(e.edge.to), "never connected");
    assert.strictEqual(toDiagram(model).edges.filter((e) => ghostIds.has(e.from) || ghostIds.has(e.to)).length, 0);
  });

  it("are drawn dashed and faded, captioned in words, with an accessible name", async () => {
    const dom = setupDom();
    try {
      const scene = await layoutDeployment(toDiagram(modelOf(withOrphans(FULL))), measure);
      const { body } = drawDeployment(scene, { title: "t", fontFamily: "sans-serif" });
      const ghosts = Array.from(body.querySelectorAll(".bynk-dghost"));
      assert.strictEqual(ghosts.length, 4);
      for (const g of ghosts) {
        assert.ok(g.textContent?.includes(GHOST_CAPTION));
        assert.match(g.getAttribute("aria-label") ?? "", /in the ledger, not in the manifest/);
        assert.strictEqual(g.querySelectorAll("path, line, polyline").length, 0, "no edge");
      }
    } finally {
      dom.dispose();
    }
  });

  it("start at the margin when there is no Worker, and a plan with none draws none", async () => {
    const empty = { ...modelOf(withOrphans(FULL)), workers: [], edges: [] };
    const scene = await layoutDeployment(toDiagram(empty), measure);
    assert.ok(scene.ghosts.every((g) => g.box.x < 100));
    assert.strictEqual((await sceneOf(FULL)).ghosts.length, 0);
  });

  it("draw a hostile orphan name as text only", async () => {
    const dom = setupDom();
    try {
      const m = modelOf(withOrphans(FULL));
      const hostile = { ...m, orphans: m.orphans.map((o) => ({ ...o, name: `${HOSTILE}${o.name}`, detail: HOSTILE })) };
      const scene = await layoutDeployment(toDiagram(hostile), measure);
      const { body } = drawDeployment(scene, { title: "t", fontFamily: "sans-serif" });
      assert.strictEqual(body.querySelectorAll("img, script, iframe, foreignObject").length, 0);
      for (const el of Array.from(body.querySelectorAll("*"))) for (const a of Array.from(el.attributes)) assert.ok(!/^on/i.test(a.name));
      assert.ok(Array.from(body.querySelectorAll("text")).some((t) => (t.textContent ?? "").includes(HOSTILE)));
    } finally {
      dom.dispose();
    }
  });
});

describe("the overlay drawn on a Worker (#266)", () => {
  const drawn = async (payload: DeploymentPayload) => {
    const model = payload.model ?? payload.skeleton;
    assert.ok(model);
    const scene = await layoutDeployment(toDiagram(model, payload.overlay), measure);
    return { scene, ...drawDeployment(scene, { title: "t", fontFamily: "sans-serif" }) };
  };
  const planned = (json = FULL, code = 0) =>
    withOverlay(payloadForOutcome(planOutcomeKeepingPlan({ code, stdout: json, stderr: "" }, false), "staging", GROUPS), overlayInputs());
  let dom: Dom;
  beforeEach(() => {
    dom = setupDom();
  });
  afterEach(() => dom.dispose());

  it("each Worker shows its action and its drift as text and a class, not colour alone", async () => {
    const { body } = await drawn(planned());
    const nodes = Array.from(body.querySelectorAll(".bynk-dnode"));
    assert.strictEqual(nodes.length, 2);
    for (const n of nodes) {
      assert.match(n.querySelector(".bynk-daction")?.textContent ?? "", /deploy/);
      assert.match(n.querySelector(".bynk-ddrift-text")?.textContent ?? "", /^✓ in sync$/);
      assert.ok(n.classList.contains("bynk-ddrift--in-sync"));
      assert.match(n.getAttribute("aria-label") ?? "", /✓ in sync/);
    }
  });

  it("without a language server every deployed Worker says drift unknown, and the diagram still draws", async () => {
    const p = withOverlay(planned(), overlayInputs({ drift: null }));
    const { body } = await drawn(p);
    assert.strictEqual(body.querySelectorAll(".bynk-dnode").length, 2);
    assert.deepStrictEqual(
      Array.from(body.querySelectorAll(".bynk-ddrift-text")).map((t) => t.textContent),
      ["? drift unknown", "? drift unknown"],
    );
  });

  it("outlines the Worker a refusal names and says refused in words; the others are not outlined", async () => {
    const j = JSON.parse(FULL) as Record<string, unknown>;
    j.refusals = [{ code: "c", message: "m", context: "shop.payment" }];
    const { body, scene } = await drawn(planned(JSON.stringify(j), 1));
    const refused = Array.from(body.querySelectorAll(".bynk-dnode--refused"));
    assert.strictEqual(refused.length, 1);
    assert.strictEqual(refused[0].getAttribute("data-bynk-ref"), "shop-payment-staging");
    assert.ok(refused[0].textContent?.includes(REFUSED_TEXT));
    assert.match(refused[0].getAttribute("aria-label") ?? "", /refused by the plan/);
    assert.strictEqual(scene.workers.length, 2);
  });

  it("a refusal that names no Worker outlines nothing, and the banner still lists it", async () => {
    const j = JSON.parse(FULL) as Record<string, unknown>;
    j.refusals = [{ code: "c", message: "m" }];
    const p = planned(JSON.stringify(j), 1);
    const { body } = await drawn(p);
    assert.strictEqual(body.querySelectorAll(".bynk-dnode--refused").length, 0);
    assert.strictEqual(p.refusals.length, 1);
  });

  it("a skeleton Worker says not planned yet in place of an action, and has no bindings, triggers or edges", async () => {
    const base = payloadForOutcome({ kind: "cancelled" }, "staging");
    const p = withOverlay(base, overlayInputs());
    const { body, scene } = await drawn(p);
    assert.ok(scene.workers.length > 0);
    for (const n of Array.from(body.querySelectorAll(".bynk-dnode"))) {
      assert.strictEqual(n.querySelector(".bynk-daction")?.textContent, "not planned yet");
      assert.ok(n.classList.contains("bynk-dnode--skeleton"));
    }
    assert.strictEqual(body.querySelectorAll(".bynk-dchip, .bynk-dtrigger, .bynk-dedge, .bynk-dbadge, .bynk-dghost").length, 0);
  });

  it("a hostile Worker, drift text and refusal subject are text: no element or handler", async () => {
    const j = JSON.parse(hostilePlanFor(FULL)) as Record<string, unknown>;
    j.refusals = [{ code: "c", message: "m", worker: `${HOSTILE}W` }];
    const { body } = await drawn(planned(JSON.stringify(j), 1));
    assert.strictEqual(body.querySelectorAll("img, script, iframe, foreignObject").length, 0);
    for (const el of Array.from(body.querySelectorAll("*"))) for (const a of Array.from(el.attributes)) assert.ok(!/^on/i.test(a.name), a.name);
    assert.ok(body.querySelector(".bynk-dnode--refused"), "the hostile-named Worker is the refused one");
  });
});

function hostilePlanFor(json: string): string {
  return json.split("core-staging").join(JSON.stringify(`${HOSTILE}W`).slice(1, -1));
}

describe("the page's skeleton, stale banner and legend (#266)", () => {
  const skeletonPayload = (kind: "cancelled" | "failed" = "cancelled"): DeploymentPayload =>
    withOverlay(
      kind === "cancelled"
        ? payloadForOutcome({ kind: "cancelled" }, "staging")
        : payloadForOutcome({ kind: "failed", detail: "bynk: boom" }, "staging"),
      overlayInputs(),
    );

  it("a skeleton is drawn, marked not planned yet, and posts nothing until Plan… is pressed; then only `refresh`", async () => {
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload: skeletonPayload(), planning: false } });
    try {
      page.load("deployment");
      await until(() => page.root.querySelector(".bynk-dnode") !== null, "the skeleton");
      assert.match(page.root.querySelector(".bynk-deploy-skeleton")?.textContent ?? "", /Not planned yet/);
      assert.deepStrictEqual(page.posted, [], "nothing runs on load");
      const plan = page.root.querySelector("#bynk-deploy-plan") as HTMLButtonElement;
      assert.strictEqual(plan.textContent, "Plan…");
      assert.strictEqual(plan.disabled, false);
      plan.click();
      assert.deepStrictEqual(page.posted, [{ type: "refresh" }]);
    } finally {
      page.dispose();
    }
  });

  it("while the first plan runs the skeleton says so, and offers no second plan", async () => {
    const planning = withOverlay(payloadForOutcome({ kind: "cancelled" }, "staging"), overlayInputs());
    const p = { ...planning, notice: { kind: "planning" as const, title: "Planning…", text: "…" } };
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload: p, planning: true } });
    try {
      page.load("deployment");
      await until(() => page.root.querySelector(".bynk-dnode") !== null, "the skeleton");
      assert.match(page.root.querySelector(".bynk-deploy-skeleton h2")?.textContent ?? "", /Not planned yet — planning…/);
      assert.strictEqual((page.root.querySelector("#bynk-deploy-plan") as HTMLButtonElement).disabled, true);
    } finally {
      page.dispose();
    }
  });

  it("a failed plan keeps the skeleton and the failure notice, with Plan… and not a second Retry", async () => {
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload: skeletonPayload("failed"), planning: false } });
    try {
      page.load("deployment");
      await until(() => page.root.querySelector(".bynk-dnode") !== null, "the skeleton");
      assert.match(page.root.querySelector(".bynk-deploy-notice--failed")?.textContent ?? "", /boom/);
      assert.ok(page.root.querySelector("#bynk-deploy-plan"));
      assert.strictEqual(page.root.querySelector("#bynk-deploy-retry"), null);
    } finally {
      page.dispose();
    }
  });

  it("an empty skeleton says there is nothing to draw yet, never a blank panel", () => {
    const p = withOverlay(payloadForOutcome({ kind: "cancelled" }, "staging"), { lock: undefined, drift: null, groups: [] });
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload: p } });
    try {
      page.load("deployment");
      assert.match(page.root.querySelector(".bynk-deploy-empty")?.textContent ?? "", /Nothing is declared/);
      assert.ok(page.root.querySelector("#bynk-deploy-plan"));
    } finally {
      page.dispose();
    }
  });

  it("a stale plan shows the banner and Refresh; a fresh one does not", async () => {
    const p = withOverlay(payloadOf(FULL), overlayInputs(), true);
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload: p } });
    try {
      page.load("deployment");
      await until(() => page.root.querySelector(".bynk-dnode") !== null, "the drawing");
      assert.match(page.root.querySelector(".bynk-deploy-stale")?.textContent ?? "", /The project has changed since this plan: Refresh/);
      (page.root.querySelector("#bynk-deploy-stale-refresh") as HTMLButtonElement).click();
      assert.deepStrictEqual(page.posted, [{ type: "refresh" }]);
      page.post({ type: "deployment", payload: withOverlay(payloadOf(FULL), overlayInputs(), false), planning: false });
      assert.strictEqual(page.root.querySelector(".bynk-deploy-stale"), null);
    } finally {
      page.dispose();
    }
  });

  it("the legend lists every drift state, the ghost and the refusal outline", async () => {
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload: withOverlay(payloadOf(FULL), overlayInputs()) } });
    try {
      page.load("deployment");
      await until(() => page.root.querySelector(".bynk-deploy-legend") !== null, "the legend");
      const legend = page.root.querySelector(".bynk-deploy-legend")?.textContent ?? "";
      for (const words of ["in sync", "compatible change", "breaking change", "contract changed", "new service", "service removed", "not deployed", "drift unknown", "in the ledger, not in the manifest", "refused", "▣ R2 bucket", "▤ D1 database"]) {
        assert.ok(legend.includes(words), words);
      }
    } finally {
      page.dispose();
    }
  });

  it("a skeleton's legend does not claim a bynk is missing queue roles", async () => {
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload: skeletonPayload() } });
    try {
      page.load("deployment");
      await until(() => page.root.querySelector(".bynk-deploy-legend") !== null, "the legend");
      assert.doesNotMatch(page.root.querySelector(".bynk-deploy-legend")?.textContent ?? "", /No queue arrows/);
    } finally {
      page.dispose();
    }
  });

  it("the overlay of a skeleton is the same text as a plan's", () => {
    const i = overlayInputs({ drift: null });
    assert.ok(overlayFor(skeletonModel("staging", i), i).workers.every((w) => w.text === "? drift unknown"));
  });
});
