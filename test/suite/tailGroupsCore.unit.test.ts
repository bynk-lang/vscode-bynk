// #223 slice 0: grouping production exceptions, their counts and their bounds (4.1, 3.2).

import * as assert from "assert";

import { ErrorGroups, formatAge, normaliseMessage, topBynkFrame } from "../../src/tailGroupsCore";
import { parseTailEvent, type TailException } from "../../src/tailEventsCore";

const T0 = 1_800_000_000_000;
const MIN = 60_000;

function exception(over: Partial<TailException> = {}): TailException {
  return {
    event: "exception",
    worker: "shop-orders",
    context: "shop.orders",
    outcome: "exception",
    method: "POST",
    route: "/orders/:id",
    status: 500,
    at: null,
    name: "Error",
    message: "boom",
    frames: ["at http_POST (src/a.bynk:10:1)", "at index.js:9:9"],
    ...over,
  };
}

describe("topBynkFrame", () => {
  it("picks the first frame that names a .bynk location, skipping bundle frames", () => {
    assert.deepStrictEqual(topBynkFrame(["at index.js:9:9", "at f (src/a.bynk:4:2)", "at g (src/b.bynk:1:1)"]), { file: "src/a.bynk", line: 4, col: 2 });
  });
  it("accepts an absolute path as bynk prints it", () => {
    assert.deepStrictEqual(topBynkFrame(["at http_POST (/p/src/a.bynk:10:1)"]), { file: "/p/src/a.bynk", line: 10, col: 1 });
  });
  it("is undefined when no frame is in a .bynk file", () => {
    assert.strictEqual(topBynkFrame(["at index.js:9:9", "garbage"]), undefined);
    assert.strictEqual(topBynkFrame([]), undefined);
  });
});

describe("normaliseMessage", () => {
  it("folds numbers, quoted strings and uuids", () => {
    assert.strictEqual(normaliseMessage("order 4417 not found"), normaliseMessage("order 9 not found"));
    assert.strictEqual(normaliseMessage('no user "ada"'), normaliseMessage('no user "grace"'));
    assert.strictEqual(normaliseMessage("x 9f3a1c7e-1111-4222-8333-444455556666"), normaliseMessage("x 00000000-0000-4000-8000-000000000000"));
    assert.notStrictEqual(normaliseMessage("order not found"), normaliseMessage("order not paid"));
  });
});

