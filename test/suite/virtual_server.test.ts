// #333 slice 9: the wasm language server for virtual folders on desktop (#272) runs on the
// core's own `vscode-languageclient/node`, not a second copy of the library. This starts the
// real bundle (`out/features/virtualServer.js`) against a virtual folder served from memory
// and checks that the worker answers through the shared client: diagnostics, hover, a
// custom request, and a clean stop. A test host cannot swap its own workspace folders, so
// the virtual folder is substituted where the bundle reads them.

import * as assert from "assert";
import { EventEmitter } from "events";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";

import { CRASH_LIMIT } from "../../src/web/crashBudgetCore";
import { serverPlan } from "../../src/virtualServerCore";
import type * as NodeHost from "../../src/virtualServerHost";
import { waitFor } from "./util";

const SCHEME = "bynk-vserver-test";
const root = path.resolve(__dirname, "../../..");
const fixture = path.join(root, "test", "fixtures", "web");
const bundle = path.join(root, "out", "features", "virtualServer.js");

/** The web fixture project, read once into memory and served under `SCHEME`. */
class ProjectFs implements vscode.FileSystemProvider {
  readonly files = new Map<string, Uint8Array>();
  private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;

  constructor(dir: string) {
    this.addAll(dir, "");
  }
  private addAll(dir: string, prefix: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) this.addAll(path.join(dir, entry.name), at);
      else this.files.set(at, fs.readFileSync(path.join(dir, entry.name)));
    }
  }
  watch(): vscode.Disposable {
    return new vscode.Disposable(() => {});
  }
  stat(uri: vscode.Uri): vscode.FileStat {
    if (this.files.has(uri.path)) return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: this.files.get(uri.path)!.length };
    const dir = uri.path === "/" ? "/" : `${uri.path}/`;
    if ([...this.files.keys()].some((p) => p.startsWith(dir))) return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
    throw vscode.FileSystemError.FileNotFound(uri);
  }
  readDirectory(uri: vscode.Uri): [string, vscode.FileType][] {
    const dir = uri.path === "/" ? "/" : `${uri.path}/`;
    const names = new Map<string, vscode.FileType>();
    for (const p of this.files.keys()) {
      if (!p.startsWith(dir)) continue;
      const [first, ...rest] = p.slice(dir.length).split("/");
      names.set(first, rest.length > 0 ? vscode.FileType.Directory : vscode.FileType.File);
    }
    return [...names];
  }
  createDirectory(): void {}
  readFile(uri: vscode.Uri): Uint8Array {
    const file = this.files.get(uri.path);
    if (!file) throw vscode.FileSystemError.FileNotFound(uri);
    return file;
  }
  writeFile(uri: vscode.Uri, content: Uint8Array): void {
    this.files.set(uri.path, content);
  }
  delete(): void {}
  rename(): void {}
}

