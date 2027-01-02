// Compare Model's sequence diagrams and stored fields: which handlers differ and how the
// page says it, and the marks on the diagrams drawn before and after.

import * as assert from "assert";

import { toSequenceDiagram } from "../../src/diagram/sequence/adapter";
import { markSequences } from "../../src/diagram/sequence/diff";
import { diffSnapshots, type ModelSnapshot } from "../../src/modelDiffCore";
import { buildGraphs } from "../../src/modelDiffGraphCore";
import { renderModelDiffHtml } from "../../src/modelDiffHtml";
import { diffSequences, diffStored, readStoredFields, sequenceKey, type HandlerSequence } from "../../src/sequenceDiffCore";
import type { ArchModel } from "../../src/webview/architectureTypes";
import type { SequenceModel } from "../../src/webview/types";
import { setupDom, settle } from "./domHarness";

const R = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 4 } });

/** `api` making `calls` (`Clock.now()`), the ones after `|` in a branch nested `depth` deep. */
function model(calls: string[], opts: { line?: number; guard?: string; nested?: string[]; depth?: number } = {}): SequenceModel {
  const { line = 0, guard = "ready", nested = [], depth = 1 } = opts;
  const names = ["Clock", "Logger", "Mail"];
  const all = [...calls, ...nested];
  const last = depth - 1;
  const ids = nested.map((_, i) => calls.length + 1 + i);
  return {
    participants: [
      { id: 0, kind: "Actor", name: "Visitor", range: R(line) },
      { id: 1, kind: "Entry", name: "api", range: null },
      ...names.map((name, i) => ({ id: i + 2, kind: "Capability" as const, name, range: R(line) })),
    ],
    messages: [
      { from: 0, to: 1, kind: "Call", label: "GET /", range: R(line), block: null },
      ...all.map((c, i) => {
        const [who, label] = c.split(".");
        return { from: 1, to: names.indexOf(who) + 2, kind: "Call" as const, label, head: label.replace(/\(.*/, ""), range: R(line + i + 1), block: i < calls.length ? null : last };
      }),
    ],
    blocks: nested.length === 0 ? [] : Array.from({ length: depth }, (_, id) => ({
      id, kind: "If" as const, range: R(line + 9), parent: id === 0 ? null : id - 1, parentBranch: id === 0 ? null : 0,
      branches: [{ label: guard, messageIds: ids, reply: null }, { label: "else", messageIds: [], reply: "NotFound" }],
    })),
    trigger: { kind: "Request", label: "GET /" } as SequenceModel["trigger"],
  };
}
const side = (key: string, m: SequenceModel): Record<string, HandlerSequence> => ({ [key]: { model: m, loc: { uri: "file:///w/a.bynk", range: R(1) } } });
const detail = (b: SequenceModel, a: SequenceModel): string | undefined => diffSequences(side("h", b), side("h", a))[0]?.entry.detail;

describe("compare model: which handlers do something else", () => {
  it("says nothing of a handler that only moved", () => {
    assert.strictEqual(detail(model(["Clock.now()"]), model(["Clock.now()"], { line: 40 })), undefined);
  });

  it("names the calls gained and lost, and tells a new order from new branches", () => {
    assert.strictEqual(detail(model(["Clock.now()"]), model(["Clock.now()", "Mail.send(a)"])), "+Mail.send");
    assert.strictEqual(detail(model(["Clock.now()"]), model(["Mail.send(a)"])), "+Mail.send, −Clock.now");
    assert.strictEqual(detail(model(["Clock.now()", "Mail.send(a)"]), model(["Mail.send(a)", "Clock.now()"])), "the same calls in another order");
    assert.match(detail(model([], { nested: ["Clock.now()"] }), model([], { nested: ["Clock.now()"], guard: "open" })) ?? "", /^the same calls in the same order/);
  });

  it("lists handlers that call something else first, and leaves added and removed ones out", () => {
    const before = { ...side("a", model(["Mail.send(a)"])), ...side("b", model(["Clock.now()"])), ...side("gone", model([])) };
    const after = { ...side("a", model(["Mail.send(b)"])), ...side("b", model([])), ...side("new", model([])) };
    assert.deepStrictEqual(diffSequences(before, after).map((p) => p.key), ["b", "a"]);
  });

  it("knows a route by its method and path, in a file the server escapes differently", () => {
    const arch = { nodes: [{ name: "shop", services: [{ name: "api", loc: { uri: "file:///w/@x/a.bynk", range: R(0) } }], agents: [] }], edges: [] } as unknown as ArchModel;
    assert.strictEqual(sequenceKey(arch, "file:///w/%40x/a.bynk", "api", "call", model([])), "shop.api: GET /");
    assert.strictEqual(sequenceKey(arch, "file:///w/%40x/a.bynk", "api", "call tick", { ...model([]), trigger: undefined }), "shop.api: call tick");
  });
});

describe("compare model: stored fields", () => {
  const field = (name: string, kind: string, type: string, paths: Array<[string, string]> = []) => ({ name, kind, type, refinement: "", paths: paths.map(([path, t]) => ({ path, type: t })) });
  const read = (...declared: unknown[]) => readStoredFields({ declared, declaredStatus: "known" })!;

  it("reports fields added, removed and stored in another shape", () => {
    const loc = { uri: "file:///w/a.bynk", range: R(1) };
    const out = diffStored(
      "shop.Order",
      read(field("note", "Cell", "String"), field("old", "Set", "String"), field("seats", "Map", "A", [["seats#1", "A"], ["seats#1.by", "B"]]), field("same", "Cell", "Int")),
      read(field("note", "Cell", "Int"), field("new", "Map", "String"), field("seats", "Map", "A2", [["seats#1", "A"], ["seats#1.by", "B"], ["seats#1.at?", "C"], ["seats#1.at?.x", "D"]]), field("same", "Cell", "Int")),
      loc,
    );
    assert.deepStrictEqual(out.map((e) => `${e.change} ${e.name} | ${e.detail}`), [
      "changed shop.Order: note | String → Int",
      "added shop.Order: new | Map",
      "changed shop.Order: seats | stored differently at seats.at",
      "removed shop.Order: old | Set",
    ]);
    assert.strictEqual(out[3].loc, null, "a removed field has no source to open");
  });

  it("knows nothing of an agent whose file does not parse, or an answer of another shape", () => {
    assert.strictEqual(readStoredFields({ declared: [], declaredStatus: "unknown" }), undefined);
    for (const bad of [null, {}, { declared: [{ name: 1 }] }]) assert.strictEqual(readStoredFields(bad), undefined);
  });
});

describe("compare model: the diagrams before and after", () => {
  const marks = (b: SequenceModel, a: SequenceModel) => {
    const [db, da] = [toSequenceDiagram(b), toSequenceDiagram(a)];
    const m = markSequences(db, da);
    return { before: [...m.before], after: [...m.after], db, da };
  };

  it("marks a step gained, lost and changed, each with its sign", () => {
    const m = marks(model(["Clock.now()", "Mail.send(a)"]), model(["Logger.info(x)", "Mail.send(b)"]));
    assert.deepStrictEqual(m.before, [["m2", "changed"], ["m1", "removed"]]);
    assert.deepStrictEqual(m.after, [["m1", "added"], ["m2", "changed"]]);
    const labels = m.da.events.flatMap((e) => (e.type === "message" && e.label ? [e.label] : []));
    assert.deepStrictEqual(labels.slice(1), ["+ info(x)", "~ send(b)"]);
  });

  it("marks nothing in two equal diagrams", () => {
    const m = marks(model(["Clock.now()"], { nested: ["Mail.send(a)"] }), model(["Clock.now()"], { line: 9, nested: ["Mail.send(a)"] }));
    assert.deepStrictEqual([m.before, m.after], [[], []]);
  });

  const page = async () => {
    const snap = (m: SequenceModel): ModelSnapshot => ({ architecture: { nodes: [], edges: [] }, contracts: null, agents: {}, sequences: side("shop.api: <GET> /", m) });
    // Nested deeper than the diagram folds by default, so the new call would start hidden.
    const [b, a] = [snap(model([], { nested: ["Clock.now()"], depth: 4 })), snap(model([], { nested: ["Clock.now()", "Mail.send(a)"], depth: 4 }))];
    const graphs = { ...buildGraphs(b, a), linked: true };
    const html = renderModelDiffHtml(diffSnapshots(b, a), { against: "main", nonce: "N", cspSource: "csp", graphs, scriptUri: "x.js" });
    const dom = setupDom({ __BYNK_MODEL_DIFF__: graphs });
    document.body.insertAdjacentHTML("beforeend", /<section id="sequences">.*?<\/section>/s.exec(html)![0]);
    dom.load("model-diff");
    await settle();
    return { html, dom, row: document.querySelector("details")! };
  };

  it("draws a handler when its row opens, with a hidden difference unfolded, and switches side", async () => {
    const { html, dom, row } = await page();
    try {
      assert.ok(html.includes("shop.api: &lt;GET&gt; /"), "the name is escaped");
      assert.strictEqual(row.querySelector("svg"), null, "nothing is drawn before it is opened");
      row.open = true;
      row.dispatchEvent(new dom.window.Event("toggle"));
      assert.match(row.querySelector(".bynk-diff-added")?.textContent ?? "", /\+ send/);
      const before = row.querySelector<HTMLElement>('[data-side="before"]')!;
      before.click();
      assert.strictEqual(before.getAttribute("aria-pressed"), "true");
      assert.strictEqual(row.querySelector(".bynk-diff-added"), null);
      assert.ok(row.querySelector("svg"), "the earlier diagram is drawn");
    } finally {
      dom.dispose();
    }
  });
});
