// #228 slice 0: the migration step's pure core (docs/design/migration-step.md,
// section 6). Table-driven: the states of 4.3 including the three measured cases of
// a file that does not parse, the picker and its edit guards, the hole finder, the
// messages, and the locked-shape reader over the compiler's own lock fixtures.

import * as assert from "assert";
import {
  accessibleLabel,
  acceptedMessage,
  announces,
  announcementFor,
  recordedMessage,
  StepTracker,
  stepFromOf,
  blankNonCode,
  classifyStep,
  declaresAgent,
  explainNoStep,
  findAgentName,
  findHoles,
  hasMigrateStep,
  noStepMessage,
  pendingAgentRows,
  pickRefusalMessage,
  pickStepAction,
  readLockedShape,
  shownState,
  stateLabel,
  writtenMessage,
  CARRIED_BY_STEP,
  FILE_DOES_NOT_PARSE,
  NO_LONGER_DECLARED,
  type ActionInfo,
  type StateInput,
  type StepState,
} from "../../src/migrationStepCore";

const retyped = { class: "breaking" as const, lockedVersion: 1, detail: "field(s) retyped: owner", hasLoc: true };

describe("migrationStepCore: classifyStep", () => {
  const cases: [string, StateInput, StepState][] = [
    ["breaking row, no step", { row: retyped, parseError: false, declaresClass: true, hasStep: false, lockVersion: 1 }, { state: "needs", from: 1 }],
    ["breaking row, step present, still refused", { row: retyped, parseError: false, declaresClass: true, hasStep: true, lockVersion: 1 }, { state: "incomplete", from: 1, parseError: false }],
    [
      "compatible, carried by a step",
      { row: { ...retyped, class: "compatible", detail: `field(s) retyped: owner; ${CARRIED_BY_STEP}` }, parseError: false, declaresClass: true, hasStep: true, lockVersion: 1 },
      { state: "accepted", from: 1 },
    ],
    [
      "compatible with a different detail needs no step",
      { row: { ...retyped, class: "compatible", detail: "field(s) added: note" }, parseError: false, declaresClass: true, hasStep: false, lockVersion: 1 },
      { state: "none" },
    ],
    // The three measured cases of a file that does not parse (4.3, v0.884.8).
    [
      "measured 1: 'no longer declared', no loc, parse error on a file that declares the class: incomplete, not removed",
      { row: { class: "breaking", lockedVersion: 1, detail: NO_LONGER_DECLARED, hasLoc: false }, parseError: true, declaresClass: true, hasStep: true, lockVersion: 1 },
      { state: "incomplete", from: 1, parseError: true },
    ],
    [
      "measured 2: the same row with no parse error and no declaration is a genuine removal",
      { row: { class: "breaking", lockedVersion: 1, detail: NO_LONGER_DECLARED, hasLoc: false }, parseError: false, declaresClass: false, hasStep: false, lockVersion: 1 },
      { state: "removed" },
    ],
    [
      "measured 3: no row, the lock still at N, a parse error on the agent's file: unknown",
      { parseError: true, declaresClass: true, hasStep: true, lockVersion: 1, stepFrom: 1 },
      { state: "unknown" },
    ],
    // The newer compiler's row for a file that does not parse (bynk main, #238).
    [
      "an `unknown` row (the file does not parse) with a step written: incomplete, the file does not parse, whatever the diagnostics say yet",
      { row: { class: "unknown", lockedVersion: 1, detail: FILE_DOES_NOT_PARSE, hasLoc: true }, parseError: false, declaresClass: true, hasStep: true, lockVersion: 1 },
      { state: "incomplete", from: 1, parseError: true },
    ],
    [
      "an `unknown` row with no step is unknown, never 'needs a step' and never a removal",
      { row: { class: "unknown", lockedVersion: 1, detail: FILE_DOES_NOT_PARSE, hasLoc: true }, parseError: true, declaresClass: true, hasStep: false, lockVersion: 1 },
      { state: "unknown" },
    ],
    [
      "an `unknown` row that no longer declares the class is not a removal either",
      { row: { class: "unknown", lockedVersion: 1, detail: FILE_DOES_NOT_PARSE, hasLoc: true }, parseError: true, declaresClass: false, hasStep: false, lockVersion: 1 },
      { state: "unknown" },
    ],
    [
      "a stale `unknown` row (the lock has moved since) is unknown",
      { row: { class: "unknown", lockedVersion: 1, detail: FILE_DOES_NOT_PARSE, hasLoc: true }, parseError: true, declaresClass: true, hasStep: true, lockVersion: 2 },
      { state: "unknown" },
    ],
    ["a parse error on a file that no longer declares the class is a removal", { row: { class: "breaking", lockedVersion: 1, detail: NO_LONGER_DECLARED, hasLoc: false }, parseError: true, declaresClass: false, hasStep: false, lockVersion: 1 }, { state: "removed" }],
    ["no row, lock moved past the step: recorded", { parseError: false, declaresClass: true, hasStep: true, lockVersion: 2, stepFrom: 1 }, { state: "recorded", version: 2 }],
    ["no row, nothing pending", { parseError: false, declaresClass: true, hasStep: false, lockVersion: 1 }, { state: "none" }],
    ["a stale row (the lock has moved since)", { row: retyped, parseError: false, declaresClass: true, hasStep: false, lockVersion: 2 }, { state: "unknown" }],
    ["a class the lock does not record has no row and needs no step", { parseError: false, declaresClass: true, hasStep: false }, { state: "none" }],
  ];
  for (const [name, input, want] of cases) {
    it(name, () => assert.deepStrictEqual(classifyStep(input), want));
  }

  it("two pending classes classify independently", () => {
    const a = classifyStep({ row: retyped, parseError: false, declaresClass: true, hasStep: false, lockVersion: 1 });
    const b = classifyStep({ row: { ...retyped, lockedVersion: 3 }, parseError: false, declaresClass: true, hasStep: true, lockVersion: 3 });
    assert.deepStrictEqual([a.state, b.state], ["needs", "incomplete"]);
  });

  describe("shownState: a class whose file stops parsing keeps its row", () => {
    const needs: StepState = { state: "needs", from: 1 };
    const unknown: StepState = { state: "unknown" };
    it("a held unknown shows the last tracked state", () => {
      assert.deepStrictEqual(shownState(unknown, true, needs), needs);
      assert.deepStrictEqual(shownState(unknown, true, { state: "incomplete", from: 1, parseError: true }), { state: "incomplete", from: 1, parseError: true });
    });
    it("a held unknown with nothing tracked shows nothing new", () => {
      assert.deepStrictEqual(shownState(unknown, true, undefined), unknown);
    });
    it("an unknown that is not held (a stale row) is not replaced", () => {
      assert.deepStrictEqual(shownState(unknown, false, needs), unknown);
    });
    it("a known state is never replaced by an older one", () => {
      const accepted: StepState = { state: "accepted", from: 1 };
      assert.deepStrictEqual(shownState(accepted, true, needs), accepted);
    });
  });

  it("an `unknown` row is not pending: it says nothing is known, so it is not a step to write", () => {
    assert.deepStrictEqual(pendingAgentRows([{ kind: "agent", class: "unknown" }]), []);
  });

  it("pendingAgentRows keeps breaking agent rows only", () => {
    const rows = [
      { kind: "agent", class: "breaking", n: 1 },
      { kind: "agent", class: "compatible", n: 2 },
      { kind: "event", class: "breaking", n: 3 },
    ];
    assert.deepStrictEqual(pendingAgentRows(rows).map((r) => r.n), [1]);
  });
});

