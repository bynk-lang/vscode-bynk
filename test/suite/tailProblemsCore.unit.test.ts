// #223 slice 2: what production errors look like on the Problems panel, the code lens and the tree,
// as plain data (design: 4.2, 4.4, 7, P4). Test 4: nothing but the name, the count, the age and the
// location reaches a diagnostic or a lens. Test 9: hostile text stays plain text, and a path from a
// frame is opened only inside the workspace.

import * as assert from "assert";

import { ErrorGroups } from "../../src/tailGroupsCore";
import { parseTailEvent, type TailException } from "../../src/tailEventsCore";
import {
  buildErrorTree,
  buildLensInputs,
  buildProblems,
  lensTitle,
  placeGroups,
  resolveFrameFile,
  STALE_SUFFIX,
  type TreeModel,
} from "../../src/tailProblemsCore";

const ROOT = "/work/shop";
const NOW = 1_800_000_000_000;
const MIN = 60_000;
const rootOf = (env: string) => (env === "gone" ? undefined : ROOT);

function exception(over: Partial<TailException> = {}): TailException {
  return {
    event: "exception",
    worker: "shop-orders",
    context: "shop.orders",
    outcome: "exception",
    method: "POST",
    route: "/orders/:id",
    status: 500,
    name: "Error",
    message: "boom",
    frames: ["at http_POST (src/shop/orders.bynk:10:1)", "at index.js:9:9"],
    ...over,
  };
}

describe("resolveFrameFile (7: no path opened outside the workspace)", () => {
  it("resolves a relative frame and an absolute one inside the root", () => {
    assert.strictEqual(resolveFrameFile(ROOT, "src/a.bynk"), "/work/shop/src/a.bynk");
    assert.strictEqual(resolveFrameFile(ROOT, "/work/shop/src/a.bynk"), "/work/shop/src/a.bynk");
  });
  it("refuses an absolute path outside the root (an event from another checkout)", () => {
    assert.strictEqual(resolveFrameFile(ROOT, "/p/src/a.bynk"), undefined);
    assert.strictEqual(resolveFrameFile(ROOT, "/work/shop-old/src/a.bynk"), undefined, "a prefix is not inside");
  });
  it("refuses a traversal, however it is spelled", () => {
    assert.strictEqual(resolveFrameFile(ROOT, "../other/a.bynk"), undefined);
    assert.strictEqual(resolveFrameFile(ROOT, "src/../../other/a.bynk"), undefined);
    assert.strictEqual(resolveFrameFile(ROOT, "src\\..\\..\\other\\a.bynk"), undefined);
  });
  it("refuses a path with a NUL, and anything that is not a .bynk file", () => {
    assert.strictEqual(resolveFrameFile(ROOT, "src/a\0.bynk"), undefined);
    assert.strictEqual(resolveFrameFile(ROOT, "src/a.ts"), undefined);
    assert.strictEqual(resolveFrameFile(ROOT, "bynk.toml"), undefined);
    assert.strictEqual(resolveFrameFile(ROOT, ".bynk/tail/a.ts"), undefined);
  });
  it("refuses a symlink that leaves the workspace, and accepts a file that does not exist yet", () => {
    const real = (p: string) => (p === "/work/shop/src/link.bynk" ? "/etc/secret.bynk" : p === ROOT ? ROOT : undefined);
    assert.strictEqual(resolveFrameFile(ROOT, "src/link.bynk", real), undefined);
    assert.strictEqual(resolveFrameFile(ROOT, "src/new.bynk", real), "/work/shop/src/new.bynk");
    // A symlink that stays inside is fine.
    const inside = (p: string) => (p === "/work/shop/src/alias.bynk" ? "/work/shop/src/a.bynk" : p === ROOT ? ROOT : undefined);
    assert.strictEqual(resolveFrameFile(ROOT, "src/alias.bynk", inside), "/work/shop/src/alias.bynk");
  });
});

describe("placeGroups", () => {
  it("places a group by its top frame inside the root, and leaves the rest for the tree", () => {
    const g = new ErrorGroups();
    g.add("staging", exception(), NOW);
    g.add("staging", exception({ message: "b", frames: ["at f (/p/src/a.bynk:1:1)"] }), NOW);
    g.add("staging", exception({ message: "c", frames: ["at index.js:1:1"] }), NOW);
    g.add("gone", exception({ message: "d" }), NOW);
    const { placed, unplaced } = placeGroups(g.all(), rootOf);
    assert.deepStrictEqual(placed.map((p) => [p.file, p.line, p.col]), [["/work/shop/src/shop/orders.bynk", 10, 1]]);
    assert.strictEqual(unplaced.length, 3, "outside the workspace, no .bynk frame, and an unknown environment");
  });
});

