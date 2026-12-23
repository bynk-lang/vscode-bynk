// #228 slice 1: "Write Migration Step…" and the pending rows, against the real
// pinned language server. The step's text is the server's own code action; these
// tests check that the command applies exactly that, selects the first hole, leaves
// `bynk.schema.lock` byte-identical, and that the State Migrations node reads the
// class from the compiler's contract diff (measured states of design note 4.3).

import * as assert from "assert";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import * as vscode from "vscode";
import { FILE_DOES_NOT_PARSE } from "../../src/migrationStepCore";
import { waitFor } from "./util";

const EXT_ID = "bynk-lang.bynk-vscode";

const LOCKED = `context shop

agent Cart {
  key id: String
  store owner: Cell[String]

  on call ping() -> Effect[Int] {
    1
  }
}
`;

// `owner` retyped to Cell[Int]: the change that needs a step.
const RETYPED = LOCKED.replace("Cell[String]", "Cell[Int]");

// The compiler's own fixture lock for class `shop.Cart` with one store field `owner`
// (bynk-lang/bynk v0.884.8,
// bynk-tests/tests/fixtures/explain/bynk.field.replaces_unknown/good/bynk.schema.lock).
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

// A lock that records no agent class at all.
const LOCK_WITHOUT_CART = "version = 2\n\n[events]\n";

interface Entry {
  label: string;
  contextValue?: string;
  description?: string;
  children?: Entry[];
}

const win = vscode.window as unknown as Record<string, unknown>;
const real = { info: win.showInformationMessage, warning: win.showWarningMessage };
const commands = vscode.commands as unknown as Record<string, unknown>;
const realExecute = commands.executeCommand;

/** Capture the messages the command shows (its one seam). */
function stubMessages(): { infos: string[]; warnings: string[] } {
  const seen = { infos: [] as string[], warnings: [] as string[] };
  win.showInformationMessage = (m: string) => {
    seen.infos.push(m);
    return Promise.resolve(undefined);
  };
  win.showWarningMessage = (m: string) => {
    seen.warnings.push(m);
    return Promise.resolve(undefined);
  };
  return seen;
}

function restore(): void {
  win.showInformationMessage = real.info;
  win.showWarningMessage = real.warning;
  commands.executeCommand = realExecute;
}

