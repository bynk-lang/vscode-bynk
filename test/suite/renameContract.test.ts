// #227 slice 1: contract-aware rename against the real language server and the
// real VS Code rename pipeline (`vscode.executeDocumentRenameProvider` goes
// through the client's middleware). The modal is stubbed at its one seam,
// `vscode.window.showWarningMessage`. Also the test-host checks the design note
// asks for (Q1, Q4, Q11, Q12, Q13): what each observed is recorded in the note's
// Decisions.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";
import { provideContractAwareRename } from "../../src/renameContract";
import { provideRename } from "../../src/renameContractShell";
import { waitFor } from "./util";

const EXT_ID = "bynk-lang.bynk-vscode";

const SRC = `context shop

event ShipmentSent = {
  orderId: String,
}

agent Cart {
  key id: String
  store owner: Cell[String]

  on call get() -> Effect[String] { owner }
  on call ping() -> Effect[Int] {
    1
  }
}

type Address = {
  street: String,
}

type Scratch = {
  note: String,
}

service t {
  on call(a: Address) -> Effect[String] by Caller {
    Effect.pure(a.street)
  }
}

service s {
  on call() -> Effect[String] by Caller {
    let v <- Cart("k").get()
    Effect.pure(v)
  }
}

fn helper(x: Int) -> Int {
  x
}
`;

