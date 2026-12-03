// #217: coverage on the architecture map. Pure.

import * as assert from "assert";

import {
  type ArchCoverage,
  coverageUris,
  hasExtents,
  NEEDS_NEWER_SERVER,
  projectArchitectureCoverage,
  transitionTally,
  validRange,
} from "../../src/architectureCoverageCore";
import { toArchitectureDiagram } from "../../src/diagram/structure/architecture";
import type { StructNode } from "../../src/diagram/structure/ir";
import type { ArchLoc, ArchModel } from "../../src/webview/architectureTypes";
import type { StateMachine } from "../../src/webview/stateTypes";

const URI = "file:///p/shop.bynk";
/** Lines are 0-based in ranges, 1-based in coverage: `X(1, 3)` is lines 2-4. */
const X = (line: number, end = line, uri = URI): ArchLoc => ({
  uri,
  range: { start: { line, character: 0 }, end: { line: end, character: 4 } },
});
const H = (name: string, extent?: ArchLoc) => ({ name, loc: X(0), ...(extent ? { extent } : {}) });

/** A context `shop` with a service `web` (handlers on lines 2-3, 5-6, 8) and an
 *  agent `Cart` (handlers on lines 12-13, 15). */
function model(over: Partial<ArchModel["nodes"][0]> = {}): ArchModel {
  return {
    edges: [],
    nodes: [
      {
        name: "shop",
        kind: "Context",
        loc: X(0),
        extents: [X(0, 20)],
        capabilities: [],
        providers: [],
        services: [
          {
            name: "web",
            handlerCount: 3,
            loc: X(1),
            extent: X(1, 9),
            handlers: [H("GET /a", X(2, 3)), H("GET /b", X(5, 6)), H("GET /c", X(8))],
          },
        ],
        agents: [
          { name: "Cart", handlerCount: 2, loc: X(11), extent: X(11, 16), handlers: [H("add", X(12, 13)), H("clear", X(15))], state: ["items"] },
        ],
        ...over,
      },
    ],
  };
}

const run = (ran: number[], missed: number[], over: Partial<ArchCoverage> = {}): ArchCoverage => ({
  runAt: 1_000,
  scope: "the whole project",
  stale: false,
  files: { [URI]: { ran, missed } },
  ...over,
});

const SVC = "svc:shop/web";
const AGENT = "agent:shop/Cart";