describe("migrationStepCore: labels and announcements", () => {
  it("words each state, with the parse note on an incomplete one", () => {
    assert.strictEqual(stateLabel({ state: "needs", from: 2 }), "needs a migration step from version 2");
    assert.strictEqual(stateLabel({ state: "incomplete", from: 2, parseError: false }), "migration step from 2 is incomplete");
    assert.strictEqual(stateLabel({ state: "incomplete", from: 2, parseError: true }), "migration step from 2 is incomplete (the file does not parse)");
    assert.strictEqual(stateLabel({ state: "accepted", from: 2 }), "step accepted: build to record version 3");
    assert.strictEqual(stateLabel({ state: "recorded", version: 3 }), undefined);
    assert.strictEqual(accessibleLabel("Cart", { state: "needs", from: 2 }), "Cart, needs a migration step from version 2");
    assert.strictEqual(accessibleLabel("Cart", { state: "none" }), undefined);
  });

  it("announces accepted and recorded once, never unknown", () => {
    assert.strictEqual(announces({ state: "incomplete", from: 1, parseError: true }, { state: "accepted", from: 1 }), true);
    assert.strictEqual(announces({ state: "accepted", from: 1 }, { state: "accepted", from: 1 }), false);
    assert.strictEqual(announces({ state: "accepted", from: 1 }, { state: "recorded", version: 2 }), true);
    assert.strictEqual(announces({ state: "accepted", from: 1 }, { state: "unknown" }), false);
    assert.strictEqual(announces(undefined, { state: "removed" }), false);
    assert.strictEqual(announces(undefined, { state: "needs", from: 1 }), false);
  });
});

