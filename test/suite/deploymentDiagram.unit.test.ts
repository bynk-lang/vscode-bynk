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
import { drawDeployment } from "../../src/diagram/deployment/draw";
import { toDiagram } from "../../src/diagram/deployment/ir";
import { layoutDeployment } from "../../src/diagram/deployment/layout";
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
    assert.ok(other.length > 0, "every_kind has r2, d1, … bindings");
    assert.ok(other.some((c) => /^r2: /.test(c.text)));
    assert.ok(other.some((c) => /^d1: /.test(c.text)));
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
