// #268, slice 5 of the deployment diagram (#219): the pure hooks for #222 and #226.
// The size badge and its thresholds, the plan-limit switch (off), the overlay
// merge, the version facet, which Workers may be reverted, and the page's `action`
// guard (hostile and stale). No editor. The plan is the real v0.884.8 one.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { parseDeployPlan } from "../../src/deployPlan";
import { buildDeploymentModel, type DeploymentModel, type Facets } from "../../src/deploymentCore";
import { knownFrom, pageAction, type DeploymentPayload } from "../../src/deploymentDiagramCore";
import {
  diagramSizeLimit,
  mergeFacets,
  type OverlayProvider,
  revertibleWorkers,
  revertPresetFor,
  sizeBadge,
  sizeTrendFacets,
  TRUST_PLAN_LIMIT_BYTES,
  versionsFromRevertPlan,
  versionsLine,
} from "../../src/deploymentFacetsCore";
import { toDiagram } from "../../src/diagram/deployment/ir";
import { parseRevertPlan } from "../../src/revertCore";
import type { BundleSize, ScopeHistory, WorkerSize } from "../../src/workerSizeCore";
import type { WorkerGroup } from "../../src/workerGroups";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
const FULL = fs.readFileSync(path.join(FIX, "deploy-plan-v0884.json"), "utf8");
const GROUPS: WorkerGroup[] = [{ key: "core", contexts: ["shop.orders", "shop.catalogue"], name: "acme-core" }];
const MIB = 1024 * 1024;
const LIMIT = 64 * MIB;
const LOCK = `version = 1

[environments.staging.workers.core]
deployed = true
contexts = ["shop.orders", "shop.catalogue"]

[environments.staging.workers.shop-payment]
deployed = false
`;

const size = (raw: number, over: Partial<BundleSize> = {}): BundleSize => ({ rawBytes: raw, gzipBytes: Math.floor(raw / 3), largestModules: [], ...over });
const model = buildDeploymentModel(parseDeployPlan(FULL), GROUPS);

describe("sizeBadge: raw against the limit (#226)", () => {
  it("shows raw / limit, uncompressed, with the gzip figure only in the tooltip", () => {
    const b = sizeBadge(size(3 * MIB, { gzipBytes: MIB }));
    assert.strictEqual(b?.text, "3 MiB / 64 MiB");
    assert.strictEqual(b?.state, "ok");
    assert.ok(b?.tooltip.some((l) => l.includes("Compressed (not limited): about 1 MiB")));
    assert.ok(!b?.text.includes("1 MiB /"), "gzip is not in the badge");
  });

  it("is amber past 80 %, red past 100 %, and exactly 80 % and 100 % are not past", () => {
    assert.strictEqual(sizeBadge(size(LIMIT * 0.8))?.state, "ok");
    assert.strictEqual(sizeBadge(size(LIMIT * 0.8 + 1))?.state, "near");
    assert.strictEqual(sizeBadge(size(LIMIT))?.state, "near");
    assert.strictEqual(sizeBadge(size(LIMIT + 1))?.state, "over");
    assert.match(sizeBadge(size(LIMIT + 1))?.stateText ?? "", /over the limit/);
    assert.match(sizeBadge(size(LIMIT * 0.9))?.stateText ?? "", /80%/);
  });

  it("is absent, never 0 or NaN, with no size or an unusable one", () => {
    assert.strictEqual(sizeBadge(undefined), undefined);
    for (const raw of [NaN, Infinity, -1, undefined as unknown as number, "3" as unknown as number]) {
      assert.strictEqual(sizeBadge({ ...size(1), rawBytes: raw }), undefined, String(raw));
    }
  });

  it("a zero-byte bundle is a real size and reads 0 B, not a missing one", () => {
    assert.strictEqual(sizeBadge(size(0))?.text, "0 B / 64 MiB");
  });

  it("lists at most five largest modules and ignores malformed ones", () => {
    const mods = Array.from({ length: 8 }, (_, i) => ({ name: `m${i}.ts`, bytes: 1000 - i }));
    const t = sizeBadge(size(5000, { largestModules: [...mods, { name: 3, bytes: 1 } as never, null as never] }))?.tooltip ?? [];
    assert.strictEqual(t.filter((l) => l.startsWith("  m")).length, 5);
    assert.ok(t.every((l) => !l.includes("NaN") && !l.includes("undefined")));
  });
});

