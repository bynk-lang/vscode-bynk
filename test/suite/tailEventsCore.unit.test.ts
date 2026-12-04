// #223/#224 slice 0: `bynk tail --format json` events, parsed, and what the parser keeps.

import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "node:path";

import { MAX_STEPS, parseTailEvent, type TailEvent, type TailException } from "../../src/tailEventsCore";

const NOW = 1_800_000_000_000;
const FIXTURE = fs
  .readFileSync(path.resolve(__dirname, "../../../test/fixtures/tail/bynk-tail-events.jsonl"), "utf8")
  .split("\n")
  .filter((l) => l !== "");
const parse = (line: string, messages?: "redacted" | "hidden"): TailEvent | undefined =>
  parseTailEvent(line, { now: NOW, messages });
const ex = (over: Record<string, unknown>) =>
  JSON.stringify({ event: "exception", worker: "w", context: "c", outcome: "exception", method: "GET", route: "/x", status: 500, name: "Error", message: "m", frames: [], ...over });

describe("parseTailEvent: the compiler's recorded events", () => {
  it("reads tail_started with its pass-through filters", () => {
    assert.deepStrictEqual(parse(FIXTURE[0]), {
      event: "tail_started",
      worker: "shop-orders",
      context: "shop.orders",
      samplingRate: 0.25,
      status: ["error"],
      method: ["POST"],
    });
  });

  it("reads a log event for its level only: the text is never held", () => {
    for (const [i, level] of [[1, "info"], [2, "error"], [4, "warn"]] as const) {
      const e = parse(FIXTURE[i]);
      assert.deepStrictEqual(e, { event: "log", level });
      assert.ok(!JSON.stringify(e).includes("saved") && !JSON.stringify(e).includes("failed"));
    }
  });

  it("reads the thrown handler's exception", () => {
    assert.deepStrictEqual(parse(FIXTURE[3]), {
      event: "exception",
      worker: "shop-orders",
      context: "shop.orders",
      outcome: "exception",
      method: "POST",
      route: "/orders/:id",
      status: 500,
      name: "Error",
      message: "boom",
      frames: ["at http_POST (/p/src/a.bynk:10:1)", "at index.js:9:9"],
    });
  });

  it("reads a sampled request, stamping the extension's own receipt time", () => {
    const e = parse(FIXTURE[5]);
    assert.strictEqual(e?.event, "request");
    if (e?.event !== "request") return;
    assert.strictEqual(e.trace.id, "5d5e");
    assert.strictEqual(e.trace.route, "POST /orders/:id");
    assert.strictEqual(e.trace.context, "shop-orders");
    assert.strictEqual(e.trace.receivedAt, NOW);
    assert.strictEqual(e.trace.steps[0].request, "9a41");
    assert.deepStrictEqual(e.trace.fault, { message: "Error: boom", frames: ["at http_POST (/p/src/a.bynk:10:1)"] });
  });

  it("reads the joined callee with its parent", () => {
    const e = parse(FIXTURE[6]);
    assert.ok(e?.event === "request" && e.trace.parent === "5d5e" && e.trace.route === "POST /_bynk/call/payment");
  });
});

describe("parseTailEvent: malformed and unknown input", () => {
  it("returns undefined, never throws", () => {
    for (const line of ["", "not json", "[]", "null", "{", '{"event":"future_thing"}', '{"no":"event"}', '{"event":42}', "  ", "{\"event\":\"exception\"}"]) {
      assert.strictEqual(parse(line), undefined, line);
    }
  });

  it("ignores a field bynk adds", () => {
    const e = parse(ex({ extra: { deep: [1, 2] } }));
    assert.strictEqual(e?.event, "exception");
  });

  it("reads null route, method and status", () => {
    const e = parse(ex({ route: null, method: null, status: null, outcome: null })) as TailException;
    assert.deepStrictEqual([e.route, e.method, e.status, e.outcome], [null, null, null, null]);
  });

  it("drops a status that is not an HTTP status, and a wrong type", () => {
    for (const status of [99999, 0, 99, 600, -1, 500.5, "500", {}]) {
      assert.strictEqual((parse(ex({ status })) as TailException).status, null, String(status));
    }
    assert.strictEqual((parse(ex({ status: 503 })) as TailException).status, 503);
  });

  it("keeps a tail_started's rate only when it is a finite number", () => {
    const e = parse('{"event":"tail_started","worker":"w","context":"c","sampling_rate":"x"}');
    assert.deepStrictEqual(e, { event: "tail_started", worker: "w", context: "c", status: [], method: [] });
  });

  it("bounds a request's steps and an out-of-range status", () => {
    const steps = Array.from({ length: 500 }, (_, i) => ({ kind: "capability", target: `T.${i}`, span: null, ms: 1, outcome: "ok" }));
    const line = JSON.stringify({ event: "request", context: "w", id: "r", parent: null, route: "GET /", status: 70000, duration_ms: 1, steps, truncated: false, fault: null });
    const e = parse(line);
    assert.ok(e?.event === "request");
    if (e?.event === "request") {
      assert.strictEqual(e.trace.steps.length, MAX_STEPS);
      assert.strictEqual(e.trace.truncated, true, "more steps happened than are listed");
      assert.strictEqual(e.trace.status, 0);
    }
  });

  it("bounds a request's ids, which a trace key is built from", () => {
    const long = "x".repeat(300);
    const line = JSON.stringify({ event: "request", context: long, id: long, parent: long, route: "GET /", status: 200, duration_ms: 1, steps: [{ kind: "call", target: "a.b", span: null, ms: 1, outcome: "ok", request: long }], truncated: false, fault: null });
    const e = parse(line);
    assert.ok(e?.event === "request");
    if (e?.event === "request") {
      assert.strictEqual(e.trace.id.length, 64);
      assert.strictEqual(e.trace.context.length, 64);
      assert.strictEqual(e.trace.parent?.length, 64);
      assert.strictEqual(e.trace.steps[0].request?.length, 64, "a callee's id is cut the same way, so the join still matches");
    }
  });

  it("reads a line of 600 KiB without trouble (the framer, not the parser, enforces the cap)", () => {
    const big = ex({ message: "x".repeat(600 * 1024) });
    const e = parse(big) as TailException;
    assert.ok(e.message.length <= 300);
  });
});

