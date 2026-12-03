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

  // ---- #266: the plan and drift overlay ---------------------------------------

  /** Close the panel, so the next command opens a fresh one: the host keeps a drawn
   *  plan of the same environment on screen while it re-plans, so a test of the
   *  first paint must not inherit one. */
  const closePanel = async (): Promise<void> => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await until(panels, (n) => n === 0, "the panel to close");
    // The project is found from the open source file: put it back.
    const orders = vscode.Uri.file(path.join(dir, "src", "shop", "orders.bynk"));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(orders));
  };
  const posts = () =>
    vscode.commands.executeCommand<{ planning: boolean; planned: boolean; hasModel: boolean; hasSkeleton: boolean; stale: boolean; notice?: string }[]>(
      "bynk._deploymentPosts",
    );
  const current = () => vscode.commands.executeCommand<DeploymentPayload | undefined>("bynk._deploymentDiagram");
  async function until<T>(read: () => Thenable<T> | T, ok: (v: T) => boolean, what: string): Promise<T> {
    for (let i = 0; i < 100; i++) {
      const v = await read();
      if (ok(v)) return v;
      await new Promise((r) => setTimeout(r, 50));
    }
    return assert.fail(`timed out waiting for ${what}`);
  }
  const LEDGER = [
    "version = 1",
    "",
    "[environments.staging.workers.core]",
    "deployed = true",
    'contexts = ["shop.orders", "shop.catalogue"]',
    "",
    "[environments.staging.workers.shop-payment]",
    "deployed = false",
    "",
  ].join("\n");

  it("posts the skeleton first, marked not planned yet, then the plan replaces it", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    await closePanel();
    useFixture("deploy-plan-v0884.json");
    const before = (await posts()).length;
    const payload = need(await show());
    const mine = (await posts()).slice(before);
    assert.ok(mine.length >= 2, JSON.stringify(mine));
    assert.deepStrictEqual(
      [mine[0].planning, mine[0].planned, mine[0].hasModel, mine[0].hasSkeleton, mine[0].notice],
      [true, false, false, true, "planning"],
      "the first paint: the skeleton, while the plan runs",
    );
    const last = mine[mine.length - 1];
    assert.deepStrictEqual([last.planning, last.planned, last.hasModel, last.hasSkeleton], [false, true, true, false], "the plan replaces it");
    assert.strictEqual(payload.planned, true);
    assert.strictEqual(payload.skeleton, undefined);
    assert.strictEqual(payload.overlay?.workers.length, 2);
    assert.strictEqual(runs().length, 1, "one plan, started by the command");
  });

  it("a cancelled plan leaves the skeleton, with the notice", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    await closePanel();
    useFixture("deploy-plan-v0884.json");
    process.env.BYNK_FAKE_DEPLOY_DELAY_MS = "20000";
    try {
      const before = (await posts()).length;
      const pending = show();
      await until(posts, (p) => p.length > before, "the skeleton");
      await until(() => runs().length, (n) => n >= 1, "the plan to start");
      // The seam says whether a plan was in flight: retry until it was, and insist it cancelled one.
      const cancelled = await until(
        () => vscode.commands.executeCommand<boolean>("bynk._cancelDeploymentPlan"),
        (c) => c === true,
        "a plan in flight to cancel",
      );
      assert.strictEqual(cancelled, true, "the cancel reached a running plan");
      const payload = need(await pending);
      assert.strictEqual(payload.notice?.kind, "cancelled");
      assert.strictEqual(payload.model, undefined);
      assert.strictEqual(payload.planned, false);
      assert.ok(payload.skeleton && payload.skeleton.workers.length > 0, "the skeleton stays");
      assert.strictEqual(payload.skeleton.source, "skeleton");
    } finally {
      delete process.env.BYNK_FAKE_DEPLOY_DELAY_MS;
    }
  });

  it("a failed plan keeps the skeleton and the failure", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    await closePanel();
    useFixture(undefined);
    process.env.BYNK_FAKE_DEPLOY = "agent-move";
    try {
      const payload = need(await show());
      assert.strictEqual(payload.notice?.kind, "failed");
      assert.strictEqual(payload.model, undefined);
      assert.ok((payload.skeleton?.workers.length ?? 0) > 0);
    } finally {
      delete process.env.BYNK_FAKE_DEPLOY;
    }
  });

  it("editing a source file marks the plan stale and runs NO plan; the next plan clears it", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    useFixture("deploy-plan-v0884.json");
    need(await show());
    assert.strictEqual((await current())?.stale, undefined, "fresh");
    const planned = runs().length;
    const file = path.join(dir, "src", "shop", "orders.bynk");
    await new Promise((r) => setTimeout(r, 100)); // an edit strictly after the plan started
    // One edit, and no putting it back: a second source change is a second event that
    // could land after the next plan starts and (rightly) mark that plan stale. The
    // fixture directory is this file's own copy, removed in `after`. The edit is made and
    // saved in the editor, so the host is told by the save, not by the operating system's
    // file watcher, whose event for a file written behind the editor's back can be late.
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    const edit = new vscode.WorkspaceEdit();
    edit.insert(doc.uri, new vscode.Position(doc.lineCount, 0), "\n// an edit\n");
    assert.ok(await vscode.workspace.applyEdit(edit), "the edit applies");
    assert.ok(await doc.save(), "the file saves");
    const stale = await until(current, (p) => p?.stale === true, "the stale flag");
    assert.strictEqual(stale?.planned, true, "the drawing is the same plan, marked");
    assert.strictEqual(runs().length, planned, "an edit planned nothing");
    assert.ok((await posts()).some((p) => p.stale));
    const before = (await posts()).length;
    need(await show());
    // The post that lands with the new plan is not stale. (Judged on that post, not on
    // whatever is current later: a stray event for the edit above could still arrive.)
    const landed = (await posts()).slice(before).find((p) => p.planned && !p.planning);
    assert.ok(landed, "the new plan landed");
    assert.strictEqual(landed.stale, false, "a new plan clears it");
  });

  it("the plan's own read-only run does not mark it stale", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    await closePanel(); // a fresh panel: nothing an earlier test did can mark this plan stale
    useFixture("deploy-plan-v0884.json");
    process.env.BYNK_FAKE_DEPLOY_LOCK = "1"; // the dry run rewrites bynk.schema.lock; the host puts it back
    try {
      need(await show());
      await new Promise((r) => setTimeout(r, 1000)); // let the watchers report
      assert.strictEqual((await current())?.stale, undefined);
    } finally {
      delete process.env.BYNK_FAKE_DEPLOY_LOCK;
    }
  });

  it("changing bynk.deploy.lock updates the overlay with NO plan", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    useFixture("deploy-plan-v0884.json");
    const lock = path.join(dir, "bynk.deploy.lock");
    const original = fs.readFileSync(lock, "utf8");
    try {
      need(await show());
      const planned = runs().length;
      const textOf = (p: DeploymentPayload | undefined, id: string) => p?.overlay?.workers.find((w) => w.id === id)?.text;
      fs.writeFileSync(lock, LEDGER);
      // The fixture's ledger records no `staging`: every Worker starts not deployed.
      assert.ok(need(await current()).overlay?.workers.every((w) => w.text === "○ not deployed"));
      const changed = await until(current, (p) => !(textOf(p, "core-staging") ?? "○").startsWith("○"), "the overlay to follow the ledger");
      assert.strictEqual(textOf(changed, "shop-payment-staging"), "○ not deployed", "recorded, but not deployed");
      assert.strictEqual(changed?.overlay?.ledger, "read");
      assert.strictEqual(changed?.planned, true);
      assert.strictEqual(runs().length, planned, "a ledger change planned nothing");
      // Deleting the ledger: nothing is recorded as deployed.
      fs.rmSync(lock);
      const none = await until(current, (p) => p?.overlay?.ledger === "none", "the overlay to see no ledger");
      assert.ok(none?.overlay?.workers.every((w) => w.text === "○ not deployed"));
      assert.strictEqual(runs().length, planned);
    } finally {
      fs.writeFileSync(lock, original);
    }
  });

  it("an environment name that looks like a flag runs nothing", async () => {
    for (const bad of ["--yes", "-x", "a b", ""]) {
      assert.strictEqual(await show(bad), undefined);
    }
    assert.strictEqual(runs().filter((e) => e.argv?.includes("--yes")).length, 0);
  });

  // #268: the hooks for #222 and #226, through the host's own handler. Against the stand-in
  // only: `revert` there reads a recorded document and never reaches Cloudflare.
  // `deploy-plan-v0884-production.json` is DERIVED (the real plan with `staging` replaced by
  // `production`): the stand-in prints whichever plan it is told to, so a production-named
  // plan is how the host's "environment on show" is a production-like one.
  describe("hooks: revert, versions and size (#268)", () => {
    const page = (message: unknown) => vscode.commands.executeCommand<void>("bynk._deploymentPageMessage", message);
    const win = vscode.window as unknown as Record<string, unknown>;
    const originals: Record<string, unknown> = {};
    let modals: { title: string; detail?: string }[] = [];
    let infos: string[] = [];
    let typedPrompts = 0;
    let answer: string | undefined;
    let typedAnswer: string | undefined;
    const reverts = () => fake.read().slice(seen).filter((e) => e.argv?.[0] === "revert").map((e) => e.argv as string[]);
    const real = () => reverts().filter((a) => a.includes("--yes"));
    const lockFile = () => path.join(dir, "bynk.deploy.lock");
    let originalLock = "";
    const ledger = (...entries: [env: string, worker: string, deployed: boolean][]): string =>
      ["version = 1", "", ...entries.flatMap(([e, w, d]) => [`[environments.${e}.workers.${w}]`, `deployed = ${d}`, ...(w === "core" ? ['contexts = ["shop.orders", "shop.catalogue"]'] : []), ""])].join("\n");
    const revert = (environment: string, worker: string) => ({ type: "action", action: "revert", environment, worker });

    before(() => {
      originalLock = fs.readFileSync(lockFile(), "utf8");
      for (const k of ["showWarningMessage", "showInformationMessage", "showErrorMessage", "showInputBox"]) originals[k] = win[k];
      win.showWarningMessage = async (title: string, opts: { detail?: string }, ...items: string[]) => {
        modals.push({ title, detail: opts?.detail });
        return answer === undefined ? undefined : items.find((i) => i === answer);
      };
      win.showInformationMessage = async (m: string) => (infos.push(m), undefined);
      win.showErrorMessage = async () => undefined;
      win.showInputBox = async () => (typedPrompts++, typedAnswer);
    });
    after(() => {
      for (const [k, v] of Object.entries(originals)) win[k] = v;
      fs.writeFileSync(lockFile(), originalLock);
      for (const v of ["BYNK_FAKE_REVERT", "BYNK_FAKE_REVERT_DELAY_MS"]) delete process.env[v];
    });
    beforeEach(() => {
      modals = [];
      infos = [];
      typedPrompts = 0;
      answer = undefined;
      typedAnswer = undefined;
      delete process.env.BYNK_FAKE_REVERT;
      delete process.env.BYNK_FAKE_REVERT_DELAY_MS;
      fs.writeFileSync(lockFile(), originalLock);
    });

    it("lists as revertible only the Workers the ledger records as deployed, and none from the skeleton", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884.json");
      fs.writeFileSync(lockFile(), ledger(["staging", "core", true], ["staging", "shop-payment", false]));
      const drawn = need(await show("staging"));
      assert.deepStrictEqual(drawn.revertable, ["core-staging"], "recorded as deployed; the other is recorded as not deployed");
      const first = (await posts())[0];
      assert.strictEqual(first.hasSkeleton, true);
      useFixture("deploy-plan-v0884.json");
      fs.writeFileSync(lockFile(), ledger(["other", "core", true]));
      await closePanel();
      assert.strictEqual(need(await show("staging")).revertable?.length, 0, "the ledger does not record this environment");
    });

    it("Revert on a group runs the existing dry-run-then-confirm flow with --worker, and nothing before the confirmation", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884.json");
      fs.writeFileSync(lockFile(), ledger(["staging", "core", true]));
      need(await show("staging"));
      answer = undefined; // the user dismisses the confirmation
      seen = fake.read().length;
      await page(revert("staging", "core-staging"));
      assert.deepStrictEqual(reverts(), [["revert", "--dry-run", "--format", "json", "--env", "staging", "--worker", "core"]]);
      assert.strictEqual(modals.length, 1, "the same confirmation");
      assert.match(modals[0].detail ?? "", /staging/);
      assert.strictEqual(real().length, 0, "nothing real before it is confirmed");
      answer = "Revert";
      seen = fake.read().length;
      await page(revert("staging", "core-staging"));
      assert.deepStrictEqual(real(), [["revert", "--yes", "--env", "staging", "--worker", "core"]]);
    });

    it("a Worker holding one context is reverted by that context", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884.json");
      fs.writeFileSync(lockFile(), ledger(["staging", "shop-payment", true]));
      need(await show("staging"));
      seen = fake.read().length;
      await page(revert("staging", "shop-payment-staging"));
      assert.deepStrictEqual(reverts(), [["revert", "--dry-run", "--format", "json", "--env", "staging", "--context", "shop.payment"]]);
    });

    it("a production-like environment asks for its name to be typed as well", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884-production.json");
      fs.writeFileSync(lockFile(), ledger(["production", "core", true]));
      need(await show("production"));
      answer = "Revert";
      typedAnswer = undefined; // typing is cancelled
      seen = fake.read().length;
      await page(revert("production", "core-production"));
      assert.strictEqual(typedPrompts, 1, "the extra production confirmation");
      assert.strictEqual(real().length, 0, "nothing runs until it is typed");
      typedAnswer = "production";
      seen = fake.read().length;
      await page(revert("production", "core-production"));
      assert.deepStrictEqual(real(), [["revert", "--yes", "--env", "production", "--worker", "core"]]);
    });

    it("drops an action naming an unknown action, environment or Worker: nothing runs", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884.json");
      fs.writeFileSync(lockFile(), ledger(["staging", "core", true], ["staging", "shop-payment", false]));
      need(await show("staging"));
      seen = fake.read().length;
      answer = "Revert";
      for (const m of [
        { ...revert("staging", "core-staging"), action: "deploy" },
        { ...revert("staging", "core-staging"), action: "promote" },
        revert("production", "core-staging"),
        revert("--yes", "core-staging"),
        revert("staging", "shop-payment-staging"), // drawn, but the ledger says not deployed
        revert("staging", "no-such-worker"),
        revert("staging", "--worker"),
        revert("staging", "__proto__"),
        { type: "action", action: "revert", environment: "staging" },
        { type: "action", action: "revert", worker: "core-staging" },
        { type: "action", environment: "staging", worker: "core-staging" },
      ]) {
        await page(m);
      }
      assert.deepStrictEqual(reverts(), [], "no revert of any kind ran");
      assert.strictEqual(modals.length, 0);
    });

    it("drops an action for a Worker that was revertible in an earlier payload but no longer is (stale)", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884.json");
      fs.writeFileSync(lockFile(), ledger(["staging", "core", true]));
      const first = need(await show("staging"));
      assert.deepStrictEqual(first.revertable, ["core-staging"]);
      // The ledger no longer records it: the host recomputes, with no plan.
      fs.writeFileSync(lockFile(), ledger(["staging", "core", false]));
      await until(current, (p) => p?.revertable?.length === 0, "the host to stop listing it");
      seen = fake.read().length;
      answer = "Revert";
      await page(revert("staging", "core-staging")); // what the older payload allowed
      assert.deepStrictEqual(reverts(), []);
    });

    it("runs nothing from the diagram when there is no plan on show", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture(undefined);
      process.env.BYNK_FAKE_DEPLOY = "agent-move";
      fs.writeFileSync(lockFile(), ledger(["staging", "core", true]));
      try {
        const failed = need(await show("staging"));
        assert.strictEqual(failed.revertable, undefined, "a skeleton or a notice lists none");
        seen = fake.read().length;
        await page(revert("staging", "core-staging"));
        await page({ type: "showVersions" });
        assert.deepStrictEqual(reverts(), []);
      } finally {
        delete process.env.BYNK_FAKE_DEPLOY;
      }
    });

    it("Show versions asks once, only when asked, and adds live and target to the Worker", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884.json");
      fs.writeFileSync(lockFile(), ledger(["staging", "core", true]));
      seen = fake.read().length;
      const drawn = need(await show("staging"));
      assert.deepStrictEqual(reverts(), [], "opening and planning never ask Cloudflare");
      assert.strictEqual(drawn.versions, undefined);
      const postsBefore = (await posts()).length;
      await page({ type: "showVersions", environment: "--yes" });
      const during = (await posts()).slice(postsBefore);
      assert.ok(during.length > 0 && during.every((p) => !p.planning), "a versions check is not shown as planning");
      assert.deepStrictEqual(reverts(), [["revert", "--dry-run", "--format", "json", "--env", "staging"]], "one dry run, for the environment on show, never --yes");
      const after = await until(current, (p) => p?.versions?.kind === "ok", "the versions");
      assert.deepStrictEqual(after?.model?.workers.find((w) => w.id === "core-staging")?.facets.versions, { live: "v2", target: "v1" });
      assert.strictEqual(after?.model?.workers.find((w) => w.id === "shop-payment-staging")?.facets.versions, undefined);
      assert.strictEqual(modals.length + typedPrompts, 0, "it prompts for nothing");
    });

    it("Show versions without credentials says so on the page and prompts for nothing", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884.json");
      fs.writeFileSync(lockFile(), ledger(["staging", "core", true]));
      need(await show("staging"));
      process.env.BYNK_FAKE_REVERT = "credentials";
      await page({ type: "showVersions" });
      const after = await until(current, (p) => p?.versions?.kind === "credentials", "the credentials note");
      assert.match(after?.versions?.text ?? "", /CLOUDFLARE_API_TOKEN/);
      assert.match(after?.versions?.text ?? "", /never reads, stores or asks/);
      assert.ok(after?.model?.workers.every((w) => w.facets.versions === undefined));
      assert.strictEqual(modals.length + typedPrompts, 0);
      assert.strictEqual(real().length, 0);
    });

    it("a versions result that lands after the panel closed is dropped", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884.json");
      fs.writeFileSync(lockFile(), ledger(["staging", "core", true]));
      need(await show("staging"));
      process.env.BYNK_FAKE_REVERT_DELAY_MS = "1500";
      const pending = page({ type: "showVersions" });
      await until(() => reverts().length, (n) => n >= 1, "the dry run to start");
      await closePanel();
      await pending;
      assert.strictEqual(await current(), undefined, "nothing was drawn for the closed panel");
      // A new panel starts with no versions.
      delete process.env.BYNK_FAKE_REVERT_DELAY_MS;
      assert.strictEqual(need(await show("staging")).versions, undefined);
    });

    it("the size badge text is in the plan's drawing only for a Worker that has a size", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      await closePanel();
      useFixture("deploy-plan-v0884.json");
      const drawn = need(await show("staging"));
      const sized = drawn.model?.workers.filter((w) => w.facets.size) ?? [];
      assert.ok(sized.length > 0, "the v0.884.8 plan carries sizes");
      assert.ok(sized.every((w) => Number.isFinite(w.facets.size?.rawBytes)));
    });
  });

  // #267: the page's messages, through the host's own handler (`bynk._deploymentPageMessage`;
  // a test cannot post from inside the webview). The guard list is what the host last SENT.
  describe("the page's messages (#267)", () => {
    const page = (message: unknown) => vscode.commands.executeCommand<void>("bynk._deploymentPageMessage", message);
    const shownNow = () => vscode.commands.executeCommand<DeploymentPayload | undefined>("bynk._deploymentDiagram");

    it("the dropdown offers default and the environment on show with no ledger, and the host accepts exactly those", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      useFixture("deploy-plan-v0884.json");
      const first = need(await show("qa-not-in-ledger"));
      // The page shows the plan's own environment (the stand-in's plan names `staging`); the list
      // always holds `default` and that one, whatever the ledger records.
      assert.ok(first.environments?.includes("default") && first.environments.includes(first.environment), JSON.stringify(first.environments));
      assert.strictEqual(runs().length, 1);
      // Unlisted, flag-like, malformed: nothing runs.
      for (const name of ["production-never-listed", "--yes", "-x", "", "a b", 5, null]) await page({ type: "selectEnvironment", name });
      assert.strictEqual(runs().length, 1, "refused picks plan nothing");
      // A listed pick plans that environment, read-only, and the page then shows it.
      await page({ type: "selectEnvironment", name: "default" });
      const ran = runs();
      assert.strictEqual(ran.length, 2, "one more plan");
      assert.deepStrictEqual(ran[1].argv, ["deploy", "--dry-run", "--format", "json", "--env", "default"]);
      // (The stand-in prints the same `staging` plan whatever is asked, so the page's environment
      // cannot tell the two plans apart: the argv above is the effect.)
      assert.ok(await shownNow(), "the page still has a payload");
    });

    it("a reveal of an id the host never sent, or with a path of its own, does nothing", async function () {
      if (process.platform === "win32") this.skip();
      this.timeout(60_000);
      useFixture("deploy-plan-v0884.json");
      need(await show("staging"));
      const before = vscode.window.activeTextEditor?.document.uri.toString();
      await page({ type: "reveal", id: "no-such-worker#c0" });
      await page({ type: "reveal", uri: vscode.Uri.file(path.join(dir, "bynk.toml")).toString(), range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } });
      await page({ type: "reveal", id: "core-staging#c99" });
      assert.strictEqual(vscode.window.activeTextEditor?.document.uri.toString(), before, "no editor opened");
    });
  });
});
