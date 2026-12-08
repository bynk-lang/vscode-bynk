// The web extension's manifest contract (#2102): every command the web entry
// (src/web/extension.ts) doesn't register is hidden on the web by a `!isWeb`
// clause wherever the manifest surfaces it, so vscode.dev never offers a Bynk
// command that fails with "command not found". Reads package.json from disk (no
// `vscode`), so it runs under plain Mocha as well as in the extension host.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

/** The commands src/web/extension.ts registers. Keep in step with it. */
const WEB_COMMANDS = new Set([
  "bynk.showServerOutput",
  // #2480: playground links need only the VS Code API.
  "bynk.copyPlaygroundLink",
  "bynk.openInPlayground",
  // #327: the domain model, from the wasm server's `bynk/typeModel`.
  "bynk.showDomainModel",
]);

/** #2463: the language-model tools src/lmToolsCore.ts registers, which the web
 *  entry registers too. Every other tool needs `bynk-lsp` or the CLI. */
const CORE_LM_TOOLS = new Set(["bynk_get_diagnostics", "bynk_describe_symbol"]);

/** #10: the one other tool the web entry registers, from the hosted Book
 *  (src/web/lmBookWeb.ts). It needs neither `bynk-lsp` nor the CLI. */
const WEB_BOOK_TOOL = "bynk_search_book";

const WEB_LM_TOOLS = new Set([...CORE_LM_TOOLS, WEB_BOOK_TOOL]);

/** The tool names a source file passes to `vscode.lm.registerTool`. */
const registeredTools = (file: string): string[] =>
  [...fs.readFileSync(path.resolve(__dirname, "../../../src", file), "utf8")
    .matchAll(/registerTool\("([a-z_]+)"/g)].map((m) => m[1]);

/** The desktop tools `lmToolsShell.ts` registers (#333, slice 7): the names of its `LAZY_LM_TOOLS` list, which it registers one each. */
const desktopTools = (): string[] => {
  const text = fs.readFileSync(path.resolve(__dirname, "../../../src/lmToolsShell.ts"), "utf8");
  const list = /LAZY_LM_TOOLS = \[([^\]]*)\]/.exec(text)?.[1] ?? "";
  assert.ok(text.includes("vscode.lm.registerTool(name,"), "the shell registers each name in the list");
  return [...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
};

/**
 * Whether a `when` clause hides its item on the web: it carries `!isWeb`, or
 * it is `false` (hidden everywhere, like #2114's status-bar-only
 * `bynk.devServerMenu`).
 */
const hiddenOnWeb = (when: string | undefined): boolean =>
  when === "false" || (when?.includes("!isWeb") ?? false);

interface Gated {
  command?: string;
  when?: string;
}

const manifest = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8"),
);
const contributes = manifest.contributes;

