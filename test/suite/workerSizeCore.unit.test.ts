// #226: Worker bundle sizes against Cloudflare's limit: the reports `bynk` prints
// (bynk v0.884.8: `bynk build --format json`, `bynk deploy --dry-run --format json`),
// the thresholds, the plan's limits, the trend and its formatting, the readiness
// verdict, and the status bar's model. Malformed sizes are ignored: fail closed.

import * as assert from "assert";

import { parseDeployPlan, planSizes, sizesToRecord } from "../../src/deployPlan";
import { limitInfo, limitOf } from "../../src/platformLimitsCore";
import {
  budgetOf,
  budgets,
  classify,
  formatBytes,
  formatPercent,
  formatTrend,
  parseBuildReport,
  parseBundleSize,
  planScope,
  rejectsFormatFlag,
  readHistory,
  recordSnapshot,
  scopeKey,
  sizeForWorker,
  sizeVerdict,
  statusModel,
  trendOf,
  workerLimit,
  workerTooltip,
  type ScopeHistory,
  type WorkerSize,
} from "../../src/workerSizeCore";

const MIB = 1024 * 1024;
const KIB = 1024;

/** A Worker whose uncompressed bundle (the size that counts) is `rawBytes`. */
const size = (worker: string, rawBytes: number, over: Partial<WorkerSize> = {}): WorkerSize => ({
  worker,
  contexts: [],
  rawBytes,
  gzipBytes: Math.floor(rawBytes / 3),
  largestModules: [],
  ...over,
});

const wire = (raw: number, extra: Record<string, unknown> = {}) => ({
  raw_bytes: raw,
  gzip_bytes: Math.floor(raw / 3),
  largest_modules: [{ name: "src/a.js", bytes: 900 }],
  ...extra,
});

describe("the Worker-size limit in the platform limits table (#226)", () => {
  it("is 64 MiB uncompressed on both plans, from Cloudflare's documented page (the compressed limits were removed on 4 September 2026)", () => {
    assert.strictEqual(limitOf("workerSize", "free"), 64 * MIB);
    assert.strictEqual(limitOf("workerSize", "paid"), 64 * MIB);
    assert.strictEqual(limitInfo("workerSize").source, "https://developers.cloudflare.com/workers/platform/limits/#worker-size");
    assert.match(limitInfo("workerSize").note, /2026-09-04-increased-worker-size-limit/);
  });
});

describe("formatting", () => {
  it("writes bytes, KiB and MiB", () => {
    assert.strictEqual(formatBytes(0), "0 B");
    assert.strictEqual(formatBytes(512), "512 B");
    assert.strictEqual(formatBytes(1536), "1.5 KiB");
    assert.strictEqual(formatBytes(120 * KIB), "120 KiB");
    assert.strictEqual(formatBytes(1023 * KIB), "1023 KiB");
    assert.strictEqual(formatBytes(MIB), "1 MiB");
    assert.strictEqual(formatBytes(3 * MIB), "3 MiB");
    assert.strictEqual(formatBytes(Math.round(2.87 * MIB)), "2.87 MiB");
    assert.strictEqual(formatBytes(Number.NaN), "unknown size");
  });

  it("writes the trend with its sign", () => {
    assert.strictEqual(formatTrend(120 * KIB), "+120 KiB since last build");
    assert.strictEqual(formatTrend(-3 * KIB), "-3 KiB since last build");
    assert.strictEqual(formatTrend(1.5 * MIB), "+1.5 MiB since last build");
    assert.strictEqual(formatTrend(0), "no change since last build");
  });

  it("writes a share of the limit", () => {
    assert.strictEqual(formatPercent(0.874), "87%");
    assert.strictEqual(formatPercent(Infinity), ">999%");
  });
});

