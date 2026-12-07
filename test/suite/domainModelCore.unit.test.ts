// #220, slice 1 of the domain model diagram: reading `bynk/typeModel` into a graph
// (src/domainModelCore.ts). Pure; no editor.
//
// Fixtures: test/fixtures/type-model.json is the REAL answer of the pinned `bynk-lsp`
// (v0.909.1) for test/fixtures/domain-model-project, with the project's path replaced
// by `file:///PROJECT` (typeModelContract.test.ts asks the real server again and compares
// the key set). The hand-built models below stand for what the real project cannot
// show (a package type, a cycle, a type with no location, an unknown kind).

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import {
  MAX_MEMBERS,
  NEEDS_NEWER_SERVER,
  NOT_ANALYSED,
  typeModelPayload,
  typeAt,
  sameUri,
  withCursor,
  MAX_REFERENCES,
  MAX_TEXT,
  MAX_TYPES,
  clip,
  showImpactMessage,
  filterModel,
  hasTypeModelCapability,
  inverse,
  marksOf,
  neighbourhood,
  parseLocation,
  parseTypeModel,
  someOf,
  storeFieldLabel,
  viewFilter,
  viewState,
  type DomainModel,
} from "../../src/domainModelCore";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
const REAL: unknown = JSON.parse(fs.readFileSync(path.join(FIX, "type-model.json"), "utf8"));

function modelOf(raw: unknown): DomainModel {
  const r = parseTypeModel(raw);
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.model;
}
const REAL_MODEL = modelOf(REAL);

const loc = (line = 0) => ({ uri: "file:///p/a.bynk", range: { start: { line, character: 0 }, end: { line, character: 4 } } });
/** A hand-built answer entry: only what a test cares about is set. */
function entry(id: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const i = id.lastIndexOf(".");
  return { id, unit: id.slice(0, i), name: id.slice(i + 1), kind: "record", fields: [], variants: [], references: [], boundary: { wire: false, store: [] }, loc: loc(), extent: loc(), ...over };
}
const answer = (...types: Record<string, unknown>[]) => ({ types, units: [...new Set(types.map((t) => t.unit))] });

describe("parseTypeModel against the real answer (#220)", () => {
  it("reads the pinned server's answer: every kind, in the server's order", () => {
    assert.deepStrictEqual(REAL_MODEL.units, ["shop.catalog", "shop.orders"]);
    assert.deepStrictEqual([...REAL_MODEL.types.keys()], [
      "shop.catalog.Line", "shop.orders.Age", "shop.orders.Box", "shop.orders.CartChanged", "shop.orders.Lines",
      "shop.orders.Order", "shop.orders.OrderId", "shop.orders.State", "shop.orders.Token", "shop.orders.Unused",
    ]);
    const kind = (id: string) => REAL_MODEL.types.get(id)?.kind;
    assert.deepStrictEqual(
      ["Line", "Age", "Lines", "OrderId", "State", "Token"].map((n) => kind(`shop.${n === "Line" ? "catalog" : "orders"}.${n}`)),
      ["record", "refined", "refined", "alias", "sum", "opaque"],
    );
    const r = parseTypeModel(REAL);
    assert.ok(r.ok);
    assert.deepStrictEqual(r.notes, { skipped: 0, duplicates: 0, truncated: 0, droppedReferences: 0 });
  });

  it("an event is a record that says it is an event", () => {
    const e = REAL_MODEL.types.get("shop.orders.CartChanged");
    assert.strictEqual(e?.kind, "record");
    assert.strictEqual(e?.event, true);
    assert.deepStrictEqual(e?.references, ["shop.orders.Order"]);
  });

  it("fields keep the text as written, a defaulted flag, and a sum keeps its variants", () => {
    const order = REAL_MODEL.types.get("shop.orders.Order");
    assert.deepStrictEqual(order?.fields.map((f) => [f.name, f.type, f.default]), [
      ["id", "OrderId", false], ["lines", "Lines", false], ["next", "Option[Order]", false], ["box", "Box[Line]", false],
    ]);
    const state = REAL_MODEL.types.get("shop.orders.State");
    assert.deepStrictEqual(state?.variants.map((v) => [v.name, v.fields.map((f) => `${f.name}: ${f.type}`)]), [
      ["Placed", ["line: Line"]], ["Cancelled", []],
    ]);
  });

  it("refined, alias and opaque carry their base; a refined collection's base is its text", () => {
    const refines = (id: string) => REAL_MODEL.types.get(id)?.refines;
    assert.deepStrictEqual(refines("shop.orders.Age"), { base: "Int", predicates: ["Positive"] });
    assert.deepStrictEqual(refines("shop.orders.Lines"), { base: "List[Line]", predicates: ["MaxLength(50)"], targets: [{ id: "shop.catalog.Line", multiplicity: "many" }] });
    assert.deepStrictEqual(refines("shop.orders.OrderId"), { base: "String", predicates: [] });
    assert.deepStrictEqual(refines("shop.orders.Token"), { base: "String", predicates: [] });
    assert.strictEqual(REAL_MODEL.types.get("shop.orders.OrderId")?.doc, "An order's identifier.");
  });

  it("references are ids of declared types, a self-reference included; a refined collection names what it holds", () => {
    assert.deepStrictEqual(REAL_MODEL.types.get("shop.orders.Order")?.references, [
      "shop.catalog.Line", "shop.orders.Box", "shop.orders.Lines", "shop.orders.Order", "shop.orders.OrderId",
    ]);
    assert.deepStrictEqual(REAL_MODEL.types.get("shop.orders.Lines")?.references, ["shop.catalog.Line"]);
    assert.deepStrictEqual(REAL_MODEL.types.get("shop.orders.State")?.references, ["shop.catalog.Line"]);
    assert.strictEqual(REAL_MODEL.edges.length, 8);
    assert.ok(REAL_MODEL.edges.some((e) => e.from === "shop.orders.Order" && e.to === "shop.orders.Order"));
  });

  it("boundary flags are closures: Line is wire, locked and stored by being inside Order; Unused is none", () => {
    const line = REAL_MODEL.types.get("shop.catalog.Line");
    assert.deepStrictEqual(line?.boundary, {
      wire: true, locked: "event", store: ["shop.orders.Cart.order"],
      wireRoots: ["event shop.orders.CartChanged"], lockedBy: ["event shop.orders.CartChanged", "agent shop.orders.Cart"],
    });
    assert.deepStrictEqual(REAL_MODEL.types.get("shop.orders.CartChanged")?.boundary, {
      wire: true, locked: "event", store: [], wireRoots: ["event shop.orders.CartChanged"], lockedBy: ["event shop.orders.CartChanged"],
    });
    assert.deepStrictEqual(marksOf(REAL_MODEL.types.get("shop.orders.Unused")!), []);
    assert.deepStrictEqual(marksOf(REAL_MODEL.types.get("shop.orders.State")!), []);
  });

  it("every type carries a file location for its name and its declaration", () => {
    for (const t of REAL_MODEL.types.values()) {
      assert.ok(t.loc && t.extent, t.id);
      assert.ok(t.loc!.uri.startsWith("file:///PROJECT/src/shop/"), t.id);
    }
  });
});

