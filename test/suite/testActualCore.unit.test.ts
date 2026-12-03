// Unit coverage for `actualOf` (#243): the tested value of a failed `expect … is`
// as a `bynk test --format json` case record carries it.

import * as assert from "assert";

import { actualOf } from "../../src/testActualCore";

describe("actualOf (#243)", () => {
  it("returns the whole text of a string `actual`", () => {
    const long = `Some("${"x".repeat(2100)}")`;
    assert.strictEqual(actualOf({ actual: '{"tag":"Err","error":"not a number: x"}' }), '{"tag":"Err","error":"not a number: x"}');
    assert.strictEqual(actualOf({ actual: long }), long);
  });

  it("returns nothing for a record from a toolchain that predates the field", () => {
    assert.strictEqual(actualOf({}), undefined);
  });

  it("ignores an `actual` of the wrong type, or empty, without throwing", () => {
    for (const bad of [42, true, null, { tag: "Err" }, ["a"], ""]) {
      assert.strictEqual(actualOf({ actual: bad }), undefined, JSON.stringify(bad));
    }
  });
});
