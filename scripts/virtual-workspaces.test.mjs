// node --test scripts/virtual-workspaces.test.mjs
//
// A virtual workspace (GitHub Repositories, vscode.dev) has no local file system
// and no `bynk`. The extension declares limited support (#270), and every command
// that runs `bynk` or `bynk-lsp` is hidden there through the `virtualWorkspace`
// context key. `!isWeb` alone is not enough: desktop VS Code can open a virtual
// folder too. These tests make removing the declaration, or adding a command
// without the guard, a failing change.
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const contributes = pkg.contributes;

/** Every `when` clause in the manifest, with where it is. */
function whenClauses() {
  const found = [];
  const walk = (node, where) => {
    if (Array.isArray(node)) node.forEach((n, i) => walk(n, `${where}[${i}]`));
    else if (node && typeof node === "object") {
      if (typeof node.when === "string") found.push({ where, command: node.command ?? node.id, when: node.when });
      for (const [k, v] of Object.entries(node)) walk(v, `${where}.${k}`);
    }
  };
  walk(contributes, "contributes");
  return found;
}

/** Commands deliberately left without the guard, each with the reason. Keep short. */
const UNGUARDED = {
  "bynk.showServerOutput": "shows the language server's log: the wasm server's on the web and on a virtual folder (#272), `bynk-lsp`'s otherwise",
  "bynk.copyPlaygroundLink": "builds a playground URL; needs no process",
  "bynk.openInPlayground": "opens a playground URL; needs no process",
};

test("the extension declares limited virtual-workspace support, keeping the trust declaration", () => {
  assert.strictEqual(pkg.capabilities?.virtualWorkspaces?.supported, "limited");
  assert.strictEqual(pkg.capabilities?.untrustedWorkspaces?.supported, false);
});

test("the description is honest about both hosts and names what needs a local folder", () => {
  const d = pkg.capabilities.virtualWorkspaces.description;
  assert.equal(typeof d, "string");
  assert.match(d, /vscode\.dev/);
  assert.match(d, /desktop/i);
  assert.doesNotMatch(d, /only syntax highlighting/, "a virtual folder on desktop has language features since #272");
  assert.match(d, /local folder/);
});

test("every `when` that excludes the web build also excludes virtual workspaces", () => {
  const offenders = whenClauses().filter((c) => c.when.includes("!isWeb") && !c.when.includes("!virtualWorkspace"));
  assert.deepEqual(
    offenders.filter((o) => !(o.command in UNGUARDED)),
    [],
    "add `&& !virtualWorkspace` (desktop can open a virtual folder), or justify it in UNGUARDED",
  );
});

test("every command that spawns a process is hidden from the palette in a virtual workspace", () => {
  const palette = new Map((contributes.menus.commandPalette ?? []).map((m) => [m.command, m.when]));
  // Commands that never reach a process, by design (see UNGUARDED), or that are
  // already hidden everywhere (`when: false`).
  const missing = contributes.commands
    .map((c) => c.command)
    .filter((id) => !(id in UNGUARDED))
    .filter((id) => {
      const when = palette.get(id);
      return when !== "false" && !(typeof when === "string" && when.includes("!virtualWorkspace"));
    });
  assert.deepEqual(missing, [], "these commands need a `commandPalette` when-clause with `!virtualWorkspace`");
});

test("views, view titles and keybindings are guarded too", () => {
  for (const v of contributes.views.bynk) assert.match(v.when, /!virtualWorkspace/, v.id);
  for (const k of contributes.keybindings) assert.match(k.when, /!virtualWorkspace/, k.command);
});

test("Show Server Output stays available on a virtual folder, where the wasm server logs (#272)", () => {
  const entry = contributes.menus.commandPalette.find((m) => m.command === "bynk.showServerOutput");
  assert.doesNotMatch(entry.when, /virtualWorkspace/);
});

test("the description says the virtual folder gets language features, and how a mixed workspace splits", () => {
  const d = pkg.capabilities.virtualWorkspaces.description;
  assert.match(d, /GitHub Repositories/);
  assert.match(d, /mixes a local folder with a virtual one/);
});