describe("buildProblems (test 4, P4: name, count, age, location only)", () => {
  it("says the name, the count, the age and the environment", () => {
    const g = new ErrorGroups();
    for (let i = 0; i < 14; i++) g.add("staging", exception({ name: "OrderNotFound" }), NOW - i * 1000);
    const { placed } = placeGroups(g.all(), rootOf);
    const [entry] = buildProblems(g, placed, NOW + 2 * MIN, new Set(), "14:02");
    assert.strictEqual(entry.message, "OrderNotFound × 14 in the last hour, last seen 2 min ago (staging)");
    assert.strictEqual(entry.severity, "warning");
    assert.strictEqual(entry.file, "/work/shop/src/shop/orders.bynk");
    assert.strictEqual(entry.line, 10);
    assert.match(entry.related, /working copy when the watch started \(14:02\)/);
  });

  it("says earlier in this watch once the hour has passed", () => {
    const g = new ErrorGroups();
    g.add("staging", exception(), NOW);
    const { placed } = placeGroups(g.all(), rootOf);
    const [entry] = buildProblems(g, placed, NOW + 3 * 60 * MIN, new Set(), "14:02");
    assert.match(entry.message, /× 1 earlier in this watch, last seen 3 h ago/);
  });

  it("turns a file edited since the watch started into Information (not Hint, which Problems does not list)", () => {
    const g = new ErrorGroups();
    g.add("staging", exception(), NOW);
    const { placed } = placeGroups(g.all(), rootOf);
    const [entry] = buildProblems(g, placed, NOW, new Set(["/work/shop/src/shop/orders.bynk"]), "14:02");
    assert.strictEqual(entry.severity, "information");
    assert.ok(entry.message.endsWith(`(${STALE_SUFFIX})`), entry.message);
    const [other] = buildProblems(g, placed, NOW, new Set(["/work/shop/src/other.bynk"]), "14:02");
    assert.strictEqual(other.severity, "warning");
  });

  it("never lets a message, a frame or a hostile name reach a diagnostic or a lens", () => {
    const hostile = [
      "order 42 for ada@example.com failed <img src=x onerror=alert(1)>",
      "[run](command:bynk.deploy)",
      "x".repeat(1000),
    ];
    const g = new ErrorGroups();
    for (const [i, name] of hostile.entries()) {
      const line = JSON.stringify({ event: "exception", worker: "w", context: "c", outcome: null, method: null, route: null, status: null, name, message: `secret message ${i} for ada@example.com`, frames: [`at f${i} (src/a.bynk:${i + 1}:1)`, "at SECRETFRAME (index.js:1:1)"] });
      g.add("staging", parseTailEvent(line, { now: NOW }) as TailException, NOW);
    }
    const { placed } = placeGroups(g.all(), rootOf);
    const problems = JSON.stringify(buildProblems(g, placed, NOW, new Set(), "14:02"));
    const lenses = JSON.stringify(buildLensInputs(g, placed, NOW).map((l) => lensTitle(l)));
    for (const text of [problems, lenses]) {
      for (const leak of ["secret message", "ada@example.com", "SECRETFRAME", "<img", "command:", "onerror", "xxxxxxxx"]) {
        assert.ok(!text.includes(leak), `${leak} leaked: ${text}`);
      }
    }
    assert.ok(buildProblems(g, placed, NOW, new Set(), "14:02").every((e) => e.message.startsWith("Error × ")), "a hostile name is Error");
  });
});

describe("group ids", () => {
  it("are short and opaque: nothing referenced or shown carries the message", () => {
    const g = new ErrorGroups();
    const a = g.add("staging", exception({ message: "secret for ada@example.com" }), NOW);
    const b = g.add("staging", exception({ message: "another" }), NOW);
    assert.deepStrictEqual([a.id, b.id], ["g1", "g2"]);
    assert.strictEqual(g.add("staging", exception({ message: "secret for ada@example.com" }), NOW).id, "g1", "stable for a group");
    const { placed } = placeGroups(g.all(), rootOf);
    const shown = JSON.stringify([buildProblems(g, placed, NOW, new Set(), "t"), buildLensInputs(g, placed, NOW), buildErrorTree(g, NOW, rootOf).map(function ids(n: TreeModel): string { return n.id + n.children.map(ids).join(""); })]);
    assert.ok(!shown.includes("secret"), shown);
  });
});

