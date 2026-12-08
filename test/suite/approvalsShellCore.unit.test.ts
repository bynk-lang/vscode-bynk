// #333 slice 4: how the approvals' shell reads a driver's output. It decides whether the body loads at all,
// so a refusal matters as much as an acceptance: output that does not report an unapproved requirement must
// never load it, and a diagnostic for a different code must not either.

import * as assert from "assert";

import { UNAPPROVED_CODE, reportsUnapproved } from "../../src/approvalsShellCore";

describe("reportsUnapproved (#333 slice 4: the shell's cue to load the approvals)", () => {
  it("accepts the code named anywhere in the output, as a deploy's failure text does", () => {
    assert.strictEqual(reportsUnapproved(`deploy failed: ${UNAPPROVED_CODE}: zod ^3.0.0`), true);
  });

  it("accepts a short-format diagnostic carrying the code", () => {
    assert.strictEqual(reportsUnapproved(`bynk.lock:3:1: error[${UNAPPROVED_CODE}]: npm package awaits approval`), true);
  });

  it("refuses output that reports nothing, an empty output and another code", () => {
    assert.strictEqual(reportsUnapproved(""), false);
    assert.strictEqual(reportsUnapproved("Compiled 12 units.\n"), false);
    assert.strictEqual(reportsUnapproved("src/a.bynk:1:1: error[bynk.type.mismatch]: expected Int"), false);
  });
});