describe("ErrorGroups", () => {
  it("puts two exceptions of one place and message in one group", () => {
    const g = new ErrorGroups();
    g.add("staging", exception({ message: "order 4417 not found" }), T0);
    const group = g.add("staging", exception({ message: "order 9 not found" }), T0 + 1000);
    assert.strictEqual(g.size, 1);
    assert.strictEqual(group.count, 2);
    assert.deepStrictEqual(group.top, { file: "src/a.bynk", line: 10, col: 1 });
    assert.strictEqual(group.firstSeen, T0);
    assert.strictEqual(group.lastSeen, T0 + 1000);
    assert.strictEqual(group.occurrences.length, 2);
  });

  it("separates environments, Workers, names, frames and messages", () => {
    const g = new ErrorGroups();
    g.add("staging", exception(), T0);
    g.add("production", exception(), T0);
    g.add("staging", exception({ worker: "shop-pay" }), T0);
    g.add("staging", exception({ name: "TypeError" }), T0);
    g.add("staging", exception({ frames: ["at f (src/a.bynk:99:1)"] }), T0);
    g.add("staging", exception({ message: "other" }), T0);
    assert.strictEqual(g.size, 6);
  });

  it("keeps an exception with no .bynk frame as a group with no top", () => {
    const g = new ErrorGroups();
    const group = g.add("staging", exception({ frames: ["at index.js:9:9"] }), T0);
    assert.strictEqual(group.top, undefined);
  });

  it("counts the last hour and rolls the buckets under a fake clock", () => {
    const g = new ErrorGroups();
    const group = g.add("staging", exception(), T0);
    g.add("staging", exception(), T0 + 5 * MIN);
    g.add("staging", exception(), T0 + 5 * MIN + 1000);
    assert.strictEqual(g.lastHour(group, T0 + 5 * MIN), 3);
    assert.strictEqual(g.lastHour(group, T0 + 59 * MIN), 3);
    assert.strictEqual(g.lastHour(group, T0 + 61 * MIN), 2, "the first has left the hour");
    assert.strictEqual(g.lastHour(group, T0 + 66 * MIN), 0, "all have");
    g.add("staging", exception(), T0 + 3 * 60 * MIN);
    assert.strictEqual(group.count, 4);
    assert.strictEqual(g.lastHour(group, T0 + 3 * 60 * MIN), 1);
  });

  it("counts an exception in the minute it happened, even when it arrives after a later one (event time, #5045)", () => {
    const g = new ErrorGroups();
    const group = g.add("staging", exception(), T0 + 10 * MIN);
    g.add("staging", exception(), T0 + 4 * MIN); // older: from another Worker of the run, or a late read
    assert.strictEqual(group.count, 2);
    assert.strictEqual(group.firstSeen, T0 + 4 * MIN, "first seen is the earliest it happened");
    assert.strictEqual(group.lastSeen, T0 + 10 * MIN, "and last seen is not moved back by an older one");
    assert.strictEqual(group.buckets[59], 1, "the newest minute still holds its own");
    assert.strictEqual(group.buckets[59 - 6], 1, "the older one is in the minute it happened, six back");
    assert.strictEqual(g.lastHour(group, T0 + 10 * MIN), 2);
  });

  it("counts an exception from before the hour, in no bucket", () => {
    const g = new ErrorGroups();
    const group = g.add("staging", exception(), T0 + 90 * MIN);
    g.add("staging", exception(), T0);
    assert.strictEqual(group.count, 2, "it happened, so it is counted");
    assert.strictEqual(g.lastHour(group, T0 + 90 * MIN), 1, "but it is not in the last hour");
    assert.strictEqual(group.firstSeen, T0);
  });

  it("keeps the five most recent occurrences by when they happened, not when they arrived", () => {
    const g = new ErrorGroups();
    let group;
    for (const i of [5, 1, 6, 2, 7, 3, 8, 4]) group = g.add("staging", exception(), T0 + i * 1000);
    assert.deepStrictEqual(group?.occurrences.map((o) => o.at), [4, 5, 6, 7, 8].map((i) => T0 + i * 1000));
  });

  it("keeps five recent occurrences, newest last", () => {
    const g = new ErrorGroups();
    let group;
    for (let i = 0; i < 9; i++) group = g.add("staging", exception(), T0 + i * 1000);
    assert.strictEqual(group?.occurrences.length, 5);
    assert.deepStrictEqual(group?.occurrences.map((o) => o.at), [4, 5, 6, 7, 8].map((i) => T0 + i * 1000));
    assert.strictEqual(group?.count, 9);
  });

  it("evicts the least recently seen group past the cap, and says so", () => {
    const g = new ErrorGroups(3);
    for (let i = 0; i < 3; i++) g.add("staging", exception({ message: `m${"a".repeat(i + 1)}` }), T0 + i);
    g.add("staging", exception({ message: "ma" }), T0 + 10); // touch the first: it is now the newest
    g.add("staging", exception({ message: "new" }), T0 + 11);
    assert.strictEqual(g.size, 3);
    assert.strictEqual(g.evicted, 1);
    assert.ok(!g.all().some((x) => x.normalised === "maa"), "the least recently seen was dropped");
    assert.ok(g.all().some((x) => x.normalised === "ma"));
  });

  it("lists most recently seen first and clears one environment or all", () => {
    const g = new ErrorGroups();
    g.add("staging", exception({ message: "a" }), T0);
    g.add("production", exception({ message: "b" }), T0 + 1);
    assert.deepStrictEqual(g.all().map((x) => x.normalised), ["b", "a"]);
    g.clear("staging");
    assert.deepStrictEqual(g.all().map((x) => x.environment), ["production"]);
    g.clear();
    assert.strictEqual(g.size, 0);
  });

  it("holds only what the parser let through: a raw message never gets in", () => {
    const line = JSON.stringify({ event: "exception", worker: "w", context: "c", outcome: null, method: null, route: null, status: null, name: "Error", message: "user a@b.example failed", frames: ["at f (src/a.bynk:1:1)"] });
    const e = parseTailEvent(line, { now: T0 }) as TailException;
    const g = new ErrorGroups();
    const group = g.add("staging", e, T0);
    assert.ok(!JSON.stringify(group).includes("a@b.example"));
  });
});

describe("formatAge", () => {
  it("reads as an age", () => {
    assert.strictEqual(formatAge(2000), "just now");
    assert.strictEqual(formatAge(30_000), "30 s ago");
    assert.strictEqual(formatAge(2 * MIN), "2 min ago");
    assert.strictEqual(formatAge(3 * 60 * MIN), "3 h ago");
    assert.strictEqual(formatAge(72 * 60 * MIN), "3 d ago");
    assert.strictEqual(formatAge(-5), "just now");
  });
});

