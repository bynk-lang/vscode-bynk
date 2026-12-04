// #44: the Bynk sidebar's view commands and the architecture map, end to end
// against the real language server. Each command opens a live view; the view's
// state is read through the `bynk._liveViewState` seam, as in liveViews.test.ts.
// The tree nodes are built by hand, as projectTree.test.ts does for the wire
// contract, since only their `uri`, `root` and `files` are read.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";
import { projectArchitectureCoverage } from "../../src/architectureCoverageCore";
import { parseTypeModel } from "../../src/domainModelCore";
import type { ArchPayload } from "../../src/webview/architectureTypes";
import { truthy, waitFor } from "./util";

const EXT_ID = "bynk-lang.bynk-vscode";
const ARCH = "bynkArchitectureMap";
const DOC = "bynkDocumentation";
const SEQ = "bynkSequenceDiagram";
const AGENT = "bynkAgentState";
const DOMAIN = "bynkDomainModel";

interface Snapshot {
  open: boolean;
  target: { uri: string; position?: { line: number; character: number } } | undefined;
  hasPayload: boolean;
  payload?: unknown;
}

const SHOP = `context shop

service api from http {
  on GET("/a") () -> Effect[HttpResult[String]] by v: Visitor {
    Ok("a")
  }
}
`;

const ORDERS = `context orders

agent Counter {
  key id: String

  store total: Cell[Int]

  on call bump() -> Effect[Int] {
    total := total + 1
    total
  }
}
`;

const win = vscode.window as unknown as Record<string, unknown>;
const state = (view: string) => vscode.commands.executeCommand<Snapshot>("bynk._liveViewState", view);