describe("migrationStepCore: pickStepAction", () => {
  const URI = "file:///p/src/shop.bynk";
  const good: ActionInfo = { title: "Add migration from version 1", kind: "quickfix", hasEdit: true, editUris: [URI] };
  it("picks the exact action", () => {
    assert.deepStrictEqual(pickStepAction([{ title: "Explain bynk.agent.non_additive_state_change", kind: "quickfix", hasEdit: false, editUris: [] }, good], URI, 1), { ok: true, index: 1, from: 1 });
  });
  const refusals: [string, ActionInfo[], string, number?][] = [
    ["no action at all", [], "no-action"],
    ["a near-miss title", [{ ...good, title: "Add migration from version 1." }], "no-action"],
    ["another title", [{ ...good, title: "Add migration" }], "no-action"],
    ["not a quickfix", [{ ...good, kind: "refactor" }], "no-action"],
    ["a command-only action", [{ ...good, hasEdit: false, hasCommand: true, editUris: [] }], "command-only"],
    ["an action with an edit and a command", [{ ...good, hasCommand: true }], "command-only"],
    ["an empty edit", [{ ...good, editUris: [] }], "command-only"],
    ["a multi-document edit", [{ ...good, editUris: [URI, "file:///p/src/other.bynk"] }], "multi-document"],
    ["an edit in another document", [{ ...good, editUris: ["file:///p/src/other.bynk"] }], "other-document"],
    ["an edit that names the schema lock", [{ ...good, editUris: [URI, "file:///p/bynk.schema.lock"] }], "names-lock"],
    ["an edit that names the deploy lock", [{ ...good, editUris: ["file:///p/bynk.deploy.lock"] }], "names-lock"],
    ["two matching actions", [good, good], "ambiguous"],
    ["a step from another version", [{ ...good, title: "Add migration from version 4" }], "wrong-version", 1],
  ];
  for (const [name, actions, reason, from] of refusals) {
    it(`refuses ${name}`, () => assert.deepStrictEqual(pickStepAction(actions, URI, from), { ok: false, reason }));
  }
  it("compares documents with the caller's equality", () => {
    assert.strictEqual(pickStepAction([{ ...good, editUris: ["file:///p/src/shop.bynk"] }], "FILE:///p/src/shop.bynk", 1, (a, b) => a.toLowerCase() === b.toLowerCase()).ok, true);
  });
});

