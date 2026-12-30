// #225: the subrequest, agent-store and producer-side payload hints. Each is built on a fact the
// server states (bynk-lang/bynk#3791, #3803, #3804), so each test pairs an acceptance with the
// refusals: nothing marked, nothing typed, nothing unbounded, no hint.

import * as assert from "assert";

import { producerHints, unboundedInType, within, writesIn } from "../../src/producerHintsCore";
import { storeHints, storeHintsFor, writesOf } from "../../src/storeHintsCore";
import { parseRepetition, requestFreeCapabilities, subrequestHints } from "../../src/subrequestHintsCore";
import type { WcInst, WcType } from "../../src/webview/wireContractTypes";

const P = (line: number, character = 0) => ({ line, character });
const R = (line: number, character = 0) => ({ start: P(line, character), end: P(line, character + 3) });

describe("subrequest hints (#225)", () => {
  const AGENT = 1;
  const CAPABILITY = 2;
  const CONTEXT = 3;
  const participants = [
    { id: 0, kind: "Entry", name: "sweep" },
    { id: AGENT, kind: "Agent", name: "Logger" },
    { id: CAPABILITY, kind: "Capability", name: "Logger" },
    { id: CONTEXT, kind: "Context", name: "billing" },
  ];
  const call = (line: number, repeated?: unknown, kind = "Call", to = CONTEXT) => ({ kind, to, range: R(line), ...(repeated === undefined ? {} : { repeated }) });
  const loop = (over = "targets") => ({ kind: "loop", over, range: R(6) });

  it("warns once per traversal, counting the calls in it, with the plan's limit and 'may'", () => {
    const hints = subrequestHints([call(5, null), call(6, loop()), call(7, loop())], participants, "free");
    assert.strictEqual(hints.length, 1);
    assert.strictEqual(hints[0].calls, 2);
    assert.match(hints[0].message, /may make one subrequest per item of `targets`/);
    assert.match(hints[0].message, /2 calls/);
    assert.match(hints[0].message, /allow 50 per request on the free plan/);
    assert.match(hints[0].lens, /^may make one subrequest per item of targets \(limit 50\)$/);
  });

  it("follows the plan, citing the table's paid figure", () => {
    assert.match(subrequestHints([call(6, loop())], participants, "paid")[0].message, /allow 10,000 per request on the paid plan/);
  });

  it("gives agents the limit for Durable Objects, and the lower one once anything else is called", () => {
    const to = (...ids: number[]) => subrequestHints(ids.map((id) => call(6, loop(), "Call", id)), participants, "free")[0];
    assert.strictEqual(
      to(AGENT).message,
      "This handler may make one subrequest per item of `targets`: a call sits in a loop over it. Workers allow 1,000 calls to agents (Durable Objects) per request on the free plan.",
    );
    assert.match(to(AGENT).lens, /\(limit 1,000\)$/);
    assert.match(to(CAPABILITY).message, /allow 50 per request on the free plan, or 1,000 to Cloudflare's own services such as KV\.$/);
    assert.match(to(CAPABILITY).lens, /\(limit 50 or 1,000\)$/);
    assert.match(to(AGENT, CAPABILITY).lens, /\(limit 50 or 1,000\)$/);
    for (const hint of [to(CONTEXT), to(AGENT, CONTEXT), to(CAPABILITY, CONTEXT), to(99)]) {
      assert.match(hint.message, /allow 50 per request on the free plan\.$/);
      assert.match(hint.lens, /\(limit 50\)$/);
    }
  });

  it("gives one figure on the paid plan, where the two limits are the same", () => {
    const to = (id: number) => subrequestHints([call(6, loop(), "Call", id)], participants, "paid")[0];
    assert.match(to(AGENT).message, /allow 10,000 calls to agents/);
    assert.match(to(CAPABILITY).message, /allow 10,000 per request on the paid plan\.$/);
    assert.match(to(CAPABILITY).lens, /\(limit 10,000\)$/);
  });

  it("agrees in number: a call sits, two calls sit, in a traversal and in a recursion", () => {
    const rec = { kind: "recursion", over: "walk", range: R(12) };
    for (const rep of [loop(), rec]) {
      assert.match(subrequestHints([call(6, rep)], participants, "free")[0].message, /: a call sits in a /);
      assert.match(subrequestHints([call(6, rep), call(7, rep)], participants, "free")[0].message, /: 2 calls sit in a /);
    }
  });

  it("separates two traversals and words a recursion and a fold for what they are", () => {
    const fold = { kind: "fold", over: "xs()", range: R(9) };
    const rec = { kind: "recursion", over: "walk", range: R(12) };
    const hints = subrequestHints([call(12, rec), call(6, loop()), call(9, fold)], participants, "free");
    assert.deepStrictEqual(hints.map((h) => h.kind), ["loop", "fold", "recursion"], "in source order");
    assert.match(hints[1].message, /in a fold over it/);
    assert.match(hints[2].message, /on every recursion of `walk`/);
  });

  it("leaves out calls to a capability that makes no request, and keeps the rest of the traversal", () => {
    const free = new Set(["Logger"]);
    const log = call(6, loop(), "Call", CAPABILITY);
    assert.deepStrictEqual(subrequestHints([log], participants, "free", free), []);
    const [hint] = subrequestHints([log, call(7, loop(), "Call", AGENT)], participants, "free", free);
    assert.strictEqual(hint.calls, 1);
    assert.match(hint.message, /1,000 calls to agents/, "an agent that shares the name still counts");
    assert.strictEqual(subrequestHints([log], participants, "free").length, 1, "counted when the model does not settle it");
  });

  it("takes a capability to make no request only when the toolchain declares and provides it", () => {
    const entry = (uses: unknown[], line = 6, uri = "file:///a.bynk") => ({ member: { loc: { uri, range: R(line) } }, uses });
    const use = (capability: string, from: string | null) => ({ capability, from });
    const free = (uses: unknown[], providers: unknown[] = []) => [
      ...requestFreeCapabilities({ nodes: [{ providers, uses }] }, "file:///a.bynk", { start: P(5), end: P(9) }, (u) => u),
    ];
    assert.deepStrictEqual(
      free([entry([use("Logger", "bynk"), use("Fetch", "bynk"), use("Crypto", "bynk.crypto"), use("Kv", "bynk.cloudflare"), use("Clock", "shop"), use("Random", null)])]),
      ["Logger", "Crypto"],
    );
    assert.deepStrictEqual(free([entry([use("Logger", "bynk")])], [{ capability: "Logger" }]), [], "the unit provides it");
    assert.deepStrictEqual(free([entry([use("Logger", "bynk"), use("Logger", "ops")])]), [], "two of one name");
    assert.deepStrictEqual(free([entry([use("Logger", "bynk")], 20), entry([use("Logger", "bynk")], 6, "file:///b.bynk")]), [], "another handler, another file");
    for (const bad of [null, {}, { nodes: 3 }, { nodes: [null, { uses: [null, { member: {}, uses: [] }, entry([null, { capability: 3 }, use("Logger", "toString")])] }] }]) {
      assert.strictEqual(requestFreeCapabilities(bad, "file:///a.bynk", { start: P(5), end: P(9) }, (u) => u).size, 0);
    }
  });

  it("gives no hint without the server's marking", () => {
    assert.deepStrictEqual(subrequestHints([call(5), call(6, null), call(7, undefined)], participants, "free"), []);
    assert.deepStrictEqual(subrequestHints([], participants, "free"), []);
  });

  it("refuses a malformed marking and a message that is not a call", () => {
    for (const bad of [{}, "loop", 3, { kind: "while", over: "xs", range: R(1) }, { kind: "loop", over: "", range: R(1) }, { kind: "loop", over: "xs" }, { kind: "loop", over: "xs", range: { start: P(1), end: { line: "2" } } }]) {
      assert.strictEqual(parseRepetition(bad), undefined, JSON.stringify(bad));
      assert.deepStrictEqual(subrequestHints([call(6, bad)], participants, "free"), []);
    }
    assert.deepStrictEqual(subrequestHints([call(6, loop(), "Return"), call(7, loop(), "StateWrite")], participants, "free"), []);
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

describe("agent state model to store hints (#225)", () => {
  const w = (field: string, line: number, valueRef: unknown = { kind: "Bytes" }) => ({ field, op: ":=", range: R(line), valueRef, valueType: "Bytes" });
  const row = (...writes: unknown[]) => ({ guards: [], writes, reads: [], calls: [], outcomes: [] });

  it("flags a write once when merged effect rows repeat it, as a branching handler's do", () => {
    // `blob := data` precedes an if/else: it is in both rows, and the else row writes another field.
    const state = { effects: [{ handler: "add", truncated: false, rows: [row(w("blob", 4), w("a", 6)), row(w("blob", 4), w("b", 8))] }] };
    assert.deepStrictEqual(writesOf(state).map((x) => x.field), ["blob", "a", "b"]);
    assert.deepStrictEqual(storeHintsFor(state, "free").map((h) => h.field), ["blob", "a", "b"]);
  });

  it("keeps two writes to one field at different places, and drops a malformed write", () => {
    const state = { effects: [{ rows: [row(w("blob", 4), w("blob", 9), { field: 3 }, null, { field: "x", op: ":=", range: { start: { line: "1" } } })] }] };
    assert.strictEqual(storeHintsFor(state, "free").length, 2);
  });

  it("says nothing for a model without effects or with malformed ones", () => {
    for (const state of [{}, { effects: null }, { effects: [null, 3, { rows: "x" }, { rows: [null, { writes: 4 }] }] }]) {
      assert.deepStrictEqual(storeHintsFor(state, "free"), [], JSON.stringify(state));
    }
  });

  it("reads the model's own type table, ignoring entries that name nothing", () => {
    const state = {
      effects: [{ rows: [row(w("files", 3, { kind: "Named", name: "Blob" }))] }],
      types: [{ name: "Blob", body: { kind: "Scalar", base: "Bytes", predicates: [] } }, null, 7, { body: {} }],
      instantiations: "not a list",
    };
    assert.strictEqual(storeHintsFor(state, "free").length, 1);
    assert.deepStrictEqual(storeHintsFor({ ...state, types: undefined }, "free"), [], "a named type the table lacks is not judged");
  });
});

describe("architecture model to producer writes (#225)", () => {
  const norm = (u: string): string => decodeURIComponent(u).replace(/^file:\/\/\/[A-Z]:/, (m) => m.toLowerCase());
  const at = (uri: string, line: number) => ({ kind: "kv.put", valueType: "Bytes", loc: { uri, range: R(line) } });
  const arch = (...writes: unknown[]) => ({ nodes: [{ name: "n", uses: [{ writes }] }] });
  const handler = { start: P(3), end: P(10, 3) };

  it("picks the writes inside the handler of this document, whatever the URI's spelling", () => {
    const model = arch(at("file:///c%3A/p/a.bynk", 5), at("file:///C:/p/a.bynk", 6), at("file:///c%3A/p/other.bynk", 5), at("file:///c%3A/p/a.bynk", 20), at("file:///c%3A/p/a.bynk", 2));
    const found = writesIn(model, "file:///c%3A/p/a.bynk", handler, norm);
    assert.deepStrictEqual(found.map((x) => x.loc.range.start.line), [5, 6], "the Windows spellings match, the other file and the other handlers do not");
    assert.strictEqual(writesIn(model, "file:///c%3A/p/a.bynk", handler, (u) => u).length, 1, "without normalising, the drive-letter spelling is lost");
  });

  it("refuses a model with no nodes, malformed nodes, uses or writes", () => {
    assert.deepStrictEqual(writesIn(null, "file:///a", handler, norm), []);
    assert.deepStrictEqual(writesIn({}, "file:///a", handler, norm), []);
    const bad = { nodes: [null, 3, { uses: "x" }, { uses: [null, { writes: 4 }, { writes: [null, { kind: 1 }, { kind: "kv.put", loc: { uri: 3 } }, { kind: "kv.put", loc: { uri: "file:///a", range: { start: P(4) } } }] }] }] };
    assert.deepStrictEqual(writesIn(bad, "file:///a", handler, norm), []);
  });

  it("holds a position in a range, ends included", () => {
    assert.ok(within(handler, P(3, 0)) && within(handler, P(10, 3)) && within(handler, P(5)));
    assert.ok(!within(handler, P(2, 9)) && !within(handler, P(10, 4)));
  });
});