describe("the virtual folder's server on the shared language client (#333)", () => {
  const folderUri = vscode.Uri.from({ scheme: SCHEME, path: "/" });
  const folder: vscode.WorkspaceFolder = { uri: folderUri, name: "virtual-fixture", index: 1 };
  let provider: vscode.Disposable;
  let server: Awaited<ReturnType<typeof NodeHost.startNodeServer>> | undefined;
  const descriptor = Object.getOwnPropertyDescriptor(vscode.workspace, "workspaceFolders");
  const subscriptions: vscode.Disposable[] = [];
  const output = vscode.window.createOutputChannel("Bynk virtual test", { log: true });

  before(() => {
    // Needs `npm run fetch:wasm` and `npm run build:web` (the worker's files in `out/web/`) as well as
    // `npm run build`. It fails, not skips, without them: CI builds them, and a skip would hide a gap.
    assert.ok(
      fs.existsSync(bundle) && fs.existsSync(path.join(root, "out", "web", "bynk_wasm_bg.wasm")),
      "out/features/virtualServer.js and out/web/ are missing: run `npm run build`, `npm run fetch:wasm` and `npm run build:web`",
    );
    provider = vscode.workspace.registerFileSystemProvider(SCHEME, new ProjectFs(fixture), { isReadonly: false });
    Object.defineProperty(vscode.workspace, "workspaceFolders", {
      configurable: true,
      get: () => [...(descriptor?.get?.call(vscode.workspace) ?? []), folder],
    });
  });
  after(async () => {
    await server?.stop().catch(() => {});
    if (descriptor) Object.defineProperty(vscode.workspace, "workspaceFolders", descriptor);
    subscriptions.forEach((d) => d.dispose());
    provider?.dispose();
    output.dispose();
  });

  it("is the core's client, not a copy of the library", () => {
    const text = fs.readFileSync(bundle, "utf8");
    assert.ok(text.length < 24 * 1024, `the bundle is small (${text.length} bytes): it carries no client`);
    assert.ok(!/BaseLanguageClient|vscode-jsonrpc/.test(text), "no copy of the language client library is bundled");
    assert.ok(text.includes("__bynkPackages"), "the client comes from the core");
  });

  it("reads and writes a worker thread's messages, and reports its errors", async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const host = require(bundle) as typeof NodeHost;
    const fake = new EventEmitter() as EventEmitter & { posted: unknown[]; fail: boolean; postMessage(m: unknown): void };
    fake.posted = [];
    fake.fail = false;
    fake.postMessage = (m) => {
      if (fake.fail) throw new Error("the port is closed");
      fake.posted.push(m);
    };
    const reader = new host.WorkerMessageReader(fake as never);
    const writer = new host.WorkerMessageWriter(fake as never);
    const got: unknown[] = [];
    const errors: unknown[] = [];
    reader.listen((m) => got.push(m));
    reader.onError((e) => errors.push(e));
    writer.onError(([e]) => errors.push(e));

    fake.emit("message", { jsonrpc: "2.0", method: "a" });
    assert.deepStrictEqual(got, [{ jsonrpc: "2.0", method: "a" }]);
    await writer.write({ jsonrpc: "2.0", method: "b" } as never);
    assert.deepStrictEqual(fake.posted, [{ jsonrpc: "2.0", method: "b" }]);

    // Refusals: a worker that fails reports through the client's error path, it does not throw.
    fake.emit("error", new Error("the worker threw"));
    fake.fail = true;
    await writer.write({ jsonrpc: "2.0", method: "c" } as never);
    assert.strictEqual(errors.length, 2, `both failures are reported: ${errors.map(String)}`);
    assert.strictEqual(fake.posted.length, 1, "a failed write posts nothing");
  });

  it("serves diagnostics, hover and a custom request through it", async function () {
    this.timeout(120_000);
    const plan = serverPlan(["file", SCHEME]);
    const context = { extensionUri: vscode.Uri.file(root), subscriptions } as unknown as vscode.ExtensionContext;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const host = require(bundle) as typeof NodeHost;
    server = await host.startNodeServer(context, output, plan);

    // The project is analysed whole, so a file that is not open reports its error.
    const broken = folderUri.with({ path: "/src/app/broken.bynk" });
    await waitFor(
      () => vscode.languages.getDiagnostics(broken),
      (d) => d.some((x) => x.source === "bynk"),
      "a bynk error on the virtual folder's broken file",
      60_000,
    );

    // A request the client answers from the worker: hover on the project's `greeting`.
    const text = await vscode.workspace.openTextDocument(folderUri.with({ path: "/src/app/web.bynk" }));
    assert.strictEqual(text.languageId, "bynk");
    await vscode.window.showTextDocument(text);
    const at = text.positionAt(text.getText().indexOf("greeting") + 2);
    const hovers = await waitForHover(text.uri, at);
    assert.ok(hovers.length > 0, "the worker answers a hover");

    // The server's own custom request (`bynk/typeModel`), through `request`.
    const model = (await server.request("bynk/typeModel", { textDocument: { uri: text.uri.toString() } })) as { types?: unknown[] } | null;
    assert.ok(model && Array.isArray(model.types) && model.types.length > 0, `the type model comes back: ${JSON.stringify(model)?.slice(0, 200)}`);
  });

  // #369: a worker that dies on its own (out of memory, say) was never noticed. The tests end it with
  // `terminate()`, the same exit the client sees. The restart budget is the server's own, so the
  // second test works from whatever the first left.
  const typeModel = (): Promise<unknown> => {
    const uri = folderUri.with({ path: "/src/app/web.bynk" }).toString();
    return server!.request("bynk/typeModel", { textDocument: { uri } });
  };
  const answers = async (): Promise<boolean> => {
    try {
      const m = (await typeModel()) as { types?: unknown[] } | null;
      return Array.isArray(m?.types) && m.types.length > 0;
    } catch {
      return false;
    }
  };
  const settled = (p: Promise<unknown>): Promise<string> =>
    Promise.race([
      p.then(() => "answered", () => "rejected"),
      new Promise<string>((r) => setTimeout(() => r("hung"), 20_000)),
    ]);

  it("fails a pending request, restarts the worker and serves hover again after it dies (#369)", async function () {
    this.timeout(180_000);
    assert.ok(server, "the server started");
    const dying = server.crashWorker();
    const pending = settled(typeModel()); // posted to a worker that is going, so never answered
    await dying;
    assert.strictEqual(await pending, "rejected", "the pending request fails instead of hanging");

    // The new worker has the projects: the type model needs them, and so does hover.
    await waitFor(answers, (ok) => ok, "the restarted worker answers with the projects", 90_000);
    const doc = await vscode.workspace.openTextDocument(folderUri.with({ path: "/src/app/web.bynk" }));
    const at = doc.positionAt(doc.getText().indexOf("greeting") + 2);
    assert.ok((await waitForHover(doc.uri, at)).length > 0, "hover works again after the restart");
  });

  it("stops restarting a worker that keeps dying, and says so once (#369)", async function () {
    this.timeout(300_000);
    assert.ok(server, "the server started");
    const shown: string[] = [];
    const rejections: unknown[] = [];
    const onRejection = (e: unknown): void => void rejections.push(e);
    process.on("unhandledRejection", onRejection);
    const real = vscode.window.showErrorMessage;
    (vscode.window as { showErrorMessage: unknown }).showErrorMessage = (m: string) => {
      shown.push(m);
      return Promise.resolve(undefined);
    };
    try {
      // Crash until the message appears, whatever the budget the earlier test left: three restarts
      // are allowed, so the message comes by the fourth crash at the latest.
      let crashes = 0;
      while (shown.length === 0 && crashes <= CRASH_LIMIT) {
        await server.crashWorker();
        crashes++;
        await waitFor(() => (shown.length > 0 ? true : answers()), (ok) => ok, `a restart or the message after crash ${crashes}`, 90_000);
      }
      assert.strictEqual(shown.length, 1, `said once, within ${CRASH_LIMIT + 1} crashes: ${shown.join(" | ")}`);
      assert.match(shown[0], /keeps crashing; reload the window/);
      await new Promise((r) => setTimeout(r, 3000));
      assert.strictEqual(shown.length, 1, "and not again");
      assert.strictEqual(await settled(typeModel()), "rejected", "no worker is left to answer (fail closed)");

      // A save in the folder after the give-up sends nothing to the stopped client.
      const doc = await vscode.workspace.openTextDocument(folderUri.with({ path: "/src/app/web.bynk" }));
      const edit = new vscode.WorkspaceEdit();
      edit.insert(doc.uri, new vscode.Position(0, 0), "// a save after the give-up\n");
      await vscode.workspace.applyEdit(edit);
      await doc.save();
      await new Promise((r) => setTimeout(r, 2000));
      assert.deepStrictEqual(rejections, [], "no unhandled rejection from a stopped client");
    } finally {
      process.off("unhandledRejection", onRejection);
      (vscode.window as { showErrorMessage: unknown }).showErrorMessage = real;
    }
  });

  it("stops cleanly, and a second stop is harmless", async function () {
    this.timeout(30_000);
    assert.ok(server, "the server started");
    await server.stop();
    await assert.doesNotReject(server.stop());
    server = undefined;
  });
});

async function waitForHover(uri: vscode.Uri, at: vscode.Position): Promise<vscode.Hover[]> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const hovers = (await vscode.commands.executeCommand<vscode.Hover[]>("vscode.executeHoverProvider", uri, at)) ?? [];
    if (hovers.length > 0 || Date.now() > deadline) return hovers;
    await new Promise((r) => setTimeout(r, 500));
  }
}
