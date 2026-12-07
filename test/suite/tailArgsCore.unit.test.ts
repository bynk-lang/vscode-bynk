// #223/#224 slice 0: the allow-listed arguments of `bynk tail` (P3, 3.1).

import * as assert from "assert";

import { buildTailArgs, MAX_CONTEXTS, NEEDS_NEWER_TAIL, tailFlagRefusal } from "../../src/tailArgsCore";

const base = { root: "/work/shop", environment: "staging" };
const args = (input: Parameters<typeof buildTailArgs>[0]) => {
  const r = buildTailArgs(input);
  assert.ok(r.ok, JSON.stringify(r));
  return r.ok ? r.args : [];
};
const refused = (input: Parameters<typeof buildTailArgs>[0]) => {
  const r = buildTailArgs(input);
  assert.ok(!r.ok, `expected a refusal: ${JSON.stringify(r)}`);
};

describe("buildTailArgs", () => {
  it("builds the unfiltered default", () => {
    assert.deepStrictEqual(args(base), ["tail", "/work/shop", "--env", "staging", "--format", "json"]);
  });

  it("adds a context and the opt-in filters after `--`", () => {
    assert.deepStrictEqual(
      args({ ...base, context: "shop.orders", status: ["error"], methods: ["post", "GET"], samplingRate: 0.25 }),
      ["tail", "/work/shop", "--env", "staging", "--context", "shop.orders", "--format", "json", "--", "--status", "error", "--method", "POST", "--method", "GET", "--sampling-rate", "0.25"],
    );
  });

  it("reads `all` as no filter, so the setting's default is never refused", () => {
    assert.deepStrictEqual(args({ ...base, status: ["all"] }), args(base));
    assert.deepStrictEqual(args({ ...base, status: [] }), args(base));
    refused({ ...base, status: ["all", "error"] });
    refused({ ...base, status: ["error", "all"] });
  });

  it("never passes a `--format` through to Wrangler", () => {
    const a = args({ ...base, status: ["ok"] });
    assert.strictEqual(a.filter((x) => x === "--format").length, 1);
    assert.ok(a.indexOf("--format") < a.indexOf("--"));
  });

  it("refuses anything outside the allow-list", () => {
    refused({ ...base, status: ["--header=x-token: abc"] });
    refused({ ...base, status: ["weird"] });
    refused({ ...base, methods: ["--ip=1.2.3.4"] });
    refused({ ...base, methods: ["TRACE;rm"] });
    refused({ ...base, samplingRate: 0 });
    refused({ ...base, samplingRate: 1.5 });
    refused({ ...base, samplingRate: Number.NaN });
    refused({ ...base, environment: "--help" });
    refused({ ...base, environment: "a b" });
    refused({ ...base, environment: "" });
    refused({ ...base, context: "-x" });
    refused({ ...base, context: "a;b" });
    refused({ ...base, root: "-rf" });
    refused({ ...base, root: "" });
    refused({ ...base, root: "/a\0b" });
  });

  it("accepts the names bynk uses", () => {
    for (const environment of ["default", "staging", "prod-eu.1", "A_b"]) args({ ...base, environment });
    for (const context of ["shop.orders", "shop-orders", "core"]) args({ ...base, context });
  });

  it("names several contexts in one run, with a comma, and never two runs", () => {
    assert.deepStrictEqual(args({ ...base, contexts: ["shop.orders", "shop-pay"] }), ["tail", "/work/shop", "--env", "staging", "--context", "shop.orders,shop-pay", "--format", "json"]);
    refused({ ...base, contexts: ["a", "a"] });
    refused({ ...base, contexts: ["a,b"] });
    refused({ ...base, contexts: ["-a"] });
    refused({ ...base, context: "a", contexts: ["b"] });
    refused({ ...base, contexts: Array.from({ length: MAX_CONTEXTS + 1 }, (_, i) => `c${i}`) });
  });

  it("asks for the event kinds it names, once each, and for no text", () => {
    assert.deepStrictEqual(args({ ...base, events: ["exception", "request", "tail_info", "exception"], omitText: true }), [
      "tail", "/work/shop", "--env", "staging", "--format", "json", "--events", "exception,request,tail_info", "--omit-text",
    ]);
    assert.deepStrictEqual(args({ ...base, events: [] }), args(base), "none named is all, as bynk reads it");
    refused({ ...base, events: ["everything" as never] });
  });

  it("puts the bynk flags before `--`, so none reaches Wrangler", () => {
    const a = args({ ...base, events: ["exception"], omitText: true, status: ["error"] });
    assert.ok(a.indexOf("--events") < a.indexOf("--") && a.indexOf("--omit-text") < a.indexOf("--"));
  });

  it("says needs a newer bynk for a bynk that rejects the flags, and only for those", () => {
    assert.strictEqual(tailFlagRefusal(["error: unexpected argument '--events' found"]), NEEDS_NEWER_TAIL);
    assert.strictEqual(tailFlagRefusal(["error: unexpected argument '--omit-text' found"]), NEEDS_NEWER_TAIL);
    assert.strictEqual(tailFlagRefusal(["error: unexpected argument '--whatever' found"]), undefined);
    assert.strictEqual(tailFlagRefusal(["wrangler: not logged in"]), undefined);
    assert.match(NEEDS_NEWER_TAIL, /^needs a newer bynk/);
  });
});
