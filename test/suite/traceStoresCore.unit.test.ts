// #224 slice 4: the two trace stores (local and production), the source-qualified keys, the join rule and
// the source filter (design: 5.1, 5.3, 5.4, 3.2).

import * as assert from "assert";

import { parseTraceKey, type RequestTrace, sameSource, sourceLabel, TraceStore, traceKey } from "../../src/requestTraceCore";
import { resolveFrameFile } from "../../src/tailProblemsCore";
import { activeFilter, filterBySource, PRODUCTION_LIMITS, RealpathCache, sourceFromValue, sourcesOf, sourceValue, TraceStores } from "../../src/traceStoresCore";

function trace(over: Partial<RequestTrace> = {}): RequestTrace {
  return { context: "shop-orders", id: "5d5e", parent: null, route: "POST /orders/:id", status: 200, durationMs: 5, steps: [], truncated: false, fault: null, receivedAt: 0, ...over };
}
const prod = (env: string, worker: string, over: Partial<RequestTrace> = {}): RequestTrace =>
  trace({ ...over, source: { kind: "production", environment: env, worker } });

describe("traceKey and parseTraceKey", () => {
  it("qualifies a request id by its source", () => {
    assert.strictEqual(traceKey(trace()), "dev:5d5e");
    assert.strictEqual(traceKey(prod("staging", "staging-shop-orders")), "prod:staging:staging-shop-orders:5d5e");
  });
  it("tells the same id in two sources, and in two Workers, apart", () => {
    const keys = new Set([traceKey(trace()), traceKey(prod("staging", "a")), traceKey(prod("staging", "b")), traceKey(prod("production", "a"))]);
    assert.strictEqual(keys.size, 4);
  });
  it("round-trips, even when the id contains a colon", () => {
    assert.deepStrictEqual(parseTraceKey("dev:5d5e"), { source: { kind: "dev" }, id: "5d5e" });
    assert.deepStrictEqual(parseTraceKey("prod:staging:w:a:b"), { source: { kind: "production", environment: "staging", worker: "w" }, id: "a:b" });
  });
  it("refuses anything that is not a key", () => {
    for (const k of ["", "5d5e", "dev:", "prod:staging", "prod:staging:w:", "prod::w:x", "other:1"]) assert.strictEqual(parseTraceKey(k), undefined, k);
  });
  it("labels and compares sources", () => {
    assert.strictEqual(sourceLabel(undefined), "Local");
    assert.strictEqual(sourceLabel({ kind: "production", environment: "staging", worker: "w" }), "production (staging)");
    assert.ok(sameSource(undefined, { kind: "dev" }));
    assert.ok(sameSource({ kind: "production", environment: "s", worker: "a" }, { kind: "production", environment: "s", worker: "b" }), "a source is an environment");
    assert.ok(!sameSource({ kind: "production", environment: "s", worker: "a" }, { kind: "production", environment: "t", worker: "a" }));
    assert.ok(!sameSource({ kind: "dev" }, { kind: "production", environment: "s", worker: "a" }));
  });
});

