import * as assert from "assert";

import { crashBudget } from "../../src/web/crashBudgetCore";

describe("the crashed worker's restart budget (#369)", () => {
  it("allows the limit's worth of restarts, then refuses", () => {
    const b = crashBudget(3, 1000);
    assert.deepStrictEqual([0, 10, 20].map((t) => b.allowRestart(t)), [true, true, true]);
    assert.strictEqual(b.allowRestart(30), false, "the fourth crash in the window is not restarted");
  });

  it("stays refused once spent, even after the window passes (no restart loop)", () => {
    const b = crashBudget(1, 1000);
    assert.strictEqual(b.allowRestart(0), true);
    assert.strictEqual(b.allowRestart(1), false);
    assert.strictEqual(b.allowRestart(1_000_000), false);
  });

  it("forgets crashes that fall outside the window", () => {
    const b = crashBudget(2, 1000);
    assert.strictEqual(b.allowRestart(0), true);
    assert.strictEqual(b.allowRestart(500), true);
    assert.strictEqual(b.allowRestart(1200), true, "the first crash has aged out");
  });
});
