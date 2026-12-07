// `bynk_get_architecture`'s `context` and `event` inputs: the pure gate and the
// expansion they select (`lmArchitectureCore.ts`, `lmRender.ts`).

import * as assert from "assert";

import { answerArchitecture } from "../../src/lmArchitecture";
import { architectureRefusal, ARCH_NEEDS_NEWER, eventMatches } from "../../src/lmArchitectureCore";
import { renderArchitecture } from "../../src/lmRender";
import { archExpand } from "../../src/lmArchitectureInput";
import type { ArchLoc, ArchMember, ArchModel } from "../../src/webview/architectureTypes";

const loc = (uri: string, line: number): ArchLoc => ({
  uri,
  range: { start: { line, character: 0 }, end: { line, character: 1 } },
});
const rel = (uri: string) => uri.replace("file:///w/", "");
const member = (unit: string, container: string, handler: string): ArchMember => ({
  unit,
  kind: "service",
  container,
  handler,
  loc: loc(`file:///w/${unit}.bynk`, 4),
});

function model(): ArchModel {
  const node = (name: string, withUses: boolean) => ({
    name,
    kind: "Context" as const,
    loc: loc(`file:///w/${name}.bynk`, 0),
    capabilities: [],
    providers: [],
    services: [],
    agents: [],
    ...(withUses
      ? {
          uses: [
            {
              member: member(name, "api", "place"),
              uses: [
                {
                  capability: "Kv",
                  from: "bynk.cloudflare",
                  inherited: true,
                  loc: loc(`file:///w/${name}.bynk`, 6),
                  stubbedIn: [{ suite: "tests/a.bynk", loc: loc("file:///w/tests/a.bynk", 2) }],
                },
              ],
            },
          ],
        }
      : {}),
  });
  return {
    nodes: [node("shop", true), node("ops", true)],
    edges: [],
    events: [
      {
        owner: "shop",
        name: "Pinged",
        loc: loc("file:///w/shop.bynk", 1),
        emitters: [{ member: member("shop", "api", "place"), loc: loc("file:///w/shop.bynk", 7) }],
        subscribers: [{ member: member("ops", "api", "watch"), delivery: "patternSchema", loc: loc("file:///w/ops.bynk", 9) }],
      },
    ],
  };
}

describe("bynk_get_architecture context and event (#344)", () => {
  it("the summary shown with an expansion counts uses and events without expanding the other", () => {
    const out = answerArchitecture(model(), rel, {});
    assert.ok(out.includes("1 event(s)"), out);
    assert.ok(out.includes("- uses 1: `Kv` across 1 handler(s); stubbed: `Kv`"), out);
    assert.ok(out.includes("- event `shop.Pinged`: 1 emitter(s) [`shop`], 1 subscriber(s) [`ops`]"), out);
    assert.ok(!out.includes("emitted by"), out);
    assert.ok(!out.includes("stubbed in"), out);
  });

  it("`context` lists that unit's handlers' uses, and no other unit's", () => {
    const out = answerArchitecture(model(), rel, { context: "shop" });
    assert.ok(out.includes("  - `api.place` (shop.bynk:5:1)"), out);
    assert.ok(out.includes("    - `Kv` from `bynk.cloudflare` (shop.bynk:7:1, from the service's default_given)"), out);
    assert.ok(out.includes("      - stubbed in `tests/a.bynk` (tests/a.bynk:3:1)"), out);
    assert.strictEqual(out.split("`api.place`").length - 1, 1, out);
  });

  it("`event` lists every emitter and subscriber, bare or qualified", () => {
    for (const event of ["Pinged", "shop.Pinged"]) {
      const out = answerArchitecture(model(), rel, { event });
      assert.ok(out.includes("  - emitted by `api.place` in `shop` (shop.bynk:8:1)"), out);
      assert.ok(out.includes("  - subscribed by `api.watch` in `ops`, delivery pattern + schema (ops.bynk:10:1)"), out);
    }
  });

  it("an expansion against an old model answers 'needs a newer bynk', not the plain summary", () => {
    const old = model();
    delete old.events;
    assert.strictEqual(answerArchitecture(old, rel, { event: "Pinged" }), ARCH_NEEDS_NEWER);
  });

  it("accepts a known context and event", () => {
    assert.strictEqual(architectureRefusal(model(), { context: "shop", event: "Pinged" }), undefined);
    assert.strictEqual(architectureRefusal(model(), {}), undefined);
  });

  it("refuses an unknown context or event, naming the known ones", () => {
    assert.match(architectureRefusal(model(), { context: "nope" }) ?? "", /No context or adapter named `nope`\. Known: ops, shop\./);
    assert.match(architectureRefusal(model(), { event: "Gone" }) ?? "", /No event named `Gone`\. Known: shop\.Pinged\./);
  });

  it("answers 'needs a newer bynk' when the server's model has no uses (context)", () => {
    const old = model();
    for (const n of old.nodes) delete n.uses;
    assert.strictEqual(architectureRefusal(old, { context: "shop" }), ARCH_NEEDS_NEWER);
    assert.match(ARCH_NEEDS_NEWER, /needs a newer bynk/);
  });

  it("refuses `context` only when the named unit lacks uses, not when another unit does", () => {
    const m = model();
    delete m.nodes.find((n) => n.name === "ops")!.uses;
    assert.strictEqual(architectureRefusal(m, { context: "shop" }), undefined);
    assert.strictEqual(architectureRefusal(m, { context: "ops" }), ARCH_NEEDS_NEWER);
    assert.match(architectureRefusal(m, { context: "nope" }) ?? "", /needs a newer bynk/);
  });

  it("answers 'needs a newer bynk' when the server's model has no events (event)", () => {
    const old = model();
    delete old.events;
    assert.strictEqual(architectureRefusal(old, { event: "Pinged" }), ARCH_NEEDS_NEWER);
  });

  it("a plain call against an old model is unchanged and not refused", () => {
    const old = model();
    delete old.events;
    for (const n of old.nodes) delete n.uses;
    assert.strictEqual(architectureRefusal(old, {}), undefined);
    assert.ok(renderArchitecture(old, rel).startsWith("# Architecture: 2 unit(s), 0 dependency edge(s)\n"));
  });

  it("matches events by bare or owner-qualified name only", () => {
    assert.ok(eventMatches({ owner: "a", name: "P" }, "P"));
    assert.ok(eventMatches({ owner: "a", name: "P" }, "a.P"));
    assert.ok(!eventMatches({ owner: "a", name: "P" }, "b.P"));
  });

  it("treats empty or non-string inputs as not given", () => {
    assert.deepStrictEqual(archExpand({ context: "  ", event: 3 }), { context: undefined, event: undefined });
    assert.deepStrictEqual(archExpand({ context: " shop ", event: "Pinged" }), { context: "shop", event: "Pinged" });
  });
});
