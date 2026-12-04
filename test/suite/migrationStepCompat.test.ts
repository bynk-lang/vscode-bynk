// #228 slice 3: Write Migration Step on a server without the step action
// (older than v0.872.0), and the order of overlapping reads. The pinned server has
// the action, so these drive `writeStep` and `pendingClasses` with a fake host: a hub
// whose client reports an older version and answers the contract diff from a script,
// over a real project on disk, with the code-action request answering nothing (what a
// server without the action does). The fake never reaches the language server.

import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import * as vscode from "vscode";
import { compareShape, LOCKED_SHAPE_SCHEME, pendingClasses, writeStep, type StepHost } from "../../src/migrationStep";
import { NEEDS_NEWER } from "../../src/migrationShapeCore";
import { ModelCache } from "../../src/refreshScheduler";
import type { ViewRefresh } from "../../src/viewRefresh";
import { waitFor } from "./util";

const SRC = `context shop

agent Cart {
  key id: String
  store owner: Cell[Int]

  on call ping() -> Effect[Int] {
    1
  }
}
`;

const SRC_WITH_STEP = SRC.replace(
  "  on call ping",
  "  migrate from 1 (old: CartV1) {\n    owner := 0\n  }\n\n  on call ping",
).replace("agent Cart", "type CartV1 = { owner: String }\n\nagent Cart");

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

const win = vscode.window as unknown as Record<string, unknown>;
const real = { info: win.showInformationMessage, warning: win.showWarningMessage };
const commands = vscode.commands as unknown as Record<string, unknown>;
const realExecute = commands.executeCommand;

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

/** A code-action request that answers nothing, as a server without the action does. */
function noCodeActions(): void {
  commands.executeCommand = (id: string, ...args: unknown[]) =>
    id === "vscode.executeCodeActionProvider" ? Promise.resolve([]) : (realExecute as (...a: unknown[]) => Thenable<unknown>)(id, ...args);
}

function restore(): void {
  win.showInformationMessage = real.info;
  win.showWarningMessage = real.warning;
  commands.executeCommand = realExecute;
}

interface Row {
  kind: "agent";
  unit: string;
  name: string;
  class: "breaking" | "compatible";
  lockedVersion: number;
  detail: string;
  loc: null;
}
const retyped: Row = { kind: "agent", unit: "shop", name: "Cart", class: "breaking", lockedVersion: 1, detail: "field(s) retyped: owner", loc: null };
const carried: Row = { ...retyped, class: "compatible", detail: "field(s) retyped: owner; carried by a `migrate` step" };

