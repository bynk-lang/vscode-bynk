// #270: nothing that runs `bynk` may start for a virtual resource. A virtual
// document stands in for a virtual folder here (a test host cannot swap its own
// workspace folders): the guard reads the same URI scheme either way.

import * as assert from "assert";
import * as path from "path";

import * as vscode from "vscode";

import { useFakeBynk } from "./fakeBynk";
import { UNAVAILABLE_MESSAGE } from "../../src/virtualWorkspaceCore";
import { waitFor } from "./util";

const SCHEME = "bynk-virtual-test";
const workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");

class MemoryFs implements vscode.FileSystemProvider {
  private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;
  watch(): vscode.Disposable {
    return new vscode.Disposable(() => {});
  }
  stat(): vscode.FileStat {
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: 0 };
  }
  readDirectory(): [string, vscode.FileType][] {
    return [];
  }
  createDirectory(): void {}
  readFile(): Uint8Array {
    return new TextEncoder().encode("// virtual\n");
  }
  writeFile(): void {}
  delete(): void {}
  rename(): void {}
}

describe("virtual workspaces (#270)", () => {
  let fake: Awaited<ReturnType<typeof useFakeBynk>>;
  let provider: vscode.Disposable;
  const messages: string[] = [];
  const realInfo = vscode.window.showInformationMessage;
  const doctorRuns = () => fake.read().filter((e) => e.argv?.[0] === "doctor");

  before(async () => {
    fake = await useFakeBynk();
    provider = vscode.workspace.registerFileSystemProvider(SCHEME, new MemoryFs(), { isReadonly: true });
    (vscode.window as any).showInformationMessage = (m: string) => {
      messages.push(m);
      return Promise.resolve(undefined);
    };
  });
  after(async () => {
    (vscode.window as any).showInformationMessage = realInfo;
    provider.dispose();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await fake.restore();
  });
  beforeEach(async () => {
    messages.length = 0;
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
  });

  const openVirtual = async () => {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.from({ scheme: SCHEME, path: "/p/a.bynk" }));
    await vscode.window.showTextDocument(doc);
    assert.strictEqual(vscode.window.activeTextEditor?.document.uri.scheme, SCHEME);
  };

  it("refuses a command aimed at a virtual file, with the message, and spawns nothing", async function () {
    if (process.platform === "win32") this.skip();
    await openVirtual();
    await vscode.commands.executeCommand("bynk.doctor", { only: "test" });
    assert.deepStrictEqual(messages, [UNAVAILABLE_MESSAGE]);
    assert.strictEqual(doctorRuns().length, 0);
  });

  it("refuses a command given a virtual URI as its argument", async function () {
    if (process.platform === "win32") this.skip();
    await vscode.commands.executeCommand("bynk.showDocumentation", vscode.Uri.from({ scheme: SCHEME, path: "/p/a.bynk" }));
    assert.deepStrictEqual(messages, [UNAVAILABLE_MESSAGE]);
  });

  it("still runs the same command for a local file", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(30_000);
    const doc = await vscode.workspace.openTextDocument(path.join(workspace, "bynk.toml"));
    await vscode.window.showTextDocument(doc);
    await vscode.commands.executeCommand("bynk.doctor", { only: "test" });
    await waitFor(doctorRuns, (r) => r.length > 0, "a doctor run");
    assert.ok(!messages.includes(UNAVAILABLE_MESSAGE));
  });

  it("the language-model check tool refuses a virtual file and runs nothing", async () => {
    const before = fake.read().length;
    await assert.rejects(
      Promise.resolve(
        vscode.lm.invokeTool("bynk_check", {
          input: { file: vscode.Uri.from({ scheme: SCHEME, path: "/p/a.bynk" }).toString() },
          toolInvocationToken: undefined,
        }),
      ),
      (e: Error) => e.message.includes(UNAVAILABLE_MESSAGE),
    );
    assert.strictEqual(fake.read().length, before);
  });

  it("still offers the check tasks for a local workspace", async () => {
    const tasks = await vscode.tasks.fetchTasks({ type: "bynk" });
    assert.ok(tasks.length > 0, "the local workspace's tasks");
  });
});