describe("thresholds", () => {
  it("is ok at or under 80%, near past 80%, over past the limit", () => {
    const limit = 1000;
    assert.strictEqual(classify(0, limit), "ok");
    assert.strictEqual(classify(799, limit), "ok");
    assert.strictEqual(classify(800, limit), "ok", "exactly 80% is not past it");
    assert.strictEqual(classify(801, limit), "near");
    assert.strictEqual(classify(1000, limit), "near", "exactly the limit is not over it");
    assert.strictEqual(classify(1001, limit), "over");
  });

  it("fails closed with no usable limit", () => {
    assert.strictEqual(classify(1, 0), "over");
    assert.strictEqual(classify(1, Number.NaN), "over");
  });

  it("compares the uncompressed size with one limit, whatever the plan", () => {
    const b = budgetOf(size("shop", 5 * MIB));
    assert.strictEqual(b.limit, 64 * MIB);
    assert.strictEqual(b.state, "ok");
    assert.strictEqual(budgetOf(size("shop", 52 * MIB)).state, "near");
    assert.strictEqual(budgetOf(size("shop", 65 * MIB)).state, "over");
  });

  it("does not count the compressed size against the limit", () => {
    // 100 MiB uncompressed that gzips under any old limit is still over.
    assert.strictEqual(budgetOf(size("a", 100 * MIB, { gzipBytes: MIB })).state, "over");
    assert.strictEqual(budgetOf(size("a", MIB, { gzipBytes: 100 * MIB })).state, "ok");
  });

  it("prefers a limit the CLI reports, and ignores one that is not a positive integer", () => {
    assert.strictEqual(workerLimit(size("a", 1, { limitBytes: 500 })), 500);
    assert.strictEqual(parseBundleSize(wire(10, { limit_bytes: 0 }))?.limitBytes, undefined);
    assert.strictEqual(parseBundleSize(wire(10, { limit_bytes: -5 }))?.limitBytes, undefined);
    assert.strictEqual(parseBundleSize(wire(10, { limit_bytes: "big" }))?.limitBytes, undefined);
    assert.strictEqual(parseBundleSize(wire(10, { limit_bytes: 4096 }))?.limitBytes, 4096);
  });

  it("orders Workers by the share of the limit they use", () => {
    const order = budgets([size("small", MIB), size("big", 2 * MIB), size("mid", MIB + 1)]).map((b) => b.size.worker);
    assert.deepStrictEqual(order, ["big", "mid", "small"]);
  });
});

describe("a size from the CLI", () => {
  it("reads raw and compressed bytes and the largest modules, biggest first, at most five", () => {
    const s = parseBundleSize({
      raw_bytes: 3500,
      gzip_bytes: 1200,
      largest_modules: [
        { name: "src/c.js", bytes: 700 },
        { name: "src/a.js", bytes: 900 },
        { name: "src/b.js", bytes: 800 },
        { name: "src/d.js", bytes: 600 },
        { name: "src/e.js", bytes: 500 },
        { name: "src/f.js", bytes: 10 },
      ],
    });
    assert.ok(s);
    assert.strictEqual(s.rawBytes, 3500);
    assert.strictEqual(s.gzipBytes, 1200);
    assert.deepStrictEqual(s.largestModules.map((m) => m.name), ["src/a.js", "src/b.js", "src/c.js", "src/d.js", "src/e.js"]);
  });

  it("ignores a malformed size, so a Worker is unmeasured and never zero bytes", () => {
    for (const bad of [
      undefined,
      null,
      "big",
      [],
      {},
      { raw_bytes: 10 },
      { gzip_bytes: 10 },
      { raw_bytes: -1, gzip_bytes: 10 },
      { raw_bytes: 10, gzip_bytes: -1 },
      { raw_bytes: 10, gzip_bytes: 1.5 },
      { raw_bytes: "10", gzip_bytes: 10 },
      { raw_bytes: 10, gzip_bytes: Number.MAX_SAFE_INTEGER + 2 },
      { raw_bytes: 10, gzip_bytes: null },
    ]) {
      assert.strictEqual(parseBundleSize(bad), undefined, JSON.stringify(bad));
    }
  });

  it("drops a malformed module and keeps the size", () => {
    const s = parseBundleSize({ raw_bytes: 10, gzip_bytes: 5, largest_modules: [{ name: "", bytes: 1 }, { name: "x", bytes: -1 }, { bytes: 3 }, "x", { name: "ok.js", bytes: 4 }] });
    assert.deepStrictEqual(s?.largestModules, [{ name: "ok.js", bytes: 4 }]);
    assert.deepStrictEqual(parseBundleSize({ raw_bytes: 10, gzip_bytes: 5, largest_modules: "none" })?.largestModules, []);
  });
});