describe("migrationStepCore: holes", () => {
  const written = [
    "context shop",
    "",
    "type CartV1 = { owner: String, total: Int }",
    "",
    "agent Cart {",
    "  key id: String",
    "  store owner: Cell[Int]",
    "  store total: Cell[Int]",
    "  migrate from 1 (old: CartV1) {",
    "    owner := _",
    "    total := old.total",
    "  }",
    "}",
    "",
  ].join("\n");
  it("finds the first hole, the count and the header", () => {
    const h = findHoles(written, 1);
    assert.strictEqual(h.count, 1);
    assert.strictEqual(written.slice(h.first!, h.first! + 1), "_");
    assert.strictEqual(written.slice(h.first! - 3, h.first!), ":= ");
    assert.strictEqual(written.slice(h.header!, h.header! + 12), "migrate from");
  });
  it("counts several holes and ignores an identifier that contains an underscore", () => {
    const t = written.replace("total := old.total", "total := _\n    note_x := 1\n    _y := _");
    assert.strictEqual(findHoles(t, 1).count, 3);
  });
  it("finds no hole in a filled step", () => {
    const t = written.replace("owner := _", "owner := 0");
    assert.deepStrictEqual({ count: findHoles(t, 1).count, first: findHoles(t, 1).first }, { count: 0, first: undefined });
  });
  it("is not fooled by a comment, a doc line or a string", () => {
    const t = written.replace(
      "owner := _",
      'owner := 0 // _ later\n    // _ again\n    note := "a _ b"\n    --- a doc _ line\n    ---\n    doc block _\n    ---',
    );
    assert.strictEqual(findHoles(t, 1).count, 0);
  });
  it("counts only a `field := _` assignment: a wildcard pattern or a `_` binding in a filled step is not a hole", () => {
    const filled = written.replace(
      "owner := _",
      "owner := match old.owner {\n      case _ => 0\n    }\n    let _ = old.total\n    note := f(_)\n    other := _ + 1",
    );
    assert.deepStrictEqual({ count: findHoles(filled, 1).count, first: findHoles(filled, 1).first }, { count: 0, first: undefined });
    // The first hole is the assignment, not an earlier wildcard.
    const mixed = written.replace("owner := _", "owner := match old.owner {\n      case _ => 0\n    }\n    total := _");
    const h = findHoles(mixed, 1);
    assert.strictEqual(h.count, 1);
    assert.strictEqual(mixed.slice(h.first! - 9, h.first! + 1), "total := _");
  });
  it("accepts the hole before a semicolon, a brace or the end of the text", () => {
    assert.strictEqual(findHoles("agent A { migrate from 1 (old: V) { x := _; y := 2 } }", 1).count, 1);
    assert.strictEqual(findHoles("agent A { migrate from 1 (old: V) { x := _ } }", 1).count, 1);
  });
  it("reads the named step only", () => {
    const t = written + "agent Other {\n  migrate from 2 (old: X) {\n    a := _\n    b := _\n  }\n}\n";
    assert.strictEqual(findHoles(t, 1).count, 1);
    assert.strictEqual(findHoles(t, 2).count, 2);
    assert.strictEqual(findHoles(t, 3).header, undefined);
  });
  it("has no hole outside the block", () => {
    const t = written.replace("  key id: String", "  key id: String\n  store spare: Cell[_]");
    assert.strictEqual(findHoles(t, 1).count, 1);
  });
  it("hasMigrateStep and declaresAgent are lexical", () => {
    assert.strictEqual(hasMigrateStep(written, 1), true);
    assert.strictEqual(hasMigrateStep(written, 2), false);
    assert.strictEqual(hasMigrateStep("// migrate from 1 (old: X) {}\n", 1), false);
    assert.strictEqual(declaresAgent(written, "Cart"), true);
    assert.strictEqual(declaresAgent(written, "Car"), false);
    assert.strictEqual(declaresAgent("// agent Cart {\n", "Cart"), false);
  });
  it("blankNonCode keeps every offset", () => {
    const t = 'a "b _" // c _\nd';
    const b = blankNonCode(t);
    assert.strictEqual(b.length, t.length);
    assert.strictEqual(b.indexOf("_"), -1);
    assert.strictEqual(b.endsWith("\nd"), true);
  });
});

