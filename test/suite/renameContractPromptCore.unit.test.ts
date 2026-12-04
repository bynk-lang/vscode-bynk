// #227 slice 1: the modal copy, the budget and the typeModel read.

import * as assert from "assert";
import { classifyRename, readLockedSymbol, scanDeclaration, replacesOffer, type RenameContext } from "../../src/renameContractCore";
import {
  ANYWAY_TITLE,
  CANCEL_TITLE,
  CLASSIFY_BUDGET_MS,
  REPLACES_TITLE,
  afterMessage,
  boundaryOf,
  modalSpec,
  renameShowsApplied,
  replacesClause,
  withBudget,
} from "../../src/renameContractPromptCore";

const SRC = `context shop

agent Cart {
  key id: String
  store owner: Cell[String]
}
`;
// What the server's `bynk/lockedSymbol` says when the lock records class `shop.Cart` and its store field `owner`.
const ctx = (needle: string): RenameContext => {
  const syntax = scanDeclaration(SRC, SRC.indexOf(needle));
  const kind = syntax.kind === "agent" ? "agent" : "storeField";
  const lockedSymbol = readLockedSymbol({ lock: "read", recorded: true, kind, name: syntax.kind === "other" ? "" : syntax.name, renamedFrom: [] });
  return classifyRename({ syntax, lockedSymbol, typeModel: { status: "missing" }, wire: { status: "missing" } });
};

describe("renameContractPromptCore: the modal (#227)", () => {
  it("an agent class with replaces: Rename with replaces is first, no explicit Cancel item", () => {
    const c = ctx("Cart {");
    const spec = modalSpec(c, replacesOffer(c, true), "Basket");
    assert.ok(spec);
    assert.deepStrictEqual(spec.items.map((i) => i.title), [REPLACES_TITLE, ANYWAY_TITLE]);
    assert.strictEqual(spec.message, 'Rename "Cart" to "Basket"?');
    assert.match(spec.detail, /bynk\.agent\.class_conflict/);
    assert.match(spec.detail, /writes "replaces Cart"/);
  });

  it("a field cannot write replaces yet: Cancel is first and is the close affordance", () => {
    const c = ctx("owner:");
    const spec = modalSpec(c, { ok: false, reason: "adding a replaces clause to a field is not available yet." }, "ownerName");
    assert.ok(spec);
    assert.deepStrictEqual(spec.items.map((i) => i.title), [CANCEL_TITLE, ANYWAY_TITLE]);
    assert.strictEqual(spec.items[0].isCloseAffordance, true);
    assert.strictEqual(spec.items[0].choice, "cancel");
    assert.match(spec.detail, /not offered: adding a replaces clause/);
    assert.match(spec.detail, /bynk\.agent\.non_additive_state_change/);
  });

  it("a stored field with replaces says what the clause does to stored state and when it can go", () => {
    const c = ctx("owner:");
    assert.ok(c.kind === "field");
    const spec = modalSpec(c, { ok: true }, "ownerName");
    assert.ok(spec);
    assert.deepStrictEqual(spec.items.map((i) => i.title), [REPLACES_TITLE, ANYWAY_TITLE]);
    assert.match(spec.detail, /writes "replaces owner"/);
    assert.match(spec.detail, /Stored records keep their value under owner/);
    assert.match(spec.detail, /bynk\.field\.replaces_needed/);
    assert.match(spec.detail, /bynk\.field\.replaces_settled/);
    const refused = modalSpec(c, { ok: false, reason: "x" }, "ownerName");
    assert.ok(refused && !/replaces_settled/.test(refused.detail), "the stored-state advice is only with the clause");
    const event = modalSpec({ kind: "field", owner: "Sent", name: "orderId", where: ["event", "locked"], hasReplaces: false, lockRecordsField: true, declRange: { start: 0, end: 1 } }, { ok: true }, "id");
    assert.ok(event && !/Stored records/.test(event.detail), "an event field gets no stored-state line");
    const held = modalSpec({ kind: "field", owner: "Address", name: "street", where: ["store"], hasReplaces: false, lockRecordsField: true, declRange: { start: 0, end: 1 } }, { ok: true }, "road");
    assert.ok(held && !/Stored records/.test(held.detail), "a record field held in agent state is not a store declaration");
  });

  it("wire and event positions name their consequence", () => {
    const wire = modalSpec({ kind: "field", owner: "Address", name: "street", where: ["wire"], hasReplaces: false, lockRecordsField: false, declRange: { start: 0, end: 1 } }, { ok: false, reason: "x" }, "road");
    assert.match(wire!.detail, /on the wire \(type Address\)/);
    assert.match(wire!.detail, /Callers:/);
    const event = modalSpec({ kind: "field", owner: "Sent", name: "orderId", where: ["event", "locked"], hasReplaces: false, lockRecordsField: true, declRange: { start: 0, end: 1 } }, { ok: false, reason: "x" }, "id");
    assert.match(event!.detail, /locked event Sent/);
    assert.match(event!.detail, /bynk\.event\.non_additive_schema_change/);
  });

  it("plain and unknown raise no modal", () => {
    assert.strictEqual(modalSpec({ kind: "plain" }, { ok: true }, "x"), undefined);
    assert.strictEqual(modalSpec({ kind: "unknown" }, { ok: true }, "x"), undefined);
  });

  it("the message after the edit ends with Show Contract Diff and never mentions Undo", () => {
    for (const m of [afterMessage("replaces", "Cart", "Basket"), afterMessage("anyway", "Cart", "Basket")]) {
      assert.ok(m && /Show Contract Diff/.test(m) && !/undo/i.test(m));
    }
    assert.strictEqual(afterMessage("cancel", "Cart", "Basket"), undefined);
  });

  it("the clause text", () => assert.strictEqual(replacesClause("Cart"), " replaces Cart"));
});

