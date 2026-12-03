// node --test scripts/workspace-trust.test.mjs
//
// The extension runs `bynk` (compile, test, eval, deploy) against the open
// project, so it must not run in an untrusted workspace. VS Code's default for
// an undeclared extension is the same, but the declaration is explicit so that
// removing or loosening it is a visible, test-failing change (#261).
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("the extension declares that untrusted workspaces are not supported", () => {
  assert.strictEqual(pkg.capabilities?.untrustedWorkspaces?.supported, false);
});