describe("projectArchitectureCoverage", () => {
  it("counts tested handlers on a service and marks it partial", () => {
    // /a ran, /b missed, /c ran.
    const v = projectArchitectureCoverage(model(), run([3, 9], [6, 14]));
    assert.strictEqual(v.supported, true);
    assert.strictEqual(v.details[SVC], "2 of 3 handlers tested");
    assert.strictEqual(v.marks[SVC], "partial");
  });
  it("marks a service none of whose handlers ran as not tested", () => {
    const v = projectArchitectureCoverage(model(), run([14], [3, 6, 9]));
    assert.strictEqual(v.marks[SVC], "uncovered");
    assert.strictEqual(v.details[SVC], "0 of 3 handlers tested");
  });
  it("marks a service every handler of which ran as tested", () => {
    const v = projectArchitectureCoverage(model(), run([3, 6, 9, 13, 16], []));
    assert.strictEqual(v.marks[SVC], "covered");
    assert.strictEqual(v.marks[AGENT], "covered");
    assert.strictEqual(v.details[AGENT], "2 of 2 handlers tested");
  });
  it("counts a partly run handler as tested, as the sidebar does", () => {
    // /a has two executable lines, one missed.
    const v = projectArchitectureCoverage(model(), run([3, 6, 9], [4]));
    assert.strictEqual(v.details[SVC], "3 of 3 handlers tested");
  });
  it("leaves a handler with no executable line unmarked, and says so in the count", () => {
    // /b has no executable line at all.
    const v = projectArchitectureCoverage(model(), run([3, 9], []));
    assert.strictEqual(v.details[SVC], "2 of 3 handlers tested (1 not measured)");
    assert.strictEqual(v.marks[SVC], "covered");
  });
  it("marks nothing for a service with nothing measured", () => {
    const v = projectArchitectureCoverage(model(), run([14], []));
    assert.strictEqual(SVC in v.marks, false);
    assert.strictEqual(SVC in v.details, false);
  });
  it("leaves out a file the run did not list", () => {
    const v = projectArchitectureCoverage(model(), run([3], [], { files: {} }));
    assert.deepStrictEqual(v.marks, {});
    assert.deepStrictEqual(v.details, {});
    assert.deepStrictEqual(v.unitSummaries, {});
    assert.strictEqual(v.supported, true);
  });
  it("summarises a unit by the handlers of its services and agents", () => {
    // Service: /a ran, /b missed, /c ran. Agent: add ran, clear missed.
    const v = projectArchitectureCoverage(model(), run([3, 9, 13], [6, 16]));
    assert.strictEqual(v.unitSummaries.shop, "3 of 5 handlers tested");
    assert.strictEqual(v.marks["u:shop"], "partial");
    assert.deepStrictEqual(v.tally, { tested: 3, total: 5, unmeasured: 0 });
  });
  it("says an agent's transitions where its state model is known", () => {
    const v = projectArchitectureCoverage(model(), run([13], [16], { transitions: { [AGENT]: { tested: 1, total: 3, unmeasured: 0 } } }));
    assert.strictEqual(v.details[AGENT], "1 of 3 transitions tested");
    // The mark follows the transitions the text counts.
    assert.strictEqual(v.marks[AGENT], "partial");
  });
  it("marks an agent from its transitions, so outline and text agree", () => {
    // Its handlers ran (partly), but it wrote none of its state.
    const none = projectArchitectureCoverage(model(), run([13], [16], { transitions: { [AGENT]: { tested: 0, total: 3, unmeasured: 0 } } }));
    assert.strictEqual(none.details[AGENT], "0 of 3 transitions tested");
    assert.strictEqual(none.marks[AGENT], "uncovered");
    const all = projectArchitectureCoverage(model(), run([13], [16], { transitions: { [AGENT]: { tested: 2, total: 3, unmeasured: 1 } } }));
    assert.strictEqual(all.marks[AGENT], "covered");
    // The unit's mark combines its members' marks as drawn.
    assert.strictEqual(none.marks["u:shop"], "uncovered");
  });
  it("falls back to handlers when no transition was measured, and ignores a malformed tally", () => {
    const none = projectArchitectureCoverage(model(), run([13], [16], { transitions: { [AGENT]: { tested: 0, total: 2, unmeasured: 2 } } }));
    assert.strictEqual(none.details[AGENT], "1 of 2 handlers tested");
    for (const bad of [{ tested: 5, total: 2, unmeasured: 0 }, { tested: -1, total: 2, unmeasured: 0 }, { tested: "1", total: 2, unmeasured: 0 }, null]) {
      const v = projectArchitectureCoverage(model(), run([13], [16], { transitions: { [AGENT]: bad as never } }));
      assert.strictEqual(v.details[AGENT], "1 of 2 handlers tested", JSON.stringify(bad));
    }
  });
  it("marks a service from its own extent when it lists no handlers", () => {
    const m = model();
    delete m.nodes[0].services[0].handlers;
    const v = projectArchitectureCoverage(m, run([3], [6]));
    assert.strictEqual(v.marks[SVC], "partial");
    assert.strictEqual(SVC in v.details, false);
  });
  it("counts a handler the server dropped as not measured", () => {
    const m = model();
    m.nodes[0].services[0].handlers = m.nodes[0].services[0].handlers!.slice(0, 2); // handlerCount stays 3
    const v = projectArchitectureCoverage(m, run([3, 6], []));
    assert.strictEqual(v.details[SVC], "2 of 3 handlers tested (1 not measured)");
  });
});