describe("parseTypeModel on hand-built answers (#220)", () => {
  it("null (no committed round) and a malformed answer are errors, not models", () => {
    for (const bad of [null, undefined, 3, "x", [], {}, { types: "no" }]) {
      const r = parseTypeModel(bad);
      assert.ok(!r.ok, JSON.stringify(bad));
    }
  });

  it("an empty project is an empty model", () => {
    const m = modelOf({ types: [], units: [] });
    assert.strictEqual(m.types.size, 0);
    assert.deepStrictEqual(m.units, []);
  });

  it("an unknown kind is kept as other, with what the server wrote", () => {
    const t = modelOf(answer(entry("a.B", { kind: "newkind" }))).types.get("a.B");
    assert.strictEqual(t?.kind, "other");
    assert.strictEqual(t?.rawKind, "newkind");
  });

  it("an entry with no id, unit or name is left out and counted; a repeated id is counted too", () => {
    const r = parseTypeModel({ types: [entry("a.X"), { id: "a.Y" }, 7, null, entry("a.X")], units: ["a"] });
    assert.ok(r.ok);
    assert.deepStrictEqual([...r.model.types.keys()], ["a.X"]);
    assert.deepStrictEqual(r.notes, { skipped: 3, duplicates: 1, truncated: 0, droppedReferences: 0 });
  });

  it("a reference to no declared type is kept apart, in `external`, never silently dropped", () => {
    const m = modelOf(answer(entry("a.B", { references: ["a.C", "Money", "pkg.core.Money", "Money", "a.B"] }), entry("a.C")));
    const b = m.types.get("a.B")!;
    assert.deepStrictEqual(b.references, ["a.B", "a.C"]);
    assert.deepStrictEqual(b.external, ["Money", "pkg.core.Money"]);
    assert.strictEqual(m.edges.length, 2);
  });

  it("reads optional event, unit-kind and resolved field-target metadata", () => {
    const m = modelOf({
      units: ["shop.catalog", "shop.orders"],
      unitKinds: { "shop.catalog": "commons", "shop.orders": "context" },
      types: [
        entry("shop.orders.CartChanged", {
          event: true,
          fields: [
            { name: "lines", type: "List[Line]", default: false, targets: [{ id: "shop.catalog.Line", multiplicity: "many" }] },
            { name: "next", type: "Option[CartChanged]", default: false, targets: [{ id: "shop.orders.CartChanged", multiplicity: "option" }] },
            { name: "byId", type: "Map[Key, Line]", default: false, targets: [
              { id: "shop.orders.Key", multiplicity: "mapKey" },
              { id: "shop.catalog.Line", multiplicity: "mapValue" },
            ] },
            { name: "box", type: "Box[Line]", default: false, targets: [
              { id: "shop.orders.Box", multiplicity: "one" },
              { id: "shop.catalog.Line", multiplicity: "one", argOf: "shop.orders.Box" },
            ] },
          ],
          references: ["shop.catalog.Line", "shop.orders.Box", "shop.orders.CartChanged", "shop.orders.Key"],
        }),
        entry("shop.orders.EventKind", {
          kind: "sum",
          variants: [{
            name: "Placed",
            fields: [{ name: "line", type: "Line", default: false, targets: [{ id: "shop.catalog.Line", multiplicity: "one" }] }],
          }],
          references: ["shop.catalog.Line"],
        }),
        entry("shop.catalog.Line"),
        entry("shop.orders.Key"),
        entry("shop.orders.Box"),
      ],
    });
    assert.strictEqual(m.types.get("shop.orders.CartChanged")?.event, true);
    assert.deepStrictEqual([...m.unitKinds], [["shop.catalog", "commons"], ["shop.orders", "context"]]);
    assert.deepStrictEqual([...filterModel(m, { units: ["shop.catalog"] }).unitKinds], [["shop.catalog", "commons"]]);
    assert.deepStrictEqual(
      m.edges.filter((edge) => edge.from === "shop.orders.CartChanged").map(({ to, label }) => [to, label]),
      [
        ["shop.catalog.Line", "lines: 0..*"],
        ["shop.orders.CartChanged", "next: 0..1"],
        ["shop.orders.Key", "byId: key 0..*"],
        ["shop.catalog.Line", "byId: value 0..*"],
        ["shop.orders.Box", "box: 1"],
        ["shop.catalog.Line", "box: 1 of Box"],
      ],
    );
    assert.deepStrictEqual(
      m.edges.filter((edge) => edge.from === "shop.orders.EventKind").map(({ to, label }) => [to, label]),
      [["shop.catalog.Line", "line: 1"]],
    );
  });

  it("a type the server left out leaves a reference to it in `external`", () => {
    const m = modelOf(answer(entry("a.B", { references: ["a.Gone"] })));
    assert.deepStrictEqual(m.types.get("a.B")?.external, ["a.Gone"]);
  });

  it("a location that is not a file: one leaves the type drawn but without a place to open", () => {
    const t = modelOf(answer(entry("a.B", { loc: { ...loc(), uri: "https://example.com/x" }, extent: { uri: "command:evil", range: loc().range } }))).types.get("a.B");
    assert.strictEqual(t?.loc, null);
    assert.strictEqual(t?.extent, null);
    for (const bad of [null, 1, {}, { uri: "file:///a", range: {} }, { uri: "file:///a", range: { start: { line: -1, character: 0 }, end: { line: 0, character: 0 } } }, { uri: "file:///a", range: { start: { line: 1.5, character: 0 }, end: { line: 0, character: 0 } } }]) {
      assert.strictEqual(parseLocation(bad), null, JSON.stringify(bad));
    }
    assert.ok(parseLocation({ uri: "FILE:///a", range: loc().range }));
  });

  it("bounds: text clipped by code point, members and types capped and counted", () => {
    const long = "é".repeat(MAX_TEXT + 5);
    assert.strictEqual(Array.from(clip(long)).length, MAX_TEXT);
    assert.ok(clip(long).endsWith("…"));
    assert.strictEqual(clip("short"), "short");
    const astral = "😀".repeat(MAX_TEXT + 1);
    assert.ok(!/[\uD800-\uDBFF]$/.test(clip(astral)), "a surrogate pair is not split");

    const fields = Array.from({ length: MAX_MEMBERS + 3 }, (_, i) => ({ name: `f${i}`, type: "Int", default: false }));
    const wide = modelOf(answer(entry("a.W", { fields }))).types.get("a.W")!;
    assert.strictEqual(wide.fields.length, MAX_MEMBERS);
    assert.strictEqual(wide.moreMembers, 3);

    const many = Array.from({ length: MAX_TYPES + 4 }, (_, i) => entry(`a.T${String(i).padStart(5, "0")}`));
    const r = parseTypeModel({ types: many, units: ["a"] });
    assert.ok(r.ok);
    assert.strictEqual(r.model.types.size, MAX_TYPES);
    assert.strictEqual(r.notes.truncated, 4);
  });

  it("a reference is matched as written, however long the id; only what is kept apart is clipped", () => {
    const longId = `a.${"N".repeat(MAX_TEXT + 50)}`;
    const m = modelOf(answer(entry(longId), entry("a.B", { references: [longId, `pkg.${"M".repeat(MAX_TEXT + 50)}`] })));
    assert.deepStrictEqual(m.types.get("a.B")?.references, [longId]);
    assert.strictEqual(m.types.get("a.B")?.external.length, 1);
    assert.strictEqual(Array.from(m.types.get("a.B")!.external[0]).length, MAX_TEXT);
  });

  it("references beyond the cap on one type are counted, not lost without a trace", () => {
    const refs = Array.from({ length: MAX_REFERENCES + 7 }, (_, i) => `pkg.T${i}`);
    const r = parseTypeModel(answer(entry("a.B", { references: refs })));
    assert.ok(r.ok);
    assert.strictEqual(r.notes.droppedReferences, 7);
  });

  it("a name that looks like markup stays a plain string", () => {
    const evil = '"><img src=x onerror=alert(1)>';
    const t = modelOf(answer(entry("a.B", { name: evil, fields: [{ name: evil, type: evil, default: true }], doc: evil }))).types.get("a.B")!;
    assert.strictEqual(t.name, evil);
    assert.strictEqual(t.fields[0].type, evil);
    assert.strictEqual(t.doc, evil);
  });

  it("an unknown boundary lock is kept and still a mark", () => {
    const t = modelOf(answer(entry("a.B", { boundary: { wire: false, locked: "newkind", store: [] } }))).types.get("a.B")!;
    assert.deepStrictEqual(marksOf(t).map((m) => m.text), ["locked: newkind"]);
  });
});