describe("the plan's limit_bytes override (#226)", () => {
  it("is off: the table's 64 MiB row wins whatever the plan reports", () => {
    assert.strictEqual(TRUST_PLAN_LIMIT_BYTES, false);
    assert.strictEqual(diagramSizeLimit(size(1, { limitBytes: 1000 })), LIMIT);
    assert.strictEqual(sizeBadge(size(2000, { limitBytes: 1000 }))?.state, "ok");
  });

  it("is kept behind the one switch: on, a usable plan limit wins, an unusable one does not", () => {
    assert.strictEqual(diagramSizeLimit(size(1, { limitBytes: 1000 }), true), 1000);
    assert.strictEqual(sizeBadge(size(2000, { limitBytes: 1000 }), true)?.state, "over");
    for (const bad of [0, -5, NaN, Infinity]) assert.strictEqual(diagramSizeLimit(size(1, { limitBytes: bad }), true), LIMIT, String(bad));
  });
});

describe("the size badge reaches the drawing's IR", () => {
  it("a Worker with a plan size carries the badge text, a Worker without carries none", () => {
    const withSize = { ...model, workers: model.workers.map((w, i) => (i === 0 ? { ...w, facets: { size: size(70 * MIB) } } : { ...w, facets: {} })) };
    const d = toDiagram(withSize);
    assert.strictEqual(d.nodes[0].size?.text, "70 MiB / 64 MiB");
    assert.strictEqual(d.nodes[0].size?.state, "over");
    assert.strictEqual(d.nodes[1].size, undefined);
    assert.ok(!JSON.stringify(d.nodes[1]).includes("NaN"));
  });
});

describe("mergeFacets: overlay providers (#222, #223)", () => {
  const provider = (answer: Map<string, Partial<Facets>>): OverlayProvider => ({ facets: () => answer, onDidChange: () => ({ dispose() {} }) });
  const id = model.workers[0].id;

  it("merges a provider's facets into the Worker it names and changes nothing else", () => {
    const merged = mergeFacets(model, [provider(new Map([[id, { versions: { live: "v2", target: "v1" } }]]))]);
    assert.deepStrictEqual(merged.workers[0].facets.versions, { live: "v2", target: "v1" });
    assert.deepStrictEqual(merged.workers[0].facets.size, model.workers[0].facets.size, "the plan's size is kept");
    assert.strictEqual(merged.workers[1], model.workers[1], "an untouched Worker is the same object");
    assert.strictEqual(model.workers[0].facets.versions, undefined, "the input is not mutated");
  });

  it("never lets an overlay replace the plan's size, and drops a Worker the model lacks", () => {
    const merged = mergeFacets(model, [provider(new Map<string, Partial<Facets>>([[id, { size: size(1) }], ["nobody", { versions: { live: "x" } }]]))]);
    assert.deepStrictEqual(merged.workers[0].facets.size, model.workers[0].facets.size);
    assert.ok(merged.workers.every((w) => w.facets.versions === undefined));
  });

  it("never lets an overlay replace or add the plan's assets (#303)", () => {
    const planned = { directory: "workers/core/assets", files: 2, bytes: 10 };
    const base = { ...model, workers: model.workers.map((w, i) => (i === 0 ? { ...w, facets: { ...w.facets, assets: planned } } : w)) };
    const other = { directory: "elsewhere", files: 99, bytes: 99 };
    const merged = mergeFacets(base, [provider(new Map<string, Partial<Facets>>([[id, { assets: other }], [base.workers[1].id, { assets: other }]]))]);
    assert.deepStrictEqual(merged.workers[0].facets.assets, planned);
    assert.strictEqual(merged.workers[1].facets.assets, undefined);
  });

  it("later providers win on a facet two share, and no providers is the same model", () => {
    const a = provider(new Map([[id, { versions: { live: "a" } }]]));
    const b = provider(new Map([[id, { versions: { live: "b" } }]]));
    assert.strictEqual(mergeFacets(model, [a, b]).workers[0].facets.versions?.live, "b");
    assert.strictEqual(mergeFacets(model, []), model);
  });
});

describe("versions from bynk revert --dry-run (#222)", () => {
  const plan = parseRevertPlan(fs.readFileSync(path.join(FIX, "revert-plan.json"), "utf8"));

  it("matches a group by its key and shows live and target", () => {
    const v = versionsFromRevertPlan(plan, model);
    assert.deepStrictEqual(v.get("core-staging"), { live: "v2", target: "v1" });
    assert.strictEqual(v.has("shop-payment-staging"), false, "a Worker the dry run does not report has none");
    assert.strictEqual(versionsLine({ live: "v2", target: "v1" }), "live v2 → target v1");
    assert.strictEqual(versionsLine({ live: "v2" }), "live v2");
  });

  it("an empty live version is no facet, not a blank one", () => {
    const blank = { ...plan, workers: plan.workers.map((w) => ({ ...w, liveVersion: "" })) };
    assert.strictEqual(versionsFromRevertPlan(blank, model).size, 0);
  });
});