describe("`bynk build --format json`", () => {
  const report = (workers: unknown[], target = "workers") => JSON.stringify({ target, out: ".bynk/out", workers });

  it("reads each Worker's size", () => {
    const r = parseBuildReport(report([{ worker: "shop-orders", size: wire(1200) }, { worker: "shop-payment", size: wire(2400) }]));
    assert.strictEqual(r.kind, "sizes");
    if (r.kind !== "sizes") return;
    assert.deepStrictEqual(r.workers.map((w) => [w.worker, w.rawBytes]), [["shop-orders", 1200], ["shop-payment", 2400]]);
    assert.deepStrictEqual(r.unmeasured, []);
  });

  it("names a Worker without a size (wrangler could not bundle it) as unmeasured", () => {
    const r = parseBuildReport(report([{ worker: "a", size: wire(1) }, { worker: "b" }, { worker: "c", size: { raw_bytes: -1, gzip_bytes: 1 } }]));
    assert.strictEqual(r.kind, "sizes");
    if (r.kind === "sizes") {
      assert.deepStrictEqual(r.workers.map((w) => w.worker), ["a"]);
      assert.deepStrictEqual(r.unmeasured, ["b", "c"]);
    }
  });

  it("is none for a single bundle, no measurable Worker, or output that is not a report", () => {
    assert.strictEqual(parseBuildReport(report([], "bundle")).kind, "none");
    assert.strictEqual(parseBuildReport(report([{ worker: "a" }])).kind, "none");
    assert.strictEqual(parseBuildReport("").kind, "none");
    assert.strictEqual(parseBuildReport("built 3 files").kind, "none");
    assert.strictEqual(parseBuildReport("{}").kind, "none");
    assert.strictEqual(parseBuildReport("[1]").kind, "none");
    const old = parseBuildReport("error: unexpected argument '--format' found");
    assert.ok(old.kind === "none" && /newer bynk/.test(old.reason));
  });
});

describe("`bynk deploy --dry-run --format json`", () => {
  const plan = (contexts: unknown[]) => parseDeployPlan(JSON.stringify({ environment: "staging", order: [], contexts, orphans: {} }));

  it("reads a Worker's size and contexts, and the unmeasured ones", () => {
    const p = plan([
      { worker: "shop-payment-staging", contexts: ["shop.payment"], size: wire(1000) },
      { worker: "shop-orders-staging" },
      { worker: "shop-bad-staging", size: { raw_bytes: "x", gzip_bytes: 1 } },
    ]);
    const { measured, unmeasured } = planSizes(p);
    assert.deepStrictEqual(measured.map((w) => [w.worker, w.contexts, w.rawBytes]), [["shop-payment-staging", ["shop.payment"], 1000]]);
    assert.deepStrictEqual(unmeasured, ["shop-orders-staging", "shop-bad-staging"]);
  });

  it("leaves a plan from an older bynk exactly as it was parsed before", () => {
    const [c] = plan([{ worker: "a" }]).contexts;
    assert.strictEqual("size" in c, false);
    assert.strictEqual("contexts" in c, false);
  });
});

describe("the readiness verdict", () => {
  it("fails when a Worker is over the limit, naming it and the limit", () => {
    const v = sizeVerdict([size("big", 70 * MIB), size("small", MIB)], []);
    assert.strictEqual(v.status, "fail");
    assert.match(v.summary, /a Worker is over the size limit: big/);
    assert.ok(v.details.some((d) => d.includes("70 MiB of 64 MiB")));
  });

  it("does not key the limit off the plan: nothing in the verdict mentions one", () => {
    const v = sizeVerdict([size("big", 70 * MIB)], []);
    assert.ok(!v.details.concat(v.summary).some((d) => /bynk\.platform\.plan|free plan|paid plan/.test(d)));
  });

  it("fails over the limit even when another Worker has no size", () => {
    assert.strictEqual(sizeVerdict([size("big", 70 * MIB)], ["other"]).status, "fail");
  });

  it("passes only when every Worker has a size within the limit", () => {
    const v = sizeVerdict([size("a", MIB), size("b", 2 * MIB)], []);
    assert.strictEqual(v.status, "pass");
    assert.match(v.summary, /all 2 Workers are within the limit/);
    assert.strictEqual(sizeVerdict([size("a", 64 * MIB)], []).status, "pass", "exactly the limit is not over");
  });

  it("is unavailable, never passed, with no sizes at all", () => {
    const v = sizeVerdict([], []);
    assert.strictEqual(v.status, "unavailable");
    assert.match(v.summary, /need a newer bynk/);
    assert.strictEqual(sizeVerdict([], ["a"]).status, "unavailable");
  });

  it("is unavailable, never passed, when a Worker has no size", () => {
    const v = sizeVerdict([size("a", MIB)], ["b"]);
    assert.strictEqual(v.status, "unavailable");
    assert.match(v.summary, /no size for b/);
  });
});

