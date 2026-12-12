// #223 slice 2: what production errors look like on the Problems panel, the code lens and the tree,
// as plain data (design: 4.2, 4.4, 7, P4). Test 4: nothing but the name, the count, the age and the
// location reaches a diagnostic or a lens. Test 9: hostile text stays plain text, and a path from a
// frame is opened only inside the workspace.

import * as assert from "assert";

import { ErrorGroups } from "../../src/tailGroupsCore";
import { toTraceView } from "../../src/requestTraceCore";
import { parseTailEvent, type TailException } from "../../src/tailEventsCore";
import {
  buildErrorTree,
  buildLensInputs,
  buildProblems,
  canonicalPath,
  lensTitle,
  placeGroups,
  resolveFrameFile,
  STALE_SUFFIX,
  StaleFiles,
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
    at: null,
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

describe("canonicalPath (one form on both sides of every comparison)", () => {
  it("lowercases a Windows drive letter, as uri.fsPath does, and keeps the rest", () => {
    const want = "c:\\Work\\Shop\\src\\a.bynk";
    for (const p of ["C:\\Work\\Shop\\src\\a.bynk", "c:\\Work\\Shop\\src\\a.bynk", "C:/Work/Shop/src/a.bynk", "C:\\Work\\Shop\\src\\..\\src\\a.bynk"]) {
      assert.strictEqual(canonicalPath(p, "win32"), want, p);
    }
  });
  it("leaves a UNC path and a POSIX path as they are", () => {
    assert.strictEqual(canonicalPath("\\\\server\\share\\a.bynk", "win32"), "\\\\server\\share\\a.bynk");
    assert.strictEqual(canonicalPath("/work/shop/src/../src/a.bynk", "linux"), "/work/shop/src/a.bynk");
    assert.strictEqual(canonicalPath("/Work/Shop/a.bynk", "darwin"), "/Work/Shop/a.bynk", "case is kept off Windows");
  });
});

describe("StaleFiles (4.4: every edit while a watch is active, entry or not)", () => {
  const edit = (over: Partial<Parameters<StaleFiles["record"]>[0]> = {}) => ({ file: "/work/shop/src/a.bynk", languageId: "bynk", changes: 1, watching: true, platform: "linux" as const, ...over });

  it("records an edit of a file that has no entry yet, so an exception arriving later is marked", () => {
    const stale = new StaleFiles();
    assert.strictEqual(stale.record(edit()), true);
    // The exception arrives afterwards: its entry is Information, not a Warning on a possibly moved line.
    const g = new ErrorGroups();
    g.add("staging", exception({ frames: ["at f (src/a.bynk:3:1)"] }), NOW);
    const { placed } = placeGroups(g.all(), rootOf);
    const [entry] = buildProblems(g, placed, NOW, stale.set, "14:02");
    assert.strictEqual(entry.severity, "information");
    assert.ok(entry.message.endsWith(`(${STALE_SUFFIX})`));
  });

  it("records a file once, and says whether it newly marked it", () => {
    const stale = new StaleFiles();
    assert.strictEqual(stale.record(edit()), true);
    assert.strictEqual(stale.record(edit()), false);
    assert.ok(stale.has("/work/shop/src/a.bynk", "linux"));
  });

  it("ignores an edit with no content change, a file that is not Bynk, and any edit when nothing is watched", () => {
    const stale = new StaleFiles();
    assert.strictEqual(stale.record(edit({ changes: 0 })), false);
    assert.strictEqual(stale.record(edit({ languageId: "typescript" })), false);
    assert.strictEqual(stale.record(edit({ watching: false })), false);
    assert.strictEqual(stale.set.size, 0);
  });

  it("matches a Windows file however its drive letter is spelled", () => {
    const stale = new StaleFiles();
    stale.record(edit({ file: "c:\\work\\shop\\src\\a.bynk", platform: "win32" })); // uri.fsPath: lowercase
    assert.ok(stale.has("C:\\work\\shop\\src\\a.bynk", "win32"), "a frame's own spelling");
  });

  it("forgets everything on clear", () => {
    const stale = new StaleFiles();
    stale.record(edit());
    stale.clear();
    assert.strictEqual(stale.set.size, 0);
  });
});

describe("placeGroups", () => {
  it("resolves a relative frame against the project its Worker belongs to, never another project's (same environment)", () => {
    const roots: Record<string, string> = { "staging\u0000shop-orders": "/work/a", "staging\u0000shop-pay": "/work/b" };
    const lookup = (env: string, worker: string) => roots[`${env}\u0000${worker}`];
    const g = new ErrorGroups();
    g.add("staging", exception({ worker: "shop-orders", frames: ["at f (src/x.bynk:1:1)"] }), NOW);
    g.add("staging", exception({ worker: "shop-pay", frames: ["at f (src/x.bynk:1:1)"] }), NOW);
    g.add("staging", exception({ worker: "unknown", frames: ["at f (src/x.bynk:1:1)"] }), NOW);
    const { placed, unplaced } = placeGroups(g.all(), lookup);
    assert.deepStrictEqual(placed.map((p) => [p.group.worker, p.file]).sort(), [["shop-orders", "/work/a/src/x.bynk"], ["shop-pay", "/work/b/src/x.bynk"]]);
    assert.deepStrictEqual(unplaced.map((u) => u.worker), ["unknown"], "an ambiguous Worker is not placed, rather than guessed");
  });

  it("gives every placed file in its canonical form", () => {
    const g = new ErrorGroups();
    g.add("staging", exception(), NOW);
    const { placed } = placeGroups(g.all(), rootOf);
    assert.strictEqual(placed[0].file, canonicalPath("/work/shop/src/shop/orders.bynk"));
  });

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
  it("merges after anchoring: two errors at different lines of one handler are one lens with the true total", () => {
    const g = new ErrorGroups();
    for (let i = 0; i < 3; i++) g.add("staging", exception({ frames: ["at f (src/shop/orders.bynk:10:1)"] }), NOW);
    for (let i = 0; i < 2; i++) g.add("staging", exception({ message: "other", frames: ["at f (src/shop/orders.bynk:14:1)"] }), NOW);
    g.add("production", exception({ message: "p", frames: ["at f (src/shop/orders.bynk:14:1)"] }), NOW);
    g.add("staging", exception({ message: "elsewhere", frames: ["at f (src/shop/orders.bynk:40:1)"] }), NOW);
    const { placed } = placeGroups(g.all(), rootOf);
    const handlerOf = (_file: string, line: number) => (line <= 20 ? 8 : 38); // lines 10 and 14 are in the handler at 8
    const lenses = buildLensInputs(g, placed, NOW, handlerOf);
    const staging8 = lenses.filter((l) => l.environment === "staging" && l.line === 8);
    assert.strictEqual(staging8.length, 1, "one lens per handler and environment");
    assert.strictEqual(staging8[0].count, 5, "3 + 2, the handler's total");
    assert.strictEqual(lensTitle(staging8[0]), "⚠ 5 production errors in the last hour (staging)");
    assert.strictEqual(lenses.filter((l) => l.environment === "production").length, 1, "another environment is its own lens");
    assert.deepStrictEqual(lenses.find((l) => l.line === 38)?.count, 1, "another handler is its own lens");
    assert.strictEqual(lenses.length, 3);
  });

  it("uses the groups' totals when none is recent, and the last hour when any is", () => {
    const g = new ErrorGroups();
    g.add("staging", exception({ message: "old", frames: ["at f (src/a.bynk:5:1)"] }), NOW);
    g.add("staging", exception({ message: "old", frames: ["at f (src/a.bynk:5:1)"] }), NOW);
    const later = NOW + 3 * 60 * MIN;
    g.add("staging", exception({ message: "new", frames: ["at f (src/a.bynk:6:1)"] }), later);
    const { placed } = placeGroups(g.all(), rootOf);
    const merged = buildLensInputs(g, placed, later, () => 1);
    assert.deepStrictEqual([merged[0].count, merged[0].recent], [1, true], "only the recent one counts as the last hour");
    const stale = buildLensInputs(g, placed, later + 5 * 60 * MIN * 12, () => 1);
    assert.deepStrictEqual([stale[0].count, stale[0].recent], [3, false], "nothing recent: the total, said as earlier");
  });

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

  it("labels an occurrence whose message was a stack frame '(no message)', not the group's name", () => {
    const groups = new ErrorGroups();
    groups.add("staging", exception({ message: "", noMessage: true }), NOW);
    const group = buildErrorTree(groups, NOW, rootOf)[0].children[0].children[0];
    const occ = group.children[0];
    assert.strictEqual(occ.label, "(no message)");
    assert.notStrictEqual(occ.label, group.label);
    assert.ok(!occ.a11y.endsWith(`: ${group.label}`));
  });

  it("is empty when nothing is held", () => {
    assert.deepStrictEqual(buildErrorTree(new ErrorGroups(), NOW, rootOf), []);
  });
});

// bynk v0.940.0 (bynk-lang/bynk#5290, for bynk-lang/bynk#5287, extension #390): `bynk tail` prints a
// `.bynk` frame relative to the project root (`src/faultprobe.bynk:15:3`), in an `exception` event and in
// a `request` event's `fault.frames`. Before it (v0.923.1) the frame was relative to the deployed
// Worker's build directory (`../../../../src/faultprobe.bynk:15:3`). A path that resolves outside the
// project is printed as reported (still `../…`). These are the output shapes of `bynk tail --format json`.
describe("frames from bynk v0.940.0: placed under the project root (#390)", () => {
  const RUNTIME = "at fault (../../__bynk_runtime/errors.ts:123:13)";
  const exceptionLine = (frame: string) =>
    JSON.stringify({
      event: "exception",
      worker: "shop-orders",
      context: "shop.orders",
      outcome: "exception",
      method: "GET",
      route: "/probe",
      status: 500,
      name: "Error",
      message: "Unreachable: faultprobe",
      frames: [RUNTIME, frame],
      at: NOW,
    });
  const requestLine = (frame: string) =>
    JSON.stringify({
      event: "request",
      context: "shop.orders",
      id: "r1",
      parent: null,
      route: "GET /probe",
      status: 500,
      duration_ms: 3,
      steps: [],
      truncated: false,
      fault: { message: "Unreachable: faultprobe", frames: [RUNTIME, frame] },
    });
  const placeException = (frame: string) => {
    const e = parseTailEvent(exceptionLine(frame), { now: NOW });
    assert.ok(e?.event === "exception");
    const g = new ErrorGroups();
    g.add("prod", e, NOW);
    return placeGroups(g.all(), rootOf);
  };
  // A request's fault frames are placed by `toTraceView`, with the host's resolver (`resolveFrameFile`).
  const faultView = (frame: string) => {
    const e = parseTailEvent(requestLine(frame), { now: NOW });
    assert.ok(e?.event === "request");
    const view = toTraceView(e.trace, (f) => resolveFrameFile(ROOT, f), () => undefined);
    assert.ok(view.fault);
    return view.fault.frames;
  };

  it("places an exception frame relative to the project root at its line and column", () => {
    const { placed, unplaced } = placeException("at http_GET (src/faultprobe.bynk:15:3)");
    assert.strictEqual(unplaced.length, 0);
    assert.strictEqual(placed.length, 1);
    assert.strictEqual(placed[0].file, "/work/shop/src/faultprobe.bynk");
    assert.strictEqual(placed[0].line, 15);
    assert.strictEqual(placed[0].col, 3);
  });

  it("places a request event's fault frame the same way", () => {
    const frames = faultView("at http_GET (src/faultprobe.bynk:15:3)");
    assert.deepStrictEqual(frames[1].at, {
      uri: "/work/shop/src/faultprobe.bynk",
      range: { start: { line: 14, character: 2 }, end: { line: 14, character: 2 } },
    });
  });

  it("leaves the v0.923.1 build-relative frame unplaced, never resolved outside the root", () => {
    const old = "at http_GET (../../../../src/faultprobe.bynk:15:3)";
    const { placed, unplaced } = placeException(old);
    assert.strictEqual(placed.length, 0);
    assert.strictEqual(unplaced.length, 1);
    assert.strictEqual(faultView(old)[1].at, null);
  });

  it("refuses a frame whose path climbs out of the project, however it is spelt", () => {
    for (const file of ["../../other/src/a.bynk", "src/../../other/a.bynk", "../src/faultprobe.bynk", "..\\..\\src\\a.bynk"]) {
      assert.strictEqual(resolveFrameFile(ROOT, file), undefined, file);
      assert.strictEqual(placeException(`at http_GET (${file}:15:3)`).placed.length, 0, file);
      assert.strictEqual(faultView(`at http_GET (${file}:15:3)`)[1].at, null, file);
    }
  });
});
