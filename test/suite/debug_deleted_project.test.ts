// #61: the project root of the active `.bynk` file is cached, and a project
// directory deleted outside VS Code left the cache pointing at it, so launching
// `bynk` there failed with `spawn bynk ENOENT` and the user was told `bynk` was
// not installed. The debug command must not blame the toolchain for a deleted
// project.

import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import * as vscode from "vscode";

import { useFakeBynk } from "./fakeBynk";
import { present, waitFor } from "./util";

describe("Bynk debug after the project directory is deleted (#61)", () => {
  let fake: Awaited<ReturnType<typeof useFakeBynk>>;
  let dir: string | undefined;
  const messages: string[] = [];
  const real = {
    error: vscode.window.showErrorMessage,
    warning: vscode.window.showWarningMessage,
  };

  before(async () => {
    fake = await useFakeBynk();
  });
  after(async () => {
    (vscode.window as any).showErrorMessage = real.error;
    (vscode.window as any).showWarningMessage = real.warning;
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    await fake.restore();
  });

  it("does not tell the user bynk is missing", async function () {
    if (process.platform === "win32") this.skip();
    this.timeout(60_000);
    // Outside the workspace folder, so no watcher sees the delete and the stale
    // cache entry is certain; a loose file still walks up to its project.
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bynk-gone-")));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "gone"\n');
    const file = path.join(dir, "src", "main.bynk");
    fs.writeFileSync(file, "module gone\n");

    const doc = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(doc);
    await waitFor(() => vscode.window.activeTextEditor?.document.uri.fsPath, present, "the editor to open");
    // Opening the file starts the extension's eager test discovery: after a
    // 500 ms debounce it runs `bynk test --no-run` in the project, which also
    // resolves (and caches) the project root. That launch is legitimate, and
    // it was racing the delete below (#283): a fixed sleep of the same length
    // let it land on either side. Wait for it to be seen and to finish, so
    // nothing of the extension's is in flight, and so the assertion at the end
    // can look only at what is launched after the delete.
    const discovered = await waitFor(
      () => fake.read().find((e) => e.cwd === dir && e.argv?.includes("--no-run")),
      present,
      "the eager test discovery to run in the project",
    );
    await waitFor(
      () => fake.read().some((e) => e.pid === discovered.pid && e.exit !== undefined),
      (v) => v === true,
      "the eager test discovery to exit",
    );
    // The debug provider hands VS Code a node attach; catch it so none happens.
    const attached: vscode.DebugConfiguration[] = [];
    const catcher = vscode.debug.registerDebugConfigurationProvider("node", {
      resolveDebugConfiguration: (_folder, config) => (attached.push(config), undefined),
    });

    // Deleted behind VS Code's back: no file event reaches the cache.
    fs.rmSync(dir, { recursive: true, force: true });
    const before = fake.read().length;

    const stub = (...args: unknown[]) => {
      messages.push(String(args[0]));
      return Promise.resolve(undefined);
    };
    (vscode.window as any).showErrorMessage = stub;
    (vscode.window as any).showWarningMessage = stub;

    try {
      await vscode.commands.executeCommand("bynk.debugTests");
      // Either it ran in the fixture project (attach, then the child exits) or it
      // said what was wrong; wait for the whole outcome before restoring stubs.
      await waitFor(
        () => (messages.length > 0 || attached.length > 0 ? true : undefined),
        present,
        "a launch or a message",
        30_000,
      );
      // Only what is launched after the delete counts: the eager discovery's
      // `bynk test` (waited for above) is already in the log before it (#283).
      // Every debug launch passes `--inspect`, which tells it from a discovery
      // run the extension may start elsewhere in the window.
      const launches = () =>
        fake.read().slice(before).filter((e) => e.argv?.[0] === "test" && e.argv.includes("--inspect"));
      // An attach means the debug child was started, so its launch must be in
      // the log: wait for it, and fail clearly if it never appears, rather than
      // pass without having seen the child at all.
      const launch = attached.length > 0
        ? await waitFor(() => launches()[0], present, "the debug child's launch in the log", 30_000)
        : launches()[0];
      if (launch) {
        // Its exit entry is the last the child writes, so nothing is left in
        // flight when the assertions run and the fake is restored.
        await waitFor(
          () => fake.read().some((e) => e.pid === launch.pid && e.exit !== undefined),
          (v) => v === true,
          "the launched child to exit",
          30_000,
        );
      }
    } finally {
      catcher.dispose();
    }
    assert.ok(
      !messages.some((m) => /could not run|not found|Install the Bynk toolchain/i.test(m)),
      `told bynk is missing: ${messages.join(" | ")}`,
    );
    assert.ok(
      !fake.read().slice(before).some((e) => e.cwd === dir),
      "launched in the deleted directory",
    );
  });
});