describe("why a type is at the boundary (#238, #327)", () => {
  it("reads who puts a type on the wire and who locks it, as words", () => {
    const t = modelOf(answer(entry("a.B", { boundary: {
      wire: true, locked: "agent", store: [],
      wireRoots: [{ kind: "event", event: "a.Ev" }, { kind: "handler", context: "a", service: "Api", handler: "get" }],
      lockedBy: [{ kind: "event", id: "a.Ev" }, { kind: "agent", id: "a.Ag" }],
    } }))).types.get("a.B")!;
    assert.deepStrictEqual(t.boundary.wireRoots, ["event a.Ev", "handler a.Api.get"]);
    assert.deepStrictEqual(t.boundary.lockedBy, ["event a.Ev", "agent a.Ag"]);
  });

  it("ignores the provenance fields for the marks, and malformed ones too", () => {
    const t = modelOf(answer(entry("a.B", { boundary: { wire: true, locked: "event", store: [], lockedBy: "nonsense", wireRoots: [null, 3, { kind: "handler", context: "a" }, { kind: "other", event: "x" }] } }))).types.get("a.B")!;
    assert.deepStrictEqual(t.boundary, { wire: true, locked: "event", store: [], wireRoots: [], lockedBy: [] });
    assert.deepStrictEqual(marksOf(t).map((m) => m.text), ["wire", "locked: event"], "the marks do not depend on them");
  });

  it("bounds a long list of reasons", () => {
    assert.strictEqual(someOf(["a"]), "a");
    assert.strictEqual(someOf(["a", "b"]), "a and b");
    assert.strictEqual(someOf(["a", "b", "c"]), "a, b and c");
    assert.strictEqual(someOf(["a", "b", "c", "d", "e"]), "a, b, c and 2 more");
  });
});

