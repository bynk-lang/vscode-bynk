// #272: which server serves which folders, and what the worker may read.

import * as assert from "assert";

import {
  desktopStatus,
  mayFetch,
  missingAssetsMessage,
  planChangeNeedsReload,
  serverPlan,
  startsLocalServer,
  startsVirtualServer,
  virtualDocumentSelector,
} from "../../src/virtualServerCore";

describe("serverPlan (#272)", () => {
  it("a local workspace, or no folder, starts only the local server, as before", () => {
    for (const schemes of [["file"], ["file", "file"], []]) {
      const plan = serverPlan(schemes);
      assert.strictEqual(plan.mode, "local");
      assert.ok(startsLocalServer(plan));
      assert.ok(!startsVirtualServer(plan));
      assert.deepStrictEqual(virtualDocumentSelector(plan), []);
    }
  });

  it("an all-virtual workspace starts only the wasm server", () => {
    const plan = serverPlan(["vscode-vfs", "vscode-vfs"]);
    assert.strictEqual(plan.mode, "virtual");
    assert.ok(!startsLocalServer(plan));
    assert.ok(startsVirtualServer(plan));
    assert.deepStrictEqual(plan.virtualSchemes, ["vscode-vfs"]);
  });

  it("a mixed workspace starts both, each for its own folders", () => {
    const plan = serverPlan(["file", "vscode-vfs", "memfs"]);
    assert.strictEqual(plan.mode, "mixed");
    assert.ok(startsLocalServer(plan));
    assert.ok(startsVirtualServer(plan));
    assert.deepStrictEqual(plan.virtualSchemes, ["memfs", "vscode-vfs"]);
  });

  it("the wasm server's selector never includes `file`, so it cannot answer for bynk-lsp's documents", () => {
    for (const schemes of [["file", "vscode-vfs"], ["vscode-vfs"], ["file", "a", "b"]]) {
      const selector = virtualDocumentSelector(serverPlan(schemes));
      assert.ok(selector.length > 0);
      assert.ok(selector.every((s) => s.language === "bynk" && s.scheme !== "file"));
    }
  });
});

describe("planChangeNeedsReload (#272)", () => {
  const p = serverPlan;
  it("asks for a reload when a folder changes the mode or the virtual schemes", () => {
    assert.ok(planChangeNeedsReload(p(["file"]), p(["file", "vscode-vfs"])));
    assert.ok(planChangeNeedsReload(p(["vscode-vfs"]), p(["vscode-vfs", "file"])));
    assert.ok(planChangeNeedsReload(p(["vscode-vfs"]), p(["memfs"])));
    assert.ok(planChangeNeedsReload(p(["file", "memfs"]), p(["file"])));
  });
  it("does not ask when the same servers still apply", () => {
    assert.ok(!planChangeNeedsReload(p(["file"]), p(["file", "file"])));
    assert.ok(!planChangeNeedsReload(p(["vscode-vfs"]), p(["vscode-vfs", "vscode-vfs"])));
    assert.ok(!planChangeNeedsReload(p([]), p(["file"])));
  });
});

describe("missingAssetsMessage (#272)", () => {
  it("is silent when every web bundle is there", () => {
    assert.strictEqual(missingAssetsMessage({ server: true, shim: true, wasm: true }), undefined);
  });
  it("names exactly what is missing, so the server fails closed with a reason", () => {
    const m = missingAssetsMessage({ server: true, shim: false, wasm: false });
    assert.ok(m);
    assert.match(m, /node-worker\.js, bynk_wasm_bg\.wasm/);
    assert.doesNotMatch(m, /server\.js,/);
    assert.match(missingAssetsMessage({ server: false, shim: true, wasm: true }) ?? "", /\(server\.js under/);
  });
});

describe("mayFetch (#272)", () => {
  const wasm = "file:///ext/out/web/bynk_wasm_bg.wasm";
  it("allows only the compiler it was given", () => {
    assert.ok(mayFetch(wasm, wasm));
  });
  it("refuses any other file, the network, and a non-file compiler URL", () => {
    assert.ok(!mayFetch("file:///etc/passwd", wasm));
    assert.ok(!mayFetch("https://example.com/bynk_wasm_bg.wasm", wasm));
    assert.ok(!mayFetch("file:///ext/out/web/bynk_wasm_bg.wasm?x", wasm));
    assert.ok(!mayFetch("https://example.com/a.wasm", "https://example.com/a.wasm"));
    assert.ok(!mayFetch("", ""));
  });
});

describe("desktopStatus (#272)", () => {
  it("says a mixed workspace's local folders use bynk-lsp, and a virtual one does not", () => {
    assert.match(desktopStatus("mixed").project.tooltip, /local `bynk-lsp`/);
    assert.doesNotMatch(desktopStatus("virtual").project.tooltip, /bynk-lsp/);
  });
});
