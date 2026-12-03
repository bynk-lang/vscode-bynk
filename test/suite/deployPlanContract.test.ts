// #264: the key set of the deploy plan against the REAL pinned `bynk`, so the
// parser's and the model's reading of it (src/deployPlan.ts, src/deploymentCore.ts)
// is checked against what the compiler prints, not only against fixtures. Runs
// in the extension host's suite, where runTest.ts has put the pinned toolchain
// (`npm run fetch:toolchain` → .bynk-test-bin) on PATH; it fails, rather than
// skips, if `bynk` is not there, so CI cannot pass unchecked. Offline: a plan
// reads the build and the manifest, never the account.

import * as assert from "assert";
import { spawnSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { parseDeployPlan, planCapabilities } from "../../src/deployPlan";
import { buildDeploymentModel } from "../../src/deploymentCore";

const FIX = path.resolve(__dirname, "../../../test/fixtures");

function findBynk(): string | undefined {
  const exe = process.platform === "win32" ? "bynk.exe" : "bynk";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, exe);
    if (dir && fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** The key structure of a JSON value: object keys recursively, an array as the
 *  union of its elements' structures, a scalar as `null`. A value never shows. */
function shape(v: unknown): unknown {
  if (Array.isArray(v)) {
    const merged: Record<string, unknown> = {};
    for (const e of v) {
      const s = shape(e);
      if (s && typeof s === "object") Object.assign(merged, s);
    }
    return v.length === 0 ? [] : [merged];
  }
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => [k, shape(x)]),
    );
  }
  return null;
}

/** The plan with what depends on the machine taken out: sizes (they need an
 *  installed Wrangler) and the warnings (an account note only shows with
 *  credentials, and a machine may print others). */
function stable(doc: Record<string, unknown>): Record<string, unknown> {
  const contexts = (doc.contexts as Record<string, unknown>[]).map((c) => {
    const { size: _size, ...rest } = c;
    return rest;
  });
  return { ...doc, contexts, warnings: [] };
}

describe("the deploy plan against the real toolchain (#264)", () => {
  let dir: string;

  before(function () {
    this.timeout(30_000);
    assert.ok(findBynk(), "`bynk` is on PATH (run `npm run fetch:toolchain` and set BYNK_TEST_BIN_DIR)");
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bynk-plan-")));
    fs.cpSync(path.join(FIX, "deploy-plan-project"), dir, { recursive: true });
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  function plan(): { doc: Record<string, unknown>; text: string } {
    const r = spawnSync("bynk", ["deploy", "--dry-run", "--format", "json", "--env", "staging", dir], {
      encoding: "utf8",
      env: { ...process.env, BYNK_NO_INSTALL: "1", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" },
    });
    assert.strictEqual(r.status, 0, `the plan ran:\n${r.stderr}`);
    return { doc: JSON.parse(r.stdout) as Record<string, unknown>, text: r.stdout };
  }

  it("prints the key set the recorded fixture has", function () {
    this.timeout(120_000);
    const { doc } = plan();
    const recorded = JSON.parse(fs.readFileSync(path.join(FIX, "deploy-plan-v0884-no-size.json"), "utf8")) as Record<string, unknown>;
    assert.deepStrictEqual(shape(stable(doc)), shape(stable(recorded)));
  });

  it("is read in full by the parser and the model: members, triggers, queue roles", function () {
    this.timeout(120_000);
    const { text } = plan();
    const parsed = parseDeployPlan(text);
    const caps = planCapabilities(parsed);
    assert.deepStrictEqual({ ...caps, size: false }, { members: true, triggers: true, queueRoles: true, size: false });
    const model = buildDeploymentModel(parsed, [{ key: "core", contexts: ["shop.orders", "shop.catalogue"], name: "acme-core" }]);
    assert.deepStrictEqual(model.workers.map((w) => w.contexts), [["shop.orders", "shop.catalogue"], ["shop.payment"]]);
    assert.strictEqual(model.workers[0].group?.key, "core");
    assert.deepStrictEqual(model.workers[1].triggers, [{ kind: "cron", text: "0 2 * * *" }]);
    assert.strictEqual(model.traceSample, 0.1);
  });

  it("prints a size, when it prints one, in the shape the parser reads", function () {
    this.timeout(120_000);
    const { doc } = plan();
    for (const c of doc.contexts as Record<string, unknown>[]) {
      if (c.size === undefined) continue;
      assert.deepStrictEqual(Object.keys(c.size as object).filter((k) => k !== "limit_bytes").sort(), ["gzip_bytes", "largest_modules", "raw_bytes"]);
    }
  });
});