describe("parseTailEvent: nothing of a request's headers, query or body is kept (P2)", () => {
  // Values that must never appear in what is kept. bynk reads none of these fields; the line
  // here carries them anyway, to hold the line if bynk ever adds one.
  const SECRETS = ["Bearer-s3cr3t-header-value", "tok-in-the-query-9981", "card-in-the-body-5555", "cookie-session-77aa"];
  const carried = {
    url: "https://shop.example.com/orders/42?token=tok-in-the-query-9981",
    query: "token=tok-in-the-query-9981",
    headers: { authorization: "Bearer-s3cr3t-header-value", cookie: "cookie-session-77aa" },
    request: { url: "https://x/?token=tok-in-the-query-9981", method: "POST", headers: { authorization: "Bearer-s3cr3t-header-value" }, body: "card-in-the-body-5555" },
    body: "card-in-the-body-5555",
    cf: { colo: "LHR", ip: "203.0.113.9" },
  };
  const noSecrets = (record: unknown) => {
    const text = JSON.stringify(record);
    for (const secret of [...SECRETS, "203.0.113.9"]) assert.ok(!text.includes(secret), `${secret} leaked: ${text}`);
  };

  it("keeps none of them from an exception line", () => {
    const e = parse(ex(carried));
    assert.strictEqual(e?.event, "exception");
    noSecrets(e);
  });

  it("keeps none of them from a request line", () => {
    const line = JSON.stringify({ event: "request", context: "w", id: "r", parent: null, route: "POST /orders/:id", status: 200, duration_ms: 1, steps: [], truncated: false, fault: null, ...carried });
    const e = parse(line);
    assert.strictEqual(e?.event, "request");
    noSecrets(e);
  });

  it("keeps none of them from a log line, which keeps only its level", () => {
    const e = parse(JSON.stringify({ event: "log", worker: "w", context: "c", level: "error", text: "card-in-the-body-5555", ...carried }));
    assert.deepStrictEqual(e, { event: "log", level: "error" });
  });

  it("keeps none of them from a tail_started line", () => {
    noSecrets(parse(JSON.stringify({ event: "tail_started", worker: "w", context: "c", ...carried })));
  });
});

describe("parseTailEvent: what is kept of an exception (P4, P6)", () => {
  it("redacts and truncates the message before anything else sees it", () => {
    const e = parse(ex({ message: "user a@b.example paid with 4111111111111111 key " + "0123456789abcdef".repeat(2) })) as TailException;
    assert.ok(!/a@b\.example|4111111111111111|0123456789abcdef/.test(e.message), e.message);
  });

  it("keeps no text in hidden mode", () => {
    const e = parse(ex({ message: "secret thing", name: "ValidationError" }), "hidden") as TailException;
    assert.strictEqual(e.message, "");
    assert.strictEqual(e.name, "ValidationError");
  });

  it("turns a hostile name into Error and keeps a redacted detail for the tree only", () => {
    const hostile = ["order 42 for a@b.example failed", "x".repeat(1000), "<script>alert(1)</script>", "Bad Name", "", "1Error"];
    for (const name of hostile) {
      const e = parse(ex({ name })) as TailException;
      assert.strictEqual(e.name, "Error", JSON.stringify(name));
      assert.ok(!(e.nameDetail ?? "").includes("a@b.example"));
      assert.ok((e.nameDetail ?? "").length <= 300);
    }
    assert.strictEqual((parse(ex({ name: "OrderNotFound" })) as TailException).nameDetail, undefined);
  });

  it("keeps at most 30 frames of at most 300 characters, one line each", () => {
    const frames = Array.from({ length: 80 }, (_, i) => `at f${i} (src/a.bynk:${i + 1}:1)\u0007${"y".repeat(600)}`);
    const e = parse(ex({ frames })) as TailException;
    assert.strictEqual(e.frames.length, 30);
    assert.ok(e.frames.every((f) => Array.from(f).length <= 300 && !f.includes("\u0007")));
  });

  it("redacts a request fault's message and bounds its frames", () => {
    const line = JSON.stringify({ event: "request", context: "w", id: "r", parent: null, route: "GET /", status: 500, duration_ms: 1, steps: [], truncated: false, fault: { message: "Error: a@b.example", frames: ["at f (src/a.bynk:1:1)"] } });
    const e = parse(line);
    assert.ok(e?.event === "request" && e.trace.fault && !e.trace.fault.message.includes("a@b.example"));
  });
});