describe("renameContractPromptCore: the budget (#227, Q11)", () => {
  it("is 1.5 s", () => assert.strictEqual(CLASSIFY_BUDGET_MS, 1500));
  it("returns the value in time", async () => {
    assert.deepStrictEqual(await withBudget(Promise.resolve(7), 50), { ok: true, value: 7 });
  });
  it("a slow answer is a timeout, not an exception", async () => {
    const slow = new Promise<number>((r) => setTimeout(() => r(1), 200));
    assert.deepStrictEqual(await withBudget(slow, 20), { ok: false, reason: "timeout" });
  });
  it("a rejection is `failed`, not an exception", async () => {
    assert.deepStrictEqual(await withBudget(Promise.reject(new Error("x")), 50), { ok: false, reason: "failed" });
  });
});

describe("renameContractPromptCore: typeModel's answer (#227)", () => {
  const model = {
    types: [
      { unit: "shop", name: "Address", boundary: { wire: true, store: [] } },
      { unit: "shop", name: "Sent", boundary: { wire: false, locked: "event", store: ["Cart"] } },
      { unit: "other", name: "Address", boundary: { wire: false, store: [] } },
    ],
  };
  it("finds the owning type by unit and name", () => {
    assert.deepStrictEqual(boundaryOf(model, "shop", "Address"), { status: "ok", boundary: { wire: true, store: [] } });
    assert.deepStrictEqual(boundaryOf(model, "shop", "Sent"), { status: "ok", boundary: { wire: false, locked: "event", store: ["Cart"] } });
    assert.deepStrictEqual(boundaryOf(model, "other", "Address"), { status: "ok", boundary: { wire: false, store: [] } });
  });
  for (const [label, m, unit, name] of [
    ["a type the model does not hold", model, "shop", "Nope"],
    ["null", null, "shop", "Address"],
    ["a reply that is not the shape", { types: "x" }, "shop", "Address"],
    ["a type with no boundary", { types: [{ unit: "shop", name: "Address" }] }, "shop", "Address"],
  ] as const) {
    it(`${label} is failed (unknown, so plain)`, () => {
      assert.deepStrictEqual(boundaryOf(m, unit, name), { status: "failed" });
    });
  }
});

describe("renameContractPromptCore: is the rename applied (#227)", () => {
  const before = "context shop\n\nagent Cart {\n  key id: String\n}\n\nevent Sent = {\n  orderId: String,\n}\n";
  it("an agent class: not before, yes after, with or without the clause", () => {
    assert.strictEqual(renameShowsApplied(before, "agent", "anyway", "Cart", "Basket"), false);
    assert.strictEqual(renameShowsApplied(before.replace("agent Cart", "agent Basket"), "agent", "anyway", "Cart", "Basket"), true);
    const withClause = before.replace("agent Cart", "agent Basket replaces Cart");
    assert.strictEqual(renameShowsApplied(withClause, "agent", "replaces", "Cart", "Basket"), true);
    assert.strictEqual(renameShowsApplied(before.replace("agent Cart", "agent Basket"), "agent", "replaces", "Cart", "Basket"), false, "the clause was chosen but is not there");
  });
  it("ordinary typing in the file does not count", () => {
    assert.strictEqual(renameShowsApplied(before + "// typing Basket replaces Cart\n", "agent", "replaces", "Cart", "Basket"), false);
    assert.strictEqual(renameShowsApplied(before.replace("key id", "key idd"), "agent", "anyway", "Cart", "Basket"), false);
  });
  it("a field: the declaration reads the new name and not the old", () => {
    assert.strictEqual(renameShowsApplied(before, "field", "anyway", "orderId", "orderRef"), false);
    assert.strictEqual(renameShowsApplied(before.replace("orderId", "orderRef"), "field", "anyway", "orderId", "orderRef"), true);
    assert.strictEqual(renameShowsApplied("agent A {\n  store owner: Cell[String]\n}\n".replace("owner", "who"), "field", "anyway", "owner", "who"), true);
  });
  it("a one-line record: the field after `{` or `,` counts, as the insertion accepts it", () => {
    const one = "type R = { street: String, b: Int }\n";
    assert.strictEqual(renameShowsApplied(one, "field", "anyway", "street", "road"), false);
    assert.strictEqual(renameShowsApplied(one.replace("street", "road"), "field", "anyway", "street", "road"), true);
    assert.strictEqual(renameShowsApplied("type R = { road: String replaces street, b: Int }\n", "field", "replaces", "street", "road"), true);
    assert.strictEqual(renameShowsApplied("type R = { road: String, b: Int }\n", "field", "replaces", "street", "road"), false, "the clause was chosen but is not there");
    assert.strictEqual(renameShowsApplied("type R = { a: Int, road: String replaces street }\n", "field", "replaces", "street", "road"), true, "after a comma");
  });

  it("a name with a regex metacharacter cannot break the match", () => {
    assert.strictEqual(renameShowsApplied(before, "field", "anyway", "a.b", "c+d"), false);
  });
});