describe("an older server (no extents)", () => {
  const old = (): ArchModel => {
    const m = model({ extents: undefined });
    for (const s of m.nodes[0].services) {
      delete s.extent;
      delete s.handlers;
    }
    for (const a of m.nodes[0].agents) {
      delete a.extent;
      delete a.handlers;
    }
    return m;
  };
  it("is unsupported and marks nothing", () => {
    assert.strictEqual(hasExtents(old()), false);
    const v = projectArchitectureCoverage(old(), run([3], [6]));
    assert.strictEqual(v.supported, false);
    assert.deepStrictEqual(v.marks, {});
    assert.deepStrictEqual(v.details, {});
    assert.deepStrictEqual(v.unitSummaries, {});
  });
  it("draws the map exactly as without a run", async () => {
    const without = toArchitectureDiagram(old(), { expanded: new Set(["shop"]), events: true });
    const v = projectArchitectureCoverage(old(), run([3], [6]));
    const withRun = toArchitectureDiagram(old(), { expanded: new Set(["shop"]), events: true, coverage: v, coverageNote: "x" });
    assert.deepStrictEqual(withRun, without);
  });
  it("has a note that says coverage needs a newer bynk", () => {
    assert.ok(/needs a newer bynk/.test(NEEDS_NEWER_SERVER));
  });
});

describe("malformed extents fail closed", () => {
  const cases: Array<[string, unknown]> = [
    ["a string", "x"],
    ["no uri", { range: X(2, 3).range }],
    ["a numeric uri", { uri: 5, range: X(2, 3).range }],
    ["no range", { uri: URI }],
    ["a reversed range", { uri: URI, range: { start: { line: 5, character: 0 }, end: { line: 2, character: 0 } } }],
    ["a negative line", { uri: URI, range: { start: { line: -1, character: 0 }, end: { line: 2, character: 0 } } }],
    ["a fractional line", { uri: URI, range: { start: { line: 1.5, character: 0 }, end: { line: 2, character: 0 } } }],
    ["a missing end", { uri: URI, range: { start: { line: 1, character: 0 } } }],
    ["null", null],
  ];
  for (const [name, bad] of cases) {
    it(`ignores ${name}`, () => {
      const m = model({ extents: [bad as never] });
      m.nodes[0].services[0] = { ...m.nodes[0].services[0], extent: bad as never, handlers: [{ name: "x", loc: X(0), extent: bad as never }] };
      m.nodes[0].agents = [];
      assert.deepStrictEqual(coverageUris(m), []);
      const v = projectArchitectureCoverage(m, run([3, 6, 9], [4]));
      assert.deepStrictEqual(v.marks, {});
      assert.deepStrictEqual(v.details, {});
      assert.strictEqual(v.supported, false);
    });
  }
  it("ignores a malformed handler beside good ones, counting it as not measured", () => {
    const m = model();
    m.nodes[0].services[0].handlers![1] = { name: "GET /b", loc: X(0), extent: { uri: URI, range: "x" as never } };
    const v = projectArchitectureCoverage(m, run([3, 9], []));
    assert.strictEqual(v.details[SVC], "2 of 3 handlers tested (1 not measured)");
  });
  it("survives a model whose lists are not lists", () => {
    const m = { nodes: [{ name: "u", kind: "Context", loc: X(0), extents: 3, services: "no", agents: {}, capabilities: [], providers: [] }], edges: [] } as unknown as ArchModel;
    assert.doesNotThrow(() => projectArchitectureCoverage(m, run([], [])));
    assert.strictEqual(projectArchitectureCoverage(m, run([], [])).supported, false);
  });
  it("ignores bad line numbers and a prototype key in the run", () => {
    const v = projectArchitectureCoverage(model(), run([3, "x" as never, -2, 9.5], [6]));
    assert.strictEqual(v.details[SVC], "1 of 3 handlers tested (1 not measured)");
    const proto = projectArchitectureCoverage(model(), { ...run([], []), files: JSON.parse('{"__proto__": {"ran": [3], "missed": []}}') });
    assert.deepStrictEqual(proto.marks, {});
  });
  it("validRange accepts good ranges only", () => {
    assert.ok(validRange(X(1, 2).range));
    assert.ok(validRange({ start: { line: 1, character: 2 }, end: { line: 1, character: 2 } }));
    assert.ok(!validRange(undefined));
    assert.ok(!validRange({ start: { line: 1, character: 5 }, end: { line: 1, character: 2 } }));
  });
});

