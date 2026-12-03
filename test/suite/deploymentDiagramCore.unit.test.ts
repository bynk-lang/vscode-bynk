// #265, slice 2 of the deployment diagram (#219): what a plan run comes to as a
// page view, the guards on what the page may post, and the refresh gate. Pure: no
// editor. Fixtures are the real plans from slice 1 (see deploymentCore.unit.test.ts).

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { planOutcomeKeepingPlan } from "../../src/deployPlan";
import {
  MAX_ENTRIES,
  MAX_TEXT,
  RefreshGate,
  failedPayload,
  pageAction,
  pageErrorLine,
  payloadForOutcome,
  untrustedPayload,
} from "../../src/deploymentDiagramCore";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
const text = (name: string): string => fs.readFileSync(path.join(FIX, name), "utf8");
const FULL = text("deploy-plan-v0884.json");
const OLD = text("deploy-plan.json");
const MINIMAL = text("deploy-plan-refusal-minimal.json");
const ok = (stdout: string) => ({ code: 0, stdout, stderr: "" });
const refusal = { code: "bynk.deploy.recreate_needs_yes", message: "would recreate bucket `b`; pass --yes", override: "--yes" };
const REFUSED_WITH_PLAN = JSON.stringify({ ...JSON.parse(FULL), refusals: [refusal] });