// The compiler's own fixture lock for class `shop.Cart` with one store field
// `owner` (bynk-lang/bynk v0.884.8,
// bynk-tests/tests/fixtures/explain/bynk.field.replaces_unknown/good/bynk.schema.lock),
// plus an event entry in the shape of positive/2613_recursive_types_at_boundary.
const LOCK = `version = 2

[events."shop.ShipmentSent"]
schema = 1

[[events."shop.ShipmentSent".fields]]
name = "orderId"
type = "String"
default = false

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

type Item = vscode.MessageItem;
interface ModalCall {
  message: string;
  options: vscode.MessageOptions;
  titles: string[];
  closeAffordances: string[];
}

const win = vscode.window as unknown as Record<string, unknown>;
const real = {
  warning: win.showWarningMessage,
  info: win.showInformationMessage,
  error: win.showErrorMessage,
};

/** Replace the modal with `choose(titles)` (a title to click, or undefined to
 *  dismiss). Returns the calls it saw. */
function stubModal(choose: (titles: string[]) => string | undefined): { modals: ModalCall[]; infos: string[]; errors: string[]; pickInfo: { value?: string } } {
  const modals: ModalCall[] = [];
  const infos: string[] = [];
  const errors: string[] = [];
  const pickInfo: { value?: string } = {};
  win.showWarningMessage = async (message: string, options: vscode.MessageOptions, ...items: Item[]) => {
    modals.push({
      message,
      options,
      titles: items.map((i) => i.title),
      closeAffordances: items.filter((i) => i.isCloseAffordance).map((i) => i.title),
    });
    const t = choose(items.map((i) => i.title));
    return items.find((i) => i.title === t);
  };
  win.showInformationMessage = async (message: string, ...items: string[]) => {
    infos.push(message);
    return pickInfo.value && items.includes(pickInfo.value) ? pickInfo.value : undefined;
  };
  win.showErrorMessage = async (message: string) => {
    errors.push(message);
    return undefined;
  };
  return { modals, infos, errors, pickInfo };
}

function restoreModal(): void {
  win.showWarningMessage = real.warning;
  win.showInformationMessage = real.info;
  win.showErrorMessage = real.error;
}

function rename(uri: vscode.Uri, pos: vscode.Position, name: string): Thenable<vscode.WorkspaceEdit | undefined> {
  return vscode.commands.executeCommand<vscode.WorkspaceEdit>("vscode.executeDocumentRenameProvider", uri, pos, name);
}

describe("contract-aware rename (#227)", () => {
  const dirs: string[] = [];
  let workspace: string;

  async function project(opts: { lock?: string | null; src?: string }): Promise<{ dir: string; uri: vscode.Uri; doc: vscode.TextDocument }> {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".rn-")));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, "src", "shop"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "rn"\n\n[paths]\ninclude = ["src"]\n');
    const file = path.join(dir, "src", "shop", "cart.bynk");
    fs.writeFileSync(file, opts.src ?? SRC);
    if (opts.lock !== null) fs.writeFileSync(path.join(dir, "bynk.schema.lock"), opts.lock ?? LOCK);
    const uri = vscode.Uri.file(file);
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    // The server commits its first round for a new project asynchronously: wait
    // until it answers for this project.
    await waitFor(
      () => vscode.commands.executeCommand<unknown>("vscode.executeDocumentSymbolProvider", uri),
      (s) => Array.isArray(s) && s.length > 0,
      "the server to analyse the project",
      60_000,
    );
    return { dir, uri, doc };
  }

  const at = (doc: vscode.TextDocument, needle: string, delta = 0): vscode.Position =>
    doc.positionAt(doc.getText().indexOf(needle) + delta);

  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
    workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
  });

  afterEach(async () => {
    restoreModal();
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

  /** Wait until the server has analysed the edited text: a hover on `needle`
   *  names it. Requests are answered after the edits that precede them. */
  async function settled(uri: vscode.Uri, needle: string): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(uri);
    await waitFor(
      async () => {
        const hovers = (await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", uri, doc.positionAt(doc.getText().indexOf(needle) + 1))) ?? [];
        return hovers.flatMap((h) => h.contents).map((c) => (typeof c === "string" ? c : c.value)).join(" ");
      },
      (text) => text.includes(needle),
      `the server to see ${needle}`,
      60_000,
    );
  }

  interface CdChangeLite {
    kind: string;
    name: string;
    class: string;
  }
  async function breaking(uri: vscode.Uri): Promise<CdChangeLite[]> {
    const model = await vscode.commands.executeCommand<{ changes: CdChangeLite[] } | null>("bynk._contractDiffModel", uri.toString());
    return (model?.changes ?? []).filter((c) => c.class === "breaking");
  }

  it("a locked agent class: Rename with replaces writes the clause, leaves the lock byte-identical, and the contract diff stays compatible", async function () {
    this.timeout(180_000);
    const { dir, uri, doc } = await project({});
    const lockPath = path.join(dir, "bynk.schema.lock");
    const before = fs.readFileSync(lockPath);
    const stub = stubModal((titles) => titles.find((t) => t === "Rename with replaces"));

    const started = Date.now();
    const edit = await rename(uri, at(doc, "Cart {"), "Basket");
    const elapsed = Date.now() - started;
    assert.ok(edit && edit.size > 0, "an edit");
    assert.strictEqual(stub.modals.length, 1, "exactly one modal");
    assert.deepStrictEqual(stub.modals[0].titles, ["Rename with replaces", "Rename anyway"], "replaces is the first (default) button");
    assert.strictEqual(stub.modals[0].options.modal, true);
    assert.match(stub.modals[0].message, /Rename "Cart" to "Basket"\?/);
    console.log(`[Q11] class rename, modal answered at once: ${elapsed} ms end to end`);

    // No lock file is named by the edit (design 4.5).
    for (const [u] of edit.entries()) assert.ok(!/bynk\.(schema|deploy)\.lock$/.test(u.path), `edit names ${u.path}`);

    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.match(doc.getText(), /agent Basket replaces Cart \{/);
    assert.ok(!/agent Cart\b/.test(doc.getText()), "the declaration no longer names Cart as the class");
    assert.match(doc.getText(), /Basket\("k"\)\.get\(\)/, "the use site is renamed too");
    await doc.save();

    await waitFor(() => stub.infos.length > 0, (b) => b === true, "the message after the edit");
    assert.match(stub.infos[0], /with replaces\. Show Contract Diff/);
    assert.ok(!/undo/i.test(stub.infos[0]));

    // The server has seen the new source; the diff then reports no breaking change.
    await settled(uri, "Basket");
    const rows: CdChangeLite[][] = [];
    for (let i = 0; i < 3; i++) {
      rows.push(await breaking(uri));
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.deepStrictEqual(rows.flat(), [], "no breaking change for the class");
    const diags = vscode.languages.getDiagnostics(uri).map((d) => String(typeof d.code === "object" ? d.code.value : d.code));
    assert.ok(!diags.includes("bynk.agent.class_conflict"), `diagnostics: ${diags.join(",")}`);
    assert.ok(!diags.includes("bynk.agent.replaces_unknown"), `diagnostics: ${diags.join(",")}`);

    assert.ok(before.equals(fs.readFileSync(lockPath)), "bynk.schema.lock is byte-identical");
  });

  it("negative control: Rename anyway on the same class leaves a breaking change, so the assertion above is not vacuous", async function () {
    this.timeout(180_000);
    const { dir, uri, doc } = await project({});
    const lockPath = path.join(dir, "bynk.schema.lock");
    const before = fs.readFileSync(lockPath);
    const stub = stubModal((titles) => titles.find((t) => t === "Rename anyway"));
    const edit = await rename(uri, at(doc, "Cart {"), "Basket");
    assert.ok(edit);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.match(doc.getText(), /agent Basket \{/);
    assert.ok(!doc.getText().includes("replaces"));
    await waitFor(() => stub.infos.length > 0, (b) => b === true, "the message after the edit");
    assert.match(stub.infos[0], /may be breaking against the lock\. Show Contract Diff/);

    await settled(uri, "Basket");
    const rows = await waitFor(() => breaking(uri), (r) => r.length > 0, "a breaking change after the plain rename", 60_000);
    assert.ok(rows.some((r) => r.kind === "agent"), `breaking rows: ${JSON.stringify(rows)}`);
    assert.ok(before.equals(fs.readFileSync(lockPath)), "bynk.schema.lock is byte-identical");
  });

  it("Cancel applies nothing, throws nothing and raises no notification (Q13)", async function () {
    this.timeout(120_000);
    const { uri, doc } = await project({});
    const original = doc.getText();
    const stub = stubModal(() => undefined); // dismissed
    let outcome = "returned";
    let result: vscode.WorkspaceEdit | undefined;
    try {
      result = await rename(uri, at(doc, "Cart {"), "Basket");
    } catch (e) {
      outcome = `threw ${String(e)}`;
    }
    console.log(`[Q13] executeDocumentRenameProvider after Cancel: ${outcome}; result ${result === undefined ? "undefined" : `an edit of size ${result.size}`}`);
    assert.strictEqual(outcome, "returned", "a thrown error reaches the user as a notification");
    assert.ok(result && result.size === 0, "an empty edit: VS Code applies nothing and says nothing");
    assert.strictEqual(stub.modals.length, 1);
    assert.strictEqual(doc.getText(), original, "the document is unchanged");
    assert.deepStrictEqual(stub.errors, [], "no error notification from the extension");
    assert.deepStrictEqual(stub.infos, [], "no message after a cancel");
  });

  it("a locked event field: Rename with replaces writes the clause, leaves the lock byte-identical, and the contract diff stays compatible", async function () {
    this.timeout(180_000);
    const { dir, uri, doc } = await project({});
    const lockPath = path.join(dir, "bynk.schema.lock");
    const before = fs.readFileSync(lockPath);
    const stub = stubModal((titles) => titles.find((t) => t === "Rename with replaces"));
    const edit = await rename(uri, at(doc, "orderId"), "orderRef");
    assert.ok(edit && edit.size > 0);
    assert.deepStrictEqual(stub.modals[0].titles, ["Rename with replaces", "Rename anyway"], "the lock records orderId: replaces is offered first");
    for (const [u] of edit.entries()) assert.ok(!/bynk\.(schema|deploy)\.lock$/.test(u.path), `edit names ${u.path}`);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.match(doc.getText(), /^ {2}orderRef: String replaces orderId,$/m, "the clause is written before the comma");
    await doc.save();
    await waitFor(() => stub.infos.length > 0, (b) => b === true, "the message after the edit");
    assert.match(stub.infos[0], /with replaces\. Show Contract Diff/);

    await settled(uri, "orderRef");
    const rows: CdChangeLite[][] = [];
    for (let i = 0; i < 3; i++) {
      rows.push(await breaking(uri));
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.deepStrictEqual(rows.flat(), [], "no breaking change for the event");
    const diags = vscode.languages.getDiagnostics(uri).map((d) => String(typeof d.code === "object" ? d.code.value : d.code));
    assert.ok(!diags.some((c) => /replaces_unknown|non_additive/.test(c)), `diagnostics: ${diags.join(",")}`);
    assert.ok(before.equals(fs.readFileSync(lockPath)), "bynk.schema.lock is byte-identical");
  });

  it("negative control: Rename anyway on the same event field leaves a breaking change, so the assertion above is not vacuous", async function () {
    this.timeout(180_000);
    const { uri, doc } = await project({});
    const stub = stubModal((titles) => titles.find((t) => t === "Rename anyway"));
    stub.pickInfo.value = "Show Contract Diff";
    const edit = await rename(uri, at(doc, "orderId"), "orderRef");
    assert.ok(edit);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.match(doc.getText(), /^ {2}orderRef: String,$/m);
    assert.ok(!doc.getText().includes("replaces orderId"));
    await waitFor(() => stub.infos.length > 0, (b) => b === true, "the message after the edit");
    await settled(uri, "orderRef");
    const rows = await waitFor(() => breaking(uri), (r) => r.length > 0, "a breaking change after the plain rename", 60_000);
    assert.ok(rows.some((r) => r.kind === "event"), `breaking rows: ${JSON.stringify(rows)}`);
  });

  it("negative control: when the lock does not record the old name, replaces is not offered and Cancel is first", async function () {
    this.timeout(120_000);
    // The lock holds the event with a different field name: `orderId` is new.
    const other = LOCK.replace('name = "orderId"', 'name = "legacyId"');
    const { dir, uri, doc } = await project({ lock: other });
    const before = fs.readFileSync(path.join(dir, "bynk.schema.lock"));
    const original = doc.getText();
    const stub = stubModal((titles) => titles.find((t) => t === "Cancel"));
    const edit = await rename(uri, at(doc, "orderId"), "orderRef");
    assert.deepStrictEqual(stub.modals[0].titles, ["Cancel", "Rename anyway"]);
    assert.deepStrictEqual(stub.modals[0].closeAffordances, ["Cancel"]);
    assert.match(stub.modals[0].options.detail ?? "", /does not record this field/);
    assert.ok(!edit || edit.size === 0);
    assert.strictEqual(doc.getText(), original);
    assert.ok(before.equals(fs.readFileSync(path.join(dir, "bynk.schema.lock"))));
  });

  it("a multi-line event field gets the clause after its type, before the comma (slice 3)", async function () {
    this.timeout(120_000);
    const src = SRC.replace("  orderId: String,\n", "  orderId: Map[String,\n    Int],\n");
    const { uri, doc } = await project({ src });
    const stub = stubModal((titles) => titles.find((t) => t === "Rename with replaces"));
    const edit = await rename(uri, at(doc, "orderId"), "orderRef");
    assert.deepStrictEqual(stub.modals[0].titles, ["Rename with replaces", "Rename anyway"]);
    assert.ok(edit && (await vscode.workspace.applyEdit(edit)));
    assert.match(doc.getText(), /^ {2}orderRef: Map\[String,\n {4}Int\] replaces orderId,$/m);
  });

  it("an existing clause is refused with the reason, for an event field and for a class (Q7)", async function () {
    this.timeout(180_000);
    const withField = SRC.replace("  orderId: String,\n", "  orderId: String replaces legacyId,\n");
    const a = await project({ src: withField });
    const stubA = stubModal((titles) => titles.find((t) => t === "Cancel"));
    await rename(a.uri, at(a.doc, "orderId"), "orderRef");
    assert.deepStrictEqual(stubA.modals[0].titles, ["Cancel", "Rename anyway"]);
    assert.match(stubA.modals[0].options.detail ?? "", /already has a replaces clause, and a clause names one old name/);
    restoreModal();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");

    const withClass = SRC.replace("agent Cart {", "agent Cart replaces Old {");
    const b = await project({ src: withClass });
    const stubB = stubModal((titles) => titles.find((t) => t === "Cancel"));
    await rename(b.uri, at(b.doc, "Cart replaces"), "Basket");
    assert.deepStrictEqual(stubB.modals[0].titles, ["Cancel", "Rename anyway"]);
    assert.match(stubB.modals[0].options.detail ?? "", /class already has a replaces clause/);
  });

  // bynk-lang/bynk#4980: `bynk-lsp` refuses `prepareRename` on a `store` field up to the pinned
  // v0.884.8, and a later server renames it. Which one this is decided by asking the server in a
  // project with no lock, where the extension adds nothing (no modal, the server's answer as is),
  // so neither case can pass on the extension's say-so. Each case then has its own assertions.
  describe("a store field (bynk-lang/bynk#4980)", () => {
    async function serverRenamesStoreFields(): Promise<boolean> {
      const { uri, doc } = await project({ lock: null });
      const stub = stubModal(() => "Rename anyway");
      let edit: vscode.WorkspaceEdit | undefined;
      let refusal: unknown;
      try {
        edit = await rename(uri, at(doc, "owner:"), "ownerName");
      } catch (e) {
        refusal = e;
      } finally {
        restoreModal();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
      assert.strictEqual(stub.modals.length, 0, "no lock: the extension raises no modal");
      if (refusal !== undefined) {
        // Only the server's refusal is an answer; anything else is a failure of the probe.
        assert.match(String((refusal as Error)?.message ?? refusal), /can't be renamed/);
        return false;
      }
      assert.ok(edit && edit.size > 0, "a server that does not refuse answers with an edit");
      return true;
    }

    it("a server that cannot rename it refuses and no modal is reached; one that can offers replaces", async function () {
      this.timeout(240_000);
      const renames = await serverRenamesStoreFields();
      // Recorded so a run's output says which branch it exercised (as [Q11] and [Q13] do).
      console.log(`[bynk#4980] the server ${renames ? "renames" : "refuses to rename"} a store field`);
      if (!renames) {
        const { uri, doc } = await project({});
        const stub = stubModal(() => "Rename anyway");
        await assert.rejects(Promise.resolve(rename(uri, at(doc, "owner:"), "ownerName")), /can't be renamed/);
        assert.strictEqual(stub.modals.length, 0);
        return;
      }
      // The server renames it and the lock records `owner`: with the server's own flag and
      // lockedSymbol answer, replaces is offered first; Cancel applies nothing.
      const { uri, doc } = await project({});
      const original = doc.getText();
      const cancel = stubModal((titles) => titles.find((t) => t === "Cancel"));
      const cancelled = await rename(uri, at(doc, "owner:"), "ownerName");
      assert.strictEqual(cancel.modals.length, 1, "the modal is reached");
      assert.deepStrictEqual(cancel.modals[0].titles, ["Rename with replaces", "Rename anyway"]);
      assert.match(cancel.modals[0].options.detail ?? "", /Stored records keep their value under owner/);
      assert.match(cancel.modals[0].options.detail ?? "", /replaces_settled/);
      assert.ok(!cancelled || cancelled.size === 0, "dismissing applies nothing");
      assert.strictEqual(doc.getText(), original);
      restoreModal();

      const anyway = stubModal((titles) => titles.find((t) => t === "Rename anyway"));
      const edit = await rename(uri, at(doc, "owner:"), "ownerName");
      assert.strictEqual(anyway.modals.length, 1);
      assert.ok(edit && edit.size > 0, "Rename anyway is the server's edit");
      assert.ok(!JSON.stringify([...edit.entries()].map(([, es]) => es.map((e) => e.newText))).includes("replaces"), "and writes no clause");
    });

    it("Rename with replaces writes the clause after the store field's type, renames its uses, leaves the lock byte-identical and the contract diff compatible", async function () {
      this.timeout(240_000);
      if (!(await serverRenamesStoreFields())) this.skip();
      const { dir, uri, doc } = await project({});
      const lockPath = path.join(dir, "bynk.schema.lock");
      const before = fs.readFileSync(lockPath);
      const stub = stubModal((titles) => titles.find((t) => t === "Rename with replaces"));
      const edit = await rename(uri, at(doc, "owner:"), "ownerName");
      assert.ok(edit && edit.size > 0);
      assert.strictEqual(stub.modals.length, 1);
      for (const [u] of edit.entries()) assert.ok(!/bynk\.(schema|deploy)\.lock$/.test(u.path), `edit names ${u.path}`);
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.match(doc.getText(), /^ {2}store ownerName: Cell\[String\] replaces owner$/m, "the clause follows the type");
      assert.match(doc.getText(), /on call get\(\) -> Effect\[String\] \{ ownerName \}/, "the use is renamed by the server");
      await doc.save();
      await settled(uri, "ownerName");
      const rows: CdChangeLite[][] = [];
      for (let i = 0; i < 3; i++) {
        rows.push(await breaking(uri));
        await new Promise((r) => setTimeout(r, 1000));
      }
      assert.deepStrictEqual(rows.flat(), [], "no breaking change for the agent");
      const diags = vscode.languages.getDiagnostics(uri).map((d) => String(typeof d.code === "object" ? d.code.value : d.code));
      assert.ok(!diags.some((c) => /replaces_unknown|replaces_needed|non_additive/.test(c)), `diagnostics: ${diags.join(",")}`);
      assert.ok(before.equals(fs.readFileSync(lockPath)), "bynk.schema.lock is byte-identical");
    });

    it("negative control: Rename anyway on the same store field leaves a breaking change, so the assertion above is not vacuous", async function () {
      this.timeout(240_000);
      if (!(await serverRenamesStoreFields())) this.skip();
      const { uri, doc } = await project({});
      const stub = stubModal((titles) => titles.find((t) => t === "Rename anyway"));
      const edit = await rename(uri, at(doc, "owner:"), "ownerName");
      assert.ok(edit && (await vscode.workspace.applyEdit(edit)));
      assert.match(doc.getText(), /^ {2}store ownerName: Cell\[String\]$/m);
      assert.ok(!doc.getText().includes("replaces owner"));
      assert.strictEqual(stub.modals.length, 1);
      await settled(uri, "ownerName");
      const rows = await waitFor(() => breaking(uri), (r) => r.length > 0, "a breaking change after the plain rename", 60_000);
      assert.ok(rows.length > 0, JSON.stringify(rows));
    });
  });

  describe("a store field's replaces needs the server's own word (faked client)", () => {
    const stored = { lock: "read", recorded: true, kind: "storeField", name: "owner", renamedFrom: [] };
    function client(experimental: Record<string, boolean>, answer: unknown) {
      return {
        client: () =>
          ({
            initializeResult: { serverInfo: { version: "0.902.18" }, capabilities: { experimental } },
            sendRequest: async () => answer,
          }) as never,
        hub: () => undefined,
        log: () => undefined,
      };
    }
    async function storeRename(lock: string | null, deps: ReturnType<typeof client>, choose: string, src?: string, serverAnnotation = false) {
      const { uri, doc } = await project({ lock, src });
      const at0 = at(doc, "owner:");
      const e = new vscode.WorkspaceEdit();
      // `serverAnnotation`: the edit as a newer server sends it (bynk-lang/bynk#5003).
      e.replace(uri, new vscode.Range(at0, at0.translate(0, 5)), "ownerName", serverAnnotation ? { label: "Lost stored value", needsConfirmation: true } : undefined);
      const stub = stubModal((titles) => titles.find((t) => t === choose));
      const live = new vscode.CancellationTokenSource();
      const edit = await provideContractAwareRename(deps, doc, at0, "ownerName", live.token, () => e);
      return { doc, edit, stub, server: e };
    }
    /** Whether any entry of the edit asks for confirmation. */
    const asksConfirmation = (e: vscode.WorkspaceEdit) =>
      ((e as unknown as { _allEntries(): { metadata?: { needsConfirmation?: boolean } }[] })._allEntries() ?? []).some((x) => x.metadata?.needsConfirmation === true);

    // #298: the server's lost-value warning (a `needsConfirmation` annotation) is dropped only
    // where the extension has put the question itself; everywhere else it stays as the safety net.
    it("the server's lost-value annotation is dropped once the modal has been answered, so the user is asked once", async function () {
      this.timeout(120_000);
      const { edit, stub, server } = await storeRename(null, client({ lockedSymbol: true, fieldReplaces: true }, stored), "Rename anyway", undefined, true);
      assert.strictEqual(stub.modals.length, 1);
      assert.ok(asksConfirmation(server), "the faked server edit is annotated");
      assert.ok(edit && edit.size > 0 && !asksConfirmation(edit), "the answered rename carries no second confirmation");
    });

    it("an edit holding a file operation goes on untouched after the modal, so nothing is dropped", async function () {
      this.timeout(120_000);
      const { uri, doc: d } = await project({});
      const at0 = at(d, "owner:");
      const e = new vscode.WorkspaceEdit();
      e.replace(uri, new vscode.Range(at0, at0.translate(0, 5)), "ownerName", { label: "Lost stored value", needsConfirmation: true });
      e.createFile(vscode.Uri.file(path.join(path.dirname(uri.fsPath), "extra.txt")), { ignoreIfExists: true });
      stubModal((titles) => titles.find((t) => t === "Rename anyway"));
      const live = new vscode.CancellationTokenSource();
      const deps = client({ lockedSymbol: true, fieldReplaces: true }, stored);
      const out = await provideContractAwareRename(deps, d, at0, "ownerName", live.token, () => e);
      assert.strictEqual(out, e, "the server's edit, file operation included, is returned as it is");
    });

    it("the server's annotation stays on every path that raises no modal (classification failed or too slow, not advertised, no answer)", async function () {
      this.timeout(180_000);
      const failing = { client: () => ({ initializeResult: { capabilities: { experimental: { lockedSymbol: true } } }, sendRequest: async () => { throw new Error("boom"); } }) as never, hub: () => undefined, log: () => undefined };
      const cases: [string, ReturnType<typeof client>][] = [
        ["lockedSymbol request fails", failing as never],
        ["lockedSymbol not advertised", client({}, stored)],
        ["the server answers nothing for it", client({ lockedSymbol: true }, null)],
        ["the 1.5 s classification budget runs out", { client: () => ({ initializeResult: { capabilities: { experimental: { lockedSymbol: true } } }, sendRequest: () => new Promise(() => undefined) }) as never, hub: () => undefined, log: () => undefined } as never],
      ];
      for (const [label, deps] of cases) {
        const { edit, stub, server } = await storeRename(null, deps, "Cancel", undefined, true);
        assert.strictEqual(edit, server, `${label}: the server's edit goes back as it is`);
        assert.ok(edit && asksConfirmation(edit), `${label}: its warning is intact`);
        assert.strictEqual(stub.modals.length, 0, `${label}: no modal`);
        restoreModal();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });

    it("flag and recorded answer: offered, and the clause lands after the type", async function () {
      this.timeout(120_000);
      const { doc, edit, stub } = await storeRename(null, client({ lockedSymbol: true, fieldReplaces: true }, stored), "Rename with replaces");
      assert.deepStrictEqual(stub.modals[0].titles, ["Rename with replaces", "Rename anyway"]);
      assert.ok(edit && (await vscode.workspace.applyEdit(edit)));
      assert.match(doc.getText(), /^ {2}store ownerName: Cell\[String\] replaces owner$/m);
    });

    it("a store field's annotation stays before the clause", async function () {
      this.timeout(120_000);
      const src = SRC.replace("store owner: Cell[String]", "store owner: Cache[String, String] @ttl(5.minutes)");
      const { doc, edit } = await storeRename(null, client({ lockedSymbol: true, fieldReplaces: true }, stored), "Rename with replaces", src);
      assert.ok(edit && (await vscode.workspace.applyEdit(edit)));
      assert.match(doc.getText(), /^ {2}store ownerName: Cache\[String, String\] @ttl\(5\.minutes\) replaces owner$/m);
    });

    it("refusals: no flag, not recorded, an existing clause; each is Cancel first, with its reason, and applies nothing", async function () {
      this.timeout(240_000);
      const cases: [string, string | null, ReturnType<typeof client>, RegExp, string?][] = [
        ["no fieldReplaces flag", null, client({ lockedSymbol: true }, stored), /experimental\.fieldReplaces/],
        ["not recorded", null, client({ lockedSymbol: true, fieldReplaces: true }, { ...stored, recorded: false }), /does not record/],
        ["an existing clause", null, client({ lockedSymbol: true, fieldReplaces: true }, stored), /already has/, SRC.replace("store owner: Cell[String]", "store owner: Cell[String] replaces before")],
      ];
      for (const [label, lock, deps, reason, src] of cases) {
        const { doc, edit, stub } = await storeRename(lock, deps, "Cancel", src);
        assert.deepStrictEqual(stub.modals[0].titles, ["Cancel", "Rename anyway"], label);
        assert.match(stub.modals[0].options.detail ?? "", reason, label);
        assert.ok(edit && edit.size === 0, `${label}: nothing applied`);
        assert.ok(!doc.getText().includes("ownerName"), label);
        restoreModal();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });
  });

  // bynk-lang/bynk#4981: the server answers `bynk/lockedSymbol` for a field of a record
  // type by position, with the locked entries that carry the record (every server since
  // v0.903, so the minimum). The server's silence is covered by the unit tests; the
  // negative control below keeps the fail-closed branch honest against the real one.
  describe("a record field carried by a locked event (bynk-lang/bynk#4981)", () => {
    const REC_SRC = SRC.replace("  orderId: String,\n}", "  orderId: String,\n  to: Address,\n}");
    const REC_LOCK = LOCK.replace(
      '[agents."shop.Cart"]',
      `[[events."shop.ShipmentSent".fields]]
name = "to"
type = "Address"
default = false

[[events."shop.ShipmentSent".fields.paths]]
path = "to"
type = "{}"

[[events."shop.ShipmentSent".fields.paths]]
path = "to.street"
type = "String"

[agents."shop.Cart"]`,
    );

    /** Whether this server answers `bynk/lockedSymbol` for a record field by position. */
    async function answersByPosition(doc: vscode.TextDocument, pos: vscode.Position): Promise<boolean> {
      const client = await vscode.commands.executeCommand<{ kind?: string } | null>("bynk._lockedSymbolAt", doc.uri.toString(), pos.line, pos.character);
      return client?.kind === "recordField";
    }

    it("with every carrier recorded, Rename with replaces writes the clause", async function () {
      this.timeout(180_000);
      const { dir, uri, doc } = await project({ src: REC_SRC, lock: REC_LOCK });
      const lockPath = path.join(dir, "bynk.schema.lock");
      const before = fs.readFileSync(lockPath);
      const pos = at(doc, "street:");
      assert.ok(await answersByPosition(doc, pos), "the server answers a record field by position");
      const stub = stubModal((titles) => titles.find((t) => t === "Rename with replaces" || t === "Cancel"));
      const edit = await rename(uri, pos, "road");
      assert.strictEqual(stub.modals.length, 1, "a field of a type on the wire and in a locked event raises the modal");
      assert.deepStrictEqual(stub.modals[0].titles, ["Rename with replaces", "Rename anyway"]);
      assert.match(stub.modals[0].options.detail ?? "", /Carried by:\n- event shop\.ShipmentSent, at to\.street/);
      assert.ok(edit && edit.size > 0);
      for (const [u] of edit.entries()) assert.ok(!/bynk\.(schema|deploy)\.lock$/.test(u.path), `edit names ${u.path}`);
      assert.ok(await vscode.workspace.applyEdit(edit));
      assert.match(doc.getText(), /^ {2}road: String replaces street,$/m, "the clause is written after the type, before the comma");
      await doc.save();
      await settled(uri, "road");
      const rows: CdChangeLite[][] = [];
      for (let i = 0; i < 3; i++) {
        rows.push(await breaking(uri));
        await new Promise((r) => setTimeout(r, 1000));
      }
      assert.deepStrictEqual(rows.flat(), [], "no breaking change for the event");
      const diags = vscode.languages.getDiagnostics(uri).map((d) => String(typeof d.code === "object" ? d.code.value : d.code));
      assert.ok(!diags.some((c) => /replaces_unknown|non_additive/.test(c)), `diagnostics: ${diags.join(",")}`);
      assert.ok(before.equals(fs.readFileSync(lockPath)), "bynk.schema.lock is byte-identical");
    });

    it("a lock that does not record the field at the carrier is warn-only (negative control)", async function () {
      this.timeout(180_000);
      const { uri, doc } = await project({ src: REC_SRC, lock: REC_LOCK.replace('path = "to.street"', 'path = "to.streetX"') });
      const stub = stubModal((titles) => titles.find((t) => t === "Cancel"));
      const edit = await rename(uri, at(doc, "street:"), "road");
      assert.strictEqual(stub.modals.length, 1);
      assert.deepStrictEqual(stub.modals[0].titles, ["Cancel", "Rename anyway"], "replaces is not offered");
      assert.ok(edit && edit.size === 0);
    });
  });

  it("a record field on the wire (typeModel) raises the modal; one on no boundary renames plainly", async function () {
    this.timeout(180_000);
    const { uri, doc } = await project({});
    const stub = stubModal((titles) => titles.find((t) => t === "Cancel"));
    const cancelled = await rename(uri, at(doc, "street:"), "road");
    assert.strictEqual(stub.modals.length, 1, "street is on the wire: a modal");
    assert.match(stub.modals[0].options.detail ?? "", /on the wire \(type Address\)/);
    assert.deepStrictEqual(stub.modals[0].titles, ["Cancel", "Rename anyway"], "replaces is not offered for a record field yet");
    assert.ok(!cancelled || cancelled.size === 0);

    const plain = await rename(uri, at(doc, "note:"), "remark");
    assert.ok(plain && plain.size > 0, "the server's edit comes back");
    assert.strictEqual(stub.modals.length, 1, "no modal for a field on no boundary");
  });

  it("not a candidate: a fn rename is the server's edit with no modal", async function () {
    this.timeout(120_000);
    const { uri, doc } = await project({});
    const stub = stubModal(() => "Rename anyway");
    const edit = await rename(uri, at(doc, "helper"), "assist");
    assert.ok(edit && edit.size > 0);
    assert.strictEqual(stub.modals.length, 0, "no modal");
    assert.deepStrictEqual(stub.infos, []);
  });

  it("the shell loads the body only when the server's edit touches a candidate line, the current document read first (#333)", async function () {
    this.timeout(180_000);
    const { uri, doc } = await project({});
    const range = (needle: string): vscode.Range => new vscode.Range(doc.positionAt(doc.getText().indexOf(needle)), doc.positionAt(doc.getText().indexOf(needle) + needle.length));
    const run = async (needle: string): Promise<{ loads: number; out: vscode.WorkspaceEdit | null | undefined; edit: vscode.WorkspaceEdit }> => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(uri, range(needle), "renamed");
      let loads = 0;
      const deps = { client: () => undefined, hub: () => undefined, log: () => undefined };
      const out = await provideRename(
        async () => {
          loads++;
          return { provideContractAwareRename: async (_d, _doc, _p, _n, _t, next) => next() };
        },
        deps,
        doc,
        new vscode.Position(0, 0),
        "renamed",
        new vscode.CancellationTokenSource().token,
        () => edit,
      );
      return { loads, out, edit };
    };
    const ordinary = await run("helper(x: Int)");
    assert.strictEqual(ordinary.loads, 0, "a fn declaration line loads nothing");
    assert.strictEqual(ordinary.out, ordinary.edit, "and the server's edit is returned as it is");
    const field = await run("street");
    assert.strictEqual(field.loads, 1, "a field declaration line loads the body");
    const empty = await provideRename(async () => assert.fail("an empty edit loads nothing"), { client: () => undefined, hub: () => undefined, log: () => undefined }, doc, new vscode.Position(0, 0), "x", new vscode.CancellationTokenSource().token, () => new vscode.WorkspaceEdit());
    assert.strictEqual(empty?.size, 0);
  });

  it("an unknown answer is the plain rename: lock absent and lock unreadable raise no modal", async function () {
    this.timeout(180_000);
    for (const lock of [null, "this is { not a lock"]) {
      const { uri, doc } = await project({ lock });
      const stub = stubModal(() => "Rename anyway");
      const edit = await rename(uri, at(doc, "Cart {"), "Basket");
      assert.ok(edit && edit.size > 0, "the server's edit comes back");
      assert.strictEqual(stub.modals.length, 0, `no modal for lock ${lock === null ? "absent" : "unreadable"}`);
      restoreModal();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    }
  });

  it("a new class not in the lock renames plainly (Q5)", async function () {
    this.timeout(120_000);
    const { uri, doc } = await project({ src: SRC.replace("agent Cart", "agent Fresh") });
    const stub = stubModal(() => "Rename anyway");
    const edit = await rename(uri, at(doc, "Fresh {"), "Newer");
    assert.ok(edit && edit.size > 0);
    assert.strictEqual(stub.modals.length, 0);
  });

  it("a rename started from a use classifies by its declaration", async function () {
    this.timeout(120_000);
    const { uri, doc } = await project({});
    const stub = stubModal((titles) => titles.find((t) => t === "Rename with replaces"));
    const edit = await rename(uri, at(doc, 'Cart("k")'), "Basket");
    assert.strictEqual(stub.modals.length, 1, "the modal is raised from the use site");
    assert.deepStrictEqual(stub.modals[0].titles, ["Rename with replaces", "Rename anyway"]);
    assert.ok(edit);
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.match(doc.getText(), /agent Basket replaces Cart \{/);
    assert.match(doc.getText(), /Basket\("k"\)/);
  });

  /** Deps whose client advertises `bynk/lockedSymbol` and answers that the lock records class `Cart`. */
  function lockedClassDeps() {
    const recorded = { lock: "read", recorded: true, kind: "agent", name: "Cart", renamedFrom: [] };
    return {
      client: () =>
        ({
          initializeResult: { serverInfo: { version: "0.902.18" }, capabilities: { experimental: { lockedSymbol: true } } },
          sendRequest: async () => recorded,
        }) as never,
      hub: () => undefined,
      log: () => undefined,
    };
  }

  it("a server that does not advertise lockedSymbol fails closed: its rename, no modal, and the log says it needs a newer bynk", async function () {
    this.timeout(120_000);
    const { uri, doc } = await project({});
    const at0 = at(doc, "Cart {");
    const range = new vscode.Range(at0, at0.translate(0, 4));
    const logs: string[] = [];
    const deps = {
      client: () => ({ initializeResult: { serverInfo: { version: "0.902.18" }, capabilities: {} } }) as never,
      hub: () => undefined,
      log: (l: string) => void logs.push(l),
    };
    const stub = stubModal(() => "Rename anyway");
    const serverEdit = new vscode.WorkspaceEdit();
    serverEdit.replace(uri, range, "Basket");
    const edit = await provideContractAwareRename(deps, doc, at0, "Basket", new vscode.CancellationTokenSource().token, () => serverEdit);
    assert.ok(edit && edit.size > 0, "the server's edit comes back");
    assert.strictEqual(stub.modals.length, 0, "no modal: nothing says the lock records the class");
    assert.ok(logs.some((l) => /needs a newer bynk/.test(l)), logs.join("\n"));
  });

  it("a cancelled request raises no modal and returns no edit, however late the cancel comes", async function () {
    this.timeout(120_000);
    const { uri, doc } = await project({});
    const at0 = at(doc, "Cart {");
    const range = new vscode.Range(at0, at0.translate(0, 4));
    const serverEdit = () => {
      const e = new vscode.WorkspaceEdit();
      e.replace(uri, range, "Basket");
      return e;
    };
    // A client that advertises `bynk/lockedSymbol` and says the lock records the class.
    const deps = lockedClassDeps();
    const stub = stubModal((titles) => titles.find((t) => t === "Rename anyway"));

    // Not cancelled: the modal is raised (the control).
    const live = new vscode.CancellationTokenSource();
    const edit = await provideContractAwareRename(deps, doc, at0, "Basket", live.token, serverEdit);
    assert.strictEqual(stub.modals.length, 1);
    assert.ok(edit && edit.size > 0);

    // Cancelled while the server's edit is being fetched: no modal, an empty edit.
    const dead = new vscode.CancellationTokenSource();
    const cancelledEdit = await provideContractAwareRename(deps, doc, at0, "Basket", dead.token, () => {
      dead.cancel();
      return serverEdit();
    });
    assert.strictEqual(stub.modals.length, 1, "no second modal");
    assert.ok(cancelledEdit && cancelledEdit.size === 0, "an empty edit");
    assert.deepStrictEqual(stub.errors, []);
  });

  it("the message after the edit waits for the rename itself: typing in the file, or a discarded edit, does not raise it", async function () {
    this.timeout(120_000);
    const { uri, doc } = await project({});
    const at0 = at(doc, "Cart {");
    const range = new vscode.Range(at0, at0.translate(0, 4));
    const deps = lockedClassDeps();
    const stub = stubModal((titles) => titles.find((t) => t === "Rename with replaces"));
    const live = new vscode.CancellationTokenSource();
    const serverEdit = new vscode.WorkspaceEdit();
    serverEdit.replace(uri, range, "Basket");
    const edit = await provideContractAwareRename(deps, doc, at0, "Basket", live.token, () => serverEdit);
    assert.ok(edit && edit.size > 0);
    assert.strictEqual(stub.modals.length, 1);

    // The user discards the edit and types in the file instead.
    const typing = new vscode.WorkspaceEdit();
    // At the end of the file, so the rename's ranges still point where they did.
    typing.insert(uri, doc.positionAt(doc.getText().length), "// typing Basket replaces Cart\n");
    assert.ok(await vscode.workspace.applyEdit(typing));
    await new Promise((r) => setTimeout(r, 500));
    assert.deepStrictEqual(stub.infos, [], "no message for a rename that has not happened");

    // The rename itself is applied: now it is raised.
    assert.ok(await vscode.workspace.applyEdit(edit));
    await waitFor(() => stub.infos.length > 0, (b) => b === true, "the message after the rename");
    assert.match(stub.infos[0], /Renamed Cart to Basket with replaces/);
  });

  // A server newer than the pin, as far as the middleware can tell: its
  // capabilities and what `bynk/lockedSymbol` answers (recorded answers of
  // bynk-lang/bynk main at 449db57e, `locked_symbol_request.rs`). The real server
  // at v0.884.8 advertised neither; from v0.902.13 it advertises both, so the
  // host tests above reach `bynk/lockedSymbol` for real and these keep the shapes
  // and failure modes that a real server cannot give.
  describe("a server that advertises lockedSymbol and fieldReplaces (faked client)", () => {
    const answerFor = (raw: unknown) => async (method: string) => {
      assert.strictEqual(method, "bynk/lockedSymbol");
      return raw;
    };
    function client(opts: { version?: string; experimental: Record<string, boolean>; send?: (method: string, params: unknown) => Promise<unknown> }) {
      const requests: { method: string; params: unknown }[] = [];
      return {
        requests,
        deps: {
          client: () =>
            ({
              initializeResult: { serverInfo: { version: opts.version ?? "0.902.18" }, capabilities: { experimental: opts.experimental } },
              sendRequest: async (method: string, params: unknown) => {
                requests.push({ method, params });
                return (opts.send ?? (async () => null))(method, params);
              },
            }) as never,
          hub: () => undefined,
          log: (line: string) => logs.push(line),
        },
      };
    }
    let logs: string[] = [];
    beforeEach(() => {
      logs = [];
    });

    async function eventRename(lock: string | null, c: ReturnType<typeof client>, choose: string) {
      const { uri, doc } = await project({ lock });
      const at0 = at(doc, "orderId");
      const e = new vscode.WorkspaceEdit();
      e.replace(uri, new vscode.Range(at0, at0.translate(0, 7)), "orderRef");
      const stub = stubModal((titles) => titles.find((t) => t === choose));
      const live = new vscode.CancellationTokenSource();
      const edit = await provideContractAwareRename(c.deps, doc, at0, "orderRef", live.token, () => e);
      return { uri, doc, edit, stub, at0 };
    }

    it("asks the server about the declaration's position and takes its word, with no lock file at all", async function () {
      this.timeout(120_000);
      const c = client({ experimental: { lockedSymbol: true, fieldReplaces: true }, send: answerFor({ lock: "read", recorded: true, kind: "eventField", name: "orderId", renamedFrom: [] }) });
      const { doc, edit, stub, at0 } = await eventRename(null, c, "Rename with replaces");
      assert.strictEqual(c.requests.length, 1);
      assert.deepStrictEqual(c.requests[0].params, {
        textDocument: { uri: doc.uri.toString() },
        position: { line: at0.line, character: at0.character },
      });
      assert.deepStrictEqual(stub.modals[0].titles, ["Rename with replaces", "Rename anyway"]);
      assert.ok(edit && await vscode.workspace.applyEdit(edit));
      assert.match(doc.getText(), /^ {2}orderRef: String replaces orderId,$/m);
    });

    it("negative control: the server says the lock does not record it, so Cancel is first", async function () {
      this.timeout(120_000);
      const c = client({ experimental: { lockedSymbol: true, fieldReplaces: true }, send: answerFor({ lock: "read", recorded: false, kind: "eventField", renamedFrom: [] }) });
      const { doc, edit, stub } = await eventRename(LOCK, c, "Cancel");
      assert.deepStrictEqual(stub.modals[0].titles, ["Cancel", "Rename anyway"], "the lock on disk records orderId, but the server's answer wins");
      assert.match(stub.modals[0].options.detail ?? "", /does not record this field/);
      assert.ok(edit && edit.size === 0);
      assert.ok(doc.getText().includes("orderId: String,"));
    });

    it("an unrecorded owner, a null answer, an absent lock and a failed request are all the server's rename", async function () {
      this.timeout(180_000);
      const sends: [string, (m: string, p: unknown) => Promise<unknown>][] = [
        ["null", async () => null],
        ["lock absent", answerFor({ lock: "absent", recorded: false, renamedFrom: [] })],
        ["lock unreadable", answerFor({ lock: "unreadable", recorded: false, renamedFrom: [] })],
        ["a request that throws", async () => { throw new Error("boom"); }],
        ["a reply of the wrong shape", async () => ({ nope: true })],
      ];
      for (const [label, send] of sends) {
        const c = client({ experimental: { lockedSymbol: true, fieldReplaces: true }, send });
        const { edit, stub } = await eventRename(LOCK, c, "Rename anyway");
        assert.strictEqual(stub.modals.length, 0, `no modal: ${label}`);
        assert.ok(edit && edit.size > 0, `the server's edit: ${label}`);
        restoreModal();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
      assert.ok(logs.some((l) => /bynk\/lockedSymbol failed/.test(l)), logs.join("\n"));
      assert.ok(logs.some((l) => /does not parse/.test(l)));
      assert.ok(logs.some((l) => /shape this version does not read/.test(l)));
    });

    it("the fieldReplaces flag offers the clause; without it the modal is Cancel and Rename anyway, saying a newer bynk is needed", async function () {
      this.timeout(180_000);
      const recorded = answerFor({ lock: "read", recorded: true, kind: "eventField", name: "orderId", renamedFrom: [] });
      const flagged = client({ experimental: { lockedSymbol: true, fieldReplaces: true }, send: recorded });
      const a = await eventRename(null, flagged, "Cancel");
      assert.deepStrictEqual(a.stub.modals[0].titles, ["Rename with replaces", "Rename anyway"]);
      restoreModal();
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const unflagged = client({ experimental: { lockedSymbol: true }, send: recorded });
      const b = await eventRename(null, unflagged, "Cancel");
      assert.deepStrictEqual(b.stub.modals[0].titles, ["Cancel", "Rename anyway"]);
      assert.match(b.stub.modals[0].options.detail ?? "", /needs a newer bynk/);
    });

    it("a record field gets replaces only when the server says it is recorded; the server's refusal to answer is warn-only", async function () {
      this.timeout(180_000);
      // The record field `street` is on the wire (typeModel) in the real server; here the client is faked, so typeModel
      // is answered from this faked client too.
      const model = { types: [{ unit: "shop", name: "Address", boundary: { wire: true, store: [] } }] };
      const send = (answer: unknown) => async (method: string) => (method === "bynk/typeModel" ? model : answer);
      for (const [answer, offered] of [
        [{ lock: "read", recorded: true, kind: "recordField", name: "street", renamedFrom: [], carriers: [{ entry: "shop.ShipmentSent", kind: "event", path: "to.street", recorded: true, replaceable: true }] }, true],
        // An older kind, or no carriers, is not a record field's answer: never the clause.
        [{ lock: "read", recorded: true, kind: "nestedField", name: "street", renamedFrom: [] }, false],
        [{ lock: "read", recorded: true, kind: "recordField", name: "street", renamedFrom: [] }, false],
        [null, false],
        [{ lock: "read", recorded: false, kind: "nestedField", renamedFrom: [] }, false],
      ] as const) {
        const c = client({ experimental: { lockedSymbol: true, typeModel: true, fieldReplaces: true }, send: send(answer) });
        const { uri, doc } = await project({ lock: null });
        const at0 = at(doc, "street:");
        const e = new vscode.WorkspaceEdit();
        e.replace(uri, new vscode.Range(at0, at0.translate(0, 6)), "road");
        const stub = stubModal((titles) => titles.find((t) => t === "Cancel" || t === "Rename with replaces"));
        const live = new vscode.CancellationTokenSource();
        const edit = await provideContractAwareRename(c.deps, doc, at0, "road", live.token, () => e);
        assert.deepStrictEqual(stub.modals[0].titles, offered ? ["Rename with replaces", "Rename anyway"] : ["Cancel", "Rename anyway"]);
        if (offered) {
          assert.ok(edit && (await vscode.workspace.applyEdit(edit)));
          assert.match(doc.getText(), /^ {2}road: String replaces street,$/m);
        } else {
          assert.ok(edit && edit.size === 0);
        }
        restoreModal();
        await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      }
    });
  });

  // --- The test-host checks the design note asks for ------------------------

  it("Q1: a second rename provider is ordered ahead of the wrapped server provider (so the wrap is the only safe shape)", async function () {
    this.timeout(120_000);
    const { uri, doc } = await project({});
    let asked = 0;
    const second = vscode.languages.registerRenameProvider(
      { language: "bynk" },
      {
        provideRenameEdits(d: vscode.TextDocument, p: vscode.Position, newName: string) {
          asked++;
          const e = new vscode.WorkspaceEdit();
          const r = d.getWordRangeAtPosition(p);
          if (r) e.replace(d.uri, r, `${newName}_SECOND`);
          return e;
        },
      },
    );
    try {
      const stub = stubModal((titles) => titles.find((t) => t === "Rename anyway"));
      const edit = await rename(uri, at(doc, "Cart {"), "Basket");
      const text = edit ? [...edit.entries()].flatMap(([, es]) => es.map((t) => t.newText)).join("|") : "";
      console.log(`[Q1] with a second provider registered: modal calls ${stub.modals.length}, second provider asked ${asked}, edit texts ${text}`);
      // Observed: the later-registered provider answers and the language
      // client's provider (our middleware) is never reached, so a second
      // provider would silently skip the warning. If VS Code changes this order
      // the assertion fails and the design is revisited.
      assert.strictEqual(asked, 1);
      assert.strictEqual(stub.modals.length, 0);
      assert.ok(text.includes("_SECOND"));
    } finally {
      second.dispose();
    }
  });

  it("Q4: an edit entry marked needsConfirmation holds the apply for the Refactor Preview, whatever editor.rename.enablePreview says", async function () {
    this.timeout(120_000);
    const { uri, doc } = await project({});
    const cfg = vscode.workspace.getConfiguration("editor");
    const prior = cfg.get("rename.enablePreview");
    await cfg.update("rename.enablePreview", false, vscode.ConfigurationTarget.Global);
    try {
      const edit = new vscode.WorkspaceEdit();
      edit.insert(uri, doc.positionAt(doc.getText().indexOf("Cart {") + 4), " replaces X", {
        label: "Keep stored data: replaces X",
        needsConfirmation: true,
      });
      const before = doc.getText();
      const applied = vscode.workspace.applyEdit(edit);
      const settledFast = await Promise.race([applied.then(() => "applied"), new Promise((r) => setTimeout(() => r("held"), 4000))]);
      console.log(`[Q4] applyEdit with needsConfirmation, editor.rename.enablePreview=false: ${settledFast}; document changed: ${doc.getText() !== before}`);
      await vscode.commands.executeCommand("refactorPreview.discard");
      await Promise.race([Promise.resolve(applied).catch(() => undefined), new Promise((r) => setTimeout(r, 4000))]);
      // Observed: held. A flagged entry opens the preview whatever the setting
      // says, so the clause is not flagged (design Q4). If VS Code stops doing
      // so the assertion fails and the decision is revisited.
      assert.strictEqual(settledFast, "held");
      assert.strictEqual(doc.getText(), before, "nothing was applied while the preview was waiting");
      // And an entry without the flag applies at once.
      const plain = new vscode.WorkspaceEdit();
      plain.insert(uri, doc.positionAt(0), "// x\n");
      const t0 = Date.now();
      assert.ok(await vscode.workspace.applyEdit(plain));
      assert.ok(Date.now() - t0 < 4000, "an unflagged edit applies at once");
      await vscode.commands.executeCommand("undo");
    } finally {
      await cfg.update("rename.enablePreview", prior, vscode.ConfigurationTarget.Global);
    }
  });

  it("Q12: one undo reverts a multi-file edit", async function () {
    this.timeout(120_000);
    const a = await project({});
    const b = await project({});
    const origA = a.doc.getText();
    const origB = b.doc.getText();
    const edit = new vscode.WorkspaceEdit();
    edit.replace(a.uri, new vscode.Range(a.doc.positionAt(a.doc.getText().indexOf("helper")), a.doc.positionAt(a.doc.getText().indexOf("helper") + 6)), "assistA");
    edit.replace(b.uri, new vscode.Range(b.doc.positionAt(b.doc.getText().indexOf("helper")), b.doc.positionAt(b.doc.getText().indexOf("helper") + 6)), "assistB");
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(a.doc.getText().includes("assistA") && b.doc.getText().includes("assistB"));
    await vscode.window.showTextDocument(a.doc);
    await vscode.commands.executeCommand("undo");
    const bReverted = b.doc.getText() === origB;
    const aReverted = a.doc.getText() === origA;
    console.log(`[Q12] after one undo in file A: A reverted ${aReverted}, B reverted ${bReverted}`);
    assert.ok(aReverted);
    assert.ok(bReverted, "one undo in either editor reverts every file of the edit");
  });
});
