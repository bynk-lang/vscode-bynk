// #220, slice 2 of the domain model diagram: the builder (DomainModel → structure IR), its
// layout, and the page (jsdom). Pure but for the page; the real answer is the fixture
// slice 1 captured from the pinned server (test/fixtures/type-model.json).

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { drawStructure } from "../../src/diagram/structure/draw";
import { acceptedAfterFold, ids, LINE_WIDTH, needsConfirmation, MAX_LINES, toDomainDiagram, TYPE_CAP, visibleTypeCount } from "../../src/diagram/structure/domain";
import type { StructDiagram, StructNode } from "../../src/diagram/structure/ir";
import { layoutStructure } from "../../src/diagram/structure/layout";
import { fixedMeasurer } from "../../src/diagram/measure";
import { parseTypeModel, type DomainModel } from "../../src/domainModelCore";
import { setupDom, settle, HOSTILE, type Dom } from "./domHarness";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
const REAL: unknown = JSON.parse(fs.readFileSync(path.join(FIX, "type-model.json"), "utf8"));
function modelOf(raw: unknown): DomainModel {
  const r = parseTypeModel(raw);
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.model;
}
const REAL_MODEL = modelOf(REAL);

const all = (d: StructDiagram): StructNode[] => {
  const out: StructNode[] = [];
  const walk = (ns: StructNode[]): void => {
    for (const n of ns) {
      out.push(n);
      walk(n.children);
    }
  };
  walk(d.nodes);
  return out;
};
const node = (d: StructDiagram, id: string): StructNode | undefined => all(d).find((n) => n.ref.id === id);
const edgeKeys = (d: StructDiagram): string[] => d.edges.map((e) => `${e.source}->${e.target}${e.label ? `[${e.label}]` : ""}`);
const open = (...units: string[]) => ({ expanded: new Set(units) });

const range = { start: { line: 0, character: 0 }, end: { line: 0, character: 4 } };
/** A hand-built answer entry. */
function entry(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const i = id.lastIndexOf(".");
  return { id, unit: id.slice(0, i), name: id.slice(i + 1), kind: "record", fields: [], variants: [], references: [], boundary: { wire: false, store: [] }, loc: { uri: "file:///p/a.bynk", range }, extent: { uri: "file:///p/a.bynk", range }, ...over };
}
const answer = (...types: Record<string, unknown>[]) => ({ types, units: [...new Set(types.map((t) => t.unit))] });