describe("Bynk project view commands (#44)", () => {
  let dir: string;
  let root: vscode.Uri;
  let shop: vscode.Uri;
  let orders: vscode.Uri;

  /** Run `command` until `view` is open on `want` with its model drawn: the
   *  server may not have committed a round for the new project yet. */
  const opens = (command: string, args: unknown[], view: string, want: (uri: string) => boolean, what: string, ready: (s: Snapshot) => boolean = () => true) =>
    waitFor(
      async () => {
        await vscode.commands.executeCommand(command, ...args);
        return state(view);
      },
      (s) => s?.open === true && s.hasPayload && s.target !== undefined && want(s.target.uri) && ready(s),
      what,
      45_000,
    );

  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
    const workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
    dir = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".cv-")));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "cv"\n\n[paths]\ninclude = ["src"]\n');
    fs.writeFileSync(path.join(dir, "src", "shop.bynk"), SHOP);
    fs.writeFileSync(path.join(dir, "src", "orders.bynk"), ORDERS);
    root = vscode.Uri.file(dir);
    shop = vscode.Uri.file(path.join(dir, "src", "shop.bynk"));
    orders = vscode.Uri.file(path.join(dir, "src", "orders.bynk"));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(shop));
    // The tree has loaded the project once it lists a `shop` unit.
    await waitFor(
      () => vscode.commands.executeCommand<unknown[]>("bynk._projectTreeSnapshot", 3, true),
      (t) => JSON.stringify(t).includes('"shop"') && JSON.stringify(t).includes('"orders"'),
      "the project tree to list the new project",
      60_000,
    );
  });

  after(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  });

  it("bynk.showArchitectureMap opens the map on the file's project", async function () {
    this.timeout(60_000);
    const s = await opens("bynk.showArchitectureMap", [shop.toString()], ARCH, (u) => u === shop.toString(), "the architecture map");
    assert.strictEqual(s.target?.uri, shop.toString());
  });

  // #220: the domain model, drawn from the pinned server's `bynk/typeModel` (v0.875.0).
  it("bynk.showDomainModel opens the class diagram on the project's type model", async function () {
    this.timeout(60_000);
    const s = await opens("bynk.showDomainModel", [shop.toString()], DOMAIN, (u) => u === shop.toString(), "the domain model", (p) => (p.payload as { kind?: string } | undefined)?.kind === "answer");
    assert.strictEqual(s.target?.uri, shop.toString());
    const payload = s.payload as { kind: string; answer?: unknown; at?: { uri: string; seq: number } };
    assert.strictEqual(payload.kind, "answer", "the server answered, not a notice");
    // Run with a file shown, the command carries the cursor for the page to open on the type there.
    assert.strictEqual(payload.at?.uri, shop.toString());
    assert.ok((payload.at?.seq ?? 0) >= 1);
    const read = parseTypeModel(payload.answer);
    assert.ok(read.ok);
    assert.deepStrictEqual(read.model.units, ["orders", "shop"]);
  });

  // #217: the pinned server (bynk#3784, v0.884.8) sends the extents the map's
  // coverage is projected onto; a coverage run lands on the open map in place.
  it("puts the last coverage run on the map's services and agents, and Clear Model Coverage takes it off", async function () {
    this.timeout(90_000);
    await opens("bynk.showArchitectureMap", [shop.toString()], ARCH, (u) => u === shop.toString(), "the architecture map");
    // shop.bynk: the handler's body (line 5) ran. orders.bynk: `bump`'s body
    // (lines 9-10) did not.
    await vscode.commands.executeCommand(
      "bynk._recordModelCoverage",
      [
        { file: shop.fsPath, covered: 1, total: 1, statements: [{ line: 5, executed: true }] },
        {
          file: orders.fsPath,
          covered: 0,
          total: 2,
          statements: [
            { line: 9, executed: false },
            { line: 10, executed: false },
          ],
        },
      ],
      "the whole project",
    );
    const payload = async (): Promise<ArchPayload | undefined> => (await state(ARCH) as unknown as { payload?: ArchPayload }).payload;
    const shown = await waitFor(payload, (p) => p?.coverage !== undefined, "the map to carry the coverage run", 30_000);
    const files = Object.keys(shown!.coverage!.files);
    assert.ok(files.includes(shop.toString()) && files.includes(orders.toString()), `the model's files are read from the run, got ${files.join(", ")}`);
    const view = projectArchitectureCoverage(shown!.model, shown!.coverage!);
    assert.strictEqual(view.supported, true, "the pinned server sends extents");
    assert.strictEqual(view.marks["svc:shop/api"], "covered");
    assert.strictEqual(view.details["svc:shop/api"], "1 of 1 handler tested");
    assert.strictEqual(view.marks["agent:orders/Counter"], "uncovered");
    assert.strictEqual(view.unitSummaries.orders, "0 of 1 handler tested");
    await vscode.commands.executeCommand("bynk.clearModelCoverage");
    await waitFor(payload, (p) => p !== undefined && p.coverage === undefined, "the map to drop the coverage run", 30_000);
  });

  it("bynk.showArchitectureMap says so when there is no .bynk file to resolve a project from", async function () {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await waitFor(() => vscode.window.activeTextEditor, (e) => e === undefined, "the editors to close");
    const real = { showErrorMessage: win.showErrorMessage };
    const errors: string[] = [];
    win.showErrorMessage = async (m: string) => (errors.push(m), undefined);
    try {
      await vscode.commands.executeCommand("bynk.showArchitectureMap");
    } finally {
      Object.assign(win, real);
    }
    assert.match(errors[0] ?? "", /needs a \.bynk file open/);
  });

  it("bynk.project.showArchitectureMap opens the map on one of the project's files", async function () {
    this.timeout(60_000);
    const mine = [shop.toString(), orders.toString()];
    await opens(
      "bynk.project.showArchitectureMap",
      [{ type: "project", root, groups: [] }],
      ARCH,
      (u) => mine.includes(u),
      "the architecture map for the project node",
    );
  });

  it("bynk.project.showDocumentation opens the unit's documentation", async function () {
    this.timeout(60_000);
    await opens(
      "bynk.project.showDocumentation",
      [{ type: "unit", root: root.toString(), unit: { files: [shop.toString()] } }],
      DOC,
      (u) => u === shop.toString(),
      "the documentation view",
    );
  });

  it("bynk.project.sequenceDiagram opens the diagram on the handler node", async function () {
    this.timeout(60_000);
    const start = { line: 3, character: 4 };
    const s = await opens(
      "bynk.project.sequenceDiagram",
      [{ type: "decl", uri: shop.toString(), handler: true, label: "on GET", symbol: { selectionRange: { start } } }],
      SEQ,
      (u) => u === shop.toString(),
      "the sequence view",
    );
    assert.strictEqual(s.target?.position?.line, start.line);
  });

  it("bynk.migrate.showAgentState opens the agent's state view at its declaration", async function () {
    this.timeout(60_000);
    const s = await opens(
      "bynk.migrate.showAgentState",
      [root, "orders.Counter"],
      AGENT,
      (u) => u === orders.toString(),
      "the agent state view",
    );
    assert.strictEqual(s.target?.position?.line, 2, "at `agent Counter`");
  });

  it("bynk.migrate.showAgentState warns when the agent is not in the sources", async function () {
    this.timeout(30_000);
    const real = { showWarningMessage: win.showWarningMessage };
    const warned: string[] = [];
    win.showWarningMessage = async (m: string) => (warned.push(m), undefined);
    try {
      await vscode.commands.executeCommand("bynk.migrate.showAgentState", root, "orders.Missing");
      await waitFor(() => warned.length, truthy, "the warning");
    } finally {
      Object.assign(win, real);
    }
    assert.match(warned[0], /could not find the agent `orders\.Missing`/);
  });
});