describe("the graph (#220)", () => {
  // A <-> B, B -> C, C -> D, E alone; F -> A.
  const g = modelOf(answer(
    entry("u.A", { references: ["u.B"] }), entry("u.B", { references: ["u.A", "u.C"] }), entry("u.C", { references: ["u.D"] }),
    entry("u.D"), entry("u.E"), entry("u.F", { references: ["u.A"] }),
  ));
  const ids = (m: Map<string, number>) => [...m].sort(([a], [b]) => a.localeCompare(b));

  it("inverse lists what mentions each type, sorted, with a self-reference counted", () => {
    const inv = inverse(g);
    assert.deepStrictEqual(inv.get("u.A"), ["u.B", "u.F"]);
    assert.deepStrictEqual(inv.get("u.E"), []);
    assert.deepStrictEqual(inverse(REAL_MODEL).get("shop.orders.Order"), ["shop.orders.CartChanged", "shop.orders.Order"]);
  });

  it("a neighbourhood walks references, referenced-by or both, to a given number of hops", () => {
    assert.deepStrictEqual(ids(neighbourhood(g, "u.A", 1, "refs")), [["u.A", 0], ["u.B", 1]]);
    assert.deepStrictEqual(ids(neighbourhood(g, "u.A", 2, "refs")), [["u.A", 0], ["u.B", 1], ["u.C", 2]]);
    assert.deepStrictEqual(ids(neighbourhood(g, "u.A", 1, "referencedBy")), [["u.A", 0], ["u.B", 1], ["u.F", 1]]);
    assert.deepStrictEqual(ids(neighbourhood(g, "u.A", 1)), [["u.A", 0], ["u.B", 1], ["u.F", 1]]);
    assert.deepStrictEqual(ids(neighbourhood(g, "u.A", 3)), [["u.A", 0], ["u.B", 1], ["u.C", 2], ["u.D", 3], ["u.F", 1]]);
  });

  it("a cycle ends the walk, zero hops is the type alone, and an unknown id is empty", () => {
    assert.deepStrictEqual(ids(neighbourhood(g, "u.A", 50)).map(([id]) => id), ["u.A", "u.B", "u.C", "u.D", "u.F"]);
    assert.deepStrictEqual(ids(neighbourhood(g, "u.A", 0)), [["u.A", 0]]);
    assert.strictEqual(neighbourhood(g, "u.Z", 2).size, 0);
    assert.deepStrictEqual(ids(neighbourhood(g, "u.A", Number.NaN)), [["u.A", 0]]);
    assert.deepStrictEqual(ids(neighbourhood(g, "u.A", -3)), [["u.A", 0]]);
  });
});