describe("the domain model as a structure diagram (#220)", () => {
  it("opens folded: a group per unit that says what it holds, and no boxes", () => {
    const d = toDomainDiagram(REAL_MODEL, open());
    assert.deepStrictEqual(d.nodes.map((n) => [n.ref.id, n.kind, n.stereotype, n.detail, n.expandable, n.expanded, n.children.length]), [
      ["u:shop.catalog", "unit", null, "1 type · 1 on the wire", true, false, 0],
      ["u:shop.orders", "unit", null, "9 types · 5 on the wire", true, false, 0],
    ]);
  });

  it("between folded units the edges are lifted and counted, and an edge inside one unit is not drawn", () => {
    assert.deepStrictEqual(edgeKeys(toDomainDiagram(REAL_MODEL, open())), ["u:shop.orders->u:shop.catalog[×2]"]);
  });

  it("an open unit holds a box per type, in the model's order, with its stereotype", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.orders"));
    const orders = node(d, "u:shop.orders")!;
    assert.strictEqual(orders.expanded, true);
    assert.deepStrictEqual(orders.children.map((c) => [c.name, c.kind, c.stereotype]), [
      ["Age", "refined", "refined"], ["Box", "record", "record"], ["CartChanged", "record", "record"], ["Lines", "refined", "refined"],
      ["Order", "record", "record"], ["OrderId", "alias", "alias"], ["State", "sum", "sum"], ["Token", "opaque", "opaque"], ["Unused", "record", "record"],
    ]);
  });

  it("with both units open the edges run between the boxes, once each, and a self-reference is no edge", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.catalog", "shop.orders"));
    assert.deepStrictEqual([...edgeKeys(d)].sort(), [
      "t:shop.orders.CartChanged->t:shop.orders.Order",
      "t:shop.orders.Order->t:shop.catalog.Line",
      "t:shop.orders.Order->t:shop.orders.Box",
      "t:shop.orders.Order->t:shop.orders.Lines",
      "t:shop.orders.Order->t:shop.orders.OrderId",
      "t:shop.orders.State->t:shop.catalog.Line",
    ]);
    assert.ok(!edgeKeys(d).some((k) => k === "t:shop.orders.Order->t:shop.orders.Order"));
    assert.ok(d.edges.every((e) => e.kind === "has" && e.label === null), "no counts between open boxes");
    assert.match(node(d, "t:shop.orders.Order")!.note!, /References itself\./);
  });

  it("one open and one folded: the edge ends at the box and at the unit, counted", () => {
    assert.deepStrictEqual(edgeKeys(toDomainDiagram(REAL_MODEL, open("shop.orders"))).filter((k) => k.includes("shop.catalog")), [
      "t:shop.orders.Order->u:shop.catalog", "t:shop.orders.State->u:shop.catalog",
    ]);
  });

  it("a record's compartment is its fields as written, a defaulted one marked; a sum's is its variants", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.orders"));
    assert.deepStrictEqual(node(d, "t:shop.orders.Order")!.items!.map((i) => i.text), ["id: OrderId", "lines: Lines", "next: Option[Order]", "box: Box[Line]"]);
    assert.deepStrictEqual(node(d, "t:shop.orders.State")!.items!.map((i) => i.text), ["Placed(line: Line)", "Cancelled"]);
    const m = modelOf(answer(entry("a.D", { fields: [{ name: "n", type: "Int", default: true }] })));
    assert.deepStrictEqual(node(toDomainDiagram(m, open("a")), "t:a.D")!.items!.map((i) => i.text), ["n: Int = …"]);
  });

  it("refined, alias and opaque show their base and predicates; a refined collection its collection", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.orders"));
    const text = (id: string) => node(d, `t:shop.orders.${id}`)!.items!.map((i) => i.text);
    assert.deepStrictEqual(text("Age"), ["Int where Positive"]);
    assert.deepStrictEqual(text("Lines"), ["List[Line] where MaxLength(50)"]);
    assert.deepStrictEqual(text("OrderId"), ["= String"]);
    assert.deepStrictEqual(text("Token"), ["opaque String"]);
  });

  it("the boundary marks are words under the name and a heavier outline; an unmarked type has neither", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.orders", "shop.catalog"));
    const order = node(d, "t:shop.orders.Order")!;
    assert.strictEqual(order.detail, "wire · locked: event · stored");
    assert.strictEqual(order.marked, true);
    assert.match(order.note!, /Stored in Cart\.order\./);
    assert.match(order.note!, /Reached from a locked event/);
    const unused = node(d, "t:shop.orders.Unused")!;
    assert.strictEqual(unused.detail, null);
    assert.strictEqual(unused.marked, undefined);
    assert.strictEqual(node(d, "t:shop.orders.OrderId")!.note!.split("\n")[0], "An order's identifier.");
  });

  it("every box and compartment line opens the type's declaration; a unit has no source to open", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.orders"));
    const order = node(d, "t:shop.orders.Order")!;
    assert.strictEqual(order.ref.loc?.uri, "file:///PROJECT/src/shop/orders.bynk");
    assert.ok(order.items!.every((i) => i.ref.loc === order.ref.loc));
    assert.strictEqual(node(d, "u:shop.orders")!.ref.loc, null);
  });

  it("a long compartment is bounded and says how many it left out; a long line is clipped", () => {
    const fields = Array.from({ length: MAX_LINES + 4 }, (_, i) => ({ name: `f${i}`, type: i === 0 ? "X".repeat(200) : "Int", default: false }));
    const t = node(toDomainDiagram(modelOf(answer(entry("a.W", { fields }))), open("a")), "t:a.W")!;
    assert.strictEqual(t.items!.length, MAX_LINES + 1);
    assert.strictEqual(t.items![MAX_LINES].text, "… and 4 more");
    assert.strictEqual(t.items![MAX_LINES].ref.loc, null);
    assert.strictEqual(Array.from(t.items![0].text).length, LINE_WIDTH);
  });

  it("an unknown kind is drawn as a plain type with the server's word", () => {
    const t = node(toDomainDiagram(modelOf(answer(entry("a.N", { kind: "newkind" }))), open("a")), "t:a.N")!;
    assert.strictEqual(t.kind, "type");
    assert.strictEqual(t.stereotype, "newkind");
  });

  it("a unit with no type is a group that cannot be opened", () => {
    const m = modelOf({ types: [entry("a.B")], units: ["a", "empty"] });
    const empty = toDomainDiagram(m, open("empty")).nodes.find((n) => n.name === "empty")!;
    assert.deepStrictEqual([empty.detail, empty.expandable, empty.expanded], ["no types", false, false]);
  });

  it("counts what opening would draw", () => {
    assert.strictEqual(visibleTypeCount(REAL_MODEL, new Set()), 0);
    assert.strictEqual(visibleTypeCount(REAL_MODEL, new Set(["shop.orders"])), 9);
    assert.strictEqual(visibleTypeCount(REAL_MODEL, new Set(["shop.orders", "shop.catalog", "gone"])), 10);
  });

  it("asks once past the cap, and again only when a later opening goes well past what was accepted", () => {
    assert.strictEqual(needsConfirmation(TYPE_CAP, 0), false);
    assert.strictEqual(needsConfirmation(TYPE_CAP + 1, 0), true);
    // Accepted 200: 200 more of the same is fine, 1000 is not.
    assert.strictEqual(needsConfirmation(210, 200), false);
    assert.strictEqual(needsConfirmation(200 + TYPE_CAP, 200), false);
    assert.strictEqual(needsConfirmation(200 + TYPE_CAP + 1, 200), true);
    assert.strictEqual(needsConfirmation(1000, 200), true);
  });

  it("forgets what was accepted once the drawing is folded back within the cap", () => {
    assert.strictEqual(acceptedAfterFold(TYPE_CAP, 400), 0);
    assert.strictEqual(acceptedAfterFold(0, 400), 0);
    assert.strictEqual(acceptedAfterFold(TYPE_CAP + 1, 400), 400);
    assert.strictEqual(acceptedAfterFold(10, 0), 0);
  });

  it("ids are stable between builds, so a redraw keeps the picture", () => {
    assert.deepStrictEqual(JSON.stringify(toDomainDiagram(REAL_MODEL, open("shop.orders"))), JSON.stringify(toDomainDiagram(REAL_MODEL, open("shop.orders"))));
    assert.strictEqual(ids.edge("a", "b"), "has:a>b");
  });
});