describe("the trend", () => {
  const snap = (at: number, ...workers: WorkerSize[]) => ({ at, workers });
  const key = scopeKey("/p", "build");

  it("is the change since the build before, and unknown after only one", () => {
    let h = recordSnapshot({}, key, snap(1, size("a", 1000)));
    assert.strictEqual(trendOf(h[key], "a"), undefined);
    h = recordSnapshot(h, key, snap(2, size("a", 1000 + 120 * KIB)));
    assert.strictEqual(trendOf(h[key], "a"), 120 * KIB);
    assert.strictEqual(formatTrend(trendOf(h[key], "a") as number), "+120 KiB since last build");
    h = recordSnapshot(h, key, snap(3, size("a", 1000)));
    assert.strictEqual(trendOf(h[key], "a"), -120 * KIB);
  });

  it("keeps the trend when a rebuild is the same size", () => {
    let h = recordSnapshot({}, key, snap(1, size("a", 1000)));
    h = recordSnapshot(h, key, snap(2, size("a", 5000)));
    h = recordSnapshot(h, key, snap(3, size("a", 5000)));
    assert.strictEqual(trendOf(h[key], "a"), 4000);
    assert.strictEqual(h[key].latest.at, 3);
  });

  it("has no trend for a Worker the build before did not have, and keeps scopes apart", () => {
    let h = recordSnapshot({}, key, snap(1, size("a", 1000)));
    h = recordSnapshot(h, key, snap(2, size("a", 1000), size("b", 7)));
    assert.strictEqual(trendOf(h[key], "b"), undefined);
    const plan = scopeKey("/p", "plan", "staging");
    h = recordSnapshot(h, plan, snap(3, size("a", 9)));
    assert.strictEqual(trendOf(h[plan], "a"), undefined);
    assert.notStrictEqual(plan, scopeKey("/p", "plan", "prod"));
  });

  it("records nothing for an empty measurement", () => {
    const h = recordSnapshot({}, key, snap(1));
    assert.deepStrictEqual(h, {});
  });

  it("survives a round trip through workspace state, and drops what is malformed", () => {
    let h = recordSnapshot({}, key, snap(1, size("a", 1000, { largestModules: [{ name: "x.js", bytes: 5 }], contexts: ["shop.a"] })));
    h = recordSnapshot(h, key, snap(2, size("a", 2000)));
    const back = readHistory(JSON.parse(JSON.stringify(h)));
    assert.deepStrictEqual(back, h);
    assert.deepStrictEqual(readHistory("x"), {});
    assert.deepStrictEqual(readHistory(null), {});
    assert.deepStrictEqual(readHistory({ k: { latest: { at: 1, workers: [{ worker: "a", gzipBytes: -1, rawBytes: 1 }] } } }), {});
    assert.deepStrictEqual(readHistory({ k: { latest: { at: "now", workers: [] } } }), {});
    assert.deepStrictEqual(Object.keys(readHistory({ k: { latest: back[key].latest, previous: 7 } })), ["k"]);
  });
});

describe("the status bar", () => {
  const history = (...workers: WorkerSize[]): ScopeHistory => ({ latest: { at: 1, workers } });

  it("shows nothing without sizes", () => {
    assert.strictEqual(statusModel(undefined, "x"), undefined);
    assert.strictEqual(statusModel(history(), "x"), undefined);
  });

  it("shows the largest Worker against the limit, ok under 80%", () => {
    const m = statusModel(history(size("a", MIB), size("b", 16 * MIB)), "shop, last build");
    assert.ok(m);
    assert.strictEqual(m.text, "16 MiB / 64 MiB");
    assert.strictEqual(m.tone, "ok");
    assert.ok(m.tooltip.some((l) => l.includes("b: about 16 MiB of 64 MiB (25%)")));
  });

  it("is amber past 80% and red past the limit", () => {
    assert.strictEqual(statusModel(history(size("a", 52 * MIB)), "x")?.tone, "near");
    assert.strictEqual(statusModel(history(size("a", 65 * MIB)), "x")?.tone, "over");
  });

  it("counts several Workers over, and says the trend of the largest", () => {
    const h: ScopeHistory = {
      latest: { at: 2, workers: [size("a", 70 * MIB), size("b", 80 * MIB)] },
      previous: { at: 1, workers: [size("b", 80 * MIB - 120 * KIB)] },
    };
    const m = statusModel(h, "x");
    assert.ok(m?.text.endsWith("(2 over)"));
    assert.ok(m?.tooltip.includes("b: +120 KiB since last build"));
  });
});

