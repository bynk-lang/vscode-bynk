// #328 slice 6: what an event's own time is used for: order, de-duplicating across a reconnect, and
// when it happened (docs/design/production-observability.md, 3.3 and 3.4).

import * as assert from "assert";

import type { TailEvent } from "../../src/tailEventsCore";
import { eventKey, inHappenedOrder, ReconnectDedupe, whenHappened } from "../../src/tailOrderCore";

const T = 1_788_000_000_000;
const exception = (at: number | null, over: Partial<Extract<TailEvent, { event: "exception" }>> = {}): TailEvent => ({
  event: "exception",
  worker: "w",
  context: "c",
  outcome: "exception",
  method: "GET",
  route: "/x",
  status: 500,
  at,
  name: "Error",
  message: "m",
  frames: ["at f (src/a.bynk:1:1)"],
  ...over,
});
const request = (id: string, at: number | null, worker = "w"): TailEvent => ({
  event: "request",
  at,
  trace: { context: worker, worker, id, parent: null, route: "GET /", status: 200, durationMs: 1, steps: [], truncated: false, fault: null, receivedAt: 0 },
});

describe("whenHappened and inHappenedOrder", () => {
  it("is the event's own time, else the receipt time", () => {
    assert.strictEqual(whenHappened({ event: exception(T + 5), at: T + 99 }), T + 5);
    assert.strictEqual(whenHappened({ event: exception(null), at: T + 99 }), T + 99, "no time of its own: when it arrived");
    assert.strictEqual(whenHappened({ event: { event: "log", level: "info" }, at: T + 7 }), T + 7);
  });
  it("orders by when it happened, and keeps arrival order for events at the same time", () => {
    const a = { event: exception(T + 3, { route: "a" }), at: 1 };
    const b = { event: exception(T + 1, { route: "b" }), at: 2 };
    const c = { event: exception(T + 1, { route: "c" }), at: 3 };
    assert.deepStrictEqual(inHappenedOrder([a, b, c]).map((r) => (r.event as { route: string }).route), ["b", "c", "a"]);
    assert.deepStrictEqual(inHappenedOrder([]), []);
  });
  it("orders an undated event by its receipt among dated ones, without moving the input", () => {
    const dated = { event: exception(T + 10), at: 1 };
    const undated = { event: exception(null), at: T + 5 };
    const input = [dated, undated];
    assert.deepStrictEqual(inHappenedOrder(input), [undated, dated]);
    assert.deepStrictEqual(input, [dated, undated]);
  });
});

describe("eventKey", () => {
  it("is none for an event with no time of its own, and for state events", () => {
    assert.strictEqual(eventKey(exception(null)), undefined);
    assert.strictEqual(eventKey(request("r", null)), undefined);
    assert.strictEqual(eventKey({ event: "tail_info", kind: "overload", worker: "w", at: T }), undefined);
  });
  it("tells two exceptions apart by time, Worker, name, route and frame", () => {
    const keys = new Set([exception(T), exception(T + 1), exception(T, { worker: "v" }), exception(T, { route: "/y" }), exception(T, { name: "TypeError" }), exception(T, { frames: [] })].map(eventKey));
    assert.strictEqual(keys.size, 6);
  });
});

describe("ReconnectDedupe", () => {
  it("keeps everything before a drop, including two exceptions that look alike", () => {
    const d = new ReconnectDedupe();
    assert.strictEqual(d.isDuplicate(exception(T)), false);
    assert.strictEqual(d.isDuplicate(exception(T)), false, "same millisecond, Worker, route and frame: both are kept before any drop");
    assert.strictEqual(d.duplicates, 0);
  });
  it("drops what a reconnect sends again, and nothing that is new", () => {
    const d = new ReconnectDedupe();
    for (const e of [exception(T + 1), request("r1", T + 2), exception(T + 3, { route: "/z" })]) assert.strictEqual(d.isDuplicate(e), false);
    d.dropped();
    assert.strictEqual(d.isDuplicate(exception(T + 1)), true, "a replay");
    assert.strictEqual(d.isDuplicate(request("r1", T + 2)), true, "a replay of a request, by its id");
    assert.strictEqual(d.isDuplicate(exception(T + 3, { route: "/z" })), true);
    assert.strictEqual(d.isDuplicate(exception(T + 4000)), false, "later than anything seen: new");
    assert.strictEqual(d.isDuplicate(exception(T + 2, { route: "/never-seen" })), false, "inside the overlap, but not seen before: new");
    assert.strictEqual(d.duplicates, 3);
  });
  it("never drops an event with no time, because nothing says it is a replay", () => {
    const d = new ReconnectDedupe();
    d.isDuplicate(exception(null));
    d.dropped();
    assert.strictEqual(d.isDuplicate(exception(null)), false);
    assert.strictEqual(d.isDuplicate(request("r", null)), false);
  });
  it("does not take the same id on another Worker for a replay", () => {
    const d = new ReconnectDedupe();
    d.isDuplicate(request("r1", T, "a"));
    d.dropped();
    assert.strictEqual(d.isDuplicate(request("r1", T, "b")), false);
  });
  it("remembers a bounded number of keys, forgetting the oldest", () => {
    const d = new ReconnectDedupe(3);
    for (let i = 0; i < 5; i++) d.isDuplicate(request(`r${i}`, T + i));
    d.dropped();
    assert.strictEqual(d.isDuplicate(request("r0", T)), false, "forgotten: the cap is the memory bound");
    assert.strictEqual(d.isDuplicate(request("r4", T + 4)), true, "remembered");
  });
  it("starts over on clear", () => {
    const d = new ReconnectDedupe();
    d.isDuplicate(request("r", T));
    d.dropped();
    d.clear();
    assert.strictEqual(d.isDuplicate(request("r", T)), false);
  });
});
