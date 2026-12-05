// #326: the features that load on first use (`src/lazyFeatures.ts`). Every
// command they contribute is there from activation, and a command that is the
// first thing to touch a feature loads it and runs.

import * as assert from "assert";
import * as vscode from "vscode";

import { LAZY_COMMANDS } from "../../src/lazyCommands";

const EXT_ID = "bynk-lang.bynk-vscode";

describe("lazily loaded features (#326)", () => {
  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
  });

  it("registers every lazy feature's commands at activation, before any of them has loaded", async () => {
    const all = new Set(await vscode.commands.getCommands(true));
    for (const id of Object.values(LAZY_COMMANDS).flat()) assert.ok(all.has(id), `${id} is registered`);
  });

  it("a command that is the first use loads the feature and returns its result, then runs directly", async () => {
    // `showOutput` is the scenario feature's; it returns nothing, and must not throw or register twice.
    await vscode.commands.executeCommand("bynk.scenario.showOutput");
    await vscode.commands.executeCommand("bynk.scenario.showOutput");
    // The test seam returns what the loaded deployment diagram holds: nothing shown yet is `undefined`.
    const first = await vscode.commands.executeCommand("bynk._deploymentPosts");
    assert.ok(Array.isArray(first), "the deployment diagram's test seam answers after loading it");
  });
});