describe("filters (#220)", () => {
  const keys = (m: DomainModel) => [...m.types.keys()];

  it("no filter keeps everything", () => {
    const all = filterModel(REAL_MODEL);
    assert.deepStrictEqual(keys(all), keys(REAL_MODEL));
    assert.strictEqual(all.edges.length, REAL_MODEL.edges.length);
  });

  it("by unit keeps its types, the edges between them and the unit; an empty list keeps nothing", () => {
    const orders = filterModel(REAL_MODEL, { units: ["shop.orders"] });
    assert.ok(!orders.types.has("shop.catalog.Line"));
    assert.deepStrictEqual(orders.units, ["shop.orders"]);
    assert.ok(orders.edges.every((e) => orders.types.has(e.from) && orders.types.has(e.to)));
    assert.strictEqual(filterModel(REAL_MODEL, { units: [] }).types.size, 0);
  });

  it("boundary only keeps the types with a mark; Unused, State, Age and Token have none", () => {
    assert.deepStrictEqual(keys(filterModel(REAL_MODEL, { boundaryOnly: true })), [
      "shop.catalog.Line", "shop.orders.Box", "shop.orders.CartChanged", "shop.orders.Lines", "shop.orders.Order", "shop.orders.OrderId",
    ]);
  });

  it("a mark chip keeps the types with that mark", () => {
    assert.deepStrictEqual(keys(filterModel(REAL_MODEL, { marks: ["stored"] })).sort(), [
      "shop.catalog.Line", "shop.orders.Box", "shop.orders.Lines", "shop.orders.Order", "shop.orders.OrderId",
    ]);
    assert.ok(!filterModel(REAL_MODEL, { marks: ["stored"] }).types.has("shop.orders.CartChanged"));
  });

  it("a focus keeps the neighbourhood, computed over the whole model", () => {
    const f = filterModel(REAL_MODEL, { focus: { id: "shop.orders.State", hops: 1, direction: "both" } });
    assert.deepStrictEqual(keys(f), ["shop.catalog.Line", "shop.orders.State"]);
    // Line is in another unit than Order: the unit filter must not cut the walk short.
    const both = filterModel(REAL_MODEL, { focus: { id: "shop.orders.Order", hops: 2, direction: "refs" }, units: ["shop.catalog"] });
    assert.deepStrictEqual(keys(both), ["shop.catalog.Line"]);
    assert.strictEqual(filterModel(REAL_MODEL, { focus: { id: "nope", hops: 1, direction: "both" } }).types.size, 0);
  });

  it("filtering never changes the model it was given", () => {
    const before = JSON.stringify([...REAL_MODEL.types.keys()]) + REAL_MODEL.edges.length;
    filterModel(REAL_MODEL, { boundaryOnly: true, units: ["shop.orders"] });
    assert.strictEqual(JSON.stringify([...REAL_MODEL.types.keys()]) + REAL_MODEL.edges.length, before);
  });
});

describe("marks (#220)", () => {
  it("wire, locked and stored, in that order, with the words the drawing prints", () => {
    const marks = marksOf(REAL_MODEL.types.get("shop.orders.Order")!);
    assert.deepStrictEqual(marks.map((m) => m.text), ["wire", "locked: event", "stored"]);
    assert.deepStrictEqual(marks[2].detail, ["Cart.order"]);
  });

  it("a store field id reads as Agent.field whatever the dotted unit", () => {
    assert.strictEqual(storeFieldLabel("shop.orders.Cart.order"), "Cart.order");
    assert.strictEqual(storeFieldLabel("a.b.c.d.Cart.order"), "Cart.order");
    assert.strictEqual(storeFieldLabel("Cart.order"), "Cart.order");
    assert.strictEqual(storeFieldLabel("odd"), "odd");
  });
});

describe("what the panel is handed for one ask of the server (#220)", () => {
  const ask = (over: Partial<Parameters<typeof typeModelPayload>[0]>) => typeModelPayload({ capable: true, fresh: true, load: async () => REAL, ...over });
  const boom = async (): Promise<unknown> => {
    throw new Error("content modified");
  };

  it("a server without the request is a notice, on the command and on a refresh alike", async () => {
    for (const fresh of [true, false]) assert.deepStrictEqual(await ask({ capable: false, fresh }), { kind: "notice", message: NEEDS_NEWER_SERVER });
  });

  it("an answer is handed over as the server sent it", async () => {
    for (const fresh of [true, false]) assert.deepStrictEqual(await ask({ fresh }), { kind: "answer", answer: REAL });
  });

  it("the command says so when the server has not analysed the project, or the request fails", async () => {
    for (const none of [null, undefined]) assert.deepStrictEqual(await ask({ load: async () => none }), { kind: "notice", message: NOT_ANALYSED });
    const failed = await ask({ load: boom });
    assert.strictEqual(failed?.kind, "notice");
    assert.match((failed as { message: string }).message, /could not be read: Error: content modified/);
  });

  it("a live refresh keeps the last good drawing: no answer is null, a failure is rethrown", async () => {
    assert.strictEqual(await ask({ fresh: false, load: async () => null }), null);
    assert.strictEqual(await ask({ fresh: false, load: async () => undefined }), null);
    await assert.rejects(ask({ fresh: false, load: boom }), /content modified/);
  });

  it("a server that cannot answer is not asked", async () => {
    let asked = false;
    await ask({ capable: false, load: async () => ((asked = true), REAL) });
    assert.strictEqual(asked, false);
  });
});

