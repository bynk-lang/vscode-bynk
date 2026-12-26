// Unit coverage for the State Migrations view's pure core (#2468): parsing the
// pinned `bynk migrate status --format json` fixture (the driver's own test
// holds the other end), the sweep argument list (never `--yes`), the typed
// confirmation for production, and the plan's markup.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import {
  classSummary,
  floorOutlook,
  isProductionEnvironment,
  liveSteps,
  errorText,
  parseMigrateReport,
  parseMigrateStatus,
  pendingClassesOf,
  pendingText,
  renderSweepPlanHtml,
  retirableSteps,
  sweepBlocker,
  statusOutcome,
  sweepArgs,
  sweptClasses,
  sweptEnvironments,
  typedConfirmation,
} from "../../src/migrationsCore";

/** The pinned driver's report: classes with `pending`, and `errors`. */
const PENDING_FIXTURE = fs.readFileSync(path.resolve(__dirname, "../../../test/fixtures/migrate-status.json"), "utf8");
/** The same report with nothing pending and no errors: what a project that builds reports. */
const FIXTURE = JSON.stringify({
  classes: (JSON.parse(PENDING_FIXTURE).classes as Record<string, unknown>[]).map(({ pending: _pending, ...c }) => c),
});

describe("parseMigrateStatus", () => {
  it("reads the pinned report", () => {
    const [cart, order] = parseMigrateStatus(FIXTURE);
    assert.deepStrictEqual(cart, {
      class: "shop.Cart",
      version: 4,
      floor: 1,
      oldestReadable: 4,
      steps: [{ from: 3, coversFrom: 3 }],
      withoutPath: [1, 2],
      deployedTo: ["default", "staging"],
    });
    assert.strictEqual(order.class, "shop.Order");
    assert.deepStrictEqual(order.steps, []);
    assert.deepStrictEqual(order.deployedTo, []);
  });

  it("ignores unknown fields and reads missing lists as empty", () => {
    const [c] = parseMigrateStatus('{"classes":[{"class":"a.B","version":2,"floor":1,"future":{"x":1}}]}');
    assert.deepStrictEqual(c.steps, []);
    assert.deepStrictEqual(c.withoutPath, []);
    assert.deepStrictEqual(c.deployedTo, []);
    assert.strictEqual(c.oldestReadable, 2);
  });

  it("refuses text that is not a status report", () => {
    assert.throws(() => parseMigrateStatus("{}"));
    assert.throws(() => parseMigrateStatus("not json"));
  });
});

describe("parseMigrateReport: a report with nothing pending and no errors", () => {
  it("has no pending change and no errors", () => {
    const report = parseMigrateReport(FIXTURE);
    assert.deepStrictEqual(report.errors, []);
    assert.ok(report.classes.every((c) => !("pending" in c)));
    assert.deepStrictEqual(pendingClassesOf(report.classes), []);
  });
});

describe("parseMigrateReport: pending and errors (bynk-lang/bynk#5010)", () => {
  it("reads pending as null or a change, and the report's errors", () => {
    const { classes, errors } = parseMigrateReport(PENDING_FIXTURE);
    assert.strictEqual(classes[0].pending, undefined, "`pending: null` reads as nothing pending");
    assert.deepStrictEqual(classes[1].pending, {
      lockedVersion: 3,
      removed: [{ name: "owner", kind: "Cell", type: "String" }],
      retyped: [{ name: "total", oldType: "Int", newType: "String", detail: "" }],
      rekinded: [],
      renameHints: [{ from: "owner", to: "ownerName" }],
      renameAmbiguous: false,
      stepExists: false,
    });
    assert.deepStrictEqual(errors, [{ code: "bynk.agent.migrate_incomplete", message: "expected Int, found String", location: "src/shop/cart.bynk:4:3" }]);
    assert.deepStrictEqual(pendingClassesOf(classes).map((c) => c.class), ["shop.Order"]);
  });
  it("tolerates a malformed pending or errors entry", () => {
    const text = JSON.stringify({ classes: [{ class: "a.B", version: 1, pending: "no" }, { class: "a.C", version: 1, pending: {} }], errors: [{}, 3] });
    const { classes, errors } = parseMigrateReport(text);
    assert.strictEqual(classes[0].pending, undefined);
    assert.strictEqual(classes[1].pending?.stepExists, false);
    assert.strictEqual(errors.length, 2);
    assert.ok(!("location" in errors[0]));
  });
  it("words a pending change and an error", () => {
    const { classes, errors } = parseMigrateReport(PENDING_FIXTURE);
    assert.strictEqual(
      pendingText(classes[1].pending!),
      "pending state change from v3: removed owner; retyped total; rename owner → ownerName; needs a `migrate from 3` step",
    );
    assert.match(pendingText({ ...classes[1].pending!, renameAmbiguous: true, stepExists: true }), /rename possibly owner → ownerName; a migrate step exists$/);
    assert.strictEqual(errorText(errors[0]), "bynk.agent.migrate_incomplete: expected Int, found String (src/shop/cart.bynk:4:3)");
    assert.match(classSummary(classes[1]), /pending state change/);
    assert.doesNotMatch(classSummary(classes[0]), /pending/);
  });
});

