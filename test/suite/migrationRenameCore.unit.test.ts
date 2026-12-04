// #228 slice 4: the pure core of **Rename with replaces** on
// `bynk.agent.non_additive_state_change` (docs/design/migration-step.md, 4.5, Q7).
// The payload is the compiler's own, from the test `a_non_additive_state_change_carries_structured_data`
// in bynk-lsp (v0.902.18, bynk-lang/bynk#4983). Acceptances and refusals.

import * as assert from "assert";
import {
  findStoreField,
  readNonAdditiveData,
  renameInsertion,
  renameOffer,
  renamePickItems,
  RENAME_PICK,
  STEP_PICK,
  type NonAdditiveData,
} from "../../src/migrationRenameCore";

const PAYLOAD = {
  agent: "shop.cart.Cart",
  lockedVersion: 4,
  removed: [{ name: "owner", kind: "Cell", type: "String" }],
  retyped: [],
  rekinded: [],
  renameHints: [{ from: "owner", to: "ownerName" }],
  renameAmbiguous: false,
};

const data = (over: Record<string, unknown> = {}): NonAdditiveData => {
  const d = readNonAdditiveData({ ...PAYLOAD, ...over });
  assert.ok(d, "the payload reads");
  return d;
};

describe("migrationRenameCore: readNonAdditiveData", () => {
  it("reads the compiler's payload", () => {
    assert.deepStrictEqual(readNonAdditiveData(PAYLOAD), {
      agent: "shop.cart.Cart",
      lockedVersion: 4,
      removed: [{ name: "owner" }],
      retyped: [],
      rekinded: [],
      renameHints: [{ from: "owner", to: "ownerName" }],
      renameAmbiguous: false,
    });
  });
  it("reads retyped and re-kinded entries by name", () => {
    const d = readNonAdditiveData({ ...PAYLOAD, removed: [], retyped: [{ name: "a", oldType: "String", newType: "Int", detail: null }], rekinded: [{ name: "b", oldKind: "Cell", newKind: "Set" }], renameHints: [] });
    assert.deepStrictEqual([d?.retyped, d?.rekinded], [[{ name: "a" }], [{ name: "b" }]]);
  });
  const refused: [string, unknown][] = [
    ["undefined (an older server)", undefined],
    ["null", null],
    ["a string", "owner"],
    ["an array", []],
    ["no agent", { ...PAYLOAD, agent: undefined }],
    ["an empty agent", { ...PAYLOAD, agent: "" }],
    ["a string version", { ...PAYLOAD, lockedVersion: "4" }],
    ["a fractional version", { ...PAYLOAD, lockedVersion: 4.5 }],
    ["a negative version", { ...PAYLOAD, lockedVersion: -1 }],
    ["no removed list", { ...PAYLOAD, removed: undefined }],
    ["a removed entry without a name", { ...PAYLOAD, removed: [{ kind: "Cell" }] }],
    ["a removed entry with an empty name", { ...PAYLOAD, removed: [{ name: "" }] }],
    ["a non-object retyped entry", { ...PAYLOAD, retyped: ["a"] }],
    ["rekinded not an array", { ...PAYLOAD, rekinded: {} }],
    ["hints not an array", { ...PAYLOAD, renameHints: {} }],
    ["a hint without `to`", { ...PAYLOAD, renameHints: [{ from: "owner" }] }],
    ["a hint with a numeric name", { ...PAYLOAD, renameHints: [{ from: 1, to: "x" }] }],
    ["ambiguity not a boolean", { ...PAYLOAD, renameAmbiguous: "no" }],
  ];
  for (const [what, raw] of refused) it(`refuses ${what}`, () => assert.strictEqual(readNonAdditiveData(raw), undefined));
});