describe("the type under the cursor (#220)", () => {
  const orders = "file:///PROJECT/src/shop/orders.bynk";
  const state = REAL_MODEL.types.get("shop.orders.State")!.extent!.range;
  it("is the type whose declaration holds the position, a field and the name included", () => {
    assert.strictEqual(typeAt(REAL_MODEL, orders, state.start), "shop.orders.State");
    assert.strictEqual(typeAt(REAL_MODEL, orders, { line: state.start.line, character: state.start.character + 3 }), "shop.orders.State");
    assert.strictEqual(typeAt(REAL_MODEL, orders, state.end), "shop.orders.State");
    const order = REAL_MODEL.types.get("shop.orders.Order")!.extent!.range;
    assert.strictEqual(typeAt(REAL_MODEL, orders, { line: order.start.line + 2, character: 4 }), "shop.orders.Order", "a line inside a multi-line record");
  });

  it("is nothing between declarations, in another file, or in a file the model does not know", () => {
    assert.strictEqual(typeAt(REAL_MODEL, orders, { line: 0, character: 0 }), undefined, "the unit header");
    assert.strictEqual(typeAt(REAL_MODEL, "file:///PROJECT/src/shop/catalog.bynk", { line: 0, character: 0 }), undefined);
    assert.strictEqual(typeAt(REAL_MODEL, "file:///elsewhere.bynk", state.start), undefined);
    assert.strictEqual(typeAt(REAL_MODEL, orders, { line: 2, character: 3 }), undefined, "the `uses` line, between the header and the first type");
  });

  it("tolerates the two spellings of a file URI", () => {
    assert.ok(sameUri("file:///c%3A/p/a.bynk", "file:///c:/p/a.bynk"));
    assert.ok(sameUri("file:///a", "file:///a"));
    assert.ok(!sameUri("file:///a", "file:///b"));
    assert.ok(!sameUri("file:///%E0%A4%A", "file:///b"), "a bad escape does not throw");
    assert.strictEqual(typeAt(REAL_MODEL, "file:///PROJECT/src/shop/orders%2Ebynk", state.start), "shop.orders.State");
  });

  it("tolerates the case of a Windows drive letter", () => {
    assert.ok(sameUri("file:///C:/p/a.bynk", "file:///c%3A/p/a.bynk"));
    assert.ok(sameUri("file:///c:/p/a.bynk", "file:///C%3A/p/a.bynk"));
    assert.ok(!sameUri("file:///C:/p/a.bynk", "file:///c:/p/A.bynk"), "the rest of the path stays case-sensitive");
    assert.ok(!sameUri("file:///C/p/a.bynk", "file:///c/p/a.bynk"), "a directory called C is not a drive");
    const win = modelOf(answer(entry("a.B", { extent: { uri: "file:///C:/p/a.bynk", range: { start: { line: 0, character: 0 }, end: { line: 3, character: 0 } } } })));
    assert.strictEqual(typeAt(win, "file:///c%3A/p/a.bynk", { line: 1, character: 1 }), "a.B");
  });

  it("a type with no location is never under the cursor", () => {
    const nowhere = modelOf(answer(entry("a.B", { loc: { uri: "https://x", range: loc().range }, extent: { uri: "https://x", range: loc().range } })));
    assert.strictEqual(typeAt(nowhere, "file:///p/a.bynk", { line: 0, character: 1 }), undefined);
  });

  it("the cursor rides on an answer only, and is kept as given", () => {
    const at = { uri: orders, line: 1, character: 2, seq: 4 };
    assert.deepStrictEqual(withCursor({ kind: "answer", answer: 1 }, at), { kind: "answer", answer: 1, at });
    assert.deepStrictEqual(withCursor({ kind: "answer", answer: 1 }, undefined), { kind: "answer", answer: 1 });
    assert.deepStrictEqual(withCursor({ kind: "notice", message: "m" }, at), { kind: "notice", message: "m" });
    assert.strictEqual(withCursor(null, at), null);
  });
});

describe("the capability (#220)", () => {
  it("is the server's experimental.typeModel === true, nothing looser", () => {
    assert.ok(hasTypeModelCapability({ typeModel: true }));
    for (const v of [undefined, null, {}, { typeModel: "true" }, { typeModel: 1 }, { typeModel: false }, [], "typeModel"]) {
      assert.ok(!hasTypeModelCapability(v), JSON.stringify(v));
    }
  });
});

