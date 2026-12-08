// #333 slice 3: the clock the deploy readiness check reads to call a test run stale. It is the shell's, made at
// activation, so a save before the deploy body first loads still counts.

import * as assert from "assert";

import { SourceClock } from "../../src/sourceClock";

class FakeHub {
  private listeners = new Set<() => void>();
  onDidChangeSource(l: () => void): { dispose(): void } {
    this.listeners.add(l);
    return { dispose: () => void this.listeners.delete(l) };
  }
  save(): void {
    for (const l of [...this.listeners]) l();
  }
  get count(): number {
    return this.listeners.size;
  }
}

describe("SourceClock (#333, slice 3)", () => {
  it("is 0 until a source changes, then the time of the last change", () => {
    let now = 1000;
    const hub = new FakeHub();
    const clock = new SourceClock(hub, () => now);
    assert.strictEqual(clock.lastChange, 0);
    hub.save();
    now = 2500;
    hub.save();
    assert.strictEqual(clock.lastChange, 2500);
  });

  it("counts a save made before whoever reads it exists, so a test run before it is stale", () => {
    const hub = new FakeHub();
    const clock = new SourceClock(hub, () => 5000);
    hub.save(); // saved after the run began at 4000, before the deploy body loaded
    const run = { startedAt: 4000 };
    assert.ok(run.startedAt < clock.lastChange, "the run is stale");
    assert.ok(!(6000 < clock.lastChange), "a run that began after the save is current");
  });

  it("stops listening when disposed", () => {
    const hub = new FakeHub();
    const clock = new SourceClock(hub);
    assert.strictEqual(hub.count, 1);
    clock.dispose();
    assert.strictEqual(hub.count, 0);
    hub.save();
    assert.strictEqual(clock.lastChange, 0);
  });
});