describe("laying out and drawing the domain model (#220)", function () {
  this.timeout(20_000);
  let dom: Dom;
  afterEach(() => dom?.dispose());

  it("lays every box out top to bottom, edges routed, with no overlap of siblings", async () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.catalog", "shop.orders"));
    const scene = await layoutStructure(d, fixedMeasurer(), { direction: "DOWN" });
    assert.strictEqual(scene.nodes.length, all(d).length);
    assert.strictEqual(scene.edges.length, d.edges.length);
    assert.ok(scene.edges.every((e) => e.points.length >= 2));
    const siblings = scene.nodes.filter((p) => p.depth === 1);
    for (const a of siblings) {
      for (const b of siblings) {
        if (a === b) continue;
        const apart = a.box.x + a.box.w <= b.box.x || b.box.x + b.box.w <= a.box.x || a.box.y + a.box.h <= b.box.y || b.box.y + b.box.h <= a.box.y;
        assert.ok(apart, `${a.node.name} and ${b.node.name} overlap`);
      }
    }
  });

  it("draws with the engine: class boxes, has edges, and a name that is markup stays text", async () => {
    dom = setupDom();
    const hostile = modelOf(answer(entry(`a.${HOSTILE}`, { name: HOSTILE, fields: [{ name: HOSTILE, type: HOSTILE, default: false }], doc: HOSTILE }), entry("a.B", { references: [`a.${HOSTILE}`] })));
    const d = toDomainDiagram(hostile, open("a"));
    const scene = await layoutStructure(d, fixedMeasurer(), { direction: "DOWN" });
    const drawing = drawStructure(scene, { title: "Domain model", fontFamily: "sans-serif" });
    const body = drawing.body;
    assert.ok(body.querySelector(".bynk-snode--record"));
    assert.ok(body.querySelector(".bynk-sedge--has"));
    assert.strictEqual(body.querySelectorAll("img, script, foreignObject").length, 0);
    assert.ok(body.textContent?.includes("<img"), "the markup is there as text");
    assert.ok(drawing.body.querySelector(".bynk-sedge--has")?.getAttribute("aria-label")?.includes(" has "));
  });
});