describe("what the page may ask of the host (#220)", () => {
  const impact = { type: "showImpact", uri: "file:///p/a.bynk", position: { line: 3, character: 5 } };

  it("Show Impact names a place: a URI and a position, and nothing else comes through", () => {
    assert.deepStrictEqual(showImpactMessage(impact), impact);
    assert.deepStrictEqual(showImpactMessage({ ...impact, command: "workbench.action.terminal.sendSequence", flag: "--yes", position: { ...impact.position, extra: 1 } }), impact, "extra fields are dropped");
  });

  it("is nothing when it is malformed: another type, a URI that is no string, empty or huge, a bad position", () => {
    const bad: unknown[] = [
      null, undefined, 7, "showImpact", [], {}, { type: "reveal", uri: impact.uri, position: impact.position },
      { ...impact, type: "executeCommand" }, { ...impact, uri: 3 }, { ...impact, uri: "" }, { ...impact, uri: "f".repeat(5000) },
      { ...impact, position: null }, { ...impact, position: { line: -1, character: 0 } }, { ...impact, position: { line: 1.5, character: 0 } },
      { ...impact, position: { line: 1, character: "2" } }, { ...impact, position: { line: 1 } }, { type: "showImpact" },
    ];
    for (const raw of bad) assert.strictEqual(showImpactMessage(raw), undefined, JSON.stringify(raw));
  });

  it("does not read a prototype key as a field", () => {
    assert.strictEqual(showImpactMessage(JSON.parse('{"type":"showImpact","__proto__":{"uri":"file:///x"}}')), undefined);
  });
});

describe("a remembered view, read back (#220)", () => {
  const empty = { units: null, boundaryOnly: false, marks: [], focus: null, expanded: [] };
  it("keeps what is valid for this model and drops the rest", () => {
    const v = viewState({
      units: ["shop.orders", "shop.gone", 7], boundaryOnly: true, marks: ["wire", "bogus", "stored"],
      focus: { id: "shop.orders.Order", hops: 2, direction: "referencedBy" }, expanded: ["shop.catalog", "shop.catalog"],
    }, REAL_MODEL);
    assert.deepStrictEqual(v, { units: ["shop.orders"], boundaryOnly: true, marks: ["wire", "stored"], focus: { id: "shop.orders.Order", hops: 2, direction: "referencedBy" }, expanded: ["shop.catalog"] });
  });

  it("units: null is all, a list is those, an empty list is a deliberate none; a selection whose units are all gone falls back to all", () => {
    assert.strictEqual(viewState({}, REAL_MODEL).units, null);
    assert.strictEqual(viewState({ units: null }, REAL_MODEL).units, null);
    assert.deepStrictEqual(viewState({ units: [] }, REAL_MODEL).units, []);
    assert.strictEqual(viewState({ units: ["shop.gone"] }, REAL_MODEL).units, null);
    assert.strictEqual(viewState({ units: ["shop.gone", 3] }, REAL_MODEL).units, null);
    assert.deepStrictEqual(viewState({ units: ["shop.gone", "shop.catalog"] }, REAL_MODEL).units, ["shop.catalog"]);
  });

  it("viewFilter turns a view into the filter it means: the default draws everything, none draws nothing", () => {
    const draws = (raw: unknown) => filterModel(REAL_MODEL, viewFilter(viewState(raw, REAL_MODEL))).types.size;
    assert.strictEqual(draws({}), REAL_MODEL.types.size);
    assert.strictEqual(draws({ units: ["shop.gone"] }), REAL_MODEL.types.size);
    assert.strictEqual(draws({ units: [] }), 0);
    assert.strictEqual(draws({ units: ["shop.catalog"] }), 1);
    assert.strictEqual(draws({ boundaryOnly: true }), 6);
    assert.strictEqual(draws({ focus: { id: "shop.orders.State", hops: 1, direction: "both" } }), 2);
  });

  it("a focus is dropped for an unknown id, hops outside 1 to 3 or not an integer, or an unknown direction", () => {
    const bad = (focus: unknown) => viewState({ focus }, REAL_MODEL).focus;
    assert.strictEqual(bad({ id: "gone", hops: 1, direction: "both" }), null);
    for (const hops of [0, 4, 1.5, "2", null, Number.NaN]) assert.strictEqual(bad({ id: "shop.orders.Order", hops, direction: "both" }), null, String(hops));
    assert.strictEqual(bad({ id: "shop.orders.Order", hops: 1, direction: "sideways" }), null);
    assert.strictEqual(bad("shop.orders.Order"), null);
  });

  it("flags must be booleans, and anything else gives the empty view without throwing", () => {
    assert.strictEqual(viewState({ boundaryOnly: "yes" }, REAL_MODEL).boundaryOnly, false);
    for (const raw of [null, undefined, 5, "x", [], { units: "shop.orders" }]) assert.deepStrictEqual(viewState(raw, REAL_MODEL), empty, JSON.stringify(raw));
  });
});