describe("migrationStepCore: messages", () => {
  const base = { parseError: false, cls: "shop.Cart", stepErrors: [], requestFailed: false };
  const reasons: [string, Parameters<typeof explainNoStep>[0], string][] = [
    ["syntax errors", { ...base, parseError: true }, "The file has syntax errors, so the server cannot plan the step. Fix them first."],
    ["a class the lock does not record", { ...base, lockRecords: false }, "bynk.schema.lock records no class shop.Cart, so there is no stored shape to migrate from."],
    ["a step that exists", { ...base, lockRecords: true, stepFrom: 1, stepErrors: ["owner is not covered"] }, "The class already has a migrate from 1 step. Finish it: owner is not covered."],
    ["a step that exists without errors", { ...base, lockRecords: true, stepFrom: 2 }, "The class already has a migrate from 2 step. Finish it."],
    ["a failed request", { ...base, lockRecords: true, requestFailed: true }, "The language server did not answer, so nothing was written."],
    ["nothing that can be told", { ...base, lockRecords: true }, "The server offered no migration step for this class."],
    ["an unreadable lock is not 'unrecorded'", { ...base }, "The server offered no migration step for this class."],
  ];
  for (const [name, input, message] of reasons) {
    it(`words ${name}`, () => assert.strictEqual(noStepMessage(explainNoStep(input)), message));
  }
  it("orders the reasons: parse errors beat the lock", () => {
    assert.strictEqual(explainNoStep({ ...base, parseError: true, lockRecords: false }).why, "parse-errors");
  });
  it("words the file-changed refusal and the written step", () => {
    assert.strictEqual(noStepMessage({ why: "file-changed" }), "The file changed; nothing was applied.");
    assert.strictEqual(writtenMessage(1), "Step written. Fill the `_` holes (1 hole); the file will not parse until then.");
    assert.strictEqual(writtenMessage(3), "Step written. Fill the `_` holes (3 holes); the file will not parse until then.");
  });
});

// From the compiler's own fixtures (bynk-lang/bynk at tag v0.884.8): `bynk-tests/tests/
// fixtures/explain/bynk.agent.migrate_incomplete/bad/bynk.schema.lock` (class `shop.Cart`,
// two Cell fields at version 1) and `.../bynk.field.replaces_needed/good/bynk.schema.lock`
// (a second shape at version 2 whose field has `renamed_from`).
const MIGRATE_INCOMPLETE_LOCK = `version = 2

[events]

[agents."shop.Cart"]
version = 1
floor = 1

[[agents."shop.Cart".shapes]]
version = 1
additive = false

[[agents."shop.Cart".shapes.fields]]
name = "owner"
kind = "Cell"
type = "String"
refinement = "String"

[[agents."shop.Cart".shapes.fields.paths]]
path = "owner"
type = "String"

[[agents."shop.Cart".shapes.fields]]
name = "total"
kind = "Cell"
type = "Int"
refinement = "Int"

[[agents."shop.Cart".shapes.fields.paths]]
path = "total"
type = "Int"
`;

const RENAMED_LOCK = `version = 2

[events]

[agents."shop.Cart"]
version = 2
floor = 1

[[agents."shop.Cart".shapes]]
version = 1
additive = false

[[agents."shop.Cart".shapes.fields]]
name = "customer"
kind = "Cell"
type = "String"
refinement = "String"

[[agents."shop.Cart".shapes.fields.paths]]
path = "customer"
type = "String"

[[agents."shop.Cart".shapes]]
version = 2
additive = true

[[agents."shop.Cart".shapes.fields]]
name = "owner"
kind = "Cell"
type = "String"
refinement = "String"
renamed_from = ["customer"]

[[agents."shop.Cart".shapes.fields.paths]]
path = "owner"
type = "String"
`;