describe("revertibleWorkers: the ledger decides (#222)", () => {
  it("lists a Worker the ledger records as deployed, not one it records as not deployed", () => {
    assert.deepStrictEqual(revertibleWorkers(model, LOCK), ["core-staging"]);
  });

  it("is empty without a ledger, with an unreadable one, or one that lacks the environment", () => {
    assert.deepStrictEqual(revertibleWorkers(model, undefined), []);
    assert.deepStrictEqual(revertibleWorkers(model, "not = [ toml"), []);
    assert.deepStrictEqual(revertibleWorkers({ ...model, environment: "production" }, LOCK), []);
  });

  it("does not depend on drift: no language server, still revertible", () => {
    // Drift never enters: the function takes the model and the ledger only.
    assert.strictEqual(revertibleWorkers.length, 2);
    assert.deepStrictEqual(revertibleWorkers(model, LOCK), ["core-staging"]);
  });
});

describe("revertPresetFor: the host's own preset", () => {
  it("a group is reverted by its key (--worker), with its members", () => {
    assert.deepStrictEqual(revertPresetFor("core-staging", model, "staging"), {
      environment: "staging",
      worker: "core",
      contexts: ["shop.orders", "shop.catalogue"],
    });
  });

  it("a Worker holding one context is reverted by that context", () => {
    assert.deepStrictEqual(revertPresetFor("shop-payment-staging", model, "staging"), { environment: "staging", context: "shop.payment" });
  });

  it("refuses a Worker the model lacks, another environment, and several contexts with no group", () => {
    assert.strictEqual(revertPresetFor("nobody", model, "staging"), undefined);
    assert.strictEqual(revertPresetFor("core-staging", model, "production"), undefined);
    const loose = { ...model, workers: [{ ...model.workers[0], group: undefined }] } as DeploymentModel;
    assert.strictEqual(revertPresetFor("core-staging", loose, "staging"), undefined);
  });
});

describe("pageAction: the `action` message (#268)", () => {
  const sent = (revertable: string[], environment = "staging"): DeploymentPayload => ({
    environment,
    refusals: [],
    warnings: [],
    environments: ["staging", "production"],
    revertable,
  });
  const known = knownFrom(sent(["core-staging"]));
  const ok = { type: "action", action: "revert", environment: "staging", worker: "core-staging" };

  it("accepts revert for the environment on show and a Worker the host listed", () => {
    assert.deepStrictEqual(pageAction(ok, known), { kind: "action", action: "revert", environment: "staging", worker: "core-staging" });
  });

  it("drops an unknown or unlisted action, however it is spelt", () => {
    for (const action of ["deploy", "promote", "Revert", "revert ", "--yes", "", "toString", "__proto__", "constructor", 1, null, undefined, ["revert"], { a: 1 }]) {
      assert.strictEqual(pageAction({ ...ok, action }, known), undefined, JSON.stringify(action));
    }
  });

  it("drops an environment the host is not showing, or one that looks like a flag", () => {
    for (const environment of ["production", "--yes", "-e", "staging ", "", "x".repeat(300), 5, null, undefined, ["staging"]]) {
      assert.strictEqual(pageAction({ ...ok, environment }, known), undefined, JSON.stringify(environment));
    }
  });

  it("drops a Worker the host did not send, or a malformed one", () => {
    for (const worker of ["core", "shop-payment-staging", "--worker", "../etc", "file:///etc/passwd", "command:workbench.action.reloadWindow", "__proto__", "constructor", "", "x".repeat(300), 1, null, undefined, ["core-staging"], { id: "core-staging" }]) {
      assert.strictEqual(pageAction({ ...ok, worker }, known), undefined, JSON.stringify(worker));
    }
  });

  it("ignores extra fields: the page names no flag, key, path or root", () => {
    const r = pageAction({ ...ok, flags: ["--yes"], yes: true, root: "/etc", contexts: ["x"], preset: { worker: "other" } }, known);
    assert.deepStrictEqual(r, { kind: "action", action: "revert", environment: "staging", worker: "core-staging" });
  });

  it("is dropped when the host holds nothing, sent no revertable list, or listed none", () => {
    assert.strictEqual(pageAction(ok), undefined, "no known");
    assert.strictEqual(pageAction(ok, knownFrom(undefined)), undefined, "nothing sent");
    assert.strictEqual(pageAction(ok, knownFrom({ ...sent([]), revertable: undefined })), undefined, "no list");
    assert.strictEqual(pageAction(ok, knownFrom(sent([]))), undefined, "an empty list");
  });

  it("is dropped for a Worker that was revertible in an older payload but is not in the one last sent (stale)", () => {
    const older = knownFrom(sent(["core-staging", "shop-payment-staging"]));
    const latest = knownFrom(sent(["core-staging"]));
    const msg = { ...ok, worker: "shop-payment-staging" };
    assert.ok(pageAction(msg, older), "it was acceptable then");
    assert.strictEqual(pageAction(msg, latest), undefined, "and is dropped against what the host last sent");
  });

  it("is dropped when the environment on show has since changed", () => {
    const moved = knownFrom(sent(["core-staging"], "production"));
    assert.strictEqual(pageAction(ok, moved), undefined);
  });

  it("is dropped for non-object messages", () => {
    for (const m of [null, undefined, "action", 1, [], [ok]]) assert.strictEqual(pageAction(m, known), undefined);
  });
});

