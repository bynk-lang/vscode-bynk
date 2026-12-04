// #224 slice 4: the sequence page's trace picker with production traces beside local ones, in jsdom: the
// Source filter (Local by default, so an existing view does not change), source-qualified ids, the
// caveat on a comparison across sources, and the production note with its link to the sampling setting.

import * as assert from "assert";

import type { TraceView } from "../../src/requestTraceCore";
import type { SequencePayload } from "../../src/webview/types";
import { HOSTILE, setupDom, settle, type Dom } from "./domHarness";

const R = (line: number) => ({ start: { line, character: 0 }, end: { line, character: 4 } });

function trace(id: string, over: Partial<TraceView> = {}): TraceView {
  return { context: "shop-orders", id, parent: null, route: "GET /", status: 200, durationMs: 5, steps: [], truncated: false, fault: null, receivedAt: 1, callees: {}, ...over };
}
const prod = (id: string, env = "staging", over: Partial<TraceView> = {}): TraceView =>
  trace(id, { source: { kind: "production", environment: env, worker: "staging-shop-orders" }, ...over });

function payload(traces: TraceView[], extra: Partial<SequencePayload> = {}): SequencePayload {
  return {
    uri: "file:///a.bynk",
    model: {
      participants: [
        { id: 0, kind: "Actor", name: "Visitor", range: R(1) },
        { id: 1, kind: "Entry", name: "api", range: null },
      ],
      messages: [{ from: 0, to: 1, kind: "Call", label: "GET /", range: R(10), block: null }],
      blocks: [],
    },
    traces,
    ...extra,
  };
}

describe("sequence page: production traces (#224)", () => {
  let dom: Dom;
  const open = async (p: SequencePayload): Promise<void> => {
    dom = setupDom({ __BYNK_SEQUENCE_MODEL__: p });
    dom.load("main");
    await settle();
  };
  afterEach(() => dom.dispose());

  const select = (id: string) => dom.document.getElementById(id) as HTMLSelectElement | null;
  const options = (id: string) => [...(select(id)?.options ?? [])].map((o) => [o.value, o.textContent ?? ""] as const);
  const change = async (id: string, value: string): Promise<void> => {
    const el = select(id)!;
    el.value = value;
    el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await settle();
  };

  it("lists only local traces by default when there are any, and has no Source filter with one source", async () => {
    await open(payload([trace("dev:a"), trace("dev:b", { receivedAt: 2 })]));
    assert.strictEqual(select("bynk-trace-source"), null, "one source: no filter");
    assert.deepStrictEqual(options("bynk-trace-select").map(([v]) => v), ["latest", "off", "id:dev:a", "id:dev:b"]);
  });

  it("offers the Source filter with Local, each environment and All, defaulting to Local", async () => {
    await open(payload([prod("prod:staging:w:p1", "staging", { receivedAt: 3 }), trace("dev:l1", { receivedAt: 2 })]));
    assert.deepStrictEqual(options("bynk-trace-source").map(([v]) => v), ["dev", "prod:staging", "all"]);
    assert.strictEqual(select("bynk-trace-source")!.value, "dev");
    assert.deepStrictEqual(options("bynk-trace-select").map(([v]) => v), ["latest", "off", "id:dev:l1"], "an existing, local-only view does not change");
  });

  it("shows a production-only watch, since there is nothing local to default to", async () => {
    await open(payload([prod("prod:staging:w:p1")]));
    assert.strictEqual(select("bynk-trace-source")!.value, "all");
    assert.deepStrictEqual(options("bynk-trace-select").map(([v]) => v), ["latest", "off", "id:prod:staging:w:p1"]);
    assert.match(options("bynk-trace-select")[2][1], /^production \(staging\) · GET \//);
  });

  it("falls back to the default when the chosen environment's watch is stopped", async () => {
    await open(payload([prod("prod:staging:w:p1", "staging", { receivedAt: 3 }), trace("dev:l1", { receivedAt: 2 })]));
    await change("bynk-trace-source", "prod:staging");
    assert.deepStrictEqual(options("bynk-trace-select").map(([v]) => v), ["latest", "off", "id:prod:staging:w:p1"]);
    // Stop: the production traces are cleared and the page is given only the local ones.
    dom.post({ type: "update", payload: payload([trace("dev:l1", { receivedAt: 2 })]), view: { target: { uri: "file:///a.bynk" }, followsCursor: false } });
    await settle();
    assert.strictEqual(select("bynk-trace-source"), null, "one source: no filter");
    assert.deepStrictEqual(options("bynk-trace-select").map(([v]) => v), ["latest", "off", "id:dev:l1"], "the local traces are not hidden by a filter nobody can reset");
  });

  it("switches to an environment or to All, resetting the comparison", async () => {
    await open(payload([prod("prod:staging:w:p1", "staging", { receivedAt: 3 }), prod("prod:production:w:p2", "production", { receivedAt: 2 }), trace("dev:l1", { receivedAt: 1 })]));
    await change("bynk-trace-source", "prod:production");
    assert.deepStrictEqual(options("bynk-trace-select").map(([v]) => v), ["latest", "off", "id:prod:production:w:p2"]);
    await change("bynk-trace-source", "all");
    assert.deepStrictEqual(options("bynk-trace-select").map(([v]) => v), ["latest", "off", "id:prod:staging:w:p1", "id:prod:production:w:p2", "id:dev:l1"]);
  });

  it("compares across sources and says one was measured on Cloudflare", async () => {
    await open(payload([prod("prod:staging:w:p1", "staging", { receivedAt: 3 }), trace("dev:l1", { receivedAt: 2 })]));
    await change("bynk-trace-source", "all");
    const compare = select("bynk-trace-compare")!;
    assert.ok([...compare.options].some((o) => o.value === "dev:l1"), "the compare list is not narrowed by the Source filter");
    compare.value = "dev:l1";
    compare.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await settle();
    assert.match(dom.document.body.textContent ?? "", /measured on Cloudflare and the other on your machine/);
  });

  it("marks a production request as one, in words", async () => {
    await open(payload([prod("prod:staging:w:p1")]));
    const text = dom.document.body.textContent ?? "";
    assert.match(text, /production \(staging\): GET \//);
    assert.match(text, /A sampled production request \(staging\), measured on Cloudflare/);
  });

  it("says what is configured, apart from what is seen, with a link to the setting", async () => {
    const note = "Production staging: sampling configured at 1% (from bynk.toml); 31 sampled requests seen in this watch.";
    await open(payload([prod("prod:staging:w:p1")], { productionNote: note }));
    assert.ok((dom.document.body.textContent ?? "").includes(note));
    const button = dom.document.getElementById("bynk-open-sampling") as HTMLButtonElement | null;
    assert.ok(button, "the link to the sampling setting");
    button!.click();
    assert.deepStrictEqual(dom.posted.filter((m) => (m as { type?: string }).type === "openSampling"), [{ type: "openSampling", environment: "staging" }]);
  });

  it("has no production note and no link when nothing is watched", async () => {
    await open(payload([trace("dev:a")]));
    assert.strictEqual(dom.document.getElementById("bynk-open-sampling"), null);
  });

  it("keeps event-derived text as text", async () => {
    await open(payload([prod("prod:staging:w:p1", "staging", { route: `GET /${HOSTILE}` })], { productionNote: `Production ${HOSTILE}` }));
    assert.strictEqual(dom.document.querySelectorAll("img, script").length, 0, "no markup from a route or a note");
    assert.ok((dom.document.body.textContent ?? "").includes(HOSTILE));
  });
});