describe("payloadForOutcome (#265)", () => {
  it("a v0.884.8 plan is drawn: a model, no notice", () => {
    const p = payloadForOutcome(planOutcomeKeepingPlan(ok(FULL), false), "staging");
    assert.strictEqual(p.environment, "staging");
    assert.strictEqual(p.notice, undefined);
    assert.deepStrictEqual(p.model?.workers.map((w) => w.id), ["core-staging", "shop-payment-staging"]);
  });

  it("carries what bynk printed on stderr beside a drawn plan, clipped", () => {
    const stderr = "warning: no bundle size for Worker `core-staging`\n";
    const drawn = payloadForOutcome(planOutcomeKeepingPlan({ code: 0, stdout: FULL, stderr }, false), "staging", [], undefined, stderr);
    assert.strictEqual(drawn.stderr, stderr.trim());
    // `plan` carries it already (outcome.warnings) when the caller passes none.
    const viaOutcome = payloadForOutcome(planOutcomeKeepingPlan({ code: 0, stdout: FULL, stderr }, false), "staging");
    assert.strictEqual(viaOutcome.stderr, stderr.trim());
    const refused = payloadForOutcome(planOutcomeKeepingPlan({ code: 1, stdout: REFUSED_WITH_PLAN, stderr: "x" }, false), "staging", [], undefined, stderr);
    assert.strictEqual(refused.stderr, stderr.trim());
    const none = payloadForOutcome(planOutcomeKeepingPlan(ok(FULL), false), "staging");
    assert.strictEqual(none.stderr, undefined, "nothing printed, nothing shown");
    const long = payloadForOutcome(planOutcomeKeepingPlan(ok(FULL), false), "staging", [], undefined, "w".repeat(MAX_TEXT * 2));
    assert.ok((long.stderr?.length ?? 0) <= MAX_TEXT);
  });

  it("an older bynk draws nothing and says which bynk is needed", () => {
    const p = payloadForOutcome(planOutcomeKeepingPlan(ok(OLD), false), "staging", [], "v0.639.1");
    assert.strictEqual(p.model, undefined, "no partial or derived drawing");
    assert.strictEqual(p.notice?.kind, "unavailable");
    assert.match(p.notice?.text ?? "", /needs bynk v0\.874\.0 or later/);
    assert.match(p.notice?.text ?? "", /this is v0\.639\.1/);
  });

  it("a refused plan is drawn with its refusals beside it", () => {
    const p = payloadForOutcome(planOutcomeKeepingPlan({ code: 1, stdout: REFUSED_WITH_PLAN, stderr: "x" }, false), "staging");
    assert.strictEqual(p.model?.workers.length, 2);
    assert.strictEqual(p.notice?.kind, "refused");
    assert.deepStrictEqual(p.refusals, [refusal], "the compiler's own text, verbatim");
  });

  it("a failed run with refusals shows them, and draws nothing", () => {
    const p = payloadForOutcome(planOutcomeKeepingPlan({ code: 1, stdout: MINIMAL, stderr: "e" }, false), "staging");
    assert.strictEqual(p.model, undefined);
    assert.strictEqual(p.notice?.kind, "refused");
    assert.strictEqual(p.refusals[0].code, "bynk.deploy.project_undeployable");
  });

  it("a failed run without refusals shows what bynk printed, never an empty panel", () => {
    const boom = payloadForOutcome(planOutcomeKeepingPlan({ code: 1, stdout: "", stderr: "bynk: error: boom" }, false), "staging");
    assert.strictEqual(boom.notice?.kind, "failed");
    assert.match(boom.notice?.text ?? "", /boom/);
    const silent = payloadForOutcome({ kind: "failed", detail: "  " }, "staging");
    assert.ok((silent.notice?.text ?? "").length > 0);
  });

  it("a cancelled run says so, with nothing drawn", () => {
    const p = payloadForOutcome(planOutcomeKeepingPlan({ code: null, stdout: "", stderr: "" }, true), "staging");
    assert.strictEqual(p.notice?.kind, "cancelled");
    assert.strictEqual(p.model, undefined);
  });

  it("a cancelled run does not say nothing is drawn: a skeleton may be (#266 review)", () => {
    const text = payloadForOutcome({ kind: "cancelled" }, "staging").notice?.text ?? "";
    assert.doesNotMatch(text, /Nothing was drawn/);
    assert.match(text, /bynk\.toml and bynk\.deploy\.lock only/);
  });

  it("a missing bynk is actionable", () => {
    const message = "could not run `bynk` (ENOENT). Install the Bynk toolchain, or point the `bynk.bynkPath` setting at the `bynk` executable.";
    const p = failedPayload("staging", message, true);
    assert.strictEqual(p.notice?.kind, "failed");
    assert.strictEqual(p.notice?.text, message, "one instruction, not two (and never \"newer\" for a binary that is not there)");
  });

  it("an untrusted workspace is a message, with no model", () => {
    const p = untrustedPayload("staging");
    assert.strictEqual(p.notice?.kind, "untrusted");
    assert.strictEqual(p.model, undefined);
  });

  it("bounds what it hands the page", () => {
    const many = Array.from({ length: MAX_ENTRIES + 20 }, (_, i) => ({ code: `c${i}`, message: "m".repeat(MAX_TEXT * 2) }));
    const p = payloadForOutcome({ kind: "failed", detail: "x", refusals: many }, "staging");
    assert.strictEqual(p.refusals.length, MAX_ENTRIES);
    assert.ok(p.refusals.every((r) => r.message.length <= MAX_TEXT));
    const long = payloadForOutcome({ kind: "failed", detail: "y".repeat(MAX_TEXT * 3) }, "staging");
    assert.ok((long.notice?.text.length ?? 0) <= MAX_TEXT);
  });

  it("carries no secret value: the payload's keys are the model's", () => {
    const p = payloadForOutcome(planOutcomeKeepingPlan(ok(FULL), false), "staging");
    const keys = new Set<string>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (keys.add(k), walk(x));
    };
    walk(p);
    assert.ok(![...keys].some((k) => /value|token|password/i.test(k)), [...keys].join(","));
  });
});