describe("Write Migration Step (#228)", () => {
  const dirs: string[] = [];
  let workspace: string;

  async function project(opts: { src: string; lock: string }): Promise<{ dir: string; root: vscode.Uri; uri: vscode.Uri; doc: vscode.TextDocument; lockPath: string }> {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".ms-")));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, "src", "shop"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "ms"\n\n[paths]\ninclude = ["src"]\n');
    const file = path.join(dir, "src", "shop", "cart.bynk");
    fs.writeFileSync(file, opts.src);
    const lockPath = path.join(dir, "bynk.schema.lock");
    fs.writeFileSync(lockPath, opts.lock);
    const uri = vscode.Uri.file(file);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await waitFor(
      () => vscode.commands.executeCommand<unknown>("vscode.executeDocumentSymbolProvider", uri),
      (s) => Array.isArray(s) && s.length > 0,
      "the server to analyse the project",
      60_000,
    );
    // The tree learns the project's units on a reload (the command finds the class there).
    await vscode.commands.executeCommand("bynk._projectTreeSnapshot", 1, true);
    return { dir, root: vscode.Uri.file(dir), uri, doc, lockPath };
  }

  interface Row {
    kind: string;
    name: string;
    class: string;
    detail: string;
    lockedVersion: number;
    loc: unknown;
  }
  /** The row the server gives a class whose file does not parse. It has one shape per
   *  server, each matched exactly (nothing else counts): the older one reports the class as
   *  removed (`breaking`, no location); the newer one (bynk main, #238) says it cannot
   *  classify it (`unknown`, a location at the start of the file). */
  function parseErrorShape(r: Row): "older" | "newer" | undefined {
    if (r.class === "breaking" && r.detail.includes("no longer declared") && r.loc === null) return "older";
    if (r.class === "unknown" && r.detail === FILE_DOES_NOT_PARSE && r.loc !== null) return "newer";
    return undefined;
  }
  const inParseErrorState = (r: Row[]): boolean => r.length > 0 && parseErrorShape(r[0]) !== undefined;

  async function agentRows(uri: vscode.Uri): Promise<Row[]> {
    const model = await vscode.commands.executeCommand<{ changes: Row[] } | null>("bynk._contractDiffModel", uri.toString());
    return (model?.changes ?? []).filter((c) => c.kind === "agent");
  }

  /** The server answers code-action requests for the agent: it offers the step. The first
   *  request after the server starts can fail, so a test that writes a step waits for this. */
  async function serverOffersStep(uri: vscode.Uri): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(uri);
    const at = doc.positionAt(doc.getText().indexOf("agent Cart") + "agent ".length + 1);
    await waitFor(
      async () => {
        const actions = (await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>("vscode.executeCodeActionProvider", uri, new vscode.Range(at, at), vscode.CodeActionKind.QuickFix.value)) ?? [];
        return actions.some((a) => a.title === "Add migration from version 1");
      },
      (b) => b === true,
      "the server to offer the migration step",
      60_000,
    );
  }

  /** The pending rows of this project's State Migrations node. */
  async function pendingRows(dir: string): Promise<Entry[]> {
    const tree = (await vscode.commands.executeCommand<Entry[]>("bynk._projectTreeSnapshot", 4, true)) ?? [];
    const out: Entry[] = [];
    const walk = (es: Entry[]) => {
      for (const e of es) {
        if (e.contextValue === "bynkMigrationPending") out.push(e);
        if (e.children) walk(e.children);
      }
    };
    walk(tree);
    return out.filter((e) => e.label.startsWith("shop."));
  }

  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
    workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
  });

  // Each test's project is removed after it, so the next test's tree holds only its own.
  afterEach(async () => {
    restore();
    // Unsaved edits of this test must not outlive it: revert every dirty document, then close.
    for (const d of vscode.workspace.textDocuments.filter((x) => x.isDirty)) {
      await vscode.window.showTextDocument(d);
      await vscode.commands.executeCommand("workbench.action.files.revert");
    }
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    for (const d of dirs.splice(0)) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
    await vscode.commands.executeCommand("bynk._projectTreeSnapshot", 1, true);
  });

  it("writes the server's step, selects the first hole, says the file will not parse, and leaves the lock byte-identical", async function () {
    this.timeout(180_000);
    const { root, uri, doc, lockPath } = await project({ src: RETYPED, lock: LOCK });
    const lockBefore = fs.readFileSync(lockPath);
    const rows = await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
    assert.strictEqual(rows[0].lockedVersion, 1);
    const seen = stubMessages();

    const done = await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart");
    assert.strictEqual(done, true, JSON.stringify(seen));

    const text = doc.getText();
    assert.ok(text.includes("type CartV1"), text);
    assert.ok(text.includes("migrate from 1 (old: CartV1)"), text);
    assert.ok(text.includes("owner := _"), text);
    const editor = vscode.window.activeTextEditor;
    assert.strictEqual(editor?.document.uri.toString(), uri.toString());
    assert.strictEqual(editor?.document.getText(editor.selection), "_", "the first hole is selected");
    assert.strictEqual(doc.getText(new vscode.Range(editor!.selection.start.translate(0, -3), editor!.selection.start)), ":= ");
    assert.deepStrictEqual(seen.infos, ["Bynk: Step written. Fill the `_` holes (1 hole); the file will not parse until then."]);
    assert.ok(Buffer.from(fs.readFileSync(lockPath)).equals(lockBefore), "bynk.schema.lock is byte-identical");
    assert.deepStrictEqual(seen.warnings, []);
  });

  it("while the step has a hole the row says incomplete and the file does not parse, never removed (measured, 4.3)", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project({ src: RETYPED, lock: LOCK });
    await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
    await serverOffersStep(uri);
    stubMessages();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), true);
    await doc.save();

    const hole = await waitFor(
      () => agentRows(uri),
      inParseErrorState,
      "the server's row for a file that does not parse",
      60_000,
    );
    assert.ok(parseErrorShape(hole[0]), `a row of one of the two shapes, exactly: ${JSON.stringify(hole[0])}`);
    const rows = await waitFor(() => pendingRows(root.fsPath), (r) => r.length > 0, "the pending row", 60_000);
    assert.deepStrictEqual(rows.map((r) => [r.label, r.description]), [["shop.Cart", "migration step from 1 is incomplete (the file does not parse)"]]);
  });

  it("a class that needs a step shows as a pending row before any step is written", async function () {
    this.timeout(180_000);
    const { root, uri } = await project({ src: RETYPED, lock: LOCK });
    await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
    await serverOffersStep(uri);
    const rows = await waitFor(() => pendingRows(root.fsPath), (r) => r.length > 0, "the pending row", 60_000);
    assert.deepStrictEqual(rows.map((r) => [r.label, r.description]), [["shop.Cart", "needs a migration step from version 1"]]);
  });

  it("negative control: with a hole in the file the command writes nothing more and says the file has syntax errors", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project({ src: RETYPED, lock: LOCK });
    await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
    await serverOffersStep(uri);
    stubMessages();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), true);
    await doc.save();
    await waitFor(() => agentRows(uri), inParseErrorState, "the parse-error state", 60_000);
    const after = doc.getText();
    const seen = stubMessages();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), false);
    assert.strictEqual(doc.getText(), after, "nothing was written");
    assert.deepStrictEqual(seen.infos, ["Bynk: The file has syntax errors, so the server cannot plan the step. Fix them first."]);
  });

  it("once the holes are filled the step is accepted: a second run writes nothing and says what is left (a build)", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project({ src: RETYPED, lock: LOCK });
    await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
    await serverOffersStep(uri);
    stubMessages();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), true);
    const edit = new vscode.WorkspaceEdit();
    const hole = doc.getText().indexOf("owner := _") + "owner := ".length;
    edit.replace(uri, new vscode.Range(doc.positionAt(hole), doc.positionAt(hole + 1)), "0");
    assert.ok(await vscode.workspace.applyEdit(edit));
    await doc.save();
    await waitFor(() => agentRows(uri), (r) => r.length > 0 && r[0].class === "compatible" && r[0].detail.includes("carried by a `migrate` step"), "the accepted row", 60_000);
    // The extension has seen the accepted state (the tree says so) before the command runs.
    await waitFor(() => pendingRows(root.fsPath), (r) => r.some((x) => x.description === "step accepted: build to record version 2"), "the accepted row", 60_000);
    const after = doc.getText();
    const seen = stubMessages();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), false);
    assert.strictEqual(doc.getText(), after, "nothing was written");
    assert.deepStrictEqual(seen.infos, ["Bynk: shop.Cart: the migration step is accepted. Build the project (bynk compile) to record version 2."]);
  });

  it("negative control: a step whose old type does not match the lock stays incomplete, with the compiler's own diagnostic", async function () {
    this.timeout(180_000);
    const src = `context shop

type CartV1 = { owner: Int }

agent Cart {
  key id: String
  store owner: Cell[Int]

  migrate from 1 (old: CartV1) {
    owner := old.owner
  }

  on call ping() -> Effect[Int] {
    1
  }
}
`;
    const { root, uri } = await project({ src, lock: LOCK });
    const diag = await waitFor(
      () => vscode.languages.getDiagnostics(uri),
      (d) => d.some((x) => String(typeof x.code === "object" ? x.code.value : x.code) === "bynk.agent.migrate_shape_mismatch"),
      "the shape-mismatch diagnostic",
      60_000,
    );
    assert.ok(diag.length > 0);
    const rows = await waitFor(() => pendingRows(root.fsPath), (r) => r.length > 0, "the pending row", 60_000);
    assert.deepStrictEqual(rows.map((r) => [r.label, r.description]), [["shop.Cart", "migration step from 1 is incomplete"]]);
    // The server offers no step for it, so the command says one exists and what the compiler says is wrong.
    const doc = await vscode.workspace.openTextDocument(uri);
    const before = doc.getText();
    const seen = stubMessages();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), false);
    assert.strictEqual(doc.getText(), before, "nothing was written");
    assert.strictEqual(seen.infos.length, 1, JSON.stringify(seen));
    assert.ok(seen.infos[0].startsWith("Bynk: The class already has a migrate from 1 step. Finish it: "), seen.infos[0]);
  });

  it("negative control: a class the lock does not record gets no step and the message says so", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project({ src: LOCKED, lock: LOCK_WITHOUT_CART });
    const before = doc.getText();
    await vscode.commands.executeCommand("vscode.executeHoverProvider", uri, doc.positionAt(before.indexOf("Cart") + 1));
    const seen = stubMessages();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), false);
    assert.strictEqual(doc.getText(), before, "nothing was written");
    assert.deepStrictEqual(seen.infos, ["Bynk: bynk.schema.lock records no class shop.Cart, so there is no stored shape to migrate from."]);
  });

  it("negative control: an agent that is not in the project's sources is a warning and no edit", async function () {
    this.timeout(180_000);
    const { root, doc } = await project({ src: LOCKED, lock: LOCK });
    const before = doc.getText();
    const seen = stubMessages();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Basket"), false);
    assert.strictEqual(doc.getText(), before);
    assert.deepStrictEqual(seen.warnings, ["Bynk: could not find the agent `shop.Basket` in the project's sources."]);
  });

  /** Answer the code-action request by `plan(n)` (n from 1): fail it, answer nothing, or ask the server. */
  function planActions(plan: (n: number) => "fail" | "empty" | "real"): { requests: () => number } {
    let n = 0;
    commands.executeCommand = (id: string, ...args: unknown[]) => {
      if (id !== "vscode.executeCodeActionProvider") return (realExecute as (...a: unknown[]) => Thenable<unknown>)(id, ...args);
      const how = plan(++n);
      return how === "fail" ? Promise.reject(new Error("no answer")) : how === "empty" ? Promise.resolve([]) : (realExecute as (...a: unknown[]) => Thenable<unknown>)(id, ...args);
    };
    return { requests: () => n };
  }

  for (const first of ["fail", "empty"] as const) {
    it(`a code-action request that ${first === "fail" ? "fails" : "comes back empty"} is made once more, then the step is written`, async function () {
      this.timeout(180_000);
      const { root, uri, doc } = await project({ src: RETYPED, lock: LOCK });
      await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
      await serverOffersStep(uri);
      const seen = stubMessages();
      const asked = planActions((n) => (n === 1 ? first : "real"));
      const done = await (realExecute as (...a: unknown[]) => Thenable<boolean>)("bynk.migrate.writeStep", root, "shop.Cart");
      restore();
      assert.strictEqual(done, true, JSON.stringify(seen));
      assert.strictEqual(asked.requests(), 2, "the request was made twice");
      assert.strictEqual(doc.getText().split("migrate from 1 (old: CartV1)").length - 1, 1, "the step was written once");
      assert.ok(seen.infos.every((m) => !m.includes("did not answer")), JSON.stringify(seen));
    });
  }

  it("a failed code-action request writes nothing and says the server did not answer", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project({ src: RETYPED, lock: LOCK });
    await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
    await serverOffersStep(uri);
    const before = doc.getText();
    const seen = stubMessages();
    const asked = planActions(() => "fail");
    assert.strictEqual(await (realExecute as (...a: unknown[]) => Thenable<boolean>)("bynk.migrate.writeStep", root, "shop.Cart"), false);
    restore();
    assert.strictEqual(asked.requests(), 2, "asked again once before giving up");
    assert.strictEqual(doc.getText(), before, "nothing was written");
    assert.deepStrictEqual(seen.infos, ["Bynk: The language server did not answer, so nothing was written."]);
  });

  it("accepted, then recorded: each is announced once, the row says what is left, and the extension never writes the lock", async function () {
    this.timeout(240_000);
    const { dir, root, uri, doc, lockPath } = await project({ src: RETYPED, lock: LOCK });
    await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
    await serverOffersStep(uri);
    const lockBefore = fs.readFileSync(lockPath);
    const seen = stubMessages();
    const accepted = "Bynk: shop.Cart: the migration step is accepted. Build the project (bynk compile) to record version 2.";
    const recorded = "Bynk: shop.Cart: the migration step is recorded; the class is now at version 2.";

    // The step is written: incomplete, with the hole. Nothing is announced yet.
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), true);
    await doc.save();
    await waitFor(() => agentRows(uri), inParseErrorState, "the parse-error state", 60_000);
    assert.ok(!seen.infos.includes(accepted), "not accepted while a hole is open");

    // The hole is filled and saved: the check accepts the step (3).
    const edit = new vscode.WorkspaceEdit();
    const hole = doc.getText().indexOf("owner := _") + "owner := ".length;
    edit.replace(uri, new vscode.Range(doc.positionAt(hole), doc.positionAt(hole + 1)), "0");
    assert.ok(await vscode.workspace.applyEdit(edit));
    await doc.save();
    await waitFor(() => agentRows(uri), (r) => r.length > 0 && r[0].class === "compatible" && r[0].detail.includes("carried by a `migrate` step"), "the accepted row", 60_000);
    await waitFor(() => seen.infos.includes(accepted), (b) => b === true, "the accepted message", 60_000);
    const rows = await waitFor(() => pendingRows(root.fsPath), (r) => r.length > 0, "the accepted row in the tree", 60_000);
    assert.deepStrictEqual(rows.map((r) => [r.label, r.description]), [["shop.Cart", "step accepted: build to record version 2"]]);
    assert.ok(fs.readFileSync(lockPath).equals(lockBefore), "the lock is still version 1, byte-identical: only a build records it");
    // A further round with nothing new does not announce it again.
    await vscode.commands.executeCommand("bynk._projectTreeSnapshot", 4, true);
    await doc.save();
    assert.strictEqual(seen.infos.filter((m) => m === accepted).length, 1, "announced once");
    // Run Write Migration Step on the accepted class: it says what is left and writes nothing.
    const text = doc.getText();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep", root, "shop.Cart"), false);
    assert.strictEqual(doc.getText(), text);

    // The build (4): the test, not the extension, runs `bynk compile` on a copy of the project.
    const copy = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bynk-ms-")));
    try {
      fs.cpSync(dir, copy, { recursive: true });
      const r = spawnSync("bynk", ["compile", "--output", path.join(copy, "out"), copy], {
        encoding: "utf8",
        env: { ...process.env, BYNK_NO_INSTALL: "1" },
      });
      assert.strictEqual(r.status, 0, `the build ran:\n${r.stderr}`);
      const built = fs.readFileSync(path.join(copy, "bynk.schema.lock"), "utf8");
      assert.ok(/\[agents\."shop\.Cart"\]\nversion = 2\n/.test(built), built);
      assert.ok(fs.readFileSync(lockPath).equals(lockBefore), "the original's lock is untouched by the copy's build");
      // The lock the build wrote is put in the original, as a build there would have.
      fs.writeFileSync(lockPath, built);
    } finally {
      fs.rmSync(copy, { recursive: true, force: true });
    }
    await waitFor(() => seen.infos.includes(recorded), (b) => b === true, "the recorded message", 60_000);
    assert.strictEqual(seen.infos.filter((m) => m === recorded).length, 1, "announced once");
    await waitFor(() => pendingRows(root.fsPath), (r) => r.length === 0, "no pending row once recorded", 60_000);
  });

  it("a class in both lists (clean on disk, retyped in the unsaved buffer) is shown once, as the pending row", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project({ src: LOCKED, lock: LOCK });
    interface Node2 {
      label: string;
      contextValue?: string;
      children?: Node2[];
    }
    const cartRows = async (): Promise<Node2[]> => {
      await vscode.commands.executeCommand("bynk.migrate.refresh");
      const tree = (await vscode.commands.executeCommand<Node2[]>("bynk._projectTreeSnapshot", 4, true)) ?? [];
      const out: Node2[] = [];
      const walk = (es: Node2[]) => {
        for (const e of es) {
          if (e.label === "shop.Cart" && (e.contextValue === "bynkMigrationClass" || e.contextValue === "bynkMigrationPending")) out.push(e);
          if (e.children) walk(e.children);
        }
      };
      walk(tree);
      return out;
    };
    // Negative control: with the disk and the buffer both clean, the driver lists the class.
    const clean = await waitFor(cartRows, (r) => r.length > 0, "the driver's row for shop.Cart", 60_000);
    assert.deepStrictEqual(clean.map((r) => r.contextValue), ["bynkMigrationClass"]);
    // Retype in the buffer only: the disk (what `bynk migrate status` reads) stays clean.
    const edit = new vscode.WorkspaceEdit();
    const at = doc.getText().indexOf("Cell[String]");
    edit.replace(uri, new vscode.Range(doc.positionAt(at), doc.positionAt(at + "Cell[String]".length)), "Cell[Int]");
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(doc.isDirty, "the edit is unsaved");
    await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row for the buffer", 60_000);
    const both = await waitFor(cartRows, (r) => r.some((x) => x.contextValue === "bynkMigrationPending"), "the pending row", 60_000);
    assert.deepStrictEqual(both.map((r) => r.contextValue), ["bynkMigrationPending"], "shown once, as the pending row");
  });

  it("a refused apply (the file moved) asks the server again and applies the fresh action once", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project({ src: RETYPED, lock: LOCK });
    await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
    await serverOffersStep(uri);
    const ws = vscode.workspace as unknown as Record<string, unknown>;
    const realApply = ws.applyEdit as (e: vscode.WorkspaceEdit) => Thenable<boolean>;
    const requested = { actions: 0 };
    const realExec = realExecute as (...a: unknown[]) => Thenable<unknown>;
    commands.executeCommand = (id: string, ...args: unknown[]) => {
      if (id === "vscode.executeCodeActionProvider") requested.actions++;
      return realExec(id, ...args);
    };
    try {
      // One refusal, then the real apply: the command asks again, then applies.
      let calls = 0;
      ws.applyEdit = (e: vscode.WorkspaceEdit) => (++calls === 1 ? Promise.resolve(false) : realApply.call(vscode.workspace, e));
      stubMessages();
      assert.strictEqual(await realExec("bynk.migrate.writeStep", root, "shop.Cart"), true);
      assert.strictEqual(calls, 2, "applyEdit ran twice");
      assert.ok(requested.actions >= 2, `the action was requested again (${requested.actions})`);
      assert.strictEqual(doc.getText().split("migrate from 1 (old: CartV1)").length - 1, 1, "the step was written once");
    } finally {
      ws.applyEdit = realApply;
    }
  });

  it("two refused applies write nothing and say the file changed", async function () {
    this.timeout(180_000);
    const { root, uri, doc } = await project({ src: RETYPED, lock: LOCK });
    await waitFor(() => agentRows(uri), (r) => r.some((x) => x.class === "breaking"), "a breaking agent row", 60_000);
    await serverOffersStep(uri);
    const ws = vscode.workspace as unknown as Record<string, unknown>;
    const realApply = ws.applyEdit;
    const before = doc.getText();
    const seen = stubMessages();
    try {
      ws.applyEdit = () => Promise.resolve(false);
      assert.strictEqual(await (realExecute as (...a: unknown[]) => Thenable<boolean>)("bynk.migrate.writeStep", root, "shop.Cart"), false);
    } finally {
      ws.applyEdit = realApply;
    }
    assert.strictEqual(doc.getText(), before, "nothing was written");
    assert.deepStrictEqual(seen.warnings, ["Bynk: The file changed; nothing was applied."]);
  });

  it("the Command Palette form with nothing pending says so and changes nothing", async function () {
    this.timeout(180_000);
    const { dir, doc } = await project({ src: LOCKED, lock: LOCK });
    // The tree can still hold the project the last test deleted, whose class was pending: the
    // command would then name that class instead.
    await waitFor(() => pendingRows(dir), (r) => r.length === 0, "the last test's pending row to go", 60_000);
    const before = doc.getText();
    const seen = stubMessages();
    assert.strictEqual(await vscode.commands.executeCommand<boolean>("bynk.migrate.writeStep"), false);
    assert.strictEqual(doc.getText(), before);
    assert.deepStrictEqual(seen.warnings, []);
    assert.deepStrictEqual(seen.infos, ["Bynk: no agent class needs a migration step."]);
  });
});
