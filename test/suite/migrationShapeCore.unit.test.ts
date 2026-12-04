// #228 slice 4: the side-by-side's pure core (docs/design/migration-step.md, 4.8).
// The sample is the shape of the compiler's own test of `bynk/agentShape`
// (bynk-lsp `agent_shape_returns_the_declared_and_the_locked_shape_like_for_like`,
// v0.902.18, bynk-lang/bynk#4984). Acceptances and refusals.

import * as assert from "assert";
import { readNonAdditiveData } from "../../src/migrationRenameCore";
import { changeLines, comparable, readAgentShape, shapeDocument, shapeFieldLines, type ShapeField } from "../../src/migrationShapeCore";

const field = (over: Record<string, unknown> = {}) => ({
  name: "seen",
  kind: "Map",
  type: "String, Int",
  refinement: "String, Int where Positive",
  renamedFrom: [],
  paths: [{ path: "seen", type: "String, Int" }],
  ...over,
});

const ANSWER = {
  agent: "shop.cart.Cart",
  lock: "read",
  declared: [field(), field({ name: "owner", kind: "Cell", type: "String", refinement: "String", renamedFrom: ["customer"], paths: [{ path: "owner", type: "String" }] })],
  locked: { version: 2, floor: 1, fields: [field()] },
};

describe("migrationShapeCore: readAgentShape", () => {
  it("reads the answer", () => {
    const s = readAgentShape(ANSWER);
    assert.strictEqual(s?.agent, "shop.cart.Cart");
    assert.strictEqual(s?.declared.length, 2);
    assert.deepStrictEqual([s?.locked?.version, s?.locked?.floor], [2, 1]);
    assert.deepStrictEqual(s?.declared[1].renamedFrom, ["customer"]);
  });
  it("reads an answer with no locked half", () => assert.strictEqual(readAgentShape({ ...ANSWER, lock: "absent", locked: undefined })?.locked, undefined));
  const refused: [string, unknown][] = [
    ["null", null],
    ["a string", "x"],
    ["no agent", { ...ANSWER, agent: undefined }],
    ["an unknown lock state", { ...ANSWER, lock: "stale" }],
    ["declared not an array", { ...ANSWER, declared: {} }],
    ["a field without a name", { ...ANSWER, declared: [field({ name: "" })] }],
    ["a field with a numeric type", { ...ANSWER, declared: [field({ type: 3 })] }],
    ["renamedFrom with a number", { ...ANSWER, declared: [field({ renamedFrom: [1] })] }],
    ["a path without a type", { ...ANSWER, declared: [field({ paths: [{ path: "a" }] })] }],
    ["a locked half without a version", { ...ANSWER, locked: { floor: 1, fields: [] } }],
    ["a fractional floor", { ...ANSWER, locked: { version: 2, floor: 1.5, fields: [] } }],
    ["locked fields malformed", { ...ANSWER, locked: { version: 2, floor: 1, fields: [{}] } }],
  ];
  for (const [what, raw] of refused) it(`refuses ${what}`, () => assert.strictEqual(readAgentShape(raw), undefined));
});

describe("migrationShapeCore: comparable", () => {
  it("compares a read lock that records the class", () => {
    const c = comparable(readAgentShape(ANSWER), "shop.cart.Cart");
    assert.ok(c.ok);
    if (c.ok) assert.strictEqual(c.version, 2);
  });
  const refusals: [string, unknown, string, RegExp][] = [
    ["no answer", null, "shop.cart.Cart", /did not answer/],
    ["another class", ANSWER, "shop.cart.Other", /another class/],
    ["an absent lock", { ...ANSWER, lock: "absent", locked: undefined }, "shop.cart.Cart", /no bynk\.schema\.lock/],
    ["an unreadable lock", { ...ANSWER, lock: "unreadable", locked: undefined }, "shop.cart.Cart", /cannot be read/],
    ["a class the lock does not record", { ...ANSWER, locked: undefined }, "shop.cart.Cart", /records no class shop\.cart\.Cart/],
  ];
  for (const [what, raw, cls, re] of refusals) {
    it(`refuses ${what}`, () => {
      const c = comparable(readAgentShape(raw), cls);
      assert.strictEqual(c.ok, false);
      if (!c.ok) assert.match(c.reason, re);
    });
  }
});

describe("migrationShapeCore: the documents", () => {
  const data = readNonAdditiveData({
    agent: "shop.cart.Cart",
    lockedVersion: 2,
    removed: [{ name: "owner", kind: "Cell", type: "String" }],
    retyped: [{ name: "seen", oldType: "String, Int", newType: "String, Bool", detail: null }],
    rekinded: [],
    renameHints: [{ from: "owner", to: "ownerName" }],
    renameAmbiguous: false,
  })!;
  const fields = (raw: unknown[]): ShapeField[] => readAgentShape({ ...ANSWER, declared: raw })!.declared;

  it("lists a field the same way on both sides, with its rename, refinement and positions", () => {
    const [seen, owner] = fields([field({ paths: [{ path: "seen", type: "String, Int" }, { path: "seen{}", type: "Int" }] }), ANSWER.declared[1]]);
    assert.deepStrictEqual(shapeFieldLines(seen), ["seen: Map[String, Int]", "  refined: String, Int where Positive", "  seen{}: Int"]);
    assert.deepStrictEqual(shapeFieldLines(owner), ["owner: Cell[String] (was customer)"]);
  });
  it("heads both documents with the compiler's change list, from the data", () => {
    assert.deepStrictEqual(changeLines(data), ["removed: owner", "retyped: seen", "looks like a rename: owner -> ownerName"]);
    const locked = shapeDocument("locked", "shop.cart.Cart", 2, fields([field()]), data);
    const declared = shapeDocument("declared", "shop.cart.Cart", 2, fields([field({ name: "ownerName", kind: "Cell", type: "String", refinement: "String", paths: [] })]), data);
    const head = (t: string) => t.split("\n").slice(0, 6).join("\n");
    assert.strictEqual(head(locked), head(declared), "the heading is identical, so the diff shows the shapes");
    assert.ok(locked.includes("Stored as version 2 (bynk.schema.lock):\n  seen: Map[String, Int]"), locked);
    assert.ok(declared.includes("Declared in the source (as the lock would record it now):\n  ownerName: Cell[String]\n"), declared);
  });
  it("says so for a side with no fields", () => assert.ok(shapeDocument("declared", "c.A", 1, [], data).includes("(no stored fields)")));
});