describe("TraceStores (5.1)", () => {
  it("routes a trace to the store its source names, and finds it by key", () => {
    const s = new TraceStores();
    const d = s.add(trace({ id: "1" }));
    const p = s.add(prod("staging", "w", { id: "1" })); // the same raw id: no collision
    assert.strictEqual(s.dev.all().length, 1);
    assert.strictEqual(s.production.all().length, 1);
    assert.strictEqual(s.byKey("dev:1"), d);
    assert.strictEqual(s.byKey("prod:staging:w:1"), p);
    assert.strictEqual(s.byKey("prod:staging:other:1"), undefined, "another Worker's id is not this one");
    assert.strictEqual(s.byKey("1"), undefined, "a bare id is not a key");
  });

  it("a flood of production traffic cannot evict local traces (separate instances)", () => {
    const s = new TraceStores();
    for (let i = 0; i < 20; i++) s.add(trace({ id: `l${i}`, route: `GET /local${i}`, receivedAt: i }));
    for (let i = 0; i < 5000; i++) s.add(prod("staging", "w", { id: `p${i}`, route: `GET /r${i % 400}`, receivedAt: 1000 + i }));
    assert.strictEqual(s.dev.all().length, 20, "every local trace is still held");
    assert.ok(s.production.all().length <= PRODUCTION_LIMITS.handlers * PRODUCTION_LIMITS.perHandler);
  });

  it("keeps the production bounds: 10 per route per Worker, 50 routes", () => {
    const s = new TraceStores();
    for (let i = 0; i < 40; i++) s.add(prod("staging", "w", { id: `a${i}`, receivedAt: i }));
    assert.strictEqual(s.production.all().length, PRODUCTION_LIMITS.perHandler);
    for (let i = 0; i < 80; i++) s.add(prod("staging", "w", { id: `h${i}`, route: `GET /r${i}x`, receivedAt: 100 + i }));
    assert.ok(s.production.all().length <= PRODUCTION_LIMITS.handlers + PRODUCTION_LIMITS.perHandler);
    assert.strictEqual(new Set(s.production.all().map((t) => t.route)).size <= PRODUCTION_LIMITS.handlers, true);
  });

  it("keeps routes of two Workers apart in the same environment", () => {
    const s = new TraceStores();
    for (let i = 0; i < 15; i++) s.add(prod("staging", "w1", { id: `a${i}`, receivedAt: i }));
    for (let i = 0; i < 15; i++) s.add(prod("staging", "w2", { id: `b${i}`, receivedAt: 100 + i }));
    assert.strictEqual(s.production.all().length, 20, "10 per route per Worker");
  });

  it("stays under the byte budget by dropping the oldest, never the newest", () => {
    const store = new TraceStore({ perHandler: 1000, handlers: 1000, maxBytes: 20_000 });
    const big = (i: number) => prod("staging", "w", { id: `x${i}`, route: `GET /r${i % 5}`, receivedAt: i, steps: Array.from({ length: 50 }, () => ({ kind: "capability" as const, target: "Db.query", span: null, ms: 1, outcome: "ok" as const })) });
    for (let i = 0; i < 100; i++) store.add(big(i));
    assert.ok(store.estimatedBytes <= 20_000 + 8_000, `held ${store.estimatedBytes}`);
    assert.ok(store.byKey("prod:staging:w:x99"), "the newest is kept");
    assert.strictEqual(store.byKey("prod:staging:w:x0"), undefined, "the oldest went");
    store.clear();
    assert.strictEqual(store.estimatedBytes, 0);
  });

  it("a default store has no byte limit", () => {
    const store = new TraceStore();
    for (let i = 0; i < 10; i++) store.add(trace({ id: `a${i}`, steps: Array.from({ length: 200 }, () => ({ kind: "capability" as const, target: "T", span: null, ms: 1, outcome: "ok" as const })) }));
    assert.strictEqual(store.all().length, 10);
  });

  it("Stop clears exactly one environment's production traces, or all, and never the dev store", () => {
    const s = new TraceStores();
    s.add(trace({ id: "l" }));
    s.add(prod("staging", "w", { id: "a" }));
    s.add(prod("production", "w", { id: "b", route: "GET /x" }));
    s.clearProduction("staging");
    assert.deepStrictEqual(s.all().map((t) => traceKey(t)).sort(), ["dev:l", "prod:production:w:b"]);
    assert.strictEqual(s.production.inEnvironment("staging", "a"), undefined, "the join index goes too");
    s.clearProduction();
    assert.deepStrictEqual(s.all().map((t) => traceKey(t)), ["dev:l"]);
    assert.strictEqual(s.production.estimatedBytes, 0);
  });

  it("clears the dev store on its own", () => {
    const s = new TraceStores();
    s.add(trace({ id: "l" }));
    s.add(prod("staging", "w", { id: "a" }));
    s.clearDev();
    assert.deepStrictEqual(s.all().map((t) => traceKey(t)), ["prod:staging:w:a"]);
  });

  it("lists both newest first, and local first for a command that names no trace", () => {
    const s = new TraceStores();
    s.add(trace({ id: "l", receivedAt: 1 }));
    s.add(prod("staging", "w", { id: "p", receivedAt: 2 }));
    assert.deepStrictEqual(s.all().map((t) => t.id), ["p", "l"]);
    assert.deepStrictEqual(s.newestFirst().map((t) => t.id), ["l"]);
    s.clearDev();
    assert.deepStrictEqual(s.newestFirst().map((t) => t.id), ["p"]);
  });
});