describe("a Worker's tooltip and node match", () => {
  it("lists the five largest modules and the trend", () => {
    const b = budgetOf(size("a", 2 * MIB, { largestModules: [1, 2, 3, 4, 5, 6].map((n) => ({ name: `m${n}.js`, bytes: n * KIB })) }));
    const lines = workerTooltip(b, 120 * KIB);
    assert.ok(lines.includes("+120 KiB since last build"));
    assert.strictEqual(lines.filter((l) => /^ {2}m\d\.js/.test(l)).length, 5);
  });

  it("matches a size by Worker name, else by exactly the contexts the node holds", () => {
    const same = (a: string, b: string) => a === b;
    const sizes = [size("shop-payment-staging", 1, { contexts: ["shop.payment"] }), size("core", 2, { contexts: ["a", "b"] })];
    assert.strictEqual(sizeForWorker(sizes, "core", [], same)?.rawBytes, 2);
    assert.strictEqual(sizeForWorker(sizes, "shop-payment", ["shop.payment"], same)?.rawBytes, 1);
    assert.strictEqual(sizeForWorker(sizes, "x", ["a"], same), undefined, "a subset of a Worker's contexts is not that Worker");
    assert.strictEqual(sizeForWorker(sizes, "x", [], same), undefined);
  });
});

describe("which plans are recorded, and a build that is too old (#226)", () => {
  it("records only a plan for the whole environment, so a scoped plan cannot replace the full one", () => {
    const full = planScope("/p", { environment: "staging" });
    assert.strictEqual(full, scopeKey("/p", "plan", "staging"));
    assert.strictEqual(planScope("/p", { environment: "staging", context: "" , worker: "" }), full, "an empty scope is the whole project");
    assert.strictEqual(planScope("/p", { environment: "staging", context: "shop.payment" }), undefined);
    assert.strictEqual(planScope("/p", { environment: "staging", worker: "core" }), undefined);
  });

  it("records what a whole-environment plan measured, as the deployment diagram's plan does, and nothing else", () => {
    const mk = (contexts: unknown[]) => parseDeployPlan(JSON.stringify({ environment: "staging", order: [], contexts, orphans: {} }));
    const p = mk([{ worker: "a", contexts: ["shop.a"], size: wire(1000) }, { worker: "b" }]);
    const got = sizesToRecord("/p", { environment: "staging" }, { kind: "plan", plan: p, warnings: "" });
    assert.strictEqual(got?.scope, scopeKey("/p", "plan", "staging"));
    assert.deepStrictEqual(got?.workers.map((w) => [w.worker, w.rawBytes]), [["a", 1000]]);
    // Refusal: a scoped plan, a refused plan, a failed or cancelled run, and a plan with no sizes record nothing.
    assert.strictEqual(sizesToRecord("/p", { environment: "staging", worker: "a" }, { kind: "plan", plan: p, warnings: "" }), undefined);
    assert.strictEqual(sizesToRecord("/p", { environment: "staging" }, { kind: "plan-refused", plan: p, detail: "x", refusals: [] }), undefined);
    assert.strictEqual(sizesToRecord("/p", { environment: "staging" }, { kind: "failed", detail: "x" }), undefined);
    assert.strictEqual(sizesToRecord("/p", { environment: "staging" }, { kind: "cancelled" }), undefined);
    const bare = mk([{ worker: "a" }]);
    assert.strictEqual(sizesToRecord("/p", { environment: "staging" }, { kind: "plan", plan: bare, warnings: "" }), undefined);
  });

  it("keeps every Worker's size and the trend when a scoped plan follows a full one", () => {
    const snap = (at: number, ...workers: WorkerSize[]) => ({ at, workers });
    const key = planScope("/p", { environment: "staging" }) as string;
    let h = recordSnapshot({}, key, snap(1, size("a", 10 * MIB), size("b", 20 * MIB)));
    // A scoped plan (one Worker) has no scope key: nothing is recorded.
    const scoped = planScope("/p", { environment: "staging", worker: "a" });
    if (scoped) h = recordSnapshot(h, scoped, snap(2, size("a", 11 * MIB)));
    h = recordSnapshot(h, key, snap(3, size("a", 11 * MIB), size("b", 20 * MIB)));
    assert.deepStrictEqual(h[key].latest.workers.map((w) => w.worker), ["a", "b"]);
    assert.strictEqual(trendOf(h[key], "a"), MIB);
    assert.strictEqual(trendOf(h[key], "b"), 0);
  });

  it("tells a bynk with no --format on build from a broken build", () => {
    assert.ok(rejectsFormatFlag("error: unexpected argument '--format' found\n\nUsage: bynk build"));
    assert.ok(rejectsFormatFlag("error: unrecognized option '--format'"));
    assert.ok(!rejectsFormatFlag("bynk: error: type mismatch in shop.bynk"));
    assert.ok(!rejectsFormatFlag(""));
  });
});
