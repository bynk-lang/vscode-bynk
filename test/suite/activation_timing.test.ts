// #333, slice 0: `activate()` records how long it took (`bynk._activationTiming`, not contributed).
// The ceiling is generous: it catches a large regression on a slow CI runner, it does not measure.

import * as assert from "assert";
import * as vscode from "vscode";

const EXT_ID = "bynk-lang.bynk-vscode";
const CEILING_MS = 1500;

describe("activation timing (#333)", () => {
  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
  });

  it("is not a contributed command", () => {
    const pkg = vscode.extensions.getExtension(EXT_ID)?.packageJSON as { contributes?: { commands?: { command: string }[] } };
    assert.ok(!(pkg.contributes?.commands ?? []).some((c) => c.command === "bynk._activationTiming"));
  });

  it("records a time under the ceiling", async () => {
    const ms = await vscode.commands.executeCommand<number | undefined>("bynk._activationTiming");
    assert.strictEqual(typeof ms, "number", "activate() recorded its time");
    assert.ok(ms! >= 0 && ms! < CEILING_MS, `activated in ${ms} ms, over the ${CEILING_MS} ms ceiling`);
  });
});