describe("migrationStepCore: readLockedShape", () => {
  it("reads the class's version when a shape at it is recorded, ignoring path tables", () => {
    const s = readLockedShape(MIGRATE_INCOMPLETE_LOCK, "shop.Cart");
    assert.deepStrictEqual(s, { state: "ok", version: 1 });
  });
  it("reads the entry's version, not an older shape's", () => {
    assert.deepStrictEqual(readLockedShape(RENAMED_LOCK, "shop.Cart"), { state: "ok", version: 2 });
  });
  const refusals: [string, string | undefined, string][] = [
    ["an absent lock", undefined, "absent"],
    ["text with no version", "[agents.\"shop.Cart\"]\nversion = 1\n", "unreadable"],
    ["an unclosed header", "version = 2\n[agents.\"shop.Cart\"\n", "unreadable"],
    ["an unterminated quoted key", "version = 2\n[agents.\"shop.Cart]\n", "unreadable"],
    ["a class the lock does not name", MIGRATE_INCOMPLETE_LOCK, "unrecorded"],
    ["a class with no shape at its current version", 'version = 2\n[agents."shop.Cart"]\nversion = 3\n[[agents."shop.Cart".shapes]]\nversion = 1\n', "unrecorded"],
    ["an entry with no version", 'version = 2\n[agents."shop.Cart"]\nfloor = 1\n', "unrecorded"],
  ];
  for (const [name, text, state] of refusals) {
    it(`refuses ${name}`, () => assert.strictEqual(readLockedShape(text, name === "a class the lock does not name" ? "shop.Basket" : "shop.Cart").state, state));
  }
  it("reads nothing under another class's tables", () => {
    // The Basket half has its own entry and shape version (3), so a reader that leaked across classes would show it.
    const basket = MIGRATE_INCOMPLETE_LOCK.replace(/shop\.Cart/g, "shop.Basket").replace(/^version = 2\n\n\[events\]\n/, "").replace(/^version = 1$/gm, "version = 3");
    const two = MIGRATE_INCOMPLETE_LOCK + basket;
    assert.deepStrictEqual(readLockedShape(two, "shop.Basket"), { state: "ok", version: 3 });
    assert.deepStrictEqual(readLockedShape(two, "shop.Cart"), { state: "ok", version: 1 });
    assert.strictEqual(readLockedShape(MIGRATE_INCOMPLETE_LOCK, "shop.Basket").state, "unrecorded");
  });
});

describe("migrationStepCore: finding the agent and wording a refusal", () => {
  const text = "context shop\n\n// agent Cart {\nagent CartItem {\n}\nagent Cart {\n  key id: String\n}\n";
  it("finds the declaration's name lexically, not a comment, a longer name or a use", () => {
    const at = findAgentName(text, "Cart");
    assert.ok(at);
    assert.strictEqual(text.slice(at!.start, at!.end), "Cart");
    assert.strictEqual(text.slice(at!.start - 6, at!.start), "agent ");
    assert.ok(at!.start > text.indexOf("agent CartItem"));
    assert.strictEqual(findAgentName(text, "Cat"), undefined);
    assert.strictEqual(findAgentName("// agent Cart {\n", "Cart"), undefined);
  });
  it("finds the name in a file that does not parse (a hole)", () => {
    const broken = "agent Cart {\n  migrate from 1 (old: V) {\n    owner := _\n  }\n}\n";
    assert.strictEqual(findAgentName(broken, "Cart")?.start, 6);
  });
  it("words every refusal the picker can give, and each says nothing was written", () => {
    for (const r of ["command-only", "multi-document", "other-document", "names-lock", "ambiguous", "wrong-version"] as const) {
      assert.ok(pickRefusalMessage(r).endsWith("nothing was written."), r);
    }
    assert.ok(pickRefusalMessage("names-lock").includes("lock"));
  });
});