describe("migrationRenameCore: renameOffer", () => {
  const v = "0.902.18";
  it("offers the one rename", () => assert.deepStrictEqual(renameOffer(data(), "shop.cart.Cart", true, v), { ok: true, from: "owner", to: "ownerName" }));
  it("offers on the reported version when the flag is absent", () => assert.strictEqual(renameOffer(data(), "shop.cart.Cart", undefined, v).ok, true));
  const refusals: [string, NonAdditiveData | undefined, string, boolean | undefined, string | undefined][] = [
    ["no data", undefined, "shop.cart.Cart", true, v],
    ["data for another class", data(), "shop.cart.Other", true, v],
    ["an ambiguous hint", data({ renameHints: [], renameAmbiguous: true }), "shop.cart.Cart", true, v],
    ["no hint", data({ renameHints: [] }), "shop.cart.Cart", true, v],
    ["two hints", data({ renameHints: [{ from: "owner", to: "a" }, { from: "owner", to: "b" }] }), "shop.cart.Cart", true, v],
    ["an old name that was not removed", data({ removed: [{ name: "other" }] }), "shop.cart.Cart", true, v],
    ["a new name that is also removed", data({ removed: [{ name: "owner" }, { name: "ownerName" }] }), "shop.cart.Cart", true, v],
    ["identical names", data({ renameHints: [{ from: "owner", to: "owner" }] }), "shop.cart.Cart", true, v],
    ["a name that is not an identifier", data({ renameHints: [{ from: "owner", to: "a b" }] }), "shop.cart.Cart", true, v],
    ["a server that does not parse the clause", data(), "shop.cart.Cart", undefined, "0.700.0"],
    ["a server of unknown version", data(), "shop.cart.Cart", undefined, undefined],
  ];
  for (const [what, d, cls, flag, ver] of refusals) it(`refuses ${what}`, () => assert.strictEqual(renameOffer(d, cls, flag, ver).ok, false));
});

const SRC = `context shop.cart

agent Other {
  key id: String
  store ownerName: Cell[Int]
}

agent Cart {
  key id: String

  store ownerName: Cell[String]
  // store ownerName: Cell[Bool]
  store items: Map[String, Int]

  on call ping() -> Effect[Int] {
    1
  }
}
`;

describe("migrationRenameCore: findStoreField and renameInsertion", () => {
  it("finds the field inside the named agent only", () => {
    const at = findStoreField(SRC, "Cart", "ownerName");
    assert.ok(at !== undefined);
    assert.strictEqual(SRC.slice(at, at + 9), "ownerName");
    assert.ok(at > SRC.indexOf("agent Cart"), "not the other agent's field");
  });
  it("is not fooled by a comment", () => assert.strictEqual(findStoreField(SRC.replace("  store ownerName: Cell[String]\n", ""), "Cart", "ownerName"), undefined));
  it("refuses a missing agent, a missing field, and a field declared twice", () => {
    assert.strictEqual(findStoreField(SRC, "Nope", "ownerName"), undefined);
    assert.strictEqual(findStoreField(SRC, "Cart", "owner"), undefined);
    assert.strictEqual(findStoreField(SRC.replace("store items", "store ownerName"), "Cart", "ownerName"), undefined);
  });
  it("inserts ` replaces owner` after the type", () => {
    const ins = renameInsertion(SRC, { from: "owner", to: "ownerName" }, "Cart");
    assert.ok(ins.ok);
    if (!ins.ok) return;
    const out = SRC.slice(0, ins.offset) + ins.text + SRC.slice(ins.offset);
    assert.ok(out.includes("  store ownerName: Cell[String] replaces owner\n"), out);
    assert.ok(out.includes("store ownerName: Cell[Int]\n"), "the other agent is untouched");
  });
  it("refuses a clause already there", () => {
    const ins = renameInsertion(SRC.replace("Cell[String]\n", "Cell[String] replaces owner\n"), { from: "owner", to: "ownerName" }, "Cart");
    assert.strictEqual(ins.ok, false);
  });
  it("refuses a store field whose next line starts with an annotation (it may belong to that field)", () => {
    const text = SRC.replace("  store ownerName: Cell[String]\n", "  store ownerName: Cell[String]\n  @ttl(60)\n");
    const ins = renameInsertion(text, { from: "owner", to: "ownerName" }, "Cart");
    assert.strictEqual(ins.ok, false);
    if (!ins.ok) assert.match(ins.reason, /annotation/);
  });
  it("refuses when the field is not found", () => assert.strictEqual(renameInsertion(SRC, { from: "owner", to: "missing" }, "Cart").ok, false));
});

describe("migrationRenameCore: the pick", () => {
  it("leads with the rename and keeps the step second", () => {
    const items = renamePickItems("owner", "ownerName");
    assert.deepStrictEqual(items.map((i) => i.label), [RENAME_PICK, STEP_PICK]);
    assert.ok(items[0].detail.includes('"owner"') && items[0].detail.includes('"ownerName"'));
    for (const i of renamePickItems("owner", "ownerName", true)) assert.ok(!i.label.includes("`") && !i.detail.includes("`"), "plain text: no backticks");
  });
});