describe("coverageUris", () => {
  it("lists each file a declaration is in, once", () => {
    const m = model({ extents: [X(0, 20), X(0, 5, "file:///p/b.bynk")] });
    m.nodes[0].agents[0].handlers![0] = H("add", X(12, 13, "file:///p/c.bynk"));
    assert.deepStrictEqual(coverageUris(m).sort(), [URI, "file:///p/b.bynk", "file:///p/c.bynk"].sort());
  });
});

describe("transitionTally", () => {
  const machine = (ranges: Array<[number, number]>): StateMachine =>
    ({
      field: "s",
      fieldRange: X(0).range,
      states: ["A", "B"],
      initial: "A",
      edges: ranges.map(([a, b], i) => ({
        handler: `h${i}`,
        from: ["A"],
        guards: [],
        to: { kind: "State", state: "B" },
        outcome: null,
        range: X(a, b).range,
      })),
      reachable: ["A", "B"],
      truncated: [],
      notEvaluated: [],
    }) as unknown as StateMachine;
  it("sums the machines' transitions", () => {
    const t = transitionTally(run([3], [6]), URI, [machine([[2, 3]]), machine([[5, 6]])]);
    assert.deepStrictEqual(t, { tested: 1, total: 2, unmeasured: 0 });
  });
  it("is undefined when the run did not list the file", () => {
    assert.strictEqual(transitionTally(run([3], []), "file:///elsewhere.bynk", [machine([[2, 3]])]), undefined);
  });
});

describe("the map's drawing", () => {
  const find = (ns: StructNode[], id: string): StructNode | undefined => {
    for (const n of ns) {
      if (n.ref.id === id) return n;
      const c = find(n.children, id);
      if (c) return c;
    }
    return undefined;
  };
  const v = (): ReturnType<typeof projectArchitectureCoverage> => projectArchitectureCoverage(model(), run([3, 9, 13], [6, 16]));

  it("shows a collapsed unit's summary and mark, and an open unit's members' marks", () => {
    const closed = toArchitectureDiagram(model(), { expanded: new Set(), events: true, coverage: v(), coverageNote: "note" });
    const unit = find(closed.nodes, "u:shop")!;
    assert.ok(unit.detail!.endsWith("3 of 5 handlers tested"), unit.detail ?? "");
    assert.strictEqual(unit.coverage, "partial");
    assert.strictEqual(unit.note, "note");

    const open = toArchitectureDiagram(model(), { expanded: new Set(["shop"]), events: true, coverage: v(), coverageNote: "note" });
    const u = find(open.nodes, "u:shop")!;
    assert.strictEqual(u.coverage, undefined, "an open unit carries no mark of its own");
    assert.strictEqual(find(open.nodes, SVC)!.coverage, "partial");
    assert.strictEqual(find(open.nodes, SVC)!.detail, "2 of 3 handlers tested");
    assert.strictEqual(find(open.nodes, AGENT)!.detail, "1 of 2 handlers tested");
  });
  it("draws an unmarked map when coverage is off", () => {
    const d = toArchitectureDiagram(model(), { expanded: new Set(["shop"]), events: true });
    assert.strictEqual(find(d.nodes, SVC)!.coverage, undefined);
    assert.strictEqual(find(d.nodes, SVC)!.detail, "3 handlers");
  });
});
