// #227 slice 3: the quick fix for `bynk.field.replaces_settled`, against the real
// language server. The lock is the compiler's own shape (bynk-lang/bynk v0.884.8,
// `bynk-project/src/schema_registry.rs`; the fixtures
// `bynk-tests/tests/fixtures/explain/bynk.agent.migrate_incomplete/*/bynk.schema.lock`
// for the layout): an agent class whose current shape records `owner`, renamed
// from `customer`. Settled when no retained shape still holds `customer`
// (`store_renames` in `bynk-check/src/rename_plan.rs`).

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";
import { waitFor } from "./util";

const EXT_ID = "bynk-lang.bynk-vscode";

const SRC = `context shop

agent Cart {
  key id: String
  store owner: Cell[String] replaces customer
  store note: Cell[String] = ""

  on call ping() -> Effect[Int] {
    1
  }
}
`;

const HEAD = `version = 2

[agents."shop.Cart"]
`;

// Only version 2 is retained (the floor has moved past version 1, which held `customer`).
const SETTLED_LOCK = `${HEAD}version = 2
floor = 2

[[agents."shop.Cart".shapes]]
version = 2
additive = false

[[agents."shop.Cart".shapes.fields]]
name = "owner"
kind = "Cell"
type = "String"
refinement = "String"
renamed_from = ["customer"]

[[agents."shop.Cart".shapes.fields]]
name = "note"
kind = "Cell"
type = "String"
refinement = "String"
`;

// Version 1 is still held and records `customer`: the clause is still read.
const NEEDED_LOCK = `${HEAD}version = 2
floor = 1

[[agents."shop.Cart".shapes]]
version = 1
additive = false

[[agents."shop.Cart".shapes.fields]]
name = "customer"
kind = "Cell"
type = "String"
refinement = "String"

[[agents."shop.Cart".shapes.fields]]
name = "note"
kind = "Cell"
type = "String"
refinement = "String"

[[agents."shop.Cart".shapes]]
version = 2
additive = false

[[agents."shop.Cart".shapes.fields]]
name = "owner"
kind = "Cell"
type = "String"
refinement = "String"
renamed_from = ["customer"]

[[agents."shop.Cart".shapes.fields]]
name = "note"
kind = "Cell"
type = "String"
refinement = "String"
`;

const code = (d: vscode.Diagnostic): string => String(typeof d.code === "object" ? d.code.value : d.code);

describe("the settled replaces quick fix (#227, slice 3)", () => {
  const dirs: string[] = [];
  let workspace: string;

  async function project(lock: string): Promise<{ dir: string; uri: vscode.Uri; doc: vscode.TextDocument }> {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".rs-")));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, "src", "shop"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "rs"\n\n[paths]\ninclude = ["src"]\n');
    const file = path.join(dir, "src", "shop", "cart.bynk");
    fs.writeFileSync(file, SRC);
    fs.writeFileSync(path.join(dir, "bynk.schema.lock"), lock);
    const uri = vscode.Uri.file(file);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await waitFor(
      () => vscode.commands.executeCommand<unknown>("vscode.executeDocumentSymbolProvider", uri),
      (s) => Array.isArray(s) && s.length > 0,
      "the server to analyse the project",
      60_000,
    );
    return { dir, uri, doc };
  }

  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
    workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
  });

  afterEach(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  after(() => {
    for (const d of dirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  });

  it("offers to delete the clause on the warning, and the fix leaves the declaration otherwise byte-identical", async function () {
    this.timeout(180_000);
    const { dir, uri, doc } = await project(SETTLED_LOCK);
    const lockPath = path.join(dir, "bynk.schema.lock");
    const lockBefore = fs.readFileSync(lockPath);

    const warning = await waitFor(
      () => vscode.languages.getDiagnostics(uri).find((d) => code(d) === "bynk.field.replaces_settled"),
      (d) => d !== undefined,
      "the replaces_settled warning",
      90_000,
    );
    assert.strictEqual(warning.source, "bynk-lsp");
    assert.strictEqual(warning.severity, vscode.DiagnosticSeverity.Warning);
    assert.strictEqual(doc.getText(warning.range), "customer", "the range is the old name after replaces");

    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>("vscode.executeCodeActionProvider", uri, warning.range, vscode.CodeActionKind.QuickFix.value);
    const fix = actions.find((a) => /Delete the settled `replaces customer` clause/.test(a.title));
    assert.ok(fix, `actions: ${actions.map((a) => a.title).join(" | ")}`);
    assert.ok(fix.edit);
    assert.strictEqual(actions.filter((a) => /settled/i.test(a.title)).length, 1, "the server offers none of its own, so there is exactly one");

    // The edit touches only this document.
    assert.deepStrictEqual(fix.edit.entries().map(([u]) => u.toString()), [uri.toString()]);
    const before = doc.getText();
    assert.ok(await vscode.workspace.applyEdit(fix.edit));
    assert.strictEqual(doc.getText(), before.replace(" replaces customer", ""), "exactly ` replaces customer` is gone");
    assert.match(doc.getText(), /^ {2}store owner: Cell\[String\]$/m);
    assert.match(doc.getText(), /^ {2}store note: Cell\[String\] = ""$/m, "the next field is untouched");
    assert.ok(lockBefore.equals(fs.readFileSync(lockPath)), "bynk.schema.lock is byte-identical");

    // And the compiler agrees: the warning is gone once the server has seen the edit.
    await waitFor(
      () => vscode.languages.getDiagnostics(uri).filter((d) => code(d) === "bynk.field.replaces_settled").length,
      (n) => n === 0,
      "the warning to clear",
      60_000,
    );
  });

  it("negative control: a clause a retained version still needs raises no warning and no fix", async function () {
    this.timeout(180_000);
    const { uri, doc } = await project(NEEDED_LOCK);
    // Let the server's round for this project commit: the contract diff answers once it has.
    await waitFor(
      () => vscode.commands.executeCommand<unknown>("bynk._contractDiffModel", uri.toString()),
      (m) => m !== null && m !== undefined,
      "a committed round",
      60_000,
    );
    await new Promise((r) => setTimeout(r, 2000));
    assert.deepStrictEqual(vscode.languages.getDiagnostics(uri).filter((d) => code(d) === "bynk.field.replaces_settled"), []);
    const at = doc.positionAt(doc.getText().indexOf("customer"));
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>("vscode.executeCodeActionProvider", uri, new vscode.Range(at, at.translate(0, 8)));
    assert.ok(!actions.some((a) => /settled/i.test(a.title)));
    assert.match(doc.getText(), /replaces customer/);
  });
});
