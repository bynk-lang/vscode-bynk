// #326: a lazily loaded feature, when a notebook or a scenario file opening is the
// first thing to touch it. `index.ts` runs `*.first_use.test.js` before the other
// suites, which load these features: the tests check that nothing has loaded yet, so
// an order that breaks that fails here and does not pass by testing a loaded feature.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";

import { waitFor } from "./util";

const EXT_ID = "bynk-lang.bynk-vscode";
const CONTROLLER_ID = "bynk-notebook-controller";

const MONEY = `commons shop.money

fn double(n: Int) -> Int {
  n * 2
}
`;

const NOTEBOOK = {
  version: 1,
  unit: "shop.money",
  cells: [
    { kind: "markdown", source: ["# First use"] },
    { kind: "code", source: ["double(21)"] },
  ],
};

const SCENARIO = `@context shop

### ping
GET /ping

? status == 200
`;

const loaded = (): Thenable<string[]> => vscode.commands.executeCommand<string[]>("bynk._lazyFeatures");

describe("lazily loaded features, first use (#326)", () => {
  let dir: string;

  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
    const workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
    dir = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".lazy-")));
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "lazy"\n\n[paths]\ninclude = ["src"]\n');
    fs.mkdirSync(path.join(dir, "src", "shop"), { recursive: true });
    fs.writeFileSync(path.join(dir, "src", "shop", "money.bynk"), MONEY);
    fs.writeFileSync(path.join(dir, "tour.bynknb"), JSON.stringify(NOTEBOOK, null, 2));
    fs.mkdirSync(path.join(dir, "scenarios"), { recursive: true });
    fs.writeFileSync(path.join(dir, "scenarios", "ping.bynk-http"), SCENARIO);
  });

  after(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("starts with no lazy feature loaded: activation loads none of them", async () => {
    assert.deepStrictEqual(await loaded(), []);
  });

  it("the Test Explorer's body is not in extension.js, and the first command that needs it loads it (#333)", async function () {
    this.timeout(60_000);
    // A string only the body holds: the controller, the profiles and the discovery triggers are the eager shell.
    const marker = "no failed run with a seed to reproduce";
    const out = path.resolve(__dirname, "../../../out");
    assert.ok(!fs.readFileSync(path.join(out, "extension.js"), "utf8").includes(marker), "extension.js carries the testing body");
    assert.ok(fs.readFileSync(path.join(out, "features", "testing.js"), "utf8").includes(marker), "features/testing.js holds the testing body");
    assert.ok(!(await loaded()).includes("testing"), "the testing body is not loaded yet");
    // The test seam is the first command: a run, a debug or a resolve loads the body the same way.
    await vscode.commands.executeCommand("bynk._watchTests", false);
    assert.ok((await loaded()).includes("testing"), "the first command loaded the testing body");
  });

  it("the Project view's body is not in extension.js, and the view asking for its children is what loads it (#333)", async function () {
    this.timeout(60_000);
    // A string only the body holds: the view, its badge and the provider that loads the body are the eager shell.
    const marker = "could not find the agent";
    const out = path.resolve(__dirname, "../../../out");
    assert.ok(!fs.readFileSync(path.join(out, "extension.js"), "utf8").includes(marker), "extension.js carries the project tree body");
    assert.ok(fs.readFileSync(path.join(out, "features", "projectTree.js"), "utf8").includes(marker), "features/projectTree.js holds the body");
    // Activation registered the view and left it closed (the first test above saw no feature loaded).
    assert.ok(!(await loaded()).includes("projectTree"), "the project tree body is not loaded yet");
    assert.ok(!(await loaded()).includes("deploy"), "the deploy body (the Environments view's) is not loaded yet");
    // Showing the view makes VS Code call getChildren: the first call loads the body, as a view restored visible does at start-up.
    // The Environments view is in the same container, so VS Code asks it too.
    await vscode.commands.executeCommand("bynk.project.focus");
    await waitFor(loaded, (v): v is string[] => v.includes("projectTree") && v.includes("deploy"), "the project tree and deploy bodies to load", 30_000);
    // It answers (a snapshot is a test seam of the body), and a command of the body runs.
    const rows = await vscode.commands.executeCommand<unknown[]>("bynk._projectTreeSnapshot", 1, false);
    assert.ok(Array.isArray(rows));
    await vscode.commands.executeCommand("bynk.project.refresh");
  });

  it("the deploy body is not in extension.js, and the Environments view asking for its children is what loads it (#333)", async function () {
    this.timeout(60_000);
    // Strings only the body holds: the view, its shell and the size status bar item are eager; Measure Worker Sizes and the readiness panel are not.
    const markers = ["building to measure Worker sizes", "Ready to deploy"];
    const out = path.resolve(__dirname, "../../../out");
    const core = fs.readFileSync(path.join(out, "extension.js"), "utf8");
    const body = fs.readFileSync(path.join(out, "features", "deploy.js"), "utf8");
    for (const marker of markers) {
      assert.ok(!core.includes(marker), `extension.js carries the deploy body (${marker})`);
      assert.ok(body.includes(marker), `features/deploy.js holds the deploy body (${marker})`);
    }
    // The Project test above showed the Bynk container: VS Code asked the Environments view for its children too, and that loaded the
    // body (no command had run; the first test saw none loaded, and the Project test saw the body unloaded before it focused the view).
    assert.ok((await loaded()).includes("deploy"), "the Environments view's first getChildren loaded the deploy body");
    // It answers (the snapshot is a test seam of the body), and a command of the body runs.
    const rows = await vscode.commands.executeCommand<unknown[]>("bynk._environmentsSnapshot");
    assert.ok(Array.isArray(rows));
    await vscode.commands.executeCommand("bynk.environments.refresh");
  });

  it("opening a .bynknb as the first use loads the notebook feature, offers its kernel and runs a cell", async function () {
    this.timeout(180_000);
    assert.ok(!(await loaded()).includes("notebook"), "the notebook feature is not loaded yet");
    const doc = await vscode.workspace.openNotebookDocument(vscode.Uri.file(path.join(dir, "tour.bynknb")));
    assert.strictEqual(doc.notebookType, "bynk-notebook");
    await vscode.window.showNotebookDocument(doc);
    await waitFor(loaded, (v): v is string[] => v.includes("notebook"), "the notebook feature to load", 30_000);
    // The kernel is selectable (the command fails if no such controller is registered) and a cell runs.
    await vscode.commands.executeCommand("notebook.selectKernel", { id: CONTROLLER_ID, extension: EXT_ID });
    await vscode.commands.executeCommand("notebook.execute");
    const cell = doc.cellAt(1);
    await waitFor(() => cell.outputs.length > 0, (v): v is true => v === true, "the cell's output", 150_000);
    const text = cell.outputs.flatMap((o) => o.items.filter((i) => i.mime === "text/plain").map((i) => new TextDecoder().decode(i.data)));
    assert.deepStrictEqual(text, ["42\n: Int"], JSON.stringify(text));
  });

  it("opening a .bynk-http file as the first use loads the scenario feature and shows its Run lenses", async function () {
    this.timeout(60_000);
    assert.ok(!(await loaded()).includes("scenario"), "the scenario feature is not loaded yet");
    const uri = vscode.Uri.file(path.join(dir, "scenarios", "ping.bynk-http"));
    const doc = await vscode.workspace.openTextDocument(uri);
    assert.strictEqual(doc.languageId, "bynk-http");
    await waitFor(loaded, (v): v is string[] => v.includes("scenario"), "the scenario feature to load", 30_000);
    const lenses = await waitFor(
      () => vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uri),
      (l): l is vscode.CodeLens[] => l.some((x) => /Run scenario/.test(x.command?.title ?? "")),
      "the scenario's Run lenses",
      30_000,
    );
    assert.ok(lenses.some((l) => /Run step/.test(l.command?.title ?? "")));
  });

  it("running a production watch command as the first use loads the watch (the Problems entries it feeds are checked in tailHub.test.ts)", async function () {
    this.timeout(60_000);
    assert.ok(!(await loaded()).includes("productionWatch"), "the production watch is not loaded yet");
    // The test seam is the first command: it loads the feature and answers from its hub.
    const summary = await vscode.commands.executeCommand<{ sessions: unknown[]; hasStatusItem: boolean }>("bynk._productionSummary");
    assert.deepStrictEqual(summary.sessions, []);
    assert.strictEqual(summary.hasStatusItem, false, "the status bar item exists only while a session does");
    assert.ok((await loaded()).includes("productionWatch"));
    // The eager Production Errors view is registered from activation, loaded or not.
    await vscode.commands.executeCommand("bynk.productionErrors.focus");
  });
});
