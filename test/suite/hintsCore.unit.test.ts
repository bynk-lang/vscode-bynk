// #225: the subrequest, agent-store and producer-side payload hints. Each is built on a fact the
// server states (bynk-lang/bynk#3791, #3803, #3804), so each test pairs an acceptance with the
// refusals: nothing marked, nothing typed, nothing unbounded, no hint.

import * as assert from "assert";

import { producerHints, unboundedInType } from "../../src/producerHintsCore";
import { storeHints } from "../../src/storeHintsCore";
import { parseRepetition, subrequestHints } from "../../src/subrequestHintsCore";
import type { WcInst, WcType } from "../../src/webview/wireContractTypes";

const P = (line: number, character = 0) => ({ line, character });
const R = (line: number, character = 0) => ({ start: P(line, character), end: P(line, character + 3) });

describe("subrequest hints (#225)", () => {
  const call = (line: number, repeated?: unknown, kind = "Call") => ({ kind, range: R(line), ...(repeated === undefined ? {} : { repeated }) });
  const loop = (over = "targets") => ({ kind: "loop", over, range: R(6) });

  it("warns once per traversal, counting the calls in it, with the plan's limit and 'may'", () => {
    const hints = subrequestHints([call(5, null), call(6, loop()), call(7, loop())], "free");
    assert.strictEqual(hints.length, 1);
    assert.strictEqual(hints[0].calls, 2);
    assert.match(hints[0].message, /may make one subrequest per item of `targets`/);
    assert.match(hints[0].message, /2 calls/);
    assert.match(hints[0].message, /allow 50 per request on the free plan/);
    assert.match(hints[0].lens, /^may make one subrequest per item of targets \(limit 50\)$/);
  });

  it("follows the plan, citing the table's paid figure", () => {
    assert.match(subrequestHints([call(6, loop())], "paid")[0].message, /allow 10,000 per request on the paid plan/);
  });

  it("separates two traversals and words a recursion and a fold for what they are", () => {
    const fold = { kind: "fold", over: "xs()", range: R(9) };
    const rec = { kind: "recursion", over: "walk", range: R(12) };
    const hints = subrequestHints([call(12, rec), call(6, loop()), call(9, fold)], "free");
    assert.deepStrictEqual(hints.map((h) => h.kind), ["loop", "fold", "recursion"], "in source order");
    assert.match(hints[1].message, /in a fold over it/);
    assert.match(hints[2].message, /on every recursion of `walk`/);
  });

  it("gives no hint without the server's marking", () => {
    assert.deepStrictEqual(subrequestHints([call(5), call(6, null), call(7, undefined)], "free"), []);
    assert.deepStrictEqual(subrequestHints([], "free"), []);
  });

  it("refuses a malformed marking and a message that is not a call", () => {
    for (const bad of [{}, "loop", 3, { kind: "while", over: "xs", range: R(1) }, { kind: "loop", over: "", range: R(1) }, { kind: "loop", over: "xs" }, { kind: "loop", over: "xs", range: { start: P(1), end: { line: "2" } } }]) {
      assert.strictEqual(parseRepetition(bad), undefined, JSON.stringify(bad));
      assert.deepStrictEqual(subrequestHints([call(6, bad)], "free"), []);
    }
    assert.deepStrictEqual(subrequestHints([call(6, loop(), "Return"), call(7, loop(), "StateWrite")], "free"), []);
  });
});

