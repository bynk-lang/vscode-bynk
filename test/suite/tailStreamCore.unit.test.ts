// #223/#224 slice 0: line framing, the bounded queue, and the reconnect schedule (3.2, 3.3).

import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "node:path";

import {
  BACKOFF_SECONDS,
  IngestQueue,
  JITTER,
  LineFramer,
  MAX_ATTEMPTS,
  reconnectDelayMs,
  ReconnectPolicy,
  RESET_AFTER_MS,
} from "../../src/tailStreamCore";

const TEXT = fs.readFileSync(path.resolve(__dirname, "../../../test/fixtures/tail/bynk-tail-events.jsonl"), "utf8");
const WHOLE = TEXT.split("\n").filter((l) => l !== "");

describe("LineFramer", () => {
  it("reads the same lines wherever the chunks split (the compiler's own chunk sizes)", () => {
    for (const size of [1, 2, 3, 7, 64, 1000, TEXT.length]) {
      const framer = new LineFramer();
      const got: string[] = [];
      for (let i = 0; i < TEXT.length; i += size) got.push(...framer.push(TEXT.slice(i, i + size)));
      assert.deepStrictEqual(got, WHOLE, `chunks of ${size}`);
      assert.strictEqual(framer.finish(), undefined);
    }
  });

  it("reads CRLF and returns an unterminated last line on finish", () => {
    const f = new LineFramer();
    assert.deepStrictEqual(f.push("a\r\nb\r\nc"), ["a", "b"]);
    assert.strictEqual(f.finish(), "c");
    assert.strictEqual(f.finish(), undefined);
  });

  it("drops an oversized line once, counts it, and resumes at the next newline", () => {
    const f = new LineFramer(100);
    const out = [...f.push("ok1\n"), ...f.push("x".repeat(60)), ...f.push("y".repeat(60)), ...f.push("z".repeat(500) + "\nok2\n")];
    assert.deepStrictEqual(out, ["ok1", "ok2"]);
    assert.strictEqual(f.counters.oversized, 1);
  });

  it("drops a complete oversized line inside one chunk and keeps its neighbours", () => {
    const f = new LineFramer(50);
    assert.deepStrictEqual(f.push(`a\n${"b".repeat(80)}\nc\n`), ["a", "c"]);
    assert.strictEqual(f.counters.oversized, 1);
  });

  it("counts bytes, not characters", () => {
    const f = new LineFramer(10);
    assert.deepStrictEqual(f.push("😀😀😀\n"), []); // 12 bytes
    assert.strictEqual(f.counters.oversized, 1);
  });

  it("holds at most the cap while a line never ends", () => {
    const f = new LineFramer(1000);
    for (let i = 0; i < 1000; i++) f.push("q".repeat(100));
    assert.strictEqual(f.counters.oversized, 1, "one report for the one runaway line");
  });
});

describe("IngestQueue", () => {
  it("drops the oldest when full, counts it, and keeps the newest", () => {
    const q = new IngestQueue<number>(3);
    for (let i = 1; i <= 5; i++) q.push(i);
    assert.strictEqual(q.counters.overQueue, 2);
    assert.deepStrictEqual(q.drain(10), [3, 4, 5]);
    assert.strictEqual(q.length, 0);
  });

  it("drains in batches, oldest first", () => {
    const q = new IngestQueue<number>(100);
    for (let i = 0; i < 10; i++) q.push(i);
    assert.deepStrictEqual(q.drain(4), [0, 1, 2, 3]);
    assert.deepStrictEqual(q.drain(4), [4, 5, 6, 7]);
    q.clear();
    assert.deepStrictEqual(q.drain(4), []);
  });
});

describe("reconnectDelayMs", () => {
  it("follows 2, 4, 8, 16, 30 seconds, jittered within 20 percent", () => {
    BACKOFF_SECONDS.forEach((s, i) => {
      assert.strictEqual(reconnectDelayMs(i + 1, () => 0.5), s * 1000);
      assert.strictEqual(reconnectDelayMs(i + 1, () => 0), Math.round(s * 1000 * (1 - JITTER)));
      assert.ok(reconnectDelayMs(i + 1, () => 0.999999) <= s * 1000 * (1 + JITTER));
    });
    assert.strictEqual(reconnectDelayMs(99, () => 0.5), 30_000, "clamps to the last step");
    assert.strictEqual(reconnectDelayMs(0, () => 0.5), 2_000);
  });
});

describe("ReconnectPolicy", () => {
  const fixed = () => 0.5;

  it("does not retry a process that ended before tail_started", () => {
    const p = new ReconnectPolicy(fixed);
    assert.deepStrictEqual(p.exited(1000), { action: "failed-to-start" });
  });

  it("retries after an unexpected exit with the backoff, then gives up after five", () => {
    const p = new ReconnectPolicy(fixed);
    let now = 0;
    const seen: unknown[] = [];
    for (let i = 0; i < MAX_ATTEMPTS + 1; i++) {
      p.started(now);
      now += 1000;
      seen.push(p.exited(now));
    }
    assert.deepStrictEqual(seen.slice(0, 5), [2, 4, 8, 16, 30].map((s, i) => ({ action: "retry", delayMs: s * 1000, attempt: i + 1 })));
    assert.deepStrictEqual(seen[5], { action: "give-up", attempts: 5 });
  });

  it("uses up an attempt when a retry ends before tail_started, and gives up after five", () => {
    const p = new ReconnectPolicy(fixed);
    p.started(0);
    const seen: unknown[] = [p.exited(1000)]; // a drop after streaming: attempt 1
    for (let i = 0; i < 5; i++) seen.push(p.exited(2000 + i)); // the retries never reach tail_started
    assert.deepStrictEqual(seen.slice(0, 5), [2, 4, 8, 16, 30].map((s, i) => ({ action: "retry", delayMs: s * 1000, attempt: i + 1 })));
    assert.deepStrictEqual(seen[5], { action: "give-up", attempts: 5 });
  });

  it("starts the attempts over after ten minutes of stream", () => {
    const p = new ReconnectPolicy(fixed);
    for (let i = 0; i < 4; i++) {
      p.started(i);
      p.exited(i + 1);
    }
    p.started(10_000);
    assert.deepStrictEqual(p.exited(10_000 + RESET_AFTER_MS), { action: "retry", delayMs: 2000, attempt: 1 });
  });

  it("never retries after stop, even mid-backoff", () => {
    const p = new ReconnectPolicy(fixed);
    p.started(0);
    assert.strictEqual(p.exited(5).action, "retry");
    p.stop();
    p.started(10);
    assert.deepStrictEqual(p.exited(20), { action: "stopped" });
    assert.ok(p.isStopped);
  });
});
