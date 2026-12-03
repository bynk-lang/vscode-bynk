// Unit coverage for `actualOf` (#243): the tested value of a failed `expect … is`
// as a `bynk test --format json` case record carries it.

import * as assert from "assert";

import { actualOf, messageWithActual } from "../../src/testActualCore";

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

describe("messageWithActual (#243)", () => {
  it("puts the whole value on its own line", () => {
    const long = `Some("${"x".repeat(2100)}")`;
    assert.strictEqual(messageWithActual("expect r is Ok(_)", long), `expect r is Ok(_)\nactual: ${long}`);
  });

  it("leaves a message unchanged byte for byte without an actual", () => {
    assert.strictEqual(messageWithActual("expect r is Ok(_)\n  r was 1", undefined), "expect r is Ok(_)\n  r was 1");
  });

  it("does not repeat a value the message already holds in full", () => {
    const m = "expect r is Ok(_)\n  r was 1";
    assert.strictEqual(messageWithActual(m, "1"), m);
  });
});
