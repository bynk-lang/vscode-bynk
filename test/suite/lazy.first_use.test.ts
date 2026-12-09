// #326: a lazily loaded feature, when a notebook or a scenario file opening is the
// first thing to touch it. `index.ts` runs `*.first_use.test.js` before the other
// suites, which load these features: the tests check that nothing has loaded yet, so
// an order that breaks that fails here and does not pass by testing a loaded feature.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";

import { useFakeBynk } from "./fakeBynk";
import { truthy, waitFor } from "./util";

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
    // The file decorations load at the first request VS Code makes of its provider, which is the Explorer's first paint (#333, slice 7):
    // whether that has come by now depends on the window, so it is the one feature this does not count.
    assert.deepStrictEqual((await loaded()).filter((n) => n !== "fileDecorations"), []);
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

  // These come after the Test Explorer's test: a Bynk document opening is a discovery trigger that loads the testing body too,
  // and the platform limits test below opens one.
  // #333, slice 4: the dev server, debugging, Send Request, the agent state view, the platform limits and the approvals.
  const out = path.resolve(__dirname, "../../../out");
  const core = (): string => fs.readFileSync(path.join(out, "extension.js"), "utf8");
  const body = (name: string): string => fs.readFileSync(path.join(out, "features", `${name}.js`), "utf8");

  it("the pure modules that moved into their bodies are not in extension.js (#333, slice 11)", () => {
    // A string only the moved module holds: what the core keeps of each is a small file the serializer, the client's diagnostics handler,
    // the migrations store and the dev events read (`notebookFileCore`, `modelDiffScratchCore`, `migrationsStatusCore`, `dependenciesDepsCore`).
    const moved: [string, string[]][] = [
      ["notebook", ["followed by a type declared in the unit"]],
      ["modelDiff", ["What a pull request into this branch changes", "Service contract hashes are compared directly"]],
      ["deploy", ["What a sweep does", "Sweep runs"]],
      ["dependencies", ["--expect-checksum"]],
    ];
    for (const [name, markers] of moved) {
      for (const marker of markers) {
        assert.ok(!core().includes(marker), `extension.js carries a module of the ${name} body (${marker})`);
        assert.ok(body(name).includes(marker), `features/${name}.js holds it (${marker})`);
      }
    }
  });

  it("the platform limits' body is not in extension.js, and a Bynk document opening is what loads it (#333)", async function () {
    this.timeout(60_000);
    const marker = "the repeated calls sit in a loop fragment";
    assert.ok(!core().includes(marker), "extension.js carries the platform limits body");
    assert.ok(body("platformLimits").includes(marker), "features/platformLimits.js holds the body");
    assert.ok(!(await loaded()).includes("platformLimits"), "no Bynk document is open yet, so the hints are not loaded");
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(dir, "src", "shop", "money.bynk"))));
    await waitFor(loaded, (v): v is string[] => v.includes("platformLimits"), "the platform limits to load", 30_000);
  });

  it("the dev server's body is not in extension.js: the task provider is eager, and the task starting is what loads it (#333)", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    const marker = "A Bynk dev server is already running";
    assert.ok(!core().includes(marker), "extension.js carries the dev server body");
    assert.ok(body("devServer").includes(marker), "features/devServer.js holds the dev server body");
    assert.ok(!(await loaded()).includes("devServer"), "the dev server is not loaded yet");
    const fake = await useFakeBynk();
    try {
      // VS Code asks the shell for the task: nothing of the body is needed to offer it.
      const tasks = await vscode.tasks.fetchTasks({ type: "bynk" });
      const dev = tasks.find((t) => t.definition.command === "dev");
      assert.ok(dev, "a bynk: dev task is provided with no body");
      assert.ok(!(await loaded()).includes("devServer"), "offering the task did not load the body");
      // A `tasks.json` entry or a `preLaunchTask` runs the task, with no command: its first run loads the body.
      await vscode.tasks.executeTask(dev);
      await waitFor(loaded, (v): v is string[] => v.includes("devServer"), "the dev server to load", 30_000);
      await waitFor(() => fake.read().some((e) => e.argv?.[0] === "dev"), truthy, "the stand-in `bynk dev` to start", 30_000);
      await vscode.commands.executeCommand("bynk.stopDevServer");
    } finally {
      await fake.restore();
    }
  });

  it("the debugger's body is not in extension.js, and a debug session being configured is what loads it, not the dev server's (#333)", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    const marker = "Stop the running dev server and debug?";
    assert.ok(!core().includes(marker), "extension.js carries the debugger body");
    assert.ok(body("debug").includes(marker), "features/debug.js holds the debugger body");
    // Debugging is its own body, so this is cold whatever ran before it: nothing else loads it.
    const before = await loaded();
    assert.ok(!before.includes("debug"), "the debugger is not loaded yet");
    const fake = await useFakeBynk();
    try {
      // The provider and the tracker factory are the eager shell; starting a session calls the provider, which loads the body.
      const started = await vscode.debug.startDebugging(undefined, { type: "bynk", request: "launch", name: "cold", mode: "test" });
      assert.ok((await loaded()).includes("debug"), "configuring a session loaded the debugger body");
      assert.strictEqual(before.includes("devServer"), (await loaded()).includes("devServer"), "and it did not load the dev server's");
      // The body's resolve ran: it shelled `bynk test --inspect`, and the stand-in has no inspector, so the provider declines.
      assert.ok(fake.read().some((e) => e.argv?.[0] === "test" && e.argv.includes("--inspect")), "the body's resolve ran `bynk test --inspect`");
      assert.strictEqual(started, false, "no session starts without an inspector");
    } finally {
      await fake.restore();
    }
  });

  it("the live panels' body is not in extension.js, and a restored Send Request or agent state panel loads it and is adopted (#333)", async function () {
    this.timeout(60_000);
    const markers = ["Send Request needs a .bynk file open", "no agent found at the cursor"];
    for (const marker of markers) {
      assert.ok(!core().includes(marker), `extension.js carries the live panels body (${marker})`);
      assert.ok(body("livePanels").includes(marker), `features/livePanels.js holds the live panels body (${marker})`);
    }
    assert.ok(!(await loaded()).includes("livePanels"), "the live panels are not loaded yet");
    // What VS Code does on a reload: hand the eager restore hook a panel and the state the page saved. The seam is the hook's own path.
    const gone = vscode.Uri.file(path.join(dir, "src", "gone.bynk")).toString();
    const snapshot = (viewType: string): Thenable<{ open: boolean; hasPayload: boolean }> => vscode.commands.executeCommand("bynk._liveViewState", viewType);
    const panel = vscode.window.createWebviewPanel("bynkSendRequest", "restored", vscode.ViewColumn.Two, {});
    await vscode.commands.executeCommand("bynk._liveViewRestore", "bynkSendRequest", panel, { uri: gone });
    assert.ok((await loaded()).includes("livePanels"), "restoring a Send Request panel loaded the body");
    assert.strictEqual((await snapshot("bynkSendRequest")).open, true, "the panel is adopted");
    assert.strictEqual((await snapshot("bynkSendRequest")).hasPayload, false, "with nothing to show for a file that is gone");
    panel.dispose();
    const state = vscode.window.createWebviewPanel("bynkAgentState", "restored", vscode.ViewColumn.Two, {});
    await vscode.commands.executeCommand("bynk._liveViewRestore", "bynkAgentState", state, { uri: gone });
    assert.strictEqual((await snapshot("bynkAgentState")).open, true, "the agent state panel is adopted by the same body");
    state.dispose();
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
    // The Query and Impact views are registered and hidden with the rest of the container: their body is not loaded until it opens (#333, slice 6).
    assert.ok(!(await loaded()).includes("queryImpact"), "the Query and Impact body is not loaded yet");
    // Showing the view makes VS Code call getChildren: the first call loads the body, as a view restored visible does at start-up.
    // The Environments view is in the same container, so VS Code asks it too.
    await vscode.commands.executeCommand("bynk.project.focus");
    await waitFor(loaded, (v): v is string[] => v.includes("projectTree") && v.includes("deploy") && v.includes("queryImpact"), "the project tree, deploy and Query and Impact bodies to load", 30_000);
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

  it("the Query and Impact views' body is not in extension.js, and either view asking for its children is what loaded it (#333)", async function () {
    this.timeout(60_000);
    // Strings only the body holds: the two views, their providers and `bynk.showQuery` are the eager shell.
    const markers = ["Working out what depends on it", "No architecture model for the open project yet"];
    for (const marker of markers) {
      assert.ok(!core().includes(marker), `extension.js carries the Query and Impact body (${marker})`);
      assert.ok(body("queryImpact").includes(marker), `features/queryImpact.js holds the body (${marker})`);
    }
    // Showing the view makes VS Code ask for its children: the first call loads the body, for both views. Whether it was loaded before
    // depends on what ran earlier (the Project test above shows the whole container, and asserts this body unloaded until it does), so
    // this test focuses the view itself and waits, and holds when run alone.
    await vscode.commands.executeCommand("bynk.query.focus");
    await waitFor(loaded, (v): v is string[] => v.includes("queryImpact"), "the Query and Impact body to load", 30_000);
    // Both answer (the seams are the body's), and a command of the body runs.
    const impact = await vscode.commands.executeCommand<string[]>("bynk._impactAnswer");
    assert.ok(Array.isArray(impact) && impact[0]?.includes("Show Impact"), JSON.stringify(impact));
    const events = await vscode.commands.executeCommand<string[]>("bynk._queryAnswer", "events");
    assert.ok(Array.isArray(events));
    await vscode.commands.executeCommand("bynk.query.refresh");
    // The shell's own command only focuses the view.
    await vscode.commands.executeCommand("bynk.showQuery");
  });

  // #333, slice 5. Each of these is cold whatever ran before it: only its own command loads either body (the Edge cases lens
  // draws without it, and the scenario's code actions only offer the command), and each checks that first.
  it("Generate Edge Cases' body is not in extension.js, and its command is what loads it (#333)", async function () {
    this.timeout(60_000);
    const markers = ["the language server hasn't described the project's handlers yet", "no boundary value could be derived for"];
    for (const marker of markers) {
      assert.ok(!core().includes(marker), `extension.js carries the edge cases body (${marker})`);
      assert.ok(body("edgeCases").includes(marker), `features/edgeCases.js holds the edge cases body (${marker})`);
    }
    assert.ok(!(await loaded()).includes("edgeCases"), "the edge cases body is not loaded yet");
    // A file that is shown nowhere names no handler: the body loads, runs, and says so, without touching a project.
    const gone = vscode.Uri.file(path.join(dir, "src", "gone.bynk")).toString();
    assert.strictEqual(await vscode.commands.executeCommand("bynk.generateEdgeCases", gone), undefined);
    assert.ok((await loaded()).includes("edgeCases"), "the command loaded the edge cases body");
  });

  it("the refined-type explorer's body is not in extension.js, its hover capability and link are, and its command loads the body (#333)", async function () {
    this.timeout(60_000);
    const marker = "that is not a refined type with a predicate to explore";
    assert.ok(!core().includes(marker), "extension.js carries the explorer body");
    assert.ok(body("refinedExplorer").includes(marker), "features/refinedExplorer.js holds the explorer body");
    // What a hover needs stays eager, so showing one loads nothing.
    assert.ok(core().includes("refinedTypeExplorerCommand"), "the client capability is in extension.js");
    assert.ok(!body("refinedExplorer").includes("refinedTypeExplorerCommand"), "the body does not repeat it");
    assert.ok(!(await loaded()).includes("refinedExplorer"), "the explorer body is not loaded yet");
    const gone = vscode.Uri.file(path.join(dir, "src", "gone.bynk")).toString();
    assert.strictEqual(await vscode.commands.executeCommand("bynk.exploreRefinedType", gone), undefined);
    assert.ok((await loaded()).includes("refinedExplorer"), "the command loaded the explorer body");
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

  // Last: it leaves the stand-in driver's state behind it for the other suites, so the tests that follow cannot be affected.
  it("the approvals' body is not loaded, the Project view's badge says nothing is pending, and a pending report loads it (#333)", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(90_000);
    const marker = "what awaits approval changed while you were reviewing";
    assert.ok(!core().includes(marker), "extension.js carries the approvals body");
    assert.ok(body("approvals").includes(marker), "features/approvals.js holds the approvals body");
    // The dev server test above started a session whose output reported nothing: a driver's output without the code loads nothing.
    assert.ok(!(await loaded()).includes("approvals"), "the approvals body is not loaded yet");
    assert.strictEqual(await vscode.commands.executeCommand("bynk._projectViewBadge"), undefined, "no badge without the body");
    // A failing rebuild whose output reports an unapproved requirement is the cue: the body loads, reads the listing and the badge follows.
    const fake = await useFakeBynk();
    process.env.BYNK_FAKE_DEV = "rebuilds";
    process.env.BYNK_FAKE_APPROVE = "pending";
    try {
      await vscode.commands.executeCommand("bynk.startDevServer");
      await waitFor(loaded, (v): v is string[] => v.includes("approvals"), "the approvals to load", 60_000);
      const badge = await waitFor(
        () => vscode.commands.executeCommand<{ value: number } | undefined>("bynk._projectViewBadge"),
        (b): b is { value: number } => b?.value === 2,
        "the badge to show two pending packages",
        30_000,
      );
      assert.strictEqual(badge.value, 2);
    } finally {
      await vscode.commands.executeCommand("bynk.stopDevServer");
      delete process.env.BYNK_FAKE_DEV;
      delete process.env.BYNK_FAKE_APPROVE;
      try {
        // Leave nothing pending for the suites after this one (they assert on Problems and the fake's log): approving the
        // stand-in's packages makes the driver's next listing empty, which clears the entries and the badge.
        await vscode.commands.executeCommand("bynk.approveRequirements");
        await vscode.commands.executeCommand("bynk._approveAction", "approveAll", {}, true);
        await waitFor(
          () => vscode.languages.getDiagnostics().flatMap(([, ds]) => ds).filter((d) => d.source === "bynk approve").length,
          (n): n is 0 => n === 0,
          "the pending entries to clear",
          30_000,
        );
      } finally {
        await fake.restore(); // even when the clean-up fails, or the stand-in driver stays configured for the next run
      }
    }
  });
  // #333, slice 7: the remainder. Each of these is cold whatever ran before it in this file (nothing else here touches them), and
  // each checks that first; run alone, they hold the same.
  it("the doctor's body is not in extension.js, and `bynk.doctor` is what loads it; `offerDoctor` and `reportBynkNotFound` are the core's (#333)", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    const marker = "Bynk: checking your setup";
    assert.ok(!core().includes(marker), "extension.js carries the doctor body");
    assert.ok(body("doctor").includes(marker), "features/doctor.js holds the doctor body");
    assert.ok(core().includes("Install Toolchain"), "reportBynkNotFound stays in the core, for the commands that fail without a `bynk`");
    assert.ok(!(await loaded()).includes("doctor"), "the doctor is not loaded yet");
    const fake = await useFakeBynk();
    try {
      await vscode.commands.executeCommand("bynk.doctor", { only: "test" });
      assert.ok((await loaded()).includes("doctor"), "the command loaded the doctor");
      await waitFor(() => fake.read().some((e) => e.argv?.[0] === "doctor"), truthy, "the stand-in `bynk doctor` to run", 30_000);
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      await fake.restore();
    }
  });

  it("Show Compiled Output's body is not in extension.js: a restored `bynk-emitted:` tab opens with no body, and the command is what loads it (#333)", async function () {
    this.timeout(60_000);
    const marker = "this file emits no TypeScript module";
    assert.ok(!core().includes(marker), "extension.js carries the compiled output body");
    assert.ok(body("emittedOutput").includes(marker), "features/emittedOutput.js holds the body");
    assert.ok(!(await loaded()).includes("emittedOutput"), "the compiled output is not loaded yet");
    // VS Code asks the shell's provider for a restored tab: the document is empty, as a view's tab always was after a reload, and nothing loads.
    const restored = await vscode.workspace.openTextDocument(vscode.Uri.from({ scheme: "bynk-emitted", path: "/money.ts", query: "restored" }));
    assert.strictEqual(restored.getText(), "");
    assert.ok(!(await loaded()).includes("emittedOutput"), "opening a restored view did not load the body");
    await vscode.commands.executeCommand("bynk.showCompiledOutput", vscode.Uri.file(path.join(dir, "src", "shop", "money.bynk")));
    assert.ok((await loaded()).includes("emittedOutput"), "the command loaded the body");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  it("the dependencies' body is not in extension.js: with the lenses off a manifest loads nothing, and with them on it loads it (#333)", async function () {
    this.timeout(60_000);
    const marker = "could not look up";
    assert.ok(!core().includes(marker), "extension.js carries the dependencies body");
    assert.ok(body("dependencies").includes(marker), "features/dependencies.js holds the body");
    assert.ok(!(await loaded()).includes("dependencies"), "the dependencies are not loaded yet");
    // A `.bynk` file is not under the provider's pattern, and the lenses off answer an empty list with no body.
    const config = vscode.workspace.getConfiguration("bynk");
    const manifest = vscode.Uri.file(path.join(dir, "bynk.toml"));
    // The lens command needs the document's model, which opening it makes; with no editor shown, nothing asks the provider by itself.
    await vscode.workspace.openTextDocument(manifest);
    try {
      await config.update("dependencies.upgradeLenses", false, vscode.ConfigurationTarget.Global);
      const off = (await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", manifest)) ?? [];
      assert.deepStrictEqual(off.filter((l) => l.command?.command === "bynk.dependencies.upgrade"), []);
      assert.ok(!(await loaded()).includes("dependencies"), "with the lenses off a manifest loads nothing");
    } finally {
      await config.update("dependencies.upgradeLenses", undefined, vscode.ConfigurationTarget.Global);
    }
    // On again: the manifest's lenses are the body's.
    await vscode.commands.executeCommand("vscode.executeCodeLensProvider", manifest);
    await waitFor(loaded, (v): v is string[] => v.includes("dependencies"), "the dependencies to load", 30_000);
    // The Project view's row opens a manifest with the shell's own command.
    await vscode.commands.executeCommand("bynk.dependencies.openManifest", vscode.Uri.file(dir));
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  it("the language model tools' body is not in extension.js: the tools are registered with no body, and the first invoke loads it (#333)", async function () {
    this.timeout(60_000);
    const marker = "Pass `context` or `event` to expand just one.";
    assert.ok(!core().includes(marker), "extension.js carries the language model tools body");
    assert.ok(body("lmTools").includes(marker), "features/lmTools.js holds the body");
    assert.ok(!(await loaded()).includes("lmTools"), "the language model tools are not loaded yet");
    const names = vscode.lm.tools.filter((t) => t.tags.includes("bynk")).map((t) => t.name);
    for (const name of ["bynk_explain_diagnostic", "bynk_get_documentation", "bynk_get_architecture", "bynk_get_wire_contract", "bynk_check", "bynk_search_book"]) {
      assert.ok(names.includes(name), `${name} is registered with no body`);
    }
    assert.ok(!(await loaded()).includes("lmTools"), "listing the tools loaded nothing");
    // A cold invoke: the body loads, then answers (the toolchain's explanation, or an error an agent can relay).
    const result = await vscode.lm
      .invokeTool("bynk_explain_diagnostic", { input: { code: "bynk.resolve.unknown_type" }, toolInvocationToken: undefined })
      .then(
        (r) => r.content.filter((p): p is vscode.LanguageModelTextPart => p instanceof vscode.LanguageModelTextPart).map((p) => p.value).join(""),
        (e) => String(e),
      );
    assert.ok((await loaded()).includes("lmTools"), "the first invoke loaded the body");
    assert.ok(result.length > 0, "and the tool answered");
    assert.ok(!result.includes("could not be loaded"), result);
  });

  it("the contract-aware rename's body is not in extension.js: an ordinary rename loads nothing, a field rename loads it (#333)", async function () {
    this.timeout(180_000);
    const marker = "the rename would edit a lock file, so it was cancelled";
    assert.ok(!core().includes(marker), "extension.js carries the rename body");
    assert.ok(body("renameContract").includes(marker), "features/renameContract.js holds the body");
    assert.ok(!(await loaded()).includes("renameContract"), "the rename body is not loaded yet");
    const workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
    const proj = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".rn1-")));
    try {
      fs.mkdirSync(path.join(proj, "src", "shop"), { recursive: true });
      fs.writeFileSync(path.join(proj, "bynk.toml"), '[project]\nname = "rn1"\n\n[paths]\ninclude = ["src"]\n');
      const file = path.join(proj, "src", "shop", "rn.bynk");
      fs.writeFileSync(
        file,
        "context shop\n\ntype Scratch = {\n  note: String,\n}\n\nfn helper(x: Int) -> Int {\n  x\n}\n\nfn twice(x: Int) -> Int {\n  helper(x) + helper(x)\n}\n",
      );
      const uri = vscode.Uri.file(file);
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc);
      await waitFor(
        () => vscode.commands.executeCommand<unknown>("vscode.executeDocumentSymbolProvider", uri),
        (s) => Array.isArray(s) && s.length > 0,
        "the server to analyse the project",
        60_000,
      );
      const rename = (needle: string, to: string): Thenable<vscode.WorkspaceEdit | undefined> =>
        vscode.commands.executeCommand<vscode.WorkspaceEdit>("vscode.executeDocumentRenameProvider", uri, doc.positionAt(doc.getText().indexOf(needle) + 1), to);
      // A fn rename, with its use sites: the server's edit is returned as it is and the body is not loaded.
      const ordinary = await waitFor(() => rename("helper", "assist"), (e): e is vscode.WorkspaceEdit => !!e && e.size > 0, "the server's rename of a fn", 60_000);
      assert.ok(ordinary.size > 0);
      assert.ok(!(await loaded()).includes("renameContract"), "an ordinary rename loaded nothing");
      // A record field: the declaration line could be a contract-aware one, so the body loads and classifies it (no boundary, no lock: plain).
      const field = await rename("note", "remark");
      assert.ok(field && field.size > 0, "the server's edit comes back for a field on no boundary");
      assert.ok((await loaded()).includes("renameContract"), "a field rename loaded the body");
    } finally {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      fs.rmSync(proj, { recursive: true, force: true });
    }
  });

  it("the file decorations' body is not in extension.js: the provider is registered with no body, and the first request VS Code makes loads it (#333)", async function () {
    this.timeout(60_000);
    const marker = "Tests failed in the last run";
    assert.ok(!core().includes(marker), "extension.js carries the file decorations body");
    assert.ok(body("fileDecorations").includes(marker), "features/fileDecorations.js holds the body");
    // The Explorer's first paint asks the provider on its own, so whether the body has loaded by now depends on the window: no claim is
    // made about it here. The seam is the body's command, and asking it loads the body the same way a request does.
    const snapshot = await vscode.commands.executeCommand<{ failed: boolean }>("bynk._fileDecoration", vscode.Uri.file(path.join(dir, "src", "shop", "money.bynk")).toString());
    assert.ok((await loaded()).includes("fileDecorations"), "the body is loaded once it has answered");
    assert.strictEqual(snapshot.failed, false);
  });
});