describe("the core stays free of the editor and Node (#220)", () => {
  it("imports nothing but a type", () => {
    const text = fs.readFileSync(path.resolve(__dirname, "../../../src/domainModelCore.ts"), "utf8");
    const imports = text.match(/^\s*import\s.*$/gm) ?? [];
    assert.deepStrictEqual(imports, ['import type { CursorHint, DomainPayload } from "./webview/domainTypes";']);
    assert.ok(!/require\(|process\.|Buffer/.test(text));
  });
});

describe("the optional type-model fields of bynk v0.908.10 (#327)", () => {
  const r = (line: number, c0: number, c1: number) => ({ start: { line, character: c0 }, end: { line, character: c1 } });

  it("reads the real answer's field and variant ranges, type parameters and refined-collection targets", () => {
    const order = REAL_MODEL.types.get("shop.orders.Order")!;
    assert.ok(order.fields.every((f) => f.range && f.range.start.line >= 0));
    assert.ok(REAL_MODEL.types.get("shop.orders.State")!.variants.every((v) => v.range));
    assert.deepStrictEqual(REAL_MODEL.types.get("shop.orders.Box")!.typeParams, [{ name: "T", bounds: [] }]);
    assert.deepStrictEqual(REAL_MODEL.types.get("shop.orders.Order")!.typeParams, []);
    assert.ok(REAL_MODEL.edges.some((e) => e.from === "shop.orders.Lines" && e.to === "shop.catalog.Line" && e.label === "elements: 0..*"));
  });

  it("reads inline field refinements one per entry, and a range only when it is a range", () => {
    const m = modelOf(answer(entry("a.L", { fields: [
      { name: "lines", type: "List[Line]", default: false, where: ["MinLength(1)", "MaxLength(100)", 7], loc: r(2, 2, 7) },
      { name: "bad", type: "Int", default: false, where: [], loc: { start: { line: -1, character: 0 }, end: r(0, 0, 0).end } },
    ] })));
    const [lines, bad] = m.types.get("a.L")!.fields;
    assert.deepStrictEqual(lines.where, ["MinLength(1)", "MaxLength(100)"], "a non-string entry is dropped");
    assert.deepStrictEqual(lines.range, r(2, 2, 7));
    assert.strictEqual(bad.where, undefined, "no entries, no `where`");
    assert.strictEqual(bad.range, undefined, "a malformed range is no range");
  });

  it("an older answer without them reads as before: no ranges, no parameters, no `where`", () => {
    const m = modelOf(answer(entry("a.R", { fields: [{ name: "x", type: "Int", default: false }], variants: [] })));
    const t = m.types.get("a.R")!;
    assert.deepStrictEqual(t.typeParams, []);
    assert.strictEqual(t.fields[0].range, undefined);
    assert.strictEqual(t.fields[0].where, undefined);
    assert.strictEqual(t.refines, null);
  });

  it("reads generic parameters with their bounds, leaving out entries that are not parameters", () => {
    const m = modelOf(answer(entry("a.C", { typeParams: [{ name: "K", bounds: ["Hash", 3] }, { bounds: [] }, "V", { name: "V" }] })));
    assert.deepStrictEqual(m.types.get("a.C")!.typeParams, [{ name: "K", bounds: ["Hash"] }, { name: "V", bounds: [] }]);
  });

  it("separates external names: a package type with its package and unit, and an unresolved one flagged", () => {
    const m = modelOf(answer(entry("a.E", { references: ["a.E"], external: [
      { name: "Money", package: "pay", unit: "pay.money" },
      { name: "Mystery", unresolved: true },
      { name: "Mystery", unresolved: true },
      { name: "Clock", package: "bynk", unit: "bynk.time" },
      { name: "Plain", package: "tools", unit: "util" },
      { name: "Bare", package: "tools" },
      { unit: "no.name" },
    ] })));
    assert.deepStrictEqual(m.types.get("a.E")!.external, ["pay.money.Money", "Mystery (unresolved)", "bynk.time.Clock", "util.Plain (package tools)", "Bare (package tools)"]);
  });

  it("counts the types the server left out, and says nothing when there were none", () => {
    const some = parseTypeModel({ ...answer(entry("a.A")), omitted: [{ id: "a.B", reason: "missing_location" }, { id: "a.C", reason: "unmapped_location" }] });
    assert.ok(some.ok);
    assert.strictEqual(some.notes.omitted, 2);
    const none = parseTypeModel({ ...answer(entry("a.A")), omitted: [] });
    assert.ok(none.ok);
    assert.ok(!("omitted" in none.notes), "an empty list leaves the notes as they were");
  });

  it("draws an edge for a refined collection's targets only where the server names them", () => {
    const withTargets = modelOf(answer(entry("a.Line"), entry("a.Lines", { kind: "refined", references: ["a.Line"], refines: { base: "List[Line]", predicates: [], targets: [{ id: "a.Line", multiplicity: "many" }] } })));
    assert.deepStrictEqual(withTargets.edges, [{ from: "a.Lines", to: "a.Line", label: "elements: 0..*" }]);
    const without = modelOf(answer(entry("a.Line"), entry("a.Lines", { kind: "refined", references: ["a.Line"], refines: { base: "List[Line]", predicates: [] } })));
    assert.deepStrictEqual(without.edges, [{ from: "a.Lines", to: "a.Line" }], "the plain reference edge, as before");
  });
});