describe("buildLensInputs and lensTitle", () => {
  it("sums the groups at one place, per environment", () => {
    const g = new ErrorGroups();
    g.add("staging", exception({ message: "a" }), NOW);
    g.add("staging", exception({ message: "a" }), NOW);
    g.add("staging", exception({ message: "b" }), NOW);
    g.add("production", exception({ message: "a" }), NOW);
    const { placed } = placeGroups(g.all(), rootOf);
    const lenses = buildLensInputs(g, placed, NOW);
    assert.strictEqual(lenses.length, 2);
    const staging = lenses.find((l) => l.environment === "staging")!;
    assert.deepStrictEqual([staging.count, staging.recent, staging.line], [3, true, 10]);
    assert.strictEqual(lensTitle(staging), "⚠ 3 production errors in the last hour (staging)");
    assert.strictEqual(lensTitle({ count: 1, recent: true, environment: "p" }), "⚠ 1 production error in the last hour (p)");
    assert.strictEqual(lensTitle({ count: 4, recent: false, environment: "p" }), "⚠ 4 production errors earlier in this watch (p)");
  });
});

describe("buildErrorTree (test 9: plain text, and where a click goes)", () => {
  const walk = (nodes: TreeModel[], f: (n: TreeModel) => void) => nodes.forEach((n) => (f(n), walk(n.children, f)));

  function tree() {
    const g = new ErrorGroups();
    g.add("staging", exception({ message: "<img src=x onerror=alert(1)> [x](command:bynk.deploy)", frames: ["at f (src/a.bynk:3:1)", "at g (/p/src/b.bynk:9:9)", "at index.js:1:1"] }), NOW);
    g.add("staging", exception({ message: "no frame", frames: ["at index.js:1:1"] }), NOW);
    g.add("production", exception({ worker: "shop-pay", message: "" }), NOW);
    return buildErrorTree(g, NOW + MIN, rootOf);
  }

  it("nests environment, Worker, group, occurrence and frame, with a bucket for groups with no frame", () => {
    const t = tree();
    assert.deepStrictEqual(t.map((e) => e.label), ["production", "staging"]);
    const staging = t[1];
    const worker = staging.children[0];
    assert.strictEqual(worker.label, "shop-orders");
    assert.deepStrictEqual(worker.children.map((c) => c.kind), ["group", "noframe"]);
    const group = worker.children[0];
    assert.strictEqual(group.label, "Error");
    assert.match(group.description ?? "", /^1 · /);
    assert.strictEqual(group.children[0].kind, "occurrence");
    assert.deepStrictEqual(group.children[0].children.map((f) => f.kind), ["frame", "frame", "frame"]);
  });

  it("shows the redacted message as plain text in the occurrence label, and nowhere markup can run", () => {
    const occurrence = tree()[1].children[0].children[0].children[0];
    assert.ok(occurrence.label.includes("<img src=x onerror=alert(1)>"), "kept verbatim as text");
    const json = JSON.stringify(tree());
    assert.ok(!json.includes('"isTrusted"') && !json.includes("MarkdownString"), "no markdown object in the model");
    walk(tree(), (n) => assert.ok(typeof n.tooltip === "string" || n.tooltip === undefined, "tooltips are plain strings"));
  });

  it("opens a frame only when it resolves inside the workspace", () => {
    const frames = tree()[1].children[0].children[0].children[0].children;
    assert.deepStrictEqual(frames[0].open, { file: "/work/shop/src/a.bynk", line: 3, col: 1 });
    assert.strictEqual(frames[1].open, undefined, "an absolute path outside the root has no link");
    assert.strictEqual(frames[2].open, undefined, "a bundle frame has none");
  });

  it("says (message hidden) for an empty message, and gives every row a sentence for a screen reader", () => {
    const production = tree()[0].children[0].children[0].children[0];
    assert.strictEqual(production.label, "(message hidden)");
    walk(tree(), (n) => assert.ok(n.a11y.length > 0, `${n.kind} ${n.id} has no sentence`));
    const group = tree()[1].children[0].children[0];
    assert.match(group.a11y, /^Error, 1 time, last seen 1 min ago, Worker shop-orders, staging$/);
  });

  it("is empty when nothing is held", () => {
    assert.deepStrictEqual(buildErrorTree(new ErrorGroups(), NOW, rootOf), []);
  });
});