describe("Write Migration Step without the action, and overlapping reads (#228 slice 3)", () => {
  const dirs: string[] = [];

  function project(src: string, lock: string): { root: vscode.Uri; file: vscode.Uri; lockPath: string; filePath: string } {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bynk-compat-")));
    dirs.push(dir);
    fs.mkdirSync(path.join(dir, "src", "shop"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "ms"\n');
    const filePath = path.join(dir, "src", "shop", "cart.bynk");
    fs.writeFileSync(filePath, src);
    const lockPath = path.join(dir, "bynk.schema.lock");
    fs.writeFileSync(lockPath, lock);
    return { root: vscode.Uri.file(dir), file: vscode.Uri.file(filePath), lockPath, filePath };
  }

  /** A host whose client reports `version` and answers the contract diff with `answer(n)` (n from 1). */
  function host(p: { root: vscode.Uri; file: vscode.Uri }, version: string, answer: (n: number) => Promise<{ changes: Row[] }> | { changes: Row[] }): StepHost & { asked: () => number } {
    let n = 0;
    const client = {
      initializeResult: { serverInfo: { version } },
      sendRequest: (method: string) => {
        assert.strictEqual(method, "bynk/contractDiff");
        return Promise.resolve(answer(++n));
      },
    };
    const hub = { getClient: () => client, cache: new ModelCache() } as unknown as ViewRefresh;
    return { hub, unitFiles: () => [p.file.toString()], projectFile: () => p.file.toString(), roots: () => [p.root], asked: () => n };
  }

  /** Locked-shape documents are kept by the editor after their tab closes, so a test looks
   *  for one it did not start with. */
  const shapeDocs = (): Set<string> => new Set(vscode.workspace.textDocuments.filter((d) => d.uri.scheme === LOCKED_SHAPE_SCHEME).map((d) => d.uri.toString()));
  const newShapeDoc = (before: Set<string>): vscode.TextDocument | undefined =>
    vscode.workspace.textDocuments.find((d) => d.uri.scheme === LOCKED_SHAPE_SCHEME && !before.has(d.uri.toString()));

  afterEach(async () => {
    restore();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("an older server gets the locked shape in a read-only document, with the compiler's own list of changes, and nothing is edited", async function () {
    this.timeout(60_000);
    const p = project(SRC, LOCK);
    const lockBefore = fs.readFileSync(p.lockPath);
    const h = host(p, "0.871.0", () => ({ changes: [retyped] }));
    const before = shapeDocs();
    noCodeActions();
    const seen = stubMessages();
    assert.strictEqual(await writeStep(h, p.root, "shop.Cart"), false, "no step is written");
    restore();
    assert.deepStrictEqual(seen.infos, [
      "Bynk: This language server cannot write the step (needs bynk v0.872.0 or later). The shape the lock recorded is shown instead.",
    ]);
    const doc = await waitFor(() => newShapeDoc(before), (d) => d !== undefined, "the locked-shape document");
    assert.ok(doc!.uri.path.endsWith("shop.Cart as version 1 stored it.txt"), doc!.uri.path);
    const text = doc!.getText();
    assert.ok(text.startsWith("shop.Cart as version 1 stored it\n"), text);
    assert.ok(text.includes("What the compiler says changed:\n  field(s) retyped: owner\n"), text);
    assert.ok(text.includes("Locked shape (bynk.schema.lock):\n  owner: Cell[String]\n"), text);
    assert.ok(text.includes("names erased"), text);
    assert.strictEqual(fs.readFileSync(p.filePath, "utf8"), SRC, "the source is untouched");
    assert.ok(fs.readFileSync(p.lockPath).equals(lockBefore), "the lock is byte-identical");
  });

  it("negative control: a server that has the action but offers none for this class shows no document and no made-up step", async function () {
    this.timeout(60_000);
    const p = project(SRC, LOCK);
    const h = host(p, "0.884.8", () => ({ changes: [retyped] }));
    const before = shapeDocs();
    noCodeActions();
    const seen = stubMessages();
    assert.strictEqual(await writeStep(h, p.root, "shop.Cart"), false);
    restore();
    assert.deepStrictEqual(seen.infos, ["Bynk: The server offered no migration step for this class."]);
    assert.strictEqual(newShapeDoc(before), undefined, "no locked-shape document");
    assert.strictEqual(fs.readFileSync(p.filePath, "utf8"), SRC);
  });

  it("negative control: an older server and a lock that does not record the class says so, with no document", async function () {
    this.timeout(60_000);
    const p = project(SRC, "version = 2\n\n[events]\n");
    const h = host(p, "0.871.0", () => ({ changes: [] }));
    const before = shapeDocs();
    noCodeActions();
    const seen = stubMessages();
    assert.strictEqual(await writeStep(h, p.root, "shop.Cart"), false);
    restore();
    assert.deepStrictEqual(seen.infos, ["Bynk: bynk.schema.lock records no class shop.Cart, so there is no stored shape to migrate from."]);
    assert.strictEqual(newShapeDoc(before), undefined);
  });

  it("negative control: an older server and an unreadable lock says the server is too old, with no document", async function () {
    this.timeout(60_000);
    const p = project(SRC, "[agents.\"shop.Cart\"\nversion = 1\n");
    const h = host(p, "0.871.0", () => ({ changes: [retyped] }));
    const before = shapeDocs();
    noCodeActions();
    const seen = stubMessages();
    assert.strictEqual(await writeStep(h, p.root, "shop.Cart"), false);
    restore();
    assert.deepStrictEqual(seen.infos, ["Bynk: This language server cannot write the step (needs bynk v0.872.0 or later)."]);
    assert.strictEqual(newShapeDoc(before), undefined);
  });

  it("overlapping reads: an older answer that arrives last cannot move a class back, so the accepted message is shown once", async function () {
    this.timeout(60_000);
    // The file parses and carries the step, so the older answer reads "incomplete".
    const p = project(SRC_WITH_STEP, LOCK);
    let releaseOld!: () => void;
    const old = new Promise<{ changes: Row[] }>((resolve) => {
      releaseOld = () => resolve({ changes: [retyped] });
    });
    const answers = [{ changes: [retyped] }, old, { changes: [carried] }, { changes: [carried] }];
    const h = host(p, "0.884.8", (n) => answers[n - 1]);
    const seen = stubMessages();
    const accepted = "Bynk: shop.Cart: the migration step is accepted. Build the project (bynk compile) to record version 2.";

    // Baseline: the class is first seen, incomplete. Nothing is announced.
    await pendingClasses(h, p.root, true);
    // Read A (older) is slow; read B (newer) is answered at once and is accepted.
    const a = pendingClasses(h, p.root, true);
    const b = await pendingClasses(h, p.root, true);
    assert.deepStrictEqual(b.map((r) => r.state.state), ["accepted"]);
    assert.deepStrictEqual(seen.infos, [accepted]);
    // The older read finishes now: it shows its own rows but does not move the tracker.
    releaseOld();
    await a;
    // A later read of the same accepted answer must not announce again.
    await pendingClasses(h, p.root, true);
    restore();
    assert.deepStrictEqual(seen.infos, [accepted], "announced once");
    assert.strictEqual(h.asked(), 4);
  });

  // #228 slice 4: the rename offer on a fake host (the real server's data is in migrationRename.test.ts).
  const RENAMED = SRC.replace("owner: Cell[Int]", "ownerName: Cell[String]");
  // The rename tests publish their own diagnostic (with or without data) on a file the command now
  // opens, and the real language server answers for an open file too. A lock that already records
  // `ownerName` keeps the real server silent about this project, so the only diagnostic is the one
  // the test publishes: the fake's claim of a rename from `owner` is then the whole evidence.
  const LOCK_RENAMED = LOCK.replace('name = "owner"', 'name = "ownerName"').replace('path = "owner"', 'path = "ownerName"');
  const CART_DATA = {
    agent: "shop.Cart",
    lockedVersion: 1,
    removed: [{ name: "owner", kind: "Cell", type: "String" }],
    retyped: [],
    rekinded: [],
    renameHints: [{ from: "owner", to: "ownerName" }],
    renameAmbiguous: false,
  };

  /** Diagnostics on the file as the client delivers them: the code and the compiler's `data`. */
  function publish(file: vscode.Uri, data: unknown): vscode.DiagnosticCollection {
    const c = vscode.languages.createDiagnosticCollection("bynk-test-rename");
    const d = new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), "agent `Cart`'s stored state changed", vscode.DiagnosticSeverity.Error);
    d.code = "bynk.agent.non_additive_state_change";
    if (data !== undefined) (d as vscode.Diagnostic & { data?: unknown }).data = data;
    c.set(file, [d]);
    return c;
  }

  function stubPick(choose: (labels: string[]) => string | undefined): { picks: string[][] } {
    const seen = { picks: [] as string[][] };
    (vscode.window as unknown as Record<string, unknown>).showQuickPick = (items: { label: string }[]) => {
      seen.picks.push(items.map((i) => i.label));
      const label = choose(seen.picks[seen.picks.length - 1]);
      return Promise.resolve(items.find((i) => i.label === label));
    };
    return seen;
  }
  const realPick = (vscode.window as unknown as Record<string, unknown>).showQuickPick;
  const realApply = (vscode.workspace as unknown as Record<string, unknown>).applyEdit;
  afterEach(() => {
    (vscode.window as unknown as Record<string, unknown>).showQuickPick = realPick;
    (vscode.workspace as unknown as Record<string, unknown>).applyEdit = realApply;
  });

  it("rename offer: a server that sends no data on the diagnostic shows no pick (the step only, as before)", async function () {
    this.timeout(60_000);
    const p = project(RENAMED, LOCK_RENAMED);
    const c = publish(p.file, undefined);
    try {
      const h = host(p, "0.902.18", () => ({ changes: [retyped] }));
      noCodeActions();
      const seen = stubMessages();
      const pick = stubPick(() => "Rename with replaces");
      assert.strictEqual(await writeStep(h, p.root, "shop.Cart"), false);
      restore();
      assert.deepStrictEqual(pick.picks, []);
      assert.deepStrictEqual(seen.infos, ["Bynk: The server offered no migration step for this class."]);
      assert.strictEqual(fs.readFileSync(p.filePath, "utf8"), RENAMED);
    } finally {
      c.dispose();
    }
  });

  it("rename offer: data that does not read, an ambiguous hint, and an older server each show no pick", async function () {
    this.timeout(60_000);
    const bad: [string, unknown, string][] = [
      ["malformed data", { agent: "shop.Cart" }, "0.902.18"],
      ["an ambiguous hint", { ...CART_DATA, renameHints: [], renameAmbiguous: true }, "0.902.18"],
      ["data for another class", { ...CART_DATA, agent: "shop.Other" }, "0.902.18"],
      ["a server too old to parse the clause", CART_DATA, "0.700.0"],
    ];
    for (const [what, data, version] of bad) {
      const p = project(RENAMED, LOCK_RENAMED);
      const c = publish(p.file, data);
      try {
        const h = host(p, version, () => ({ changes: [retyped] }));
        noCodeActions();
        stubMessages();
        const pick = stubPick(() => "Rename with replaces");
        await writeStep(h, p.root, "shop.Cart");
        restore();
        assert.deepStrictEqual(pick.picks, [], what);
        assert.strictEqual(fs.readFileSync(p.filePath, "utf8"), RENAMED, what);
      } finally {
        c.dispose();
      }
    }
  });

  it("rename offer: the one rename is offered first; the edit is one insertion in the agent's file and the lock is untouched", async function () {
    this.timeout(60_000);
    const p = project(RENAMED, LOCK_RENAMED);
    const lockBefore = fs.readFileSync(p.lockPath);
    const c = publish(p.file, CART_DATA);
    try {
      const seenData = vscode.languages.getDiagnostics(p.file).map((d) => (d as vscode.Diagnostic & { data?: unknown }).data);
      assert.deepStrictEqual(seenData, [CART_DATA], "the extension host keeps the diagnostic's data");
      const h = host(p, "0.902.18", () => ({ changes: [retyped] }));
      const edited: string[] = [];
      const workspaceNs = vscode.workspace as unknown as Record<string, unknown>;
      workspaceNs.applyEdit = async (e: vscode.WorkspaceEdit) => {
        edited.push(...[...e.entries()].map(([u]) => u.fsPath));
        return (realApply as (e: vscode.WorkspaceEdit) => Thenable<boolean>).call(vscode.workspace, e);
      };
      stubMessages();
      const pick = stubPick((labels) => labels[0]);
      assert.strictEqual(await writeStep(h, p.root, "shop.Cart"), false);
      restore();
      assert.deepStrictEqual(pick.picks, [["Rename with replaces", "Write migration step instead"]]);
      assert.deepStrictEqual(edited, [p.filePath]);
      const doc = await vscode.workspace.openTextDocument(p.file);
      assert.ok(doc.getText().includes("store ownerName: Cell[String] replaces owner\n"), doc.getText());
      assert.ok(fs.readFileSync(p.lockPath).equals(lockBefore), "the lock is byte-identical");
    } finally {
      c.dispose();
    }
  });

  it("rename offer: Escape writes nothing; a refused edit is retried once, then nothing is applied and the message says so", async function () {
    this.timeout(60_000);
    const p = project(RENAMED, LOCK_RENAMED);
    const c = publish(p.file, CART_DATA);
    try {
      const h = host(p, "0.902.18", () => ({ changes: [retyped] }));
      stubMessages();
      stubPick(() => undefined);
      assert.strictEqual(await writeStep(h, p.root, "shop.Cart"), false);
      assert.strictEqual(fs.readFileSync(p.filePath, "utf8"), RENAMED, "Escape wrote nothing");

      let applies = 0;
      (vscode.workspace as unknown as Record<string, unknown>).applyEdit = () => {
        applies++;
        return Promise.resolve(false);
      };
      const seen = stubMessages();
      const warnings: string[] = [];
      (vscode.window as unknown as Record<string, unknown>).showWarningMessage = (m: string) => {
        warnings.push(m);
        return Promise.resolve(undefined);
      };
      stubPick((labels) => labels[0]);
      assert.strictEqual(await writeStep(h, p.root, "shop.Cart"), false);
      restore();
      assert.strictEqual(applies, 2, "one retry");
      assert.deepStrictEqual(warnings, ["Bynk: The file changed; nothing was applied."]);
      assert.strictEqual(fs.readFileSync(p.filePath, "utf8"), RENAMED);
      void seen;
    } finally {
      c.dispose();
    }
  });

  // #228 slice 4: Compare Stored Shape, refusals on a fake host (the success is in migrationRename.test.ts).
  function shapeHost(p: { root: vscode.Uri; file: vscode.Uri }, flags: Record<string, unknown>, answer: () => Promise<unknown>): StepHost & { requests: string[] } {
    const requests: string[] = [];
    const client = {
      initializeResult: { serverInfo: { version: "0.902.18" }, capabilities: { experimental: flags } },
      sendRequest: (method: string, _params?: unknown, token?: { isCancellationRequested?: boolean }) => {
        requests.push(method);
        if (method === "bynk/agentShape") assert.ok(token, "the request carries a cancellation token");
        return method === "bynk/agentShape" ? answer() : Promise.resolve({ changes: [retyped] });
      },
    };
    const hub = { getClient: () => client, cache: new ModelCache() } as unknown as ViewRefresh;
    return { hub, unitFiles: () => [p.file.toString()], projectFile: () => p.file.toString(), roots: () => [p.root], requests };
  }
  const openDiffs = (): number => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputTextDiff).length;

  it("compare: a server that does not advertise agentShape is told it needs a newer bynk, with no request and no diff", async function () {
    this.timeout(60_000);
    const p = project(RENAMED, LOCK_RENAMED);
    const c = publish(p.file, CART_DATA);
    try {
      const h = shapeHost(p, {}, () => Promise.reject(new Error("must not be asked")));
      const seen = stubMessages();
      const diffs = openDiffs();
      assert.strictEqual(await compareShape(h, p.root, "shop.Cart"), false);
      restore();
      assert.deepStrictEqual(seen.infos, ["Bynk: " + NEEDS_NEWER]);
      assert.ok(!h.requests.includes("bynk/agentShape"));
      assert.strictEqual(openDiffs(), diffs);
    } finally {
      c.dispose();
    }
  });

  it("compare: a diagnostic with no data is told it needs a newer bynk, with no request and no diff", async function () {
    this.timeout(60_000);
    const p = project(RENAMED, LOCK_RENAMED);
    const c = publish(p.file, undefined);
    try {
      const h = shapeHost(p, { agentShape: true }, () => Promise.reject(new Error("must not be asked")));
      const seen = stubMessages();
      assert.strictEqual(await compareShape(h, p.root, "shop.Cart"), false);
      restore();
      assert.deepStrictEqual(seen.infos, ["Bynk: " + NEEDS_NEWER]);
      assert.ok(!h.requests.includes("bynk/agentShape"));
    } finally {
      c.dispose();
    }
  });

  it("compare: a failed request, a malformed answer and a lock that is absent each say so and open no diff", async function () {
    this.timeout(60_000);
    const answers: [string, () => Promise<unknown>, string][] = [
      ["a failed request", () => Promise.reject(new Error("boom")), "Bynk: The language server did not answer, so no shapes are shown."],
      ["a malformed answer", () => Promise.resolve({ agent: "shop.Cart" }), "Bynk: The language server did not answer with a shape for this class."],
      ["an absent lock", () => Promise.resolve({ agent: "shop.Cart", lock: "absent", declared: [] }), "Bynk: There is no bynk.schema.lock, so there is no stored shape to compare."],
    ];
    for (const [what, answer, message] of answers) {
      const p = project(RENAMED, LOCK_RENAMED);
      const c = publish(p.file, CART_DATA);
      try {
        const h = shapeHost(p, { agentShape: true }, answer);
        const seen = stubMessages();
        const diffs = openDiffs();
        assert.strictEqual(await compareShape(h, p.root, "shop.Cart"), false, what);
        restore();
        assert.deepStrictEqual(seen.infos, [message], what);
        assert.strictEqual(openDiffs(), diffs, what);
      } finally {
        c.dispose();
      }
    }
  });

  it("rename offer: a field that already has the clause is not offered the rename (no pick); the step path runs as before", async function () {
    this.timeout(60_000);
    const p = project(RENAMED.replace("Cell[String]", "Cell[String] replaces owner"), LOCK_RENAMED);
    const c = publish(p.file, CART_DATA);
    try {
      const h = host(p, "0.902.18", () => ({ changes: [retyped] }));
      noCodeActions();
      const seen = stubMessages();
      const pick = stubPick(() => "Rename with replaces");
      assert.strictEqual(await writeStep(h, p.root, "shop.Cart"), false);
      restore();
      assert.deepStrictEqual(pick.picks, [], "not offered");
      assert.deepStrictEqual(seen.infos, ["Bynk: The server offered no migration step for this class."]);
    } finally {
      c.dispose();
    }
  });

  it("rename offer: a declaration the scan cannot place for certain is not offered the rename", async function () {
    this.timeout(60_000);
    const p = project(RENAMED.replace("Cell[String]", "Cell[String] where Foo = 1"), LOCK_RENAMED);
    const c = publish(p.file, CART_DATA);
    try {
      const h = host(p, "0.902.18", () => ({ changes: [retyped] }));
      noCodeActions();
      stubMessages();
      const pick = stubPick(() => "Rename with replaces");
      await writeStep(h, p.root, "shop.Cart");
      restore();
      assert.deepStrictEqual(pick.picks, []);
    } finally {
      c.dispose();
    }
  });

  it("compare: with no client it says the language server isn't running, not that bynk is too old", async function () {
    this.timeout(60_000);
    const p = project(RENAMED, LOCK_RENAMED);
    const h = { hub: { getClient: () => undefined, cache: new ModelCache() } as unknown as ViewRefresh, unitFiles: () => [p.file.toString()], projectFile: () => p.file.toString(), roots: () => [p.root] } as StepHost;
    const seen = stubMessages();
    assert.strictEqual(await compareShape(h, p.root, "shop.Cart"), false);
    restore();
    assert.deepStrictEqual(seen.infos, ["Bynk: the language server isn't running, so the shapes can't be compared."]);
  });
});