describe("the join (5.4): never across sources or environments", () => {
  const caller = (source?: RequestTrace["source"]) => trace({ id: "root", source, steps: [{ kind: "call", target: "shop.payment.authorise", span: null, ms: 1, outcome: "ok", request: "9a41" }] });

  it("joins a production call to its callee in the same environment, served by another Worker", () => {
    const s = new TraceStores();
    const callee = s.add(prod("staging", "staging-shop-payment", { id: "9a41", context: "shop-payment", route: "POST /_bynk/call/payment" }));
    const root = s.add({ ...caller({ kind: "production", environment: "staging", worker: "staging-shop-orders" }) });
    assert.strictEqual(s.joined(root, "9a41"), callee);
    const v = s.view(root, () => undefined);
    assert.strictEqual(v.callees[0].id, "prod:staging:staging-shop-payment:9a41", "the callee's key, not its id");
  });

  it("never finds a local trace for a production call, nor a production one for a local call", () => {
    const s = new TraceStores();
    s.add(trace({ id: "9a41", context: "shop-payment" })); // a local request with the same id
    const prodRoot = s.add(caller({ kind: "production", environment: "staging", worker: "w" }));
    assert.strictEqual(s.joined(prodRoot, "9a41"), undefined, "a production call does not join a local callee");
    const s2 = new TraceStores();
    s2.add(prod("staging", "w2", { id: "9a41", context: "shop-payment" }));
    const localRoot = s2.add(caller());
    assert.strictEqual(s2.joined(localRoot, "9a41"), undefined, "a local call does not join a production callee");
  });

  it("never finds another environment's callee", () => {
    const s = new TraceStores();
    s.add(prod("production", "w2", { id: "9a41", context: "shop-payment" }));
    const root = s.add(caller({ kind: "production", environment: "staging", worker: "w" }));
    assert.strictEqual(s.joined(root, "9a41"), undefined);
  });

  it("joins a local call to a local callee", () => {
    const s = new TraceStores();
    const callee = s.add(trace({ id: "9a41", context: "shop-payment" }));
    const root = s.add(caller());
    assert.strictEqual(s.joined(root, "9a41"), callee);
  });
});

describe("the source filter (5.3)", () => {
  const items = [
    { n: 1, source: undefined },
    { n: 2, source: { kind: "dev" as const } },
    { n: 3, source: { kind: "production" as const, environment: "staging", worker: "a" } },
    { n: 4, source: { kind: "production" as const, environment: "production", worker: "a" } },
  ];
  it("lists the sources present: local first, then environments by name", () => {
    assert.deepStrictEqual(sourcesOf(items).map((s) => sourceValue(s)), ["dev", "prod:production", "prod:staging"]);
    assert.deepStrictEqual(sourcesOf([items[2]]).map((s) => sourceValue(s)), ["prod:staging"], "no Local entry without a local trace");
    assert.deepStrictEqual(sourcesOf([]), []);
  });
  it("auto shows Local when there is any, so an existing view does not change, and everything otherwise", () => {
    assert.deepStrictEqual(filterBySource(items, "auto").map((i) => i.n), [1, 2]);
    assert.deepStrictEqual(filterBySource(items.slice(2), "auto").map((i) => i.n), [3, 4], "a production-only watch is still seen");
  });
  it("all, Local and one environment", () => {
    assert.deepStrictEqual(filterBySource(items, "all").map((i) => i.n), [1, 2, 3, 4]);
    assert.deepStrictEqual(filterBySource(items, { kind: "dev" }).map((i) => i.n), [1, 2]);
    assert.deepStrictEqual(filterBySource(items, { kind: "production", environment: "staging", worker: "" }).map((i) => i.n), [3]);
  });
  it("round-trips a select value, and treats anything unknown as auto", () => {
    for (const f of ["auto", "all", { kind: "dev" }, { kind: "production", environment: "staging", worker: "" }] as const) {
      assert.deepStrictEqual(sourceFromValue(typeof f === "string" ? f : sourceValue(f)), f);
    }
    for (const v of ["", "weird", "prod:"]) assert.strictEqual(sourceFromValue(v), "auto");
  });
});

describe("a trace resolves .bynk paths against its own project root, never another's (5.1)", () => {
  const withStep = (root: string | undefined, over: Partial<RequestTrace> = {}): RequestTrace =>
    trace({ ...over, root, steps: [{ kind: "capability", target: "Db.query", span: { file: "src/x.bynk", line: 3, col: 1 }, ms: 1, outcome: "ok" }], fault: { message: "boom", frames: ["at f (src/x.bynk:3:1)", "at g (/work/b/src/y.bynk:1:1)"] } });
  const resolveIn = (root: string | undefined, file: string) => (root ? resolveFrameFile(root, file) : undefined);

  it("places the same relative path in each trace's own project", () => {
    const s = new TraceStores();
    const a = s.add(withStep("/work/a", { id: "a", source: { kind: "production", environment: "staging", worker: "w1" } }));
    const b = s.add(withStep("/work/b", { id: "b", route: "GET /other", source: { kind: "production", environment: "staging", worker: "w2" } }));
    assert.strictEqual(s.view(a, resolveIn).steps[0].at?.uri, "/work/a/src/x.bynk");
    assert.strictEqual(s.view(b, resolveIn).steps[0].at?.uri, "/work/b/src/x.bynk");
    // The frame's absolute path is placed only where it is inside this trace's root.
    assert.strictEqual(s.view(b, resolveIn).fault?.frames[1].at?.uri, "/work/b/src/y.bynk");
    assert.strictEqual(s.view(a, resolveIn).fault?.frames[1].at, null, "another project's file is not this trace's");
  });

  it("places nothing for a trace with no root", () => {
    const s = new TraceStores();
    const t = s.add(withStep(undefined));
    const v = s.view(t, resolveIn);
    assert.strictEqual(v.steps[0].at, null);
    assert.ok(v.fault?.frames.every((f) => f.at === null));
  });

  it("refuses a path that leaves the trace's root", () => {
    const s = new TraceStores();
    const t = s.add({ ...withStep("/work/a"), steps: [{ kind: "capability", target: "T", span: { file: "../b/src/x.bynk", line: 1, col: 1 }, ms: 1, outcome: "ok" }] });
    assert.strictEqual(s.view(t, resolveIn).steps[0].at, null);
  });

  it("keeps the root with the trace, so evicting the trace forgets it", () => {
    const store = new TraceStore({ perHandler: 1, handlers: 5 });
    store.add(withStep("/work/a", { id: "old", source: { kind: "production", environment: "staging", worker: "w" } }));
    store.add(withStep("/work/b", { id: "new", source: { kind: "production", environment: "staging", worker: "w" } }));
    assert.strictEqual(store.byKey("prod:staging:w:old"), undefined);
    assert.strictEqual(store.byKey("prod:staging:w:new")?.root, "/work/b");
  });
});