describe("Bynk manifest — web extension (#2102)", () => {
  it("declares the browser entry point next to the Node one", () => {
    assert.strictEqual(manifest.browser, "./out/web/extension.js");
    assert.strictEqual(manifest.main, "./out/extension.js");
  });

  it("gives every Node-only command a palette entry hidden on the web", () => {
    const palette: Gated[] = contributes.menus.commandPalette;
    for (const { command } of contributes.commands as { command: string }[]) {
      if (WEB_COMMANDS.has(command)) continue;
      const entry = palette.find((m) => m.command === command);
      assert.ok(entry, `${command} has a commandPalette entry (or it shows on the web)`);
      assert.ok(hiddenOnWeb(entry.when), `${command}'s palette entry is hidden on the web`);
    }
  });

  it("hides #2114's dev-server commands on the web", () => {
    const palette: Gated[] = contributes.menus.commandPalette;
    for (const command of ["bynk.startDevServer", "bynk.stopDevServer", "bynk.restartDevServer"]) {
      const entry = palette.find((m) => m.command === command);
      assert.ok(entry?.when?.includes("!isWeb"), `${command} carries !isWeb`);
    }
  });

  it("hides every Node-only menu item and keybinding on the web", () => {
    const surfaces: [string, Gated[]][] = [
      ...Object.entries(contributes.menus as Record<string, Gated[]>),
      ["keybindings", contributes.keybindings as Gated[]],
    ];
    for (const [where, items] of surfaces) {
      for (const item of items) {
        if (!item.command || WEB_COMMANDS.has(item.command)) continue;
        assert.ok(
          hiddenOnWeb(item.when),
          `${item.command} in ${where} is hidden on the web (when: ${item.when})`,
        );
      }
    }
  });

  it("does not hide the web's own commands", () => {
    const palette: Gated[] = contributes.menus.commandPalette;
    for (const command of WEB_COMMANDS) {
      const entry = palette.find((m) => m.command === command);
      assert.ok(!entry?.when?.includes("!isWeb"), `${command} stays visible on the web`);
    }
  });

  it("hides the views, and their welcome content, that need bynk-lsp on the web", () => {
    // #2112's Project sidebar is built from `bynk-lsp` requests the web worker
    // doesn't answer. With every view hidden, VS Code hides the container too.
    const views = Object.values((contributes.views ?? {}) as Record<string, { id: string; when?: string }[]>).flat();
    for (const view of views) {
      assert.ok(view.when?.includes("!isWeb"), `view ${view.id} is hidden on the web`);
    }
    for (const welcome of (contributes.viewsWelcome ?? []) as { view: string; when?: string }[]) {
      assert.ok(welcome.when?.includes("!isWeb"), `${welcome.view}'s welcome is hidden on the web`);
    }
  });

  it("hides the language-model tools the web entry doesn't register (#2463)", () => {
    const tools = contributes.languageModelTools as { name: string; when?: string }[];
    assert.deepStrictEqual(new Set(registeredTools("lmToolsCore.ts")), CORE_LM_TOOLS);
    assert.deepStrictEqual(registeredTools("web/lmBookWeb.ts"), [WEB_BOOK_TOOL]);
    for (const tool of tools) {
      if (WEB_LM_TOOLS.has(tool.name)) {
        assert.ok(!tool.when?.includes("!isWeb"), `${tool.name} stays available on the web`);
      } else {
        assert.ok(hiddenOnWeb(tool.when), `${tool.name} is hidden on the web`);
      }
    }
  });

  it("lifts the web gate for bynk_search_book alone, and keeps it off desktop virtual workspaces (#10)", () => {
    const tools = contributes.languageModelTools as { name: string; when?: string }[];
    const book = tools.find((t) => t.name === WEB_BOOK_TOOL);
    // Visible on the web even in a virtual workspace (vscode.dev's folders are), as before elsewhere.
    assert.strictEqual(book?.when, "isWeb || !virtualWorkspace");
    // Every tool the web does not register is still hidden there; only the book tool changed.
    const visibleOnWeb = tools.filter((t) => !hiddenOnWeb(t.when)).map((t) => t.name).sort();
    assert.deepStrictEqual(visibleOnWeb, [...WEB_LM_TOOLS].sort());
  });

  it("registers the web book tool from the web entry only, and the desktop one from the lmTools shell (#10, #333)", () => {
    const web = fs.readFileSync(path.resolve(__dirname, "../../../src/web/extension.ts"), "utf8");
    assert.ok(web.includes("registerWebBookTool(context)"), "the web entry registers the book tool");
    assert.deepStrictEqual(desktopTools().filter((n) => n === WEB_BOOK_TOOL), [WEB_BOOK_TOOL]);
  });

  it("contributes exactly the language-model tools the extension registers (#2463)", () => {
    const contributed = (contributes.languageModelTools as { name: string }[]).map((t) => t.name).sort();
    // The book tool is registered twice, once by each entry (#10), so it is contributed once.
    const registered = [...new Set([...registeredTools("lmToolsCore.ts"), ...desktopTools(), ...registeredTools("web/lmBookWeb.ts")])].sort();
    assert.deepStrictEqual(contributed, registered);
  });

  it("leaves the Explorer file decorations (#2478) to the desktop entry", () => {
    // They tint from the Test Explorer's results, which the web entry lacks.
    const web = fs.readFileSync(path.resolve(__dirname, "../../../src/web/extension.ts"), "utf8");
    assert.ok(!web.includes("fileDecorations"), "the web entry does not register file decorations");
  });

  it("hides the @bynk chat participant, which orchestrates Node-only tools, on the web (#2465)", () => {
    const participants = contributes.chatParticipants as { id: string; when?: string }[];
    assert.ok(participants.length > 0);
    for (const p of participants) {
      assert.ok(hiddenOnWeb(p.when), `${p.id} is hidden on the web`);
    }
    assert.ok(
      !fs.readFileSync(path.resolve(__dirname, "../../../src/web/extension.ts"), "utf8").includes("createChatParticipant"),
      "the web entry doesn't register a chat participant",
    );
  });

  it("hides the walkthrough, whose steps run Node-only commands, on the web", () => {
    for (const walkthrough of contributes.walkthroughs as { id: string; when?: string }[]) {
      assert.strictEqual(walkthrough.when, "!isWeb && !virtualWorkspace", `${walkthrough.id} is hidden on the web and in virtual workspaces`);
    }
  });
});
