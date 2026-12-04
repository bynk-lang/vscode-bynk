// #228 slice 4: **Rename with replaces**, offered before the step when the compiler's
// `data` on `bynk.agent.non_additive_state_change` names one rename (bynk-lang/bynk#4983,
// docs/design/migration-step.md Q7(a)). Against the real pinned server: the data reaches
// the extension on the diagnostic, the quick pick leads with the rename, applying it adds
// ` replaces owner` and clears the diagnostic, `bynk.schema.lock` is never touched, and
// the refusals (Escape, the step instead, a retype with no rename hint) write what they should.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";
import { readNonAdditiveData } from "../../src/migrationRenameCore";
import { waitFor } from "./util";

const EXT_ID = "bynk-lang.bynk-vscode";
const CODE = "bynk.agent.non_additive_state_change";

const src = (field: string) => `context shop

agent Cart {
  key id: String
  store ${field}

  on call ping() -> Effect[Int] {
    1
  }
}
`;

// The compiler's own fixture lock for class `shop.Cart` with one store field `owner`
// (bynk-lang/bynk bynk-tests/tests/fixtures/explain/bynk.field.replaces_unknown/good/bynk.schema.lock).
const LOCK = `version = 2

[events]

[agents."shop.Cart"]
version = 1
floor = 1

[[agents."shop.Cart".shapes]]
version = 1
additive = false

[[agents."shop.Cart".shapes.fields]]
name = "owner"
kind = "Cell"
type = "String"
refinement = "String"

[[agents."shop.Cart".shapes.fields.paths]]
path = "owner"
type = "String"
`;

const win = vscode.window as unknown as Record<string, unknown>;
const real = { info: win.showInformationMessage, warning: win.showWarningMessage, pick: win.showQuickPick };

function stub(pick: (items: { label: string }[]) => { label: string } | undefined): { infos: string[]; picks: string[][] } {
  const seen = { infos: [] as string[], picks: [] as string[][] };
  win.showInformationMessage = (m: string) => {
    seen.infos.push(m);
    return Promise.resolve(undefined);
  };
  win.showWarningMessage = () => Promise.resolve(undefined);
  win.showQuickPick = (items: { label: string }[]) => {
    seen.picks.push(items.map((i) => i.label));
    return Promise.resolve(pick(items));
  };
  return seen;
}