describe("migrationStepCore: announcing accepted and recorded once", () => {
  const needs: StepState = { state: "needs", from: 1 };
  const incomplete: StepState = { state: "incomplete", from: 1, parseError: true };
  const accepted: StepState = { state: "accepted", from: 1 };
  const recorded: StepState = { state: "recorded", version: 2 };

  it("announces nothing the first time a class is seen, whatever its state", () => {
    for (const s of [needs, incomplete, accepted, recorded, { state: "none" } as StepState]) {
      assert.strictEqual(new StepTracker().update("k", "shop.Cart", s), undefined, s.state);
    }
  });

  it("announces accepted once, then recorded once, and never repeats a state", () => {
    const t = new StepTracker();
    assert.strictEqual(t.update("k", "shop.Cart", needs), undefined);
    assert.strictEqual(t.update("k", "shop.Cart", incomplete), undefined);
    assert.strictEqual(t.update("k", "shop.Cart", accepted), acceptedMessage("shop.Cart", 1));
    assert.strictEqual(t.update("k", "shop.Cart", accepted), undefined, "not again on the next round");
    assert.strictEqual(t.update("k", "shop.Cart", recorded), recordedMessage("shop.Cart", 2));
    assert.strictEqual(t.update("k", "shop.Cart", recorded), undefined);
  });

  it("an unknown answer keeps the previous state, so it neither announces nor loses the step", () => {
    const t = new StepTracker();
    t.update("k", "shop.Cart", incomplete);
    assert.strictEqual(t.update("k", "shop.Cart", { state: "unknown" }), undefined);
    assert.deepStrictEqual(t.last("k"), incomplete);
    assert.strictEqual(t.update("k", "shop.Cart", accepted), acceptedMessage("shop.Cart", 1), "the later answer is still the first accepted");
  });

  it("a class that returns to needing a step is announced again when it is next accepted", () => {
    const t = new StepTracker();
    t.update("k", "shop.Cart", needs);
    t.update("k", "shop.Cart", accepted);
    t.update("k", "shop.Cart", recorded);
    assert.strictEqual(t.update("k", "shop.Cart", { state: "needs", from: 2 }), undefined);
    assert.strictEqual(t.update("k", "shop.Cart", { state: "accepted", from: 2 }), acceptedMessage("shop.Cart", 2));
  });

  it("keeps classes apart and reports the version a waiting class was written from", () => {
    const t = new StepTracker();
    t.update("a", "shop.A", needs);
    t.update("b", "shop.B", { state: "needs", from: 4 });
    assert.strictEqual(t.update("a", "shop.A", accepted), acceptedMessage("shop.A", 1));
    assert.strictEqual(t.update("b", "shop.B", { state: "incomplete", from: 4, parseError: false }), undefined);
    assert.deepStrictEqual([stepFromOf(t.last("a")), stepFromOf(t.last("b")), stepFromOf(recorded), stepFromOf(undefined)], [1, 4, undefined, undefined]);
  });

  it("words the two messages, naming the command and the new version", () => {
    assert.strictEqual(acceptedMessage("shop.Cart", 1), "shop.Cart: the migration step is accepted. Build the project (bynk compile) to record version 2.");
    assert.strictEqual(recordedMessage("shop.Cart", 2), "shop.Cart: the migration step is recorded; the class is now at version 2.");
  });
});

describe("announcementFor: the command mutes only its own class", () => {
  it("drops the message of the class the command reports on, and keeps another class's", () => {
    const t = new StepTracker();
    t.update("k|a.X", "a.X", { state: "needs", from: 1 });
    t.update("k|a.Y", "a.Y", { state: "needs", from: 1 });
    const x = t.update("k|a.X", "a.X", { state: "accepted", from: 1 });
    const y = t.update("k|a.Y", "a.Y", { state: "accepted", from: 1 });
    assert.strictEqual(announcementFor(x, "a.X", "a.X"), undefined);
    assert.strictEqual(announcementFor(y, "a.Y", "a.X"), acceptedMessage("a.Y", 1));
    assert.strictEqual(announcementFor(y, "a.Y", undefined), acceptedMessage("a.Y", 1));
  });
});