describe("pageAction: what the page may ask for (#265)", () => {
  it("accepts refresh, ignoring any field it comes with", () => {
    assert.deepStrictEqual(pageAction({ type: "refresh" }), { kind: "refresh" });
    assert.deepStrictEqual(pageAction({ type: "refresh", environment: "--yes", root: "/etc" }), { kind: "refresh" });
  });

  it("accepts a page error as one short line, to be logged and never acted on", () => {
    const a = pageAction({ type: "error", message: "boom\nsecond line\u0000" + "x".repeat(1000) });
    assert.strictEqual(a?.kind, "pageError");
    if (a?.kind === "pageError") {
      assert.ok(!/[\n\u0000]/.test(a.text));
      assert.ok(a.text.length <= 300);
    }
    assert.strictEqual(pageErrorLine("  hi  "), "hi");
  });

  it("drops everything else: later slices' messages, malformed and hostile ones", () => {
    const dropped: unknown[] = [
      undefined,
      null,
      "refresh",
      42,
      [],
      [{ type: "refresh" }],
      {},
      { type: 1 },
      { type: "error" },
      { type: "error", message: 5 },
      // Without what the host last sent, these name nothing it holds.
      { type: "selectEnvironment", name: "production" },
      { type: "selectEnvironment", name: "--yes" },
      { type: "reveal", uri: "file:///etc/passwd", range: null },
      { type: "reveal", id: "core-staging#c0" },
      { type: "copyText" },
      { type: "copyText", text: 5 },
      { type: "saveFile", name: "../x", data: "" },
      { type: "highlight", uri: "", range: null },
      { type: "action", action: "revert", environment: "production", worker: "core" },
      { type: "command:workbench.action.reloadWindow" },
      { type: "Refresh" },
    ];
    for (const m of dropped) assert.strictEqual(pageAction(m), undefined, JSON.stringify(m));
  });
});

describe("RefreshGate (#265)", () => {
  it("runs nothing when the workspace is not trusted", async () => {
    let ran = 0;
    const gate = new RefreshGate();
    assert.strictEqual(await gate.run(() => false, async () => void ran++), "untrusted");
    assert.strictEqual(ran, 0);
    assert.strictEqual(gate.busy, false);
  });

  it("re-checks trust each time it is asked, not once", async () => {
    let trusted = true;
    let ran = 0;
    const gate = new RefreshGate();
    assert.strictEqual(await gate.run(() => trusted, async () => void ran++), "ran");
    trusted = false;
    assert.strictEqual(await gate.run(() => trusted, async () => void ran++), "untrusted");
    assert.strictEqual(ran, 1);
  });

  it("a refresh while a plan runs does not start a second one", async () => {
    const gate = new RefreshGate();
    let concurrent = 0;
    let peak = 0;
    let release!: () => void;
    const slow = (): Promise<void> =>
      new Promise<void>((resolve) => {
        concurrent++;
        peak = Math.max(peak, concurrent);
        release = () => {
          concurrent--;
          resolve();
        };
      });
    const first = gate.run(() => true, slow);
    assert.strictEqual(gate.busy, true);
    assert.strictEqual(await gate.run(() => true, slow), "busy");
    assert.strictEqual(await gate.run(() => true, slow), "busy");
    release();
    assert.strictEqual(await first, "ran");
    assert.strictEqual(peak, 1, "one plan at a time");
    assert.strictEqual(gate.busy, false);
    // And it is free again afterwards.
    const again = gate.run(() => true, async () => undefined);
    assert.strictEqual(await again, "ran");
  });

  it("is free again after a plan that throws", async () => {
    const gate = new RefreshGate();
    await assert.rejects(gate.run(() => true, async () => Promise.reject(new Error("x"))));
    assert.strictEqual(gate.busy, false);
  });
});

describe("the diagram core stays portable (#265)", () => {
  for (const entry of ["src/deploymentDiagramCore.ts", "src/diagram/deployment/render.ts"]) {
    it(`${entry} bundles for the browser: no Node import, no \`vscode\``, async () => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const esbuild = require("esbuild") as typeof import("esbuild");
      const result = await esbuild.build({
        entryPoints: [path.resolve(__dirname, "../../..", entry)],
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
  }
});