describe("sweepBlocker", () => {
  it("lets a clean report, older or newer, be swept", () => {
    assert.strictEqual(sweepBlocker(parseMigrateReport(FIXTURE)), undefined);
    assert.strictEqual(sweepBlocker({ classes: parseMigrateReport(PENDING_FIXTURE).classes.slice(0, 1), errors: [] }), undefined);
  });
  it("refuses a report with errors or a pending change, naming them", () => {
    const report = parseMigrateReport(PENDING_FIXTURE);
    assert.match(sweepBlocker(report)!, /the project has an error \(bynk\.agent\.migrate_incomplete: .*\), and shop\.Order has a pending state change; fix them first/);
    assert.match(sweepBlocker({ classes: [], errors: [{ code: "bynk.x", message: "boom" }] })!, /^the project has an error \(bynk\.x: boom\); fix them first/);
    assert.match(sweepBlocker({ classes: report.classes, errors: [] })!, /^shop\.Order has a pending state change; fix it first/);
  });
});

describe("statusOutcome: exit codes", () => {
  it("takes a full report on exit 1 (the driver reports errors instead of refusing)", () => {
    const o = statusOutcome({ code: 1, stdout: PENDING_FIXTURE, stderr: "" });
    assert.strictEqual(o.kind, "status");
    if (o.kind === "status") {
      assert.strictEqual(o.classes.length, 2);
      assert.strictEqual(o.errors?.length, 1);
    }
  });
  it("still fails on exit 1 with no report, and on any other exit code", () => {
    assert.strictEqual(statusOutcome({ code: 1, stdout: "", stderr: "refused" }).kind, "failed");
    assert.strictEqual(statusOutcome({ code: 1, stdout: "not json", stderr: "" }).kind, "failed");
    assert.strictEqual(statusOutcome({ code: 2, stdout: PENDING_FIXTURE, stderr: "bad lock" }).kind, "failed");
    assert.strictEqual(statusOutcome({ code: null, stdout: PENDING_FIXTURE, stderr: "" }).kind, "failed");
  });
});

describe("statusOutcome", () => {
  it("is the report on success and the driver's words otherwise", () => {
    assert.strictEqual(statusOutcome({ code: 0, stdout: FIXTURE, stderr: "" }).kind, "status");
    assert.deepStrictEqual(statusOutcome({ code: 1, stdout: "", stderr: "the project has errors\n" }), {
      kind: "failed",
      detail: "the project has errors",
    });
    // A zero exit with a document that is not a report is a failure too.
    assert.strictEqual(statusOutcome({ code: 0, stdout: "[]", stderr: "" }).kind, "failed");
  });
});

describe("steps and summaries", () => {
  const [cart] = parseMigrateStatus(FIXTURE);

  it("splits steps by the floor: a step is retirable once the floor passes it", () => {
    assert.deepStrictEqual(liveSteps(cart).map((s) => s.from), [3]);
    assert.deepStrictEqual(retirableSteps(cart), []);
    const raised = { ...cart, floor: 4 };
    assert.deepStrictEqual(retirableSteps(raised).map((s) => s.from), [3]);
    assert.deepStrictEqual(liveSteps(raised), []);
  });

  it("summarises a class on one line", () => {
    assert.strictEqual(classSummary(cart), "v4, floor 1 · 1 live step · versions without a path");
  });
});