describe("Rename with replaces on the non-additive diagnostic (#228 slice 4)", () => {
  const dirs: string[] = [];
  let workspace: string;

  async function project(field: string): Promise<{ root: vscode.Uri; uri: vscode.Uri; doc: vscode.TextDocument; lockPath: string }> {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".mr-")));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, "src", "shop"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "mr"\n\n[paths]\ninclude = ["src"]\n');
    const file = path.join(dir, "src", "shop", "cart.bynk");
    fs.writeFileSync(file, src(field));
    const lockPath = path.join(dir, "bynk.schema.lock");
    fs.writeFileSync(lockPath, LOCK);
    const uri = vscode.Uri.file(file);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await waitFor(
      () => vscode.commands.executeCommand<unknown>("vscode.executeDocumentSymbolProvider", uri),
      (s) => Array.isArray(s) && s.length > 0,
      "the server to analyse the project",
      60_000,
    );
    await vscode.commands.executeCommand("bynk._projectTreeSnapshot", 1, true);
    return { root: vscode.Uri.file(dir), uri, doc, lockPath };
  }

  const refusal = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).find((d) => String(typeof d.code === "object" ? d.code.value : d.code) === CODE);

  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
    workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
  });

  afterEach(async () => {
    win.showInformationMessage = real.info;
    win.showWarningMessage = real.warning;
    win.showQuickPick = real.pick;
    for (const d of vscode.workspace.textDocuments.filter((x) => x.isDirty)) {
      await vscode.window.showTextDocument(d);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
    await vscode.commands.executeCommand("bynk._projectTreeSnapshot", 1, true);
  });

  it("the compiler's data reaches the extension on the diagnostic, and reads as the one rename", async function () {
    this.timeout(180_000);
    const { uri } = await project("ownerName: Cell[String]");
    const d = await waitFor(() => refusal(uri), (x) => x !== undefined, "the non-additive diagnostic", 60_000);
    const data = readNonAdditiveData((d as vscode.Diagnostic & { data?: unknown }).data);
    assert.ok(data, "the diagnostic's data reads");
    assert.deepStrictEqual(data!.renameHints, [{ from: "owner", to: "ownerName" }]);
    assert.strictEqual(data!.agent, "shop.Cart");
    assert.strictEqual(data!.renameAmbiguous, false);
  });

  it("offers the rename first and the step second; choosing the rename adds `replaces owner`, clears the diagnostic and leaves the lock byte-identical", async function () {
    this.timeout(180_000);
    const { root, uri, doc, lockPath } = await project("ownerName: Cell[String]");
    await waitFor(() => refusal(uri), (x) => x !== undefined, "the non-additive diagnostic", 60_000);
    const lockBefore = fs.readFileSync(lockPath);
    const seen = stub((items) => items[0]);
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), false, "no step is written");
    assert.deepStrictEqual(seen.picks, [["Rename with replaces", "Write migration step instead", "Compare Stored Shape…"]]);
    assert.ok(doc.getText().includes("store ownerName: Cell[String] replaces owner\n"), doc.getText());
    assert.ok(!doc.getText().includes("migrate from"), "no step");
    assert.ok(seen.infos.some((m) => m.includes("replaces owner") && m.includes("no step is needed")), JSON.stringify(seen));
    await doc.save();
    await waitFor(() => refusal(uri), (x) => x === undefined, "the diagnostic to clear", 60_000);
    assert.ok(fs.readFileSync(lockPath).equals(lockBefore), "bynk.schema.lock is byte-identical");
  });

  it("negative control: Escape writes nothing", async function () {
    this.timeout(180_000);
    const { root, uri, doc, lockPath } = await project("ownerName: Cell[String]");
    await waitFor(() => refusal(uri), (x) => x !== undefined, "the non-additive diagnostic", 60_000);
    const before = doc.getText();
    const lockBefore = fs.readFileSync(lockPath);
    stub(() => undefined);
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), false);
    assert.strictEqual(doc.getText(), before, "nothing was written");
    assert.ok(fs.readFileSync(lockPath).equals(lockBefore));
  });

  it("choosing the step instead still writes the server's step, and no clause", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project("ownerName: Cell[String]");
    await waitFor(() => refusal(uri), (x) => x !== undefined, "the non-additive diagnostic", 60_000);
    await waitFor(
      async () => {
        const at = doc.positionAt(doc.getText().indexOf("agent Cart") + "agent ".length + 1);
        const actions = (await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>("vscode.executeCodeActionProvider", uri, new vscode.Range(at, at), vscode.CodeActionKind.QuickFix.value)) ?? [];
        return actions.some((a) => a.title === "Add migration from version 1");
      },
      (b) => b === true,
      "the server to offer the migration step",
      60_000,
    );
    stub((items) => items[1]);
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), true);
    assert.ok(doc.getText().includes("migrate from 1"), doc.getText());
    assert.ok(!doc.getText().includes("replaces owner"), "no clause");
  });

  it("negative control: a retype names no rename, so no pick is shown and the step is written", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project("owner: Cell[Int]");
    const d = await waitFor(() => refusal(uri), (x) => x !== undefined, "the non-additive diagnostic", 60_000);
    assert.deepStrictEqual(readNonAdditiveData((d as vscode.Diagnostic & { data?: unknown }).data)?.renameHints, []);
    await waitFor(
      async () => {
        const at = doc.positionAt(doc.getText().indexOf("agent Cart") + "agent ".length + 1);
        const actions = (await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>("vscode.executeCodeActionProvider", uri, new vscode.Range(at, at), vscode.CodeActionKind.QuickFix.value)) ?? [];
        return actions.some((a) => a.title === "Add migration from version 1");
      },
      (b) => b === true,
      "the server to offer the migration step",
      60_000,
    );
    const seen = stub((items) => items[0]);
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), true);
    assert.deepStrictEqual(seen.picks, [], "no quick pick");
    assert.ok(doc.getText().includes("migrate from 1"));
  });

  it("Compare Stored Shape opens the diff of the stored and the declared shape, headed by the compiler's change list, and writes nothing", async function () {
    this.timeout(180_000);
    const { root, uri, doc, lockPath } = await project("ownerName: Cell[String]");
    await waitFor(() => refusal(uri), (x) => x !== undefined, "the non-additive diagnostic", 60_000);
    const before = doc.getText();
    const lockBefore = fs.readFileSync(lockPath);
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.compareShape", root, "shop.Cart"), true);
    const tab = await waitFor(
      () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.input instanceof vscode.TabInputTextDiff),
      (t) => t !== undefined,
      "the diff editor",
      30_000,
    );
    const input = tab!.input as vscode.TabInputTextDiff;
    const locked = (await vscode.workspace.openTextDocument(input.original)).getText();
    const declared = (await vscode.workspace.openTextDocument(input.modified)).getText();
    for (const t of [locked, declared]) {
      assert.ok(t.includes("What the compiler says changed:\n  removed: owner\n  looks like a rename: owner -> ownerName\n"), t);
    }
    assert.ok(locked.includes("Stored as version 1 (bynk.schema.lock):\n  owner: Cell[String]\n"), locked);
    assert.ok(declared.includes("Declared in the source (as the lock would record it now):\n  ownerName: Cell[String]\n"), declared);
    assert.strictEqual(doc.getText(), before, "nothing was written");
    assert.ok(fs.readFileSync(lockPath).equals(lockBefore));
  });

  it("choosing Compare Stored Shape in the quick pick opens the diff and writes nothing", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project("ownerName: Cell[String]");
    await waitFor(() => refusal(uri), (x) => x !== undefined, "the non-additive diagnostic", 60_000);
    const before = doc.getText();
    stub((items) => items[2]);
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), false, "no step is written");
    assert.strictEqual(doc.getText(), before);
    await waitFor(() => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.input instanceof vscode.TabInputTextDiff), (t) => t !== undefined, "the diff editor", 30_000);
  });

  it("run from the row with the agent's file closed, the rename offer and Compare still work", async function () {
    this.timeout(180_000);
    const { root, uri, doc, lockPath } = await project("ownerName: Cell[String]");
    await waitFor(() => refusal(uri), (x) => x !== undefined, "the non-additive diagnostic", 60_000);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    const lockBefore = fs.readFileSync(lockPath);
    // Compare, with nothing of the file open in an editor.
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.compareShape", root, "shop.Cart"), true, "Compare works with the file closed");
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    // The rename, offered first, with the file closed.
    const seen = stub((items) => items[0]);
    await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart");
    assert.deepStrictEqual(seen.picks[0]?.slice(0, 2), ["Rename with replaces", "Write migration step instead"]);
    const text = (await vscode.workspace.openTextDocument(uri)).getText();
    assert.ok(text.includes("store ownerName: Cell[String] replaces owner\n"), text);
    assert.ok(fs.readFileSync(lockPath).equals(lockBefore));
    void doc;
  });
});