describe("the domain model page (jsdom, #220)", function () {
  this.timeout(30_000);
  let dom: Dom;
  const drawn = async (): Promise<void> => {
    for (let i = 0; i < 300; i++) {
      if (dom.root.querySelector("svg.bynk-struct[role=group]") || dom.root.querySelector(".bynk-notice") || dom.root.querySelector("p")) return;
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  const start = async (payload: unknown): Promise<void> => {
    dom = setupDom({ __BYNK_DOMAIN_MODEL__: payload });
    dom.load("domain");
    await settle();
    await drawn();
  };
  const q = (sel: string): Element | null => dom.root.querySelector(sel);
  const click = (el: Element): void => void el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
  const until = async (cond: () => unknown): Promise<void> => {
    for (let i = 0; i < 300 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  };
  afterEach(() => dom?.dispose());

  it("opens folded, with the legend and the toolbar, and no Mermaid button yet", async () => {
    await start({ kind: "answer", answer: REAL });
    assert.ok(q('[data-bynk-ref="u:shop.orders"].bynk-snode--unit'));
    assert.ok(!q(".bynk-snode--record"), "nothing is open");
    assert.match(q(".bynk-legend")?.textContent ?? "", /wire: .*locked: .*stored: /s);
    assert.ok(q('[data-bynk-ref="has:u:shop.orders>u:shop.catalog"]'));
    assert.ok(!dom.document.getElementById("bynk-copy-mermaid"), "Copy as Mermaid arrives with the export slice");
  });

  it("opens a unit from its toggle and draws its types with their compartments and marks", async () => {
    await start({ kind: "answer", answer: REAL });
    click(q('[data-bynk-fold-toggle="u:shop.orders"]') as Element);
    await until(() => q('[data-bynk-ref="t:shop.orders.Order"]'));
    const order = q('[data-bynk-ref="t:shop.orders.Order"]');
    assert.ok(order);
    assert.match(order!.getAttribute("aria-label") ?? "", /«record» Order, wire · locked: event · stored/);
    assert.ok(q('[data-bynk-ref="t:shop.orders.Order"].bynk-marked') ?? order!.classList.contains("bynk-marked"));
    assert.ok(dom.root.textContent?.includes("lines: Lines"));
    assert.strictEqual(q('[data-bynk-foldable="u:shop.orders"]')?.getAttribute("aria-expanded"), "true");
  });

  it("clicking a type opens its declaration", async () => {
    await start({ kind: "answer", answer: REAL });
    click(q('[data-bynk-fold-toggle="u:shop.orders"]') as Element);
    await until(() => q('[data-bynk-ref="t:shop.orders.Order"]'));
    click(q('[data-bynk-ref="t:shop.orders.Order"]') as Element);
    const last = dom.posted.slice(-1)[0] as { type: string; uri: string };
    assert.strictEqual(last.type, "reveal");
    assert.strictEqual(last.uri, "file:///PROJECT/src/shop/orders.bynk");
  });

  it("keeps a unit open across a live update", async () => {
    await start({ kind: "answer", answer: REAL });
    click(q('[data-bynk-fold-toggle="u:shop.orders"]') as Element);
    await until(() => q('[data-bynk-ref="t:shop.orders.Order"]'));
    dom.post({ type: "update", payload: { kind: "answer", answer: REAL }, view: { target: { uri: "file:///a.bynk" }, followsCursor: false } });
    await settle();
    await until(() => q('[data-bynk-ref="t:shop.orders.Order"]'));
    assert.strictEqual(q('[data-bynk-foldable="u:shop.orders"]')?.getAttribute("aria-expanded"), "true");
  });

  it("says why there is nothing to draw: a notice from the host, an unreadable answer, an empty project", async () => {
    await start({ kind: "notice", message: "needs a newer bynk" });
    assert.strictEqual(q(".bynk-notice")?.textContent, "needs a newer bynk");
    dom.dispose();
    await start({ kind: "answer", answer: { types: "no" } });
    assert.match(q(".bynk-notice")?.textContent ?? "", /could not be read/);
    dom.dispose();
    await start({ kind: "answer", answer: { types: [], units: [] } });
    assert.strictEqual(q("p")?.textContent, "This project declares no types.");
    dom.dispose();
    await start(null);
    assert.strictEqual(q(".bynk-notice")?.textContent, "No domain model for this project.");
  });

  it("takes the minimap away when the diagram turns into a message", async () => {
    await start({ kind: "answer", answer: REAL });
    assert.strictEqual(dom.document.querySelectorAll(".bynk-minimap").length, 1);
    dom.post({ type: "update", payload: { kind: "notice", message: "gone" }, view: { target: { uri: "file:///a.bynk" }, followsCursor: false } });
    await settle();
    await until(() => q(".bynk-notice"));
    assert.strictEqual(dom.document.querySelectorAll(".bynk-minimap").length, 0);
    dom.post({ type: "update", payload: { kind: "answer", answer: { types: [], units: [] } }, view: { target: { uri: "file:///a.bynk" }, followsCursor: false } });
    await settle();
    await until(() => q("p")?.textContent === "This project declares no types.");
    assert.strictEqual(dom.document.querySelectorAll(".bynk-minimap").length, 0);
    dom.post({ type: "update", payload: { kind: "answer", answer: REAL }, view: { target: { uri: "file:///a.bynk" }, followsCursor: false } });
    await settle();
    await until(() => q("svg.bynk-struct[role=group]"));
    assert.strictEqual(dom.document.querySelectorAll(".bynk-minimap").length, 1, "the next drawing puts it back, once");
  });

  it("renders a name that is markup as text, never as elements", async () => {
    await start({ kind: "notice", message: HOSTILE });
    assert.strictEqual(dom.root.querySelectorAll("img, script").length, 0);
    dom.dispose();
    await start({ kind: "answer", answer: answer(entry(`a.${HOSTILE}`, { name: HOSTILE, doc: HOSTILE })) });
    click(q('[data-bynk-fold-toggle="u:a"]') as Element);
    await until(() => dom.root.textContent?.includes("<img"));
    assert.strictEqual(dom.root.querySelectorAll("img, script").length, 0);
    assert.ok(dom.root.textContent?.includes("<img"));
  });

  it("asks before drawing more types than the cap, and draws them when told to", async () => {
    const many = Array.from({ length: TYPE_CAP + 5 }, (_, i) => entry(`big.T${String(i).padStart(4, "0")}`));
    await start({ kind: "answer", answer: answer(...many) });
    click(q('[data-bynk-fold-toggle="u:big"]') as Element);
    await until(() => q(".bynk-notice + button"));
    assert.match(dom.root.textContent ?? "", new RegExp(`would draw ${TYPE_CAP + 5} types`));
    assert.ok(!q(".bynk-snode--record"), "nothing was drawn");
    const buttons = [...dom.root.querySelectorAll("button")].filter((b) => b.textContent?.startsWith("Draw "));
    assert.strictEqual(buttons.length, 1);
    click(buttons[0]);
    await until(() => q(".bynk-snode--record"));
    assert.ok(q(".bynk-snode--record"));
    assert.ok(![...dom.root.querySelectorAll("button")].some((b) => b.textContent?.startsWith("Draw ")), "the question is gone");
  });

  it("asks again when a later opening goes well past what the reader accepted, and again after folding back", async () => {
    const unit = (name: string, n: number) => Array.from({ length: n }, (_, i) => entry(`${name}.T${String(i).padStart(4, "0")}`));
    await start({ kind: "answer", answer: answer(...unit("a", 100), ...unit("b", 100), ...unit("c", 400)) });
    const toggle = (u: string) => click(q(`[data-bynk-fold-toggle="u:${u}"]`) as Element);
    const asks = (): boolean => !![...dom.root.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Draw "));
    const accept = async (): Promise<void> => {
      click([...dom.root.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Draw ")) as Element);
      await until(() => !asks());
    };
    toggle("a");
    await until(() => q('[data-bynk-foldable="u:a"][aria-expanded="true"]'));
    assert.ok(!asks(), "100 types need no asking");
    toggle("b");
    await until(asks);
    assert.ok(asks(), "200 types do");
    await accept();
    await until(() => q('[data-bynk-foldable="u:b"][aria-expanded="true"]'));
    toggle("c");
    await until(asks);
    assert.ok(asks(), "600 types go well past the 200 accepted, so it asks again");
    click([...dom.root.querySelectorAll("button")].find((b) => b.textContent === "Cancel") as Element);
    await until(() => !asks());
    // Fold back to 100 types: what was accepted is forgotten, so 200 asks again.
    toggle("b");
    await until(() => q('[data-bynk-foldable="u:b"][aria-expanded="false"]'));
    toggle("b");
    await until(asks);
    assert.ok(asks(), "after folding back within the cap, 200 types ask again");
  });

  it("Cancel leaves the unit folded", async () => {
    const many = Array.from({ length: TYPE_CAP + 1 }, (_, i) => entry(`big.T${String(i).padStart(4, "0")}`));
    await start({ kind: "answer", answer: answer(...many) });
    click(q('[data-bynk-fold-toggle="u:big"]') as Element);
    await until(() => q(".bynk-notice + button"));
    click([...dom.root.querySelectorAll("button")].find((b) => b.textContent === "Cancel") as Element);
    await settle();
    await until(() => !q(".bynk-notice + button"));
    assert.ok(!q(".bynk-snode--record"));
    assert.strictEqual(q('[data-bynk-foldable="u:big"]')?.getAttribute("aria-expanded"), "false");
  });

  it("says what the answer left out", async () => {
    await start({ kind: "answer", answer: { types: [entry("a.B"), { id: "x" }], units: ["a"] } });
    assert.match(dom.root.textContent ?? "", /1 entries of the server's answer were not types/);
  });
});