describe("sweepArgs", () => {
  it("builds the sweep and never passes --yes", () => {
    assert.deepStrictEqual(sweepArgs({ environments: [] }), ["migrate", "sweep"]);
    assert.deepStrictEqual(sweepArgs({ context: "shop", environments: ["staging", "default"] }), [
      "migrate",
      "sweep",
      "--context",
      "shop",
      "--env",
      "staging",
      "--env",
      "default",
    ]);
    for (const a of [sweepArgs({ environments: [] }), sweepArgs({ context: "shop", environments: ["x"] })]) {
      assert.ok(!a.includes("--yes"));
    }
  });

  it("refuses a value that could read as a flag", () => {
    assert.throws(() => sweepArgs({ environments: ["--yes"] }));
    assert.throws(() => sweepArgs({ environments: ["a b"] }));
    assert.throws(() => sweepArgs({ context: "--yes", environments: [] }));
  });
});

describe("scope and production", () => {
  const classes = parseMigrateStatus(FIXTURE);

  it("selects a context's classes by either name form", () => {
    assert.strictEqual(sweptClasses(classes, { environments: [] }).length, 2);
    assert.strictEqual(sweptClasses(classes, { context: "shop", environments: [] }).length, 2);
    assert.strictEqual(sweptClasses(classes, { context: "other", environments: [] }).length, 0);
    const dashed = [{ ...classes[0], class: "acme.shop.Cart" }];
    assert.strictEqual(sweptClasses(dashed, { context: "acme-shop", environments: [] }).length, 1);
  });

  it("sweeps the named environments, else every recorded one", () => {
    assert.deepStrictEqual(sweptEnvironments(classes, { environments: [] }), ["default", "staging"]);
    // A Worker group's key covers its members, so production still asks for its typed confirmation.
    const group = { context: "core", members: ["shop"], environments: [] };
    assert.deepStrictEqual(sweptEnvironments(classes, { context: "core", environments: [] }), []);
    assert.deepStrictEqual(sweptEnvironments(classes, group), ["default", "staging"]);
    assert.match(renderSweepPlanHtml(classes, { target: group }), /Worker group <code>core<\/code> \(<code>shop<\/code>\)/);
    assert.deepStrictEqual(sweptEnvironments(classes, { environments: ["staging"] }), ["staging"]);
  });

  it("treats default, prod, production and live as production", () => {
    for (const n of ["default", "prod", "Production", "LIVE"]) assert.ok(isProductionEnvironment(n), n);
    for (const n of ["staging", "preview", "dev", "production-eu"]) assert.ok(!isProductionEnvironment(n), n);
  });

  it("asks for a typed confirmation only when production is involved", () => {
    assert.strictEqual(typedConfirmation(["staging"]), undefined);
    assert.strictEqual(typedConfirmation(["default"]), "default");
    assert.strictEqual(typedConfirmation(["production"]), "production");
    assert.strictEqual(typedConfirmation(["default", "staging"]), "all environments");
    assert.strictEqual(typedConfirmation([]), undefined);
  });

  it("says when a narrower run holds the floor", () => {
    const [cart, order] = classes;
    assert.match(floorOutlook(cart, ["staging"]), /stays at 1: not swept in default/);
    assert.match(floorOutlook(cart, ["default", "staging"]), /may rise/);
    assert.match(floorOutlook(order, ["staging"]), /not deployed/);
  });
});

describe("renderSweepPlanHtml", () => {
  const classes = parseMigrateStatus(FIXTURE);

  it("names the environment, the command and the typed phrase, and offers Sweep", () => {
    const html = renderSweepPlanHtml(classes, { target: { environments: ["default"] }, confirmation: "default" });
    assert.match(html, /data-action="sweep"/);
    assert.match(html, /bynk migrate sweep --env default/);
    assert.match(html, /type <code>default<\/code>/);
    assert.ok(!html.includes("--yes"));
  });

  it("omits the production note for staging and escapes driver strings", () => {
    const evil = [{ ...classes[0], class: "<img src=x>.Cart", deployedTo: ["staging"] }];
    const html = renderSweepPlanHtml(evil, { target: { environments: ["staging"] } });
    assert.ok(!html.includes("touches production"));
    assert.ok(!html.includes("<img"));
    assert.match(html, /&lt;img/);
  });
});