describe("the join when Workers reuse a request id (#224)", () => {
  it("picks the callee that names the caller as its parent, newest not after the caller", () => {
    const s = new TraceStores();
    const caller = prod("staging", "w1", { id: "r1", receivedAt: 10, steps: [{ kind: "call", target: "o.a", span: null, ms: 1, outcome: "ok", request: "c1" }] });
    const early = prod("staging", "w2", { id: "c1", parent: "r1", receivedAt: 5, route: "POST /early" });
    const reused = prod("staging", "w3", { id: "c1", parent: "zz", receivedAt: 8, route: "POST /other-callers" });
    const later = prod("staging", "w2", { id: "c1", parent: "r1", receivedAt: 20, route: "POST /later" });
    for (const t of [early, reused, later, caller]) s.add(t);
    assert.strictEqual(s.joined(caller, "c1")?.route, "POST /early", "not a later request, nor another caller's");
  });

  it("falls back to the earliest after the caller when the callee's Worker arrived late", () => {
    const s = new TraceStores();
    const caller = prod("staging", "w1", { id: "r1", receivedAt: 10 });
    s.add(caller);
    s.add(prod("staging", "w2", { id: "c1", parent: "r1", receivedAt: 30, route: "POST /second" }));
    s.add(prod("staging", "w2", { id: "c1", parent: "r1", receivedAt: 12, route: "POST /first" }));
    assert.strictEqual(s.joined(caller, "c1")?.route, "POST /first");
  });

  it("finds none when every candidate belongs to another caller, and keeps the index tidy on Stop", () => {
    const s = new TraceStores();
    const caller = prod("staging", "w1", { id: "r1", receivedAt: 10 });
    s.add(caller);
    s.add(prod("staging", "w2", { id: "c1", parent: "other", receivedAt: 5 }));
    assert.strictEqual(s.joined(caller, "c1"), undefined);
    s.clearProduction("staging");
    assert.strictEqual(s.production.inEnvironment("staging", "c1"), undefined);
  });
});

describe("activeFilter (a stopped watch must not leave a stale filter)", () => {
  const dev = { kind: "dev" as const };
  const staging = { kind: "production" as const, environment: "staging", worker: "" };
  it("keeps a filter whose source is still present, and the string filters", () => {
    assert.deepStrictEqual(activeFilter(staging, [dev, staging]), staging);
    assert.strictEqual(activeFilter("all", [dev]), "all");
    assert.strictEqual(activeFilter("auto", [dev]), "auto");
  });
  it("falls back to auto when the chosen environment is gone", () => {
    assert.strictEqual(activeFilter(staging, [dev]), "auto");
    assert.strictEqual(activeFilter(dev, []), "auto");
  });
});

describe("RealpathCache", () => {
  it("asks the file system once per path, including for a path that does not exist", () => {
    const asked: string[] = [];
    const cache = new RealpathCache((p) => (asked.push(p), p === "/missing" ? undefined : `/real${p}`));
    assert.strictEqual(cache.resolve("/a"), "/real/a");
    assert.strictEqual(cache.resolve("/a"), "/real/a");
    assert.strictEqual(cache.resolve("/missing"), undefined);
    assert.strictEqual(cache.resolve("/missing"), undefined);
    assert.deepStrictEqual(asked, ["/a", "/missing"]);
    assert.strictEqual(cache.hits, 2, "the cache is hit");
  });
  it("forgets on clear (Stop), and stays bounded", () => {
    let n = 0;
    const cache = new RealpathCache((p) => (n++, p), 3);
    for (const p of ["/1", "/2", "/3", "/4"]) cache.resolve(p);
    cache.resolve("/4");
    assert.strictEqual(n, 4);
    cache.clear();
    cache.resolve("/4");
    assert.strictEqual(n, 5);
  });
});
