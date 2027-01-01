// The Faults view (bynk-lang/bynk#5771) against the stand-in `bynk`: nothing runs before it is asked for, the
// key goes to `bynk` in the environment for its own address only, and a fault's line gets its lens.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";

import { useFakeBynk } from "./fakeBynk";

interface Row {
  kind: string;
  label: string;
  fault?: { id: number; url: string };
}

describe("Bynk Faults view", () => {
  let dir: string;
  let file: vscode.Uri;
  let fake: Awaited<ReturnType<typeof useFakeBynk>>;
  const win = vscode.window as unknown as Record<string, unknown>;
  const originals: Record<string, unknown> = {};
  let typed: string | undefined;
  let warnings: string[] = [];

  const manifest = (url: string) => `[project]\nname = "faulty"\n\n[paths]\ninclude = ["src"]\n\n[faults]\nurl = "${url}"\n`;
  const rows = () => vscode.commands.executeCommand<Row[]>("bynk._faultsSnapshot");
  const runs = () => fake.read().filter((e) => e.argv?.[0] === "faults");
  const setKey = (key: string) => {
    typed = key;
    return vscode.commands.executeCommand("bynk.faults.setKey");
  };

  before(async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(120_000);
    await vscode.extensions.getExtension("bynk-lang.bynk-vscode")?.activate();
    dir = fs.realpathSync(fs.mkdtempSync(path.join(path.resolve(__dirname, "../../../test/fixtures/workspace"), ".faults-")));
    fs.mkdirSync(path.join(dir, "src", "shop"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bynk.toml"), manifest("https://faults.example.com"));
    file = vscode.Uri.file(path.join(dir, "src", "shop", "api.bynk"));
    fs.writeFileSync(file.fsPath, "commons shop.api\n\nfn total(a: Int) -> Int {\n  a * 2\n}\n");
    fake = await useFakeBynk();
    for (const k of ["showInputBox", "showWarningMessage"]) originals[k] = win[k];
    win.showInputBox = async () => typed;
    win.showWarningMessage = async (m: string) => (warnings.push(m), undefined);
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file));
  });

  after(async () => {
    for (const [k, v] of Object.entries(originals)) win[k] = v;
    delete process.env.BYNK_FAKE_FAULTS;
    await fake?.restore();
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("without a key for the address nothing runs, whatever the environment holds, and the view offers to set one", async function () {
    this.timeout(60_000);
    assert.deepStrictEqual(runs(), []);
    process.env.BYNK_FAULTS_KEY = "read-key";
    await vscode.commands.executeCommand("bynk.faults.refresh");
    const shown = await rows();
    delete process.env.BYNK_FAULTS_KEY;
    assert.deepStrictEqual(shown.map((r) => r.kind), ["trouble", "setKey"]);
    assert.deepStrictEqual(runs(), [], "nothing runs without a key for this address");
  });

  it("with the key, lists the faults and puts a lens on the line", async function () {
    this.timeout(60_000);
    await setKey("read-key");
    assert.deepStrictEqual((await rows()).map((r) => r.fault?.id), [12, 9, 7, undefined]);
    assert.deepStrictEqual(runs().map((e) => e.argv), [["faults", "--url", "https://faults.example.com", "--format", "json"]]);
    assert.ok(!JSON.stringify(runs()).includes("read-key"), "the key is never an argument");
    const lenses = (await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", file, 50)) ?? [];
    const mine = lenses.filter((l) => l.command?.command === "bynk.faults.openPage");
    assert.deepStrictEqual(mine.map((l) => l.range.start.line), [2]);
  });

  it("doesn't open a page that isn't on the project's copy", async () => {
    warnings = [];
    await vscode.commands.executeCommand("bynk.faults.openPage", (await rows())[1]);
    assert.strictEqual(warnings.length, 1);
  });

  it("doesn't send the key to another address, should `bynk.toml` change", async function () {
    this.timeout(60_000);
    fs.writeFileSync(path.join(dir, "bynk.toml"), manifest("https://other.example.com"));
    const before = runs().length;
    await vscode.commands.executeCommand("bynk.faults.refresh");
    assert.strictEqual(runs().length, before);
    assert.match((await rows())[0].label, /No read key yet for https:\/\/other\.example\.com$/);
    fs.writeFileSync(path.join(dir, "bynk.toml"), manifest("https://faults.example.com"));
  });

  it("doesn't show another project's faults in place of an address it refuses", async function () {
    this.timeout(60_000);
    fs.mkdirSync(path.join(dir, "other"));
    fs.writeFileSync(path.join(dir, "other", "bynk.toml"), manifest("https://faults.example.com"));
    fs.writeFileSync(path.join(dir, "bynk.toml"), manifest("http://faults.example.com"));
    await vscode.commands.executeCommand("bynk.faults.refresh");
    assert.match((await rows())[0].label, /must be `https:\/\/`/);
    fs.writeFileSync(path.join(dir, "bynk.toml"), manifest("https://faults.example.com"));
    fs.rmSync(path.join(dir, "other"), { recursive: true });
  });

  it("reads with a new key, though a read with the old one is under way", async function () {
    this.timeout(60_000);
    const before = runs().length;
    const slow = setKey("slow-key");
    while (runs().length === before) await new Promise((r) => setTimeout(r, 50));
    await setKey("read-key");
    await slow;
    assert.strictEqual((await rows())[0].fault?.id, 12);
  });

  it("says to update a `bynk` without the command, and an empty key forgets the stored one", async function () {
    this.timeout(60_000);
    process.env.BYNK_FAKE_FAULTS = "old";
    await vscode.commands.executeCommand("bynk.faults.refresh");
    assert.match((await rows())[0].label, /after 1\.5\.1/);
    delete process.env.BYNK_FAKE_FAULTS;
    await setKey("");
    assert.deepStrictEqual((await rows()).map((r) => r.kind), ["trouble", "setKey"]);
  });
});