describe("ErrorGroups: a frame in place of the message (#357)", () => {
  const line = (frames: string[], message = "    at fault (../../__bynk_runtime/errors.ts:123:13)") =>
    JSON.stringify({ event: "exception", worker: "w", context: "c", outcome: "exception", method: "GET", route: "/x", status: 500, name: "Error", message, frames });
  const add = (g: ErrorGroups, frames: string[], message?: string) => {
    const e = parseTailEvent(line(frames, message), { now: T0 });
    assert.ok(e?.event === "exception");
    return g.add("prod", e, T0);
  };
  it("groups by name and the real top frame, with no message shown", () => {
    const g = new ErrorGroups();
    const a = add(g, ["at http_POST (src/a.bynk:10:1)"]);
    add(g, ["at http_POST (src/a.bynk:10:1)"]);
    assert.strictEqual(g.size, 1);
    assert.strictEqual(a.normalised, "");
    assert.deepStrictEqual(a.top, { file: "src/a.bynk", line: 10, col: 1 });
    assert.strictEqual(a.occurrences[0].message, "");
    assert.strictEqual(a.occurrences[0].noMessage, true);
  });
  it("does not merge throws from different places", () => {
    const g = new ErrorGroups();
    add(g, ["at http_POST (src/a.bynk:10:1)"]);
    add(g, ["at http_POST (src/b.bynk:20:1)"]);
    assert.strictEqual(g.size, 2);
  });
  it("tells apart groups with no .bynk frame by their first frame", () => {
    const g = new ErrorGroups();
    add(g, [], "at x (a.js:1:1)");
    add(g, [], "at y (b.js:2:2)");
    assert.strictEqual(g.size, 2);
  });
});

// bynk v0.918.2+ (shipped in v0.923.1, bynk-lang/bynk#5185, extension #357): on a frames-only stack
// `name` and `message` are the exception's own, and every stack line is a frame, the first included.
// These lines are the output shape of `bynk tail --format json`, not the Workers input shape.
describe("ErrorGroups: replay of bynk v0.918.2+ exception events (#357)", () => {
  const FAULT = "at fault (../../__bynk_runtime/errors.ts:123:13)";
  const HANDLER = "at http_POST (/p/src/a.bynk:13:21)";
  const event = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      event: "exception",
      worker: "shop-orders",
      context: "shop.orders",
      outcome: "exception",
      method: "POST",
      route: "/orders/:id",
      status: 500,
      name: "Error",
      message: "Unreachable: alpha boom",
      frames: [FAULT, HANDLER],
      at: T0,
      ...over,
    });
  const add = (g: ErrorGroups, line: string, at = T0) => {
    const e = parseTailEvent(line, { now: T0 });
    assert.ok(e?.event === "exception");
    return g.add("prod", e, at);
  };

  it("keeps two different errors thrown from one frame as two groups, each with its own message", () => {
    const g = new ErrorGroups();
    const alpha = add(g, event({ message: "Unreachable: alpha boom" }));
    const beta = add(g, event({ message: "Unreachable: beta boom" }));
    assert.strictEqual(g.size, 2);
    assert.notStrictEqual(alpha.id, beta.id);
    assert.strictEqual(alpha.occurrences[0].message, "Unreachable: alpha boom");
    assert.strictEqual(beta.occurrences[0].message, "Unreachable: beta boom");
    for (const group of [alpha, beta]) {
      assert.strictEqual(group.occurrences[0].noMessage, undefined);
      assert.deepStrictEqual(group.top, { file: "/p/src/a.bynk", line: 13, col: 21 });
      // The runtime frame is a frame, not lost and not a message.
      assert.strictEqual(group.occurrences[0].frames[0], FAULT);
    }
  });

  it("keeps two errors from one non-.bynk frame apart too", () => {
    const g = new ErrorGroups();
    add(g, event({ frames: [FAULT], message: "alpha boom" }));
    add(g, event({ frames: [FAULT], message: "beta boom" }));
    assert.strictEqual(g.size, 2);
  });

  it("groups one error repeated as one group, counting each", () => {
    const g = new ErrorGroups();
    add(g, event(), T0);
    add(g, event(), T0 + 1000);
    const group = add(g, event(), T0 + 2000);
    assert.strictEqual(g.size, 1);
    assert.strictEqual(group.count, 3);
    assert.strictEqual(group.occurrences[0].message, "Unreachable: alpha boom");
  });

  it("with --omit-text (no message) groups by place and shows no frame as a message", () => {
    const g = new ErrorGroups();
    const bare = JSON.parse(event()) as Record<string, unknown>;
    delete bare.message;
    const line = JSON.stringify(bare);
    const first = add(g, line);
    add(g, line, T0 + 1000);
    assert.strictEqual(g.size, 1);
    assert.strictEqual(first.count, 2);
    assert.strictEqual(first.normalised, "");
    assert.strictEqual(first.occurrences[0].message, "");
    assert.strictEqual(first.occurrences[0].noMessage, undefined, "hidden by setting, not a frame in its place");
    assert.deepStrictEqual(first.occurrences[0].frames, [FAULT, HANDLER]);
    // A different place is still a different group.
    add(g, JSON.stringify({ ...bare, frames: [FAULT, "at http_POST (/p/src/b.bynk:4:2)"] }));
    assert.strictEqual(g.size, 2);
  });
});