describe("pageAction: showVersions (#268)", () => {
  it("is accepted with no payload, and any field on it is ignored", () => {
    assert.deepStrictEqual(pageAction({ type: "showVersions" }), { kind: "showVersions" });
    assert.deepStrictEqual(pageAction({ type: "showVersions", environment: "--yes", token: "x" }), { kind: "showVersions" });
  });
});

describe("the size trend in the diagram tooltip (#226)", () => {
  const w0 = model.workers[0];
  const withSize = (raw: number): DeploymentModel => ({ ...model, workers: model.workers.map((w) => (w.id === w0.id ? { ...w, facets: { size: size(raw) } } : { ...w, facets: {} })) });
  const wsize = (raw: number): WorkerSize => ({ worker: w0.id, contexts: [], ...size(raw) });
  const history = (now: number, before?: number): ScopeHistory => ({ latest: { at: 2, workers: [wsize(now)] }, ...(before !== undefined ? { previous: { at: 1, workers: [wsize(before)] } } : {}) });

  it("adds '+N since last build' to the tooltip, and none without a trend", () => {
    assert.ok(sizeBadge(size(1000), false, 120 * 1024)?.tooltip.includes("+120 KiB since last build"));
    assert.ok(sizeBadge(size(1000), false, -2048)?.tooltip.includes("-2 KiB since last build"));
    assert.ok(sizeBadge(size(1000), false, 0)?.tooltip.includes("no change since last build"));
    assert.ok(!sizeBadge(size(1000))?.tooltip.some((l) => l.includes("since last build")));
    for (const bad of [NaN, Infinity, 1.5, "5" as unknown as number]) assert.ok(!sizeBadge(size(1000), false, bad)?.tooltip.some((l) => l.includes("since last build")), String(bad));
  });

  it("is derived from the history for the Worker whose drawn size is the latest recorded one", () => {
    const m = sizeTrendFacets(withSize(5000), history(5000, 3000));
    assert.deepStrictEqual(m.get(w0.id), { sizeTrend: 2000 });
    assert.strictEqual(m.size, 1);
  });

  it("is absent with no earlier measurement, no history, or a Worker the history lacks", () => {
    assert.strictEqual(sizeTrendFacets(withSize(5000), history(5000)).size, 0);
    assert.strictEqual(sizeTrendFacets(withSize(5000), undefined).size, 0);
    assert.strictEqual(sizeTrendFacets(model, history(5000, 3000)).size, 0, "a Worker with no size in the drawing gets none");
  });

  it("is withheld when the drawing's size is not the recorded one (an unrecorded partial plan)", () => {
    assert.strictEqual(sizeTrendFacets(withSize(9999), history(5000, 3000)).size, 0);
  });

  it("flows through mergeFacets to the drawing's tooltip; a hostile module name stays data, clipped", () => {
    const provider: OverlayProvider = { facets: (m) => sizeTrendFacets(m, history(5000, 3000)), onDidChange: () => ({ dispose() {} }) };
    const base = { ...model, workers: model.workers.map((w) => (w.id === w0.id ? { ...w, facets: { size: size(5000, { largestModules: [{ name: `<img src=x onerror=1>${"a".repeat(500)}`, bytes: 10 }] }) } } : { ...w, facets: {} })) };
    const d = toDiagram(mergeFacets(base, [provider]));
    const detail = d.nodes.find((n) => n.id === w0.id)?.size?.detail ?? "";
    assert.ok(detail.includes("+2 KiB since last build"), detail);
    assert.ok(detail.length < 700, "clipped");
  });
});