describe("store write hints (#225)", () => {
  const types: WcType[] = [
    { name: "Blob", body: { kind: "Scalar", base: "Bytes", predicates: [] } },
    { name: "Small", body: { kind: "Scalar", base: "Bytes", predicates: ["MaxLength(1024)"] } },
    { name: "Line", body: { kind: "Record", fields: [{ name: "sku", shape: { kind: "Base", base: "String" } }] } },
  ] as never;
  const instantiations: WcInst[] = [{ key: "List_Line", kind: "ListInst", elem: { kind: "Named", name: "Line" } }] as never;
  const table = { types, instantiations };
  const w = (field: string, op: string, valueRef?: unknown, valueType?: unknown) => ({ field, op, range: R(4), valueRef, valueType });

  it("flags Bytes, a list and a map, naming both Durable Object limits", () => {
    const hints = storeHints(
      [w("blob", ":=", { kind: "Bytes" }, "Bytes"), w("lines", ":=", { kind: "Inst", key: "List_Line" }, "List[Line]"), w("files", "put", { kind: "Named", name: "Blob" }, "Blob")],
      table,
      "free",
    );
    assert.deepStrictEqual(hints.map((h) => h.field), ["blob", "lines", "files"]);
    for (const h of hints) {
      assert.match(h.message, /may exceed a Durable Object value limit/);
      assert.match(h.message, /8 MB on a SQLite-backed class and 128 KB on a legacy key-value-backed one/);
      assert.match(h.message, /does not say which/);
    }
  });

  it("flags nothing without a typed shape, or for a bounded or plain value", () => {
    assert.deepStrictEqual(storeHints([w("blob", "remove")], table, "free"), [], "a remove stores nothing");
    assert.deepStrictEqual(storeHints([w("blob", ":=", undefined, "Bytes")], table, "free"), [], "a valueType alone is not a shape");
    assert.deepStrictEqual(storeHints([w("a", ":=", { kind: "Base", base: "Int" }), w("s", ":=", { kind: "Base", base: "String" }), w("l", ":=", { kind: "Named", name: "Line" }), w("b", "put", { kind: "Named", name: "Small" })], table, "free"), []);
    assert.deepStrictEqual(storeHints([w("x", ":=", { kind: "Named", name: "Nowhere" }), w("y", ":=", { kind: "Weird" }), w("z", ":=", "Bytes")], table, "free"), [], "an unknown or malformed ref");
  });
});

describe("producer-side payload hints (#225)", () => {
  const loc = { uri: "file:///a.bynk", range: R(8) };
  const kv = (valueType?: unknown, capability: unknown = "Cache") => ({ kind: "kv.put", capability, valueType, loc });
  const queue = (valueType?: unknown, q: unknown = "jobs") => ({ kind: "queue.send", queue: q, valueType, loc });

  it("flags a KV put or a queue send of Bytes, a list or a map, each with its own limit", () => {
    const hints = producerHints([kv("Bytes"), queue("List[Job]"), queue("Option[Map[String, Int]]")], "free");
    assert.deepStrictEqual(hints.map((h) => h.limit), ["kvValue", "queueMessage", "queueMessage"]);
    assert.match(hints[0].message, /may be larger than a KV value \(`Cache`\) allows/);
    assert.match(hints[0].message, /KV limits a value to 25 MB on the free plan/);
    assert.match(hints[1].message, /may be larger than a queue message \(`jobs`\) allows/);
    assert.match(hints[1].message, /Cloudflare Queues limit a message to 128 KB on the free plan/);
  });

  it("flags nothing it cannot settle", () => {
    assert.deepStrictEqual(producerHints([kv("String"), kv("Job"), queue("Int"), queue("Option[String]"), queue("List["), queue("Bytes]"), queue(undefined), queue(3)], "free"), []);
  });

  it("does not flag an event, and ignores a write that names no kind it knows", () => {
    assert.deepStrictEqual(producerHints([{ kind: "emit", valueType: "Bytes", loc }, { kind: "other", valueType: "Bytes", loc }], "free"), []);
  });

  it("resolves a named type only against the handler's own type table", () => {
    const types: WcType[] = [{ name: "Job", body: { kind: "Record", fields: [{ name: "data", shape: { kind: "Bytes" } }] } }] as never;
    const table = { types, instantiations: [] };
    assert.deepStrictEqual(producerHints([queue("Job")], "free"), []);
    const hints = producerHints([queue("Job")], "free", table);
    assert.strictEqual(hints.length, 1);
    assert.match(hints[0].message, /`data` \(`Bytes`\)/);
    assert.deepStrictEqual(producerHints([queue("Other")], "free", table), []);
  });

  it("parses nested type arguments and refuses malformed text", () => {
    assert.strictEqual(unboundedInType("Map[String, List[Int]]")[0].kind, "Map");
    assert.deepStrictEqual(unboundedInType("Map[String,"), []);
    assert.deepStrictEqual(unboundedInType(""), []);
    assert.deepStrictEqual(unboundedInType("List[Int]]"), []);
  });
});
