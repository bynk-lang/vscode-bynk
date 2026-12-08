// #333, slice 0: the activation timing line and its seam value.

import * as assert from "assert";

import { activationLine, activationMs, recordActivation } from "../../src/activationTimingCore";

describe("activation timing (#333)", () => {
  it("words the log line with whole milliseconds", () => {
    assert.strictEqual(activationLine(41.6), "activated in 42 ms");
    assert.strictEqual(activationLine(0.2), "activated in 0 ms");
  });

  it("answers undefined until activation has been recorded, then the recorded time", () => {
    assert.strictEqual(activationMs(), undefined);
    recordActivation(17.25);
    assert.strictEqual(activationMs(), 17.25);
  });
});
