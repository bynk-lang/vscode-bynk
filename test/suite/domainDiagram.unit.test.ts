// #220, slice 2 of the domain model diagram: the builder (DomainModel → structure IR), its
// layout, and the page (jsdom). Pure but for the page; the real answer is the fixture
// slice 1 captured from the pinned server (test/fixtures/type-model.json).

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { drawStructure } from "../../src/diagram/structure/draw";
import { accessibleName, acceptedAfterFold, ids, LINE_WIDTH, listOf, needsConfirmation, MAX_LINES, toDomainDiagram, TYPE_CAP, visibleTypeCount } from "../../src/diagram/structure/domain";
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
      ["u:shop.catalog", "unit", "commons", "1 type · 1 on the wire", true, false, 0],
      ["u:shop.orders", "unit", "context", "9 types · 5 on the wire", true, false, 0],
    ]);
  });

  it("between folded units the edges are lifted and counted, and an edge inside one unit is not drawn", () => {
    assert.deepStrictEqual(edgeKeys(toDomainDiagram(REAL_MODEL, open())), ["u:shop.orders->u:shop.catalog[×3]"]);
  });

  it("an open unit holds a box per type, in the model's order, with its stereotype", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.orders"));
    const orders = node(d, "u:shop.orders")!;
    assert.strictEqual(orders.expanded, true);
    assert.deepStrictEqual(orders.children.map((c) => [c.name, c.kind, c.stereotype]), [
      ["Age", "refined", "refined"], ["Box[T]", "record", "record"], ["CartChanged", "record", "event"], ["Lines", "refined", "refined"],
      ["Order", "record", "record"], ["OrderId", "alias", "alias"], ["State", "sum", "sum"], ["Token", "opaque", "opaque"], ["Unused", "record", "record"],
    ]);
  });

  it("with both units open the edges run between the boxes, once each, and a self-reference is no edge", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.catalog", "shop.orders"));
    assert.deepStrictEqual([...edgeKeys(d)].sort(), [
      "t:shop.orders.CartChanged->t:shop.orders.Order[order: 1]",
      "t:shop.orders.Lines->t:shop.catalog.Line[elements: 0..*]",
      "t:shop.orders.Order->t:shop.catalog.Line[box: 1 of Box]",
      "t:shop.orders.Order->t:shop.orders.Box[box: 1]",
      "t:shop.orders.Order->t:shop.orders.Lines[lines: 1]",
      "t:shop.orders.Order->t:shop.orders.OrderId[id: 1]",
      "t:shop.orders.State->t:shop.catalog.Line[line: 1]",
    ]);
    assert.ok(!edgeKeys(d).some((k) => k === "t:shop.orders.Order->t:shop.orders.Order"));
    assert.ok(d.edges.every((e) => e.kind === "has" && !String(e.label).startsWith("×")), "no counts between open boxes, only the field and its multiplicity");
    assert.match(node(d, "t:shop.orders.Order")!.note!, /References itself\./);
  });

  it("one open and one folded: the edge ends at the box and at the unit, counted", () => {
    assert.deepStrictEqual(edgeKeys(toDomainDiagram(REAL_MODEL, open("shop.orders"))).filter((k) => k.includes("shop.catalog")), [
      "t:shop.orders.Lines->u:shop.catalog", "t:shop.orders.Order->u:shop.catalog", "t:shop.orders.State->u:shop.catalog",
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
    assert.deepStrictEqual(order.boundaryMarks, ["wire", "locked", "stored"]);
    assert.match(order.note!, /Stored in Cart\.order\./);
    assert.match(order.note!, /Reaches a wire contract through event shop\.orders\.CartChanged/);
    assert.match(order.note!, /Locked by event shop\.orders\.CartChanged and agent shop\.orders\.Cart, so bynk\.schema\.lock pins it/);
    const bare = modelOf(answer(entry("a.W", { boundary: { wire: true, locked: "event", store: [] } })));
    assert.match(node(toDomainDiagram(bare, open("a")), "t:a.W")!.note!, /Reaches a wire contract, directly[\s\S]*Reached from a locked event/, "a server that does not say why gets the plain sentences");
    const unused = node(d, "t:shop.orders.Unused")!;
    assert.strictEqual(unused.detail, null);
    assert.strictEqual(unused.marked, undefined);
    assert.strictEqual(unused.boundaryMarks, undefined);
    assert.strictEqual(node(d, "t:shop.orders.OrderId")!.note!.split("\n")[0], "An order's identifier.");
  });

  it("every box and compartment line opens the type's declaration; a unit has no source to open", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.orders"));
    const order = node(d, "t:shop.orders.Order")!;
    assert.strictEqual(order.ref.loc?.uri, "file:///PROJECT/src/shop/orders.bynk");
    // Each line leads to its own field in the same file (bynk v0.908.10 says where each one is).
    assert.ok(order.items!.every((i) => i.ref.loc?.uri === order.ref.loc?.uri));
    const fields = REAL_MODEL.types.get("shop.orders.Order")!.fields;
    assert.ok(fields.every((f) => f.range));
    assert.deepStrictEqual(order.items!.map((i) => i.ref.loc?.range), fields.map((f) => f.range));
    const state = node(d, "t:shop.orders.State")!;
    assert.deepStrictEqual(state.items!.map((i) => i.ref.loc?.range), REAL_MODEL.types.get("shop.orders.State")!.variants.map((v) => v.range));
    assert.strictEqual(node(d, "u:shop.orders")!.ref.loc, null);
  });

  it("a line falls back to its type's place where the server gives no range", () => {
    const t = modelOf(answer(entry("a.R", { fields: [{ name: "x", type: "Int", default: false }] })));
    const n = node(toDomainDiagram(t, open("a")), "t:a.R")!;
    assert.strictEqual(n.items![0].ref.loc, n.ref.loc);
  });

  it("names a generic type with its parameters and bounds, and a plain one by its name", () => {
    const m = modelOf(answer(entry("a.Box", { typeParams: [{ name: "T", bounds: [] }] }), entry("a.Cache", { typeParams: [{ name: "K", bounds: ["Hash", "Eq"] }, { name: "V", bounds: [] }] }), entry("a.Plain")));
    const d = toDomainDiagram(m, open("a"));
    assert.deepStrictEqual(["t:a.Box", "t:a.Cache", "t:a.Plain"].map((id) => node(d, id)!.name), ["Box[T]", "Cache[K: Hash + Eq, V]", "Plain"]);
    assert.match(node(d, "t:a.Cache")!.ariaLabel ?? "", /^Cache\[K: Hash \+ Eq, V\], record in a/);
  });

  it("shows an inline refinement on a variant's payload field too", () => {
    const m = modelOf(answer(entry("a.S", { kind: "sum", variants: [{ name: "Some", fields: [{ name: "lines", type: "List[Line]", default: false, where: ["MaxLength(9)"] }, { name: "n", type: "Int", default: false }] }, { name: "None", fields: [] }] })));
    assert.deepStrictEqual(node(toDomainDiagram(m, open("a")), "t:a.S")!.items!.map((i) => i.text), ["Some(lines: List[Line] where MaxLength(9), n: Int)", "None"]);
  });

  it("shows an inline field refinement on its line, one predicate per entry", () => {
    const m = modelOf(answer(entry("a.L", { fields: [{ name: "lines", type: "List[Line]", default: false, where: ["MinLength(1)", "MaxLength(100)"] }, { name: "n", type: "Int", default: true }] })));
    assert.deepStrictEqual(node(toDomainDiagram(m, open("a")), "t:a.L")!.items!.map((i) => i.text), ["lines: List[Line] where MinLength(1), MaxLength(100)", "n: Int = …"]);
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

  it("uses optional unit kinds, event stereotypes and resolved field multiplicities", () => {
    const m = modelOf({
      units: ["shop.catalog", "shop.orders"],
      unitKinds: { "shop.catalog": "commons", "shop.orders": "context" },
      types: [
        entry("shop.orders.Order", {
          fields: [{ name: "lines", type: "List[Line]", default: false, targets: [{ id: "shop.catalog.Line", multiplicity: "many" }] }],
          references: ["shop.catalog.Line"],
        }),
        entry("shop.orders.CartChanged", { event: true }),
        entry("shop.catalog.Line"),
      ],
    });
    const d = toDomainDiagram(m, open("shop.catalog", "shop.orders"));
    assert.strictEqual(node(d, "u:shop.catalog")?.stereotype, "commons");
    assert.strictEqual(node(d, "u:shop.orders")?.stereotype, "context");
    assert.strictEqual(node(d, "t:shop.orders.CartChanged")?.stereotype, "event");
    assert.match(node(d, "t:shop.orders.CartChanged")?.ariaLabel ?? "", /CartChanged, event in shop\.orders/);
    assert.deepStrictEqual(d.edges.map((edge) => edge.label), ["lines: 0..*"]);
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

  it("keeps the soft cap at the measured 300 types (#327)", () => {
    assert.strictEqual(TYPE_CAP, 300);
    assert.strictEqual(needsConfirmation(300, 0), false);
    assert.strictEqual(needsConfirmation(301, 0), true);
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

  it("every box with a source offers its impact; its accessible name is a sentence", () => {
    const d = toDomainDiagram(REAL_MODEL, open("shop.orders", "shop.catalog"));
    assert.ok(all(d).filter((n) => n.kind === "record").every((n) => n.opens === true && n.openLabel === "Show the impact of"));
    assert.strictEqual(node(d, "t:shop.orders.Order")!.ariaLabel, "Order, record in shop.orders, 4 fields, wire, locked by event, stored in Cart.order");
    assert.strictEqual(node(d, "t:shop.orders.State")!.ariaLabel, "State, sum type in shop.orders, 2 variants");
    assert.strictEqual(node(d, "t:shop.orders.Age")!.ariaLabel, "Age, refined type in shop.orders");
    assert.strictEqual(node(d, "t:shop.orders.Unused")!.ariaLabel, "Unused, record in shop.orders, 1 field");
    assert.strictEqual(accessibleName(REAL_MODEL.types.get("shop.orders.CartChanged")!), "CartChanged, event in shop.orders, 1 field, wire, locked by event");
    const bare = modelOf(answer(entry("a.E", { loc: { uri: "https://x", range } })));
    assert.strictEqual(node(toDomainDiagram(bare, open("a")), "t:a.E")!.opens, false, "no source, no link");
    assert.strictEqual(accessibleName(modelOf(answer(entry("a.Z"))).types.get("a.Z")!), "Z, record in a, no fields");
  });

  it("lists the model as nested text: units, types, what they hold, their marks and what they mention", () => {
    const list = listOf(REAL_MODEL);
    assert.deepStrictEqual(list.map((u) => [u.unit, u.types.length]), [["shop.catalog", 1], ["shop.orders", 9]]);
    const order = list[1].types.find((t) => t.name === "Order")!;
    assert.deepStrictEqual([order.kind, order.marks, order.lines], ["record", ["wire via event shop.orders.CartChanged", "locked by event shop.orders.CartChanged and agent shop.orders.Cart", "stored in Cart.order"], ["id: OrderId", "lines: Lines", "next: Option[Order]", "box: Box[Line]"]]);
    assert.deepStrictEqual(order.mentions, ["shop.catalog.Line", "Box", "Lines", "OrderId"], "its own unit by name, another by id, and not itself");
    assert.strictEqual(order.loc?.uri, "file:///PROJECT/src/shop/orders.bynk");
    assert.deepStrictEqual(listOf(modelOf({ types: [entry("a.B")], units: ["a", "empty"] })).map((u) => u.types.length), [1, 0]);
  });

  it("a fixed-open view has every unit with types open and cannot fold them", () => {
    const d = toDomainDiagram(REAL_MODEL, { expanded: new Set(), fixedOpen: true });
    assert.deepStrictEqual(d.nodes.map((n) => [n.expanded, n.expandable, n.children.length > 0]), [[true, false, true], [true, false, true]]);
    const m = modelOf({ types: [entry("a.B")], units: ["a", "empty"] });
    const empty = toDomainDiagram(m, { expanded: new Set(), fixedOpen: true }).nodes.find((n) => n.name === "empty")!;
    assert.deepStrictEqual([empty.expanded, empty.expandable], [false, false]);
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

  it("opens folded, with the legend and the toolbar", async () => {
    await start({ kind: "answer", answer: REAL });
    assert.ok(q('[data-bynk-ref="u:shop.orders"].bynk-snode--unit'));
    assert.ok(!q(".bynk-snode--record"), "nothing is open");
    assert.match(q(".bynk-legend")?.textContent ?? "", /wire: .*locked: .*stored: /s);
    assert.ok(q('[data-bynk-ref="has:u:shop.orders>u:shop.catalog"]'));
    assert.ok(dom.document.getElementById("bynk-copy-mermaid"), "Copy as Mermaid");
  });

  it("opens a unit from its toggle and draws its types with their compartments and marks", async () => {
    await start({ kind: "answer", answer: REAL });
    click(q('[data-bynk-fold-toggle="u:shop.orders"]') as Element);
    await until(() => q('[data-bynk-ref="t:shop.orders.Order"]'));
    const order = q('[data-bynk-ref="t:shop.orders.Order"]');
    assert.ok(order);
    assert.match(order!.getAttribute("aria-label") ?? "", /^Order, record in shop\.orders, 4 fields, wire, locked by event, stored in Cart\.order$/);
    assert.ok(q('[data-bynk-ref="t:shop.orders.Order"].bynk-marked') ?? order!.classList.contains("bynk-marked"));
    assert.ok(dom.root.textContent?.includes("lines: Lines"));
    for (const mark of ["wire", "locked", "stored"]) {
      assert.ok(q(`[data-bynk-ref="t:shop.orders.Order"] .bynk-boundary-glyph--${mark}`), `${mark} glyph`);
    }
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

  it("clicking a field's line opens that field, not just the type (#327)", async () => {
    await start({ kind: "answer", answer: REAL });
    click(q('[data-bynk-fold-toggle="u:shop.orders"]') as Element);
    await until(() => q('[data-bynk-ref="t:shop.orders.Order"]'));
    const second = REAL_MODEL.types.get("shop.orders.Order")!.fields[1];
    const line = q('[data-bynk-ref="i:shop.orders.Order/1"]');
    assert.ok(line, "the compartment line is a target");
    click(line as Element);
    const last = dom.posted.slice(-1)[0] as { type: string; uri: string; range: unknown };
    assert.strictEqual(last.type, "reveal");
    assert.deepStrictEqual(last.range, second.range);
  });

  it("says when the server left types out (#327)", async () => {
    await start({ kind: "answer", answer: { ...(REAL as object), omitted: [{ id: "shop.orders.Gone", reason: "missing_location" }] } });
    assert.match(dom.root.textContent ?? "", /1 type was left out by the server/);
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
    const part = (2 * TYPE_CAP) / 3; // two of them pass the cap, one does not
    await start({ kind: "answer", answer: answer(...unit("a", part), ...unit("b", part), ...unit("c", 2 * TYPE_CAP)) });
    const toggle = (u: string) => click(q(`[data-bynk-fold-toggle="u:${u}"]`) as Element);
    const asks = (): boolean => !![...dom.root.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Draw "));
    const accept = async (): Promise<void> => {
      click([...dom.root.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Draw ")) as Element);
      await until(() => !asks());
    };
    toggle("a");
    await until(() => q('[data-bynk-foldable="u:a"][aria-expanded="true"]'));
    assert.ok(!asks(), "one part needs no asking");
    toggle("b");
    await until(asks);
    assert.ok(asks(), "two parts pass the cap, so it asks");
    await accept();
    await until(() => q('[data-bynk-foldable="u:b"][aria-expanded="true"]'));
    toggle("c");
    await until(asks);
    assert.ok(asks(), "far past what was accepted, so it asks again");
    click([...dom.root.querySelectorAll("button")].find((b) => b.textContent === "Cancel") as Element);
    await until(() => !asks());
    // Fold back to one part: what was accepted is forgotten, so two parts ask again.
    toggle("b");
    await until(() => q('[data-bynk-foldable="u:b"][aria-expanded="false"]'));
    toggle("b");
    await until(asks);
    assert.ok(asks(), "after folding back within the cap, two parts ask again");
  });

  const orders = "file:///PROJECT/src/shop/orders.bynk";
  const view = { target: { uri: "file:///a.bynk" }, followsCursor: false };
  const update = async (payload: unknown): Promise<void> => {
    dom.post({ type: "update", payload, view });
    await settle();
    await new Promise((r) => setTimeout(r, 30));
  };
  const has = (id: string): boolean => !!q(`[data-bynk-ref="${id}"]`);
  const press = (id: string): void => click(dom.document.getElementById(id) as Element);
  const selectValue = (id: string, value: string): void => {
    const el = dom.document.getElementById(id) as HTMLSelectElement;
    el.value = value;
    el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  };
  const key = (el: Element, k: string): void => void el.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: k, bubbles: true }));
  const openOrders = async (): Promise<void> => {
    click(q('[data-bynk-fold-toggle="u:shop.orders"]') as Element);
    await until(() => has("t:shop.orders.Order"));
  };

  it("has the filters above the diagram, none applied", async () => {
    await start({ kind: "answer", answer: REAL });
    assert.ok(q('[role=group][aria-label=Filters]'));
    for (const id of ["bynk-filter-boundary", "bynk-filter-wire", "bynk-filter-locked", "bynk-filter-stored"]) {
      assert.strictEqual(dom.document.getElementById(id)?.getAttribute("aria-pressed"), "false", id);
    }
    assert.strictEqual(q("#bynk-filter-units summary")?.textContent, "Units: all");
    assert.strictEqual(q("#bynk-filter-units")?.querySelectorAll("input[type=checkbox]:checked").length, 2);
    assert.strictEqual((q(".bynk-focus-row") as HTMLElement).hidden, true);
    assert.ok(!has("t:shop.orders.Order"), "still folded");
  });

  it("boundary types only shows the marked types, every unit open", async () => {
    await start({ kind: "answer", answer: REAL });
    press("bynk-filter-boundary");
    await until(() => has("t:shop.orders.Order"));
    assert.strictEqual(dom.document.getElementById("bynk-filter-boundary")?.getAttribute("aria-pressed"), "true");
    assert.ok(has("t:shop.catalog.Line") && has("t:shop.orders.CartChanged"));
    assert.ok(!has("t:shop.orders.Unused") && !has("t:shop.orders.State") && !has("t:shop.orders.Age"));
    assert.ok(!q("[data-bynk-fold-toggle]"), "a filtered view has no fold toggles");
  });

  it("a mark chip keeps the types with that mark; pressing it again lifts it", async () => {
    await start({ kind: "answer", answer: REAL });
    press("bynk-filter-stored");
    await until(() => has("t:shop.orders.Order"));
    assert.ok(!has("t:shop.orders.CartChanged"), "an event is wire and locked but not stored");
    press("bynk-filter-stored");
    await until(() => !!q('[data-bynk-fold-toggle="u:shop.orders"]'));
    assert.ok(!has("t:shop.orders.Order"), "back to folded");
  });

  it("a unit's checkbox filters by unit", async () => {
    await start({ kind: "answer", answer: REAL });
    const box = [...dom.root.querySelectorAll<HTMLInputElement>("#bynk-filter-units input")].find((b) => b.parentElement?.textContent?.includes("shop.catalog"))!;
    box.checked = false;
    box.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await until(() => has("t:shop.orders.Order"));
    assert.ok(!has("u:shop.catalog"));
    assert.strictEqual(q("#bynk-filter-units summary")?.textContent, "Units: 1 of 2");
  });

  it("F shows the neighbourhood of the selected type; hops and direction change it; Escape and Show all leave it", async () => {
    await start({ kind: "answer", answer: REAL });
    await openOrders();
    const state = q('[data-bynk-ref="t:shop.orders.State"]') as SVGElement;
    state.focus();
    key(state, "f");
    await until(() => !has("t:shop.orders.Order"));
    assert.strictEqual(q("#bynk-focus-label")?.textContent, "Neighbourhood of State:");
    assert.ok(has("t:shop.orders.State") && has("t:shop.catalog.Line"));
    assert.ok(!has("t:shop.orders.Unused"));
    selectValue("bynk-focus-hops", "2");
    await until(() => has("t:shop.orders.Order"));
    selectValue("bynk-focus-direction", "refs");
    await until(() => !has("t:shop.orders.Order"));
    assert.ok(has("t:shop.catalog.Line"), "State mentions Line");
    const line = q('[data-bynk-ref="t:shop.catalog.Line"]') as SVGElement;
    line.focus();
    key(line, "Escape");
    await until(() => (q(".bynk-focus-row") as HTMLElement).hidden);
    await until(() => has("t:shop.orders.Order"));
    assert.ok(has("t:shop.orders.Unused"), "back to the units the reader had open");
    // The button does the same for the selected type, and Show all leaves it.
    const order = q('[data-bynk-ref="t:shop.orders.Order"]') as SVGElement;
    order.focus();
    press("bynk-focus-selected");
    await until(() => !has("t:shop.orders.Unused"));
    assert.strictEqual(q("#bynk-focus-label")?.textContent, "Neighbourhood of Order:");
    press("bynk-focus-clear");
    await until(() => has("t:shop.orders.Unused"));
  });

  it("keeps the filters across a live update, and says so when the focused type is gone", async () => {
    await start({ kind: "answer", answer: REAL });
    press("bynk-filter-boundary");
    await until(() => has("t:shop.orders.Order"));
    await update({ kind: "answer", answer: REAL });
    assert.ok(has("t:shop.orders.Order") && !has("t:shop.orders.Unused"), "the filter survives");
    press("bynk-filter-boundary");
    await until(() => !!q('[data-bynk-fold-toggle="u:shop.orders"]'));
    await openOrders();
    const state = q('[data-bynk-ref="t:shop.orders.State"]') as SVGElement;
    state.focus();
    key(state, "f");
    await until(() => !has("t:shop.orders.Order"));
    const without = { ...(REAL as { types: { id: string }[]; units: string[] }), types: (REAL as { types: { id: string }[] }).types.filter((t) => t.id !== "shop.orders.State") };
    await update({ kind: "answer", answer: without });
    assert.match(dom.root.textContent ?? "", /The type you focused on is no longer declared, so every type is shown\./);
    // The layout is asynchronous: under load the notice shows before the redrawn types do.
    await until(() => has("t:shop.orders.Order"));
    assert.ok(has("t:shop.orders.Order"));
    assert.strictEqual((q(".bynk-focus-row") as HTMLElement).hidden, true);
  });

  it("opens on the neighbourhood of the type under the command's cursor, once per command", async () => {
    const stateAt = (REAL as { types: { id: string; extent: { range: { start: { line: number } } } }[] }).types.find((t) => t.id === "shop.orders.State")!.extent.range.start;
    const at = (seq: number) => ({ uri: orders, line: stateAt.line, character: 2, seq });
    await start({ kind: "answer", answer: REAL, at: at(1) });
    await until(() => has("t:shop.orders.State"));
    assert.strictEqual(q("#bynk-focus-label")?.textContent, "Neighbourhood of State:");
    assert.ok(!has("t:shop.orders.Unused"));
    press("bynk-focus-clear");
    await until(() => has("u:shop.orders") && !has("t:shop.orders.State"));
    await update({ kind: "answer", answer: REAL, at: at(1) });
    assert.ok(!has("t:shop.orders.State"), "a refresh does not take the reader back to the cursor");
    await update({ kind: "answer", answer: REAL, at: at(2) });
    await until(() => has("t:shop.orders.State"));
    assert.strictEqual(q("#bynk-focus-label")?.textContent, "Neighbourhood of State:");
  });

  it("the command's cursor clears the filters that would hide its type; outside every type it clears an earlier focus", async () => {
    const stateAt = (REAL as { types: { id: string; extent: { range: { start: { line: number } } } }[] }).types.find((t) => t.id === "shop.orders.State")!.extent.range.start;
    await start({ kind: "answer", answer: REAL });
    press("bynk-filter-stored");
    await until(() => has("t:shop.orders.Order"));
    assert.ok(!has("t:shop.orders.State"), "the mark filter hides State");
    await update({ kind: "answer", answer: REAL, at: { uri: orders, line: stateAt.line, character: 2, seq: 1 } });
    await until(() => has("t:shop.orders.State"));
    assert.strictEqual(dom.document.getElementById("bynk-filter-stored")?.getAttribute("aria-pressed"), "false");
    assert.strictEqual(q("#bynk-focus-label")?.textContent, "Neighbourhood of State:");
    await update({ kind: "answer", answer: REAL, at: { uri: orders, line: 0, character: 0, seq: 2 } });
    await until(() => (q(".bynk-focus-row") as HTMLElement).hidden);
    assert.ok(has("u:shop.orders"), "whole again");
  });

  it("a filter pressed while a fold is being asked about drops the question", async () => {
    const wire = entry("s.X", { boundary: { wire: true, store: [] } });
    const big = Array.from({ length: TYPE_CAP + 5 }, (_, i) => entry(`big.T${String(i).padStart(4, "0")}`));
    await start({ kind: "answer", answer: answer(...big, wire) });
    click(q('[data-bynk-fold-toggle="u:big"]') as Element);
    await until(() => dom.root.textContent?.includes("Opening big would draw"));
    press("bynk-filter-boundary");
    await until(() => has("t:s.X"));
    assert.ok(!dom.root.textContent?.includes("Opening big would draw"), "no stale question");
    assert.ok(![...dom.root.querySelectorAll("button")].some((b) => b.textContent?.startsWith("Draw ")));
    press("bynk-filter-boundary");
    await until(() => !!q('[data-bynk-fold-toggle="u:big"]'));
    assert.ok(!dom.root.textContent?.includes("Opening big would draw"), "and none comes back");
    assert.ok(!q(".bynk-snode--record") || !has("t:big.T0000"), "big stays closed");
  });

  it("a command run outside any type leaves the diagram whole", async () => {
    await start({ kind: "answer", answer: REAL, at: { uri: orders, line: 0, character: 0, seq: 1 } });
    assert.ok(has("u:shop.orders") && !has("t:shop.orders.State"));
    assert.strictEqual((q(".bynk-focus-row") as HTMLElement).hidden, true);
  });

  it("says so, keeping the filters, when nothing matches", async () => {
    await start({ kind: "answer", answer: answer(entry("a.B")) });
    press("bynk-filter-locked");
    await until(() => dom.root.textContent?.includes("No types match the filters."));
    assert.ok(q("#bynk-filter-locked"), "the filters are still there to change");
    assert.strictEqual(dom.document.querySelectorAll(".bynk-minimap").length, 0);
    press("bynk-filter-locked");
    await until(() => !!q('[data-bynk-fold-toggle="u:a"]'));
  });

  it("a filter that matches more than the cap asks before opening them, and draws them when told", async () => {
    const wire = (n: number) => Array.from({ length: n }, (_, i) => entry(`big.T${String(i).padStart(4, "0")}`, { boundary: { wire: true, store: [] } }));
    await start({ kind: "answer", answer: answer(...wire(TYPE_CAP + 5)) });
    press("bynk-filter-boundary");
    await until(() => dom.root.textContent?.includes("types match"));
    assert.ok(q('[data-bynk-fold-toggle="u:big"]'), "the unit stays closed meanwhile");
    assert.ok(!q(".bynk-snode--record"));
    click([...dom.root.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Draw ")) as Element);
    await until(() => q(".bynk-snode--record"));
    assert.ok(q(".bynk-snode--record"));
  });

  it("copies the visible types as Mermaid, and says so when none is open", async () => {
    await start({ kind: "answer", answer: REAL });
    press("bynk-copy-mermaid");
    const none = dom.posted.slice(-1)[0] as { type: string; text: string; what: string };
    assert.strictEqual(none.type, "copyText");
    assert.match(none.text, /^classDiagram\n  class c0\["No types are open/);
    await openOrders();
    press("bynk-copy-mermaid");
    const some = dom.posted.slice(-1)[0] as { text: string };
    assert.match(some.text, /^classDiagram\n  class c0\["shop\.orders\.Age"\]/);
    assert.ok(!some.text.includes("shop.catalog.Line"), "the folded unit is not in it");
  });

  it("Show Impact: the box's link, the I key and the button all ask the host for the type's place", async () => {
    await start({ kind: "answer", answer: REAL });
    await openOrders();
    const order = REAL_MODEL.types.get("shop.orders.Order")!.loc!;
    const want = { type: "showImpact", uri: order.uri, position: order.range.start };
    click(q('[data-bynk-ref="t:shop.orders.Order.open"]') as Element);
    assert.deepStrictEqual(dom.posted.slice(-1)[0], want, "the ↗ link");
    assert.match(q('[data-bynk-ref="t:shop.orders.Order.open"]')?.getAttribute("aria-label") ?? "", /^Show the impact of Order$/);
    const box = q('[data-bynk-ref="t:shop.orders.Order"]') as SVGElement;
    box.focus();
    dom.posted.length = 0;
    key(box, "i");
    assert.deepStrictEqual(dom.posted, [want], "the I key");
    press("bynk-impact-selected");
    assert.deepStrictEqual(dom.posted.slice(-1)[0], want, "the button");
    (q('[data-bynk-ref="u:shop.orders"]') as SVGElement | null)?.focus();
    dom.posted.length = 0;
    key(dom.document.body, "i");
    assert.deepStrictEqual(dom.posted, [], "nothing selected, nothing asked");
  });

  it("the buttons work on the type that had focus, though pressing one moves focus to it", async () => {
    await start({ kind: "answer", answer: REAL });
    await openOrders();
    const order = REAL_MODEL.types.get("shop.orders.Order")!.loc!;
    const box = q('[data-bynk-ref="t:shop.orders.State"]') as SVGElement;
    // A real press moves focus to the button before it clicks.
    const pressFromButton = (id: string): void => {
      const b = dom.document.getElementById(id) as HTMLElement;
      b.focus();
      assert.strictEqual(dom.document.activeElement, b, "the button has focus, as in a browser");
      click(b);
    };
    (q('[data-bynk-ref="t:shop.orders.Order"]') as SVGElement).focus();
    dom.posted.length = 0;
    pressFromButton("bynk-impact-selected");
    assert.deepStrictEqual(dom.posted.slice(-1)[0], { type: "showImpact", uri: order.uri, position: order.range.start });
    box.focus();
    pressFromButton("bynk-focus-selected");
    await until(() => q("#bynk-focus-label")?.textContent === "Neighbourhood of State:");
    assert.strictEqual(q("#bynk-focus-label")?.textContent, "Neighbourhood of State:");
  });

  it("forgets the selected type when the diagram is replaced by the list", async () => {
    await start({ kind: "answer", answer: REAL });
    await openOrders();
    (q('[data-bynk-ref="t:shop.orders.Order"]') as SVGElement).focus();
    press("bynk-filter-boundary");
    await until(() => !has("t:shop.orders.Unused"));
    press("bynk-list-toggle");
    await until(() => q(".bynk-list"));
    press("bynk-list-toggle");
    await until(() => q("svg.bynk-struct[role=group]"));
    dom.posted.length = 0;
    press("bynk-impact-selected");
    assert.deepStrictEqual(dom.posted, [], "the list view forgot it");
  });

  it("a box is named in a sentence", async () => {
    await start({ kind: "answer", answer: REAL });
    await openOrders();
    assert.strictEqual(q('[data-bynk-ref="t:shop.orders.Order"]')?.getAttribute("aria-label"), "Order, record in shop.orders, 4 fields, wire, locked by event, stored in Cart.order");
  });

  it("shows the same types as a list, with the filters, and goes back to the drawing", async () => {
    await start({ kind: "answer", answer: REAL });
    press("bynk-list-toggle");
    await until(() => q(".bynk-list"));
    assert.strictEqual(dom.document.getElementById("bynk-list-toggle")?.getAttribute("aria-pressed"), "true");
    assert.strictEqual(q(".bynk-list")?.getAttribute("role"), "region");
    assert.deepStrictEqual([...dom.root.querySelectorAll(".bynk-list h3")].map((h) => h.textContent), ["shop.catalog: 1 type", "shop.orders: 9 types"]);
    assert.ok(dom.root.textContent?.includes("lines: Lines"));
    assert.ok(dom.root.textContent?.includes("Mentions: shop.catalog.Line, Box, Lines, OrderId."));
    assert.ok(dom.root.textContent?.includes("wire via event shop.orders.CartChanged, locked by event shop.orders.CartChanged and agent shop.orders.Cart, stored in Cart.order"));
    assert.ok(!q("svg.bynk-struct"), "no drawing meanwhile");
    assert.strictEqual(dom.document.querySelectorAll(".bynk-minimap").length, 0);
    press("bynk-filter-boundary");
    await until(() => ![...dom.root.querySelectorAll(".bynk-list h3")].some((h) => h.textContent?.startsWith("shop.orders: 9")));
    assert.ok(dom.root.textContent?.includes("shop.orders: 5 types"), "the filter applies to the list");
    press("bynk-filter-boundary");
    await until(() => [...dom.root.querySelectorAll(".bynk-list h3")].some((h) => h.textContent?.startsWith("shop.orders: 9")));
    press("bynk-list-toggle");
    await until(() => q("svg.bynk-struct[role=group]"));
    assert.ok(!q(".bynk-list"));
  });

  it("each type in the list opens its declaration and its impact", async () => {
    await start({ kind: "answer", answer: REAL });
    press("bynk-list-toggle");
    await until(() => q(".bynk-list"));
    const order = REAL_MODEL.types.get("shop.orders.Order")!.loc!;
    const open = dom.root.querySelector('[aria-label="Open the declaration of Order"]') as Element;
    const impact = dom.root.querySelector('[aria-label="Show the impact of Order"]') as Element;
    click(open);
    assert.deepStrictEqual(dom.posted.slice(-1)[0], { type: "reveal", uri: order.uri, range: order.range });
    click(impact);
    assert.deepStrictEqual(dom.posted.slice(-1)[0], { type: "showImpact", uri: order.uri, position: order.range.start });
  });

  it("offers no Show Impact where the host has none (the web, #327): no link, button, key or list entry, and the legend says so", async () => {
    await start({ kind: "answer", answer: REAL, impact: false });
    await openOrders();
    assert.ok(!q('[data-bynk-ref="t:shop.orders.Order.open"]'), "no ↗ link");
    assert.ok((dom.document.getElementById("bynk-impact-selected") as HTMLButtonElement).hidden, "the button is hidden");
    assert.ok(!/impact/i.test(q(".bynk-legend")?.textContent ?? "") && !/impact/i.test(dom.root.textContent?.match(/With a type selected[^.]*\./)?.[0] ?? ""), "the legend does not mention it");
    const box = q('[data-bynk-ref="t:shop.orders.Order"]') as SVGElement;
    box.focus();
    dom.posted.length = 0;
    key(box, "i");
    assert.deepStrictEqual(dom.posted, [], "the I key asks for nothing");
    press("bynk-list-toggle");
    await until(() => q(".bynk-list"));
    assert.ok(!dom.root.querySelector('[aria-label="Show the impact of Order"]'), "no list button");
    assert.ok(dom.root.querySelector('[aria-label="Open the declaration of Order"]'), "the declaration still opens");
  });

  it("the list is a way out of the cap: offered with the question, and it draws nothing slow", async () => {
    const many = Array.from({ length: TYPE_CAP + 5 }, (_, i) => entry(`big.T${String(i).padStart(4, "0")}`));
    await start({ kind: "answer", answer: answer(...many) });
    click(q('[data-bynk-fold-toggle="u:big"]') as Element);
    await until(() => dom.root.textContent?.includes("would draw"));
    click([...dom.root.querySelectorAll("button")].find((b) => b.textContent === "Show as list") as Element);
    await until(() => q(".bynk-list"));
    assert.strictEqual(dom.root.querySelectorAll(".bynk-list li > div").length, TYPE_CAP + 5);
    assert.ok(!dom.root.textContent?.includes("would draw"), "no question over a list");
  });

  it("renders a name that is markup in the list as text", async () => {
    await start({ kind: "answer", answer: answer(entry(`a.${HOSTILE}`, { name: HOSTILE, fields: [{ name: HOSTILE, type: HOSTILE, default: false }], references: [`a.${HOSTILE}`, "a.Other"] }), entry("a.Other")) });
    press("bynk-list-toggle");
    await until(() => q(".bynk-list"));
    assert.strictEqual(dom.root.querySelectorAll("img, script").length, 0);
    assert.ok(dom.root.textContent?.includes("<img"));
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
