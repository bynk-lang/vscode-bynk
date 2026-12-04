// Static assets in the deploy plan (#303): the pure parsing and shaping, and the
// diagram's use of it. The fixture, deploy-plan-v0884-with-assets.json, is NOT a
// compiler golden: it is the v0.884.8 plan with a hand-written `assets` object, in
// the shape bynk v0.902.18 documents, added to one Worker (a new one: `deploy`
// beside `create`); the other has none, as in a real plan. Do not compare it with
// compiler output.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { parseDeployPlan } from "../../src/deployPlan";
import { buildDeploymentModel } from "../../src/deploymentCore";
import { toDiagram } from "../../src/diagram/deployment/ir";
import { deploymentMermaid } from "../../src/diagram/deployment/mermaid";
import { assetsDetail, assetsLine, parseWorkerAssets } from "../../src/workerAssetsCore";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
const text = (name: string): string => fs.readFileSync(path.join(FIX, name), "utf8");
const WITH = text("deploy-plan-v0884-with-assets.json");
const WITHOUT = text("deploy-plan-v0884.json");

describe("parseWorkerAssets (#303)", () => {
  it("reads directory, files, bytes and a create action", () => {
    assert.deepStrictEqual(parseWorkerAssets({ directory: "workers/a/assets", files: 3, bytes: 10, action: "create" }), {
      directory: "workers/a/assets",
      files: 3,
      bytes: 10,
      action: "create",
    });
  });
  it("leaves the action out for a deployed Worker, and drops an unknown one", () => {
    assert.strictEqual(parseWorkerAssets({ directory: "d", files: 1, bytes: 1 })?.action, undefined);
    assert.strictEqual(parseWorkerAssets({ directory: "d", files: 1, bytes: 1, action: "wipe" })?.action, undefined);
  });
  it("keeps a Worker whose assets are empty (0 files) distinct from a missing field", () => {
    assert.deepStrictEqual(parseWorkerAssets({ directory: "d", files: 0, bytes: 0 }), { directory: "d", files: 0, bytes: 0 });
    assert.strictEqual(parseWorkerAssets(undefined), undefined);
  });
  it("rejects what is malformed instead of drawing zeros", () => {
    for (const bad of [null, [], "x", 3, {}, { directory: "", files: 1, bytes: 1 }, { directory: "d", files: -1, bytes: 1 }, { directory: "d", files: 1.5, bytes: 1 }, { directory: "d", files: "1", bytes: 1 }, { directory: "d", files: 1 }]) {
      assert.strictEqual(parseWorkerAssets(bad), undefined, JSON.stringify(bad));
    }
  });
});

describe("assetsLine and assetsDetail", () => {
  it("counts files and bytes, and marks a new Worker", () => {
    assert.strictEqual(assetsLine({ directory: "d", files: 12, bytes: 40960, action: "create" }), "assets: 12 files, 40 KiB, new");
    assert.strictEqual(assetsLine({ directory: "d", files: 1, bytes: 5 }), "assets: 1 file, 5 B");
    assert.strictEqual(assetsLine({ directory: "d", files: 0, bytes: 0 }), "assets: 0 files, 0 B");
  });
  it("puts the directory only in the tooltip", () => {
    assert.match(assetsDetail({ directory: "workers/a/assets", files: 1, bytes: 1 }), /workers\/a\/assets/);
    assert.doesNotMatch(assetsLine({ directory: "workers/a/assets", files: 1, bytes: 1 }), /workers/);
  });
});

describe("the deployment diagram's assets (#303)", () => {
  const model = buildDeploymentModel(parseDeployPlan(WITH));
  const core = model.workers.find((w) => w.id === "core-staging");
  const payment = model.workers.find((w) => w.id === "shop-payment-staging");

  it("carries assets on the Worker that has them only", () => {
    assert.strictEqual(core?.facets.assets?.files, 12);
    assert.strictEqual(payment?.facets.assets, undefined);
  });
  it("draws one line on that Worker, and nothing on the other", () => {
    const d = toDiagram(model);
    assert.strictEqual(d.nodes.find((n) => n.id === "core-staging")?.assets?.text, "assets: 12 files, 40 KiB, new");
    assert.strictEqual(d.nodes.find((n) => n.id === "shop-payment-staging")?.assets, undefined);
  });
  it("adds a Mermaid node for it, with the text escaped", () => {
    const mmd = deploymentMermaid(model);
    assert.match(mmd, /w0a\(\["assets: 12 files, 40 KiB, new"\]\)/);
    assert.strictEqual((mmd.match(/assets:/g) ?? []).length, 1);
  });
  it("shows nothing new when no Worker reports assets (an older server, or none)", () => {
    const old = buildDeploymentModel(parseDeployPlan(WITHOUT));
    assert.ok(old.workers.every((w) => w.facets.assets === undefined));
    assert.ok(toDiagram(old).nodes.every((n) => n.assets === undefined));
    assert.doesNotMatch(deploymentMermaid(old), /assets/i);
  });
  it("treats a hostile directory as text", () => {
    const hostile = JSON.parse(WITH);
    hostile.contexts[0].assets.directory = '"><img src=x onerror=alert(1)>';
    const d = toDiagram(buildDeploymentModel(parseDeployPlan(JSON.stringify(hostile))));
    const node = d.nodes.find((n) => n.id === "core-staging");
    assert.ok(node?.assets?.detail.includes("<img"), "kept as data; the SVG builder sets it as text");
    assert.doesNotMatch(node?.assets?.text ?? "", /img/);
  });
});
