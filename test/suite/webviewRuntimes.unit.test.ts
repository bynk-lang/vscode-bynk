// #333, slice 10: which shared scripts a page loads before its own (`webviewRuntimesCore.ts`), and the
// guard the build puts at the head of each page that takes a runtime from a global. `scripts/build.mjs`
// holds the table against what the pages import, so these tests cover the host side and the built pages.

import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";

import { PAGE_RUNTIMES, RUNTIME_SCRIPTS, runtimeScriptsFor, runtimeUrlsFor } from "../../src/webviewRuntimesCore";

describe("runtimeScriptsFor", () => {
  it("loads ELK, then the diagram engine, before a page that uses both", () => {
    assert.deepStrictEqual(runtimeScriptsFor("architecture.js"), ["elk.js", "runtime-diagram.js"]);
  });

  it("loads only what a page needs", () => {
    assert.deepStrictEqual(runtimeScriptsFor("timing.js"), ["runtime-diagram.js"]);
    assert.deepStrictEqual(runtimeScriptsFor("docview.js"), ["runtime-markdown.js"]);
    assert.deepStrictEqual(runtimeScriptsFor("explainview.js"), ["runtime-markdown.js"]);
    assert.deepStrictEqual(runtimeScriptsFor("sendRequest.js"), []);
  });

  it("loads nothing for a file it does not know", () => {
    assert.deepStrictEqual(runtimeScriptsFor("nope.js"), []);
    assert.deepStrictEqual(runtimeScriptsFor("runtime-diagram.js"), []);
  });

  it("only names scripts the build writes, in load order", () => {
    const order = Object.values(RUNTIME_SCRIPTS);
    for (const [page, needs] of Object.entries(PAGE_RUNTIMES)) {
      const scripts = runtimeScriptsFor(page);
      assert.strictEqual(scripts.length, needs.length, page);
      assert.deepStrictEqual(scripts, order.filter((s) => scripts.includes(s)), `${page} loads in the table's order`);
    }
  });
});

describe("runtimeUrlsFor", () => {
  it("puts the scripts beside the page", () => {
    assert.deepStrictEqual(runtimeUrlsFor("https://file+.vscode-resource.vscode-cdn.net/x/out/state.js"), [
      "https://file+.vscode-resource.vscode-cdn.net/x/out/elk.js",
      "https://file+.vscode-resource.vscode-cdn.net/x/out/runtime-diagram.js",
    ]);
  });

  it("ignores a query or fragment on the page's URL", () => {
    assert.deepStrictEqual(runtimeUrlsFor("vscode-resource://h/out/docview.js?v=1#x"), ["vscode-resource://h/out/runtime-markdown.js"]);
  });

  it("is empty for a page that shares nothing", () => {
    assert.deepStrictEqual(runtimeUrlsFor("vscode-resource://h/out/wireContract.js"), []);
  });
});

// The built pages (`npm run build`; the unit run does not build, so these are skipped without `out/`).
const out = path.join(__dirname, "..", "..", "..", "out");
const built = fs.existsSync(path.join(out, "architecture.js"));

(built ? describe : describe.skip)("a built page whose shared script did not load", () => {
  /** Run a page's script in a bare page with only `#root`, the way the host's HTML does. */
  function run(page: string, globals: Record<string, unknown>): { root: { textContent: string }; threw: unknown } {
    const root = { textContent: "Loading…" };
    const sandbox: Record<string, unknown> = {
      ...globals,
      document: { getElementById: (id: string) => (id === "root" ? root : null), body: { textContent: "" } },
      acquireVsCodeApi: () => assert.fail("the page started although its shared script was missing"),
    };
    sandbox.globalThis = sandbox;
    let threw: unknown;
    try {
      vm.runInNewContext(fs.readFileSync(path.join(out, page), "utf8"), sandbox);
    } catch (e) {
      threw = e;
    }
    return { root, threw };
  }

  const pages = Object.entries(PAGE_RUNTIMES).filter(([, needs]) => needs.length > 0);

  it("covers every page that takes a shared script", () => {
    assert.ok(pages.length >= 7, "the pages with shared scripts");
  });

  for (const [page, needs] of pages) {
    it(`${page} says so in the view and stops, instead of staying blank`, () => {
      const { root, threw } = run(page, {});
      assert.match(String((threw as Error | undefined)?.message), /could not load/, "it throws instead of carrying on");
      assert.match(root.textContent, /^Bynk: this view could not load /);
      for (const n of needs) assert.ok(root.textContent.includes(RUNTIME_SCRIPTS[n]), `names ${RUNTIME_SCRIPTS[n]}`);
    });
  }

  it("stops when only one of two scripts loaded", () => {
    const { root, threw } = run("architecture.js", { __BYNK_ELK__: function Elk() {} });
    assert.match(String((threw as Error | undefined)?.message), /could not load/);
    assert.ok(root.textContent.includes("runtime-diagram.js"));
  });

  it("the shared scripts set the globals the pages check", () => {
    const sandbox: Record<string, unknown> = { document: {}, window: {} };
    sandbox.globalThis = sandbox;
    for (const script of ["runtime-diagram.js", "runtime-markdown.js"]) {
      vm.runInNewContext(fs.readFileSync(path.join(out, script), "utf8"), sandbox);
    }
    assert.strictEqual(typeof (sandbox.__BYNK_DIAGRAM__ as Record<string, unknown>)["src/diagram/style.ts"], "object");
    assert.strictEqual(typeof sandbox.__BYNK_MARKDOWN_IT__, "function");
  });
});
