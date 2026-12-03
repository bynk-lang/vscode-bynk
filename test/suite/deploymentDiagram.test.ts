// #265 integration test: Bynk: Show Deployment Diagram, against the stand-in
// `bynk` (test/fixtures/fake-bynk), in a project copied from test/fixtures/groups.
// The stand-in prints whichever plan `BYNK_FAKE_DEPLOY_PLAN` names (the real
// v0.884.8 documents from slice 1), so nothing here can reach Cloudflare. The
// command runs one dry run through `runPlanReadOnly`, never `--yes` or `--prune`,
// leaves `bynk.schema.lock` byte for byte, and shows one panel.
//
// `deploy-plan-refused-with-plan.json` is DERIVED (the real plan plus a refusal):
// v0.884.8's dry run never prints a full plan beside a refusal, so the shape
// cannot be captured (design 2.1).
//
// Not covered here: pressing Cancel on the progress notification (the test API
// cannot click it); the cancelled outcome is covered in
// deploymentDiagramCore.unit.test.ts, and the refresh gate there too. An
// untrusted workspace cannot be entered from a running test either: the trust
// gate is the pure `RefreshGate`, tested to run nothing when not trusted.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";

import type { DeploymentPayload } from "../../src/deploymentDiagramCore";
import { useFakeBynk } from "./fakeBynk";

const EXT_ID = "bynk-lang.bynk-vscode";
const FIXTURE = path.resolve(__dirname, "../../../test/fixtures/groups");
const LOCK_TEXT = "version = 2\n\n[events]\n\n# the committed lock\n";

function need<T>(v: T | undefined): T {
  assert.ok(v !== undefined, "a payload");
  return v;
}

const panels = (): number =>
  vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.label.startsWith("Bynk: Deployment")).length;

describe("Bynk deployment diagram (#265)", () => {
  let dir: string;
  let fake: Awaited<ReturnType<typeof useFakeBynk>>;
  let seen = 0;
  const runs = () => fake.read().slice(seen).filter((e) => e.argv?.[0] === "deploy");
  const show = (preset: unknown = "staging") =>
    vscode.commands.executeCommand<DeploymentPayload | undefined>("bynk.showDeploymentDiagram", preset);
  const useFixture = (plan: string | undefined, exit = 0): void => {
    if (plan) process.env.BYNK_FAKE_DEPLOY_PLAN = plan;
    else delete process.env.BYNK_FAKE_DEPLOY_PLAN;
    process.env.BYNK_FAKE_DEPLOY_EXIT = String(exit);
  };

  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
    const workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
    dir = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".dd-")));
    fs.cpSync(FIXTURE, dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "bynk.schema.lock"), LOCK_TEXT);
    const orders = vscode.Uri.file(path.join(dir, "src", "shop", "orders.bynk"));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(orders));
    fake = await useFakeBynk();
  });
  after(async () => {
    for (const v of ["BYNK_FAKE_DEPLOY_PLAN", "BYNK_FAKE_DEPLOY_EXIT", "BYNK_FAKE_DEPLOY_LOCK", "BYNK_FAKE_DEPLOY"]) delete process.env[v];
    await fake?.restore();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    seen = fake.read().length;
  });

  it("draws a v0.884.8 plan: one dry run, read-only, the lock untouched, one panel", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    useFixture("deploy-plan-v0884.json");
    process.env.BYNK_FAKE_DEPLOY_LOCK = "1"; // the driver rewrites the lock on a dry run
    const payload = need(await show());
    assert.strictEqual(payload.notice, undefined);
    assert.deepStrictEqual(payload.model?.workers.map((w) => w.id), ["core-staging", "shop-payment-staging"]);
    const ran = runs();
    assert.strictEqual(ran.length, 1, "one plan");
    assert.deepStrictEqual(ran[0].argv, ["deploy", "--dry-run", "--format", "json", "--env", "staging"]);
    assert.ok(!ran[0].argv?.some((a) => a === "--yes" || a === "--prune" || a === "--secrets-file"));
    assert.strictEqual(fs.readFileSync(path.join(dir, "bynk.schema.lock"), "utf8"), LOCK_TEXT, "bynk.schema.lock is byte-identical");
    assert.deepStrictEqual(await vscode.commands.executeCommand("bynk._deploymentDiagram"), payload);
    // A second run reuses the one panel.
    await show();
    assert.strictEqual(panels(), 1, "a singleton panel");
    delete process.env.BYNK_FAKE_DEPLOY_LOCK;
  });

  it("an older bynk: nothing drawn, and the message names the bynk needed", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    useFixture("deploy-plan.json");
    const payload = need(await show());
    assert.strictEqual(payload.model, undefined);
    assert.strictEqual(payload.notice?.kind, "unavailable");
    assert.match(payload.notice?.text ?? "", /needs bynk v0\.874\.0 or later/);
  });

  it("a refused plan is drawn with its refusal; a refusal with no plan lists the refusal only", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    useFixture("deploy-plan-refused-with-plan.json", 1);
    const drawn = need(await show());
    assert.strictEqual(drawn.model?.workers.length, 2);
    assert.strictEqual(drawn.notice?.kind, "refused");
    assert.strictEqual(drawn.refusals[0].code, "bynk.deploy.recreate_needs_yes");
    useFixture("deploy-plan-refusal-minimal.json", 1);
    const listed = need(await show());
    assert.strictEqual(listed.model, undefined);
    assert.strictEqual(listed.notice?.kind, "refused");
    assert.strictEqual(listed.refusals[0].code, "bynk.deploy.project_undeployable");
  });

  it("a failed run shows what bynk said, not a blank panel", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    useFixture(undefined);
    process.env.BYNK_FAKE_DEPLOY = "agent-move";
    try {
      const payload = need(await show());
      assert.strictEqual(payload.model, undefined);
      assert.strictEqual(payload.notice?.kind, "failed");
      assert.ok((payload.notice?.text ?? "").length > 0);
    } finally {
      delete process.env.BYNK_FAKE_DEPLOY;
    }
  });

  it("a missing bynk says how to fix it", async function () {
    this.timeout(60_000);
    const config = vscode.workspace.getConfiguration("bynk");
    const previous = config.inspect<string>("bynkPath")?.globalValue;
    await config.update("bynkPath", path.join(dir, "no-such-bynk"), vscode.ConfigurationTarget.Global);
    try {
      const payload = need(await show());
      assert.strictEqual(payload.model, undefined);
      assert.strictEqual(payload.notice?.kind, "failed");
      assert.match(payload.notice?.text ?? "", /bynk\.bynkPath/);
    } finally {
      await config.update("bynkPath", previous, vscode.ConfigurationTarget.Global);
    }
  });

  it("an environment name that looks like a flag runs nothing", async () => {
    for (const bad of ["--yes", "-x", "a b", ""]) {
      assert.strictEqual(await show(bad), undefined);
    }
    assert.strictEqual(runs().filter((e) => e.argv?.includes("--yes")).length, 0);
  });
});
