// #333, slice 10: which shared scripts a page loads before its own (`webviewRuntimesCore.ts`), and the
// guard the build puts at the head of each page that takes a runtime from a global. `scripts/build.mjs`
// holds the table against what the pages import, so these tests cover the host side and the built pages.

import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "node:path";
import * as vm from "node:vm";

import { JSDOM } from "jsdom";

import { renderModelDiffHtml } from "../../src/modelDiffHtml";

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

  // The model diff is a soft page: it keeps its tables (see the next suite).
  const pages = Object.entries(PAGE_RUNTIMES).filter(([page, needs]) => needs.length > 0 && page !== "model-diff.js");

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

(built ? describe : describe.skip)("the model diff page without its shared scripts", () => {
  const range = { start: { line: 1, character: 2 }, end: { line: 1, character: 7 } };
  const diff = {
    warnings: ["A dependency was not fetched."],
    sections: [{ id: "contracts" as const, title: "Contracts", entries: [{ change: "changed" as const, element: "contract", name: "Orders", detail: "a field", loc: { uri: "file:///w/o.bynk", range } }] }],
  };
  const graphs = { architecture: { model: { nodes: [{ name: "shop", kind: "Context", loc: { uri: "file:///w/o.bynk", range }, capabilities: [], providers: [], services: [], agents: [] }], edges: [] }, marks: { nodes: {}, members: {}, edges: {} } }, agents: [] };

  /** The host's real HTML for the page, with the bundle run the way the webview runs it, given `globals`. */
  function open(globals: Record<string, unknown>, scripts: string[] = []): { dom: JSDOM; posted: unknown[]; errors: unknown[] } {
    const html = renderModelDiffHtml(diff, { against: "main", nonce: "N", cspSource: "csp", scriptUri: "x/model-diff.js", runtimeUris: [], graphs: graphs as never });
    const dom = new JSDOM(html, { runScripts: "outside-only" });
    const posted: unknown[] = [];
    const errors: unknown[] = [];
    const win = dom.window as unknown as Record<string, unknown> & { eval(code: string): unknown };
    win.acquireVsCodeApi = () => ({ postMessage: (m: unknown) => void posted.push(m), setState() {} });
    win.__BYNK_MODEL_DIFF__ = graphs;
    Object.assign(win, globals);
    try {
      for (const script of [...scripts, "model-diff.js"]) win.eval(fs.readFileSync(path.join(out, script), "utf8"));
    } catch (e) {
      errors.push(e);
    }
    return { dom, posted, errors };
  }

  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 50));

  it("keeps the heading, warnings and tables, says where the diagrams would be, and does not throw", async () => {
    const { dom, errors } = open({});
    await settle();
    assert.deepStrictEqual(errors, []);
    const doc = dom.window.document;
    assert.match(doc.querySelector("h1")?.textContent ?? "", /Model diff/);
    assert.match(doc.querySelector("p.warning")?.textContent ?? "", /not fetched/);
    assert.strictEqual(doc.querySelectorAll("tr[data-uri]").length, 1, "the table is still there");
    const holder = doc.getElementById("diff-architecture")?.textContent ?? "";
    assert.match(holder, /could not load elk\.js and runtime-diagram\.js, so the diagrams cannot be drawn/);
    assert.ok(!doc.body.textContent?.includes("Loading"), "nothing is left saying it is loading");
  });

  it("still opens a row's source", async () => {
    const { dom, posted } = open({});
    await settle();
    (dom.window.document.querySelector("tr[data-uri] td.name") as HTMLElement).click();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(posted)), [{ type: "reveal", uri: "file:///w/o.bynk", range }]);
  });

  it("names only the script that is missing", async () => {
    const { dom } = open({ __BYNK_ELK__: function Elk() {} });
    await settle();
    const text = dom.window.document.getElementById("diff-architecture")?.textContent ?? "";
    assert.match(text, /could not load runtime-diagram\.js, so/);
    assert.ok(!text.includes("elk.js"));
  });

  it("draws the diagrams when the scripts are there", async function () {
    this.timeout(20_000);
    const { dom, errors } = open({}, ["elk.js", "runtime-diagram.js"]);
    assert.deepStrictEqual(errors, []);
    const holder = dom.window.document.getElementById("diff-architecture");
    for (let i = 0; i < 300 && !holder?.querySelector("svg"); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(holder?.querySelector("svg"), "the architecture map is drawn");
    assert.ok(!(holder?.textContent ?? "").includes("could not load"));
  });
});

(built ? describe : describe.skip)("a page without a #root that cannot load its shared script", () => {
  it("adds the message ahead of what the host rendered, not over it", () => {
    const dom = new JSDOM("<body><h1>Kept</h1><table><tr><td>row</td></tr></table></body>", { runScripts: "outside-only" });
    const win = dom.window as unknown as { eval(code: string): unknown };
    assert.throws(() => win.eval(fs.readFileSync(path.join(out, "architecture.js"), "utf8")), /could not load/);
    const body = dom.window.document.body;
    assert.match(body.firstElementChild?.textContent ?? "", /^Bynk: this view could not load/);
    assert.strictEqual(body.querySelector("h1")?.textContent, "Kept");
    assert.strictEqual(body.querySelectorAll("td").length, 1);
  });
});
