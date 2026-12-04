// #227 slice 0: the contract-aware rename classifier (docs/design/
// contract-aware-rename.md, 4.2), its read-only lock reader and the version gate.
// Table-driven over the decision table, including a lock that is absent or
// unreadable, a missing `typeModel`, a failed request and an old server.

import * as assert from "assert";
import { fieldReplacesInsertion } from "../../src/fieldReplacesInsertCore";
import {
  classifyRename,
  editSetAvoidsLocks,
  fieldOffer,
  fieldReplacesAvailable,
  readLockedSymbol,
  fieldReplacesSupported,
  isCandidate,
  keepsPlainRename,
  needsTypeModel,
  parseServerVersion,
  raisesModal,
  readRenameLock,
  RENAME_MIN_SERVER_VERSION,
  replacesOffer,
  scanDeclaration,
  touchesContractLock,
  emptyLock,
  type ClassifyInput,
  type DeclSyntax,
  type RenameContext,
  type RenameLock,
  type TypeModelAnswer,
  type WireAnswer,
} from "../../src/renameContractCore";

// Copied from the compiler's own fixtures (bynk-lang/bynk at tag v0.884.8, f49a27d):
// the agent half from `bynk-tests/tests/fixtures/explain/bynk.field.replaces_unknown/good/bynk.schema.lock`
// (class `shop.Cart`, one store field `owner`, one shape at version 1), and the
// event half from `bynk-tests/tests/fixtures/positive/2613_recursive_types_at_boundary/src/bynk.schema.lock`
// (`[events."…"]` with `[[events."…".fields]]`), with the event renamed to
// `shop.ShipmentSent` and its field to `orderId`. The writer is
// `bynk-project/src/schema_registry.rs` (`SchemaRegistry`, `serialize`).
const LOCK = `version = 2

[events."shop.ShipmentSent"]
schema = 1

[[events."shop.ShipmentSent".fields]]
name = "orderId"
type = "String"
default = false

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
`;

// An agent that has been renamed-through: two shapes, the first (history) holds
// `customer`, the current one (version 2) holds `owner` with a `renamed_from`
// and an unrelated `name` in a table the reader must skip. The shape follows the
// compiler's `AgentEntry`/`AgentShape`/`StoreShape` (schema_registry.rs:316-366).
const HISTORY_LOCK = `version = 2

[agents."shop.Cart"]
version = 2
floor = 1
renamed_from = ["Cart0"]

[[agents."shop.Cart".shapes]]
version = 1
additive = false

[[agents."shop.Cart".shapes.fields]]
name = "customer"
kind = "Cell"
type = "String"
refinement = "String"

[[agents."shop.Cart".shapes]]
version = 2
additive = false

[[agents."shop.Cart".shapes.fields]]
name = "owner"
kind = "Cell"
type = "String"
refinement = "String"
renamed_from = ["customer"]

[orders."shop.Thing"]
kind = "record"

[[orders."shop.Thing".members]]
name = "ordered"

[agents."shop.Cart".other]
name = "stray"
`;

const SRC = `context shop

type Address = {
  street: String,
}

event ShipmentSent = {
  orderId: String,
}

agent Cart {
  store owner: Cell[String]
  store notes: Cell[String] replaces memo
  store fresh: Cell[Int]
  fn touch() -> Effect[()] {
    self.owner
  }
}

removed agent Gone

agent Basket replaces Cart2 {
  store items: Cell[Int]
}

fn helper(x: Int) -> Int { x }
`;

function at(text: string, needle: string, nth = 0): number {
  let from = 0;
  let i = -1;
  for (let k = 0; k <= nth; k++) {
    i = text.indexOf(needle, from);
    from = i + 1;
  }
  assert.ok(i >= 0, `needle ${needle}`);
  return i;
}

const lock = readRenameLock(LOCK);
const noTm: TypeModelAnswer = { status: "missing" };
const noWire: WireAnswer = { status: "missing" };

function input(syntax: DeclSyntax, over: Partial<ClassifyInput> = {}): ClassifyInput {
  return { syntax, lock, typeModel: noTm, wire: noWire, ...over };
}

describe("renameContractCore: lock reader (#227)", () => {
  it("reads agent and event entries and their field names", () => {
    assert.strictEqual(lock.state, "ok");
    assert.deepStrictEqual([...lock.agents.keys()], ["shop.Cart"]);
    assert.deepStrictEqual(lock.agents.get("shop.Cart")?.fields, ["owner"]);
    assert.deepStrictEqual(lock.events.get("shop.ShipmentSent")?.fields, ["orderId"]);
  });

  it("an absent lock is `absent` and records nothing", () => {
    const l = readRenameLock(undefined);
    assert.strictEqual(l.state, "absent");
    assert.strictEqual(l.agents.size + l.events.size, 0);
  });

  for (const [name, text] of [
    ["no version line", `[agents."shop.Cart"]\n`],
    ["an unclosed header", `version = 2\n[agents."shop.Cart"\n`],
    ["an unterminated quoted key", `version = 2\n[agents."shop.Cart]\n`],
    ["empty text", ``],
  ] as const) {
    it(`unreadable: ${name}`, () => {
      const l = readRenameLock(text);
      assert.strictEqual(l.state, "unreadable");
      assert.strictEqual(l.agents.size + l.events.size, 0, "nothing is locked from a lock we cannot read");
    });
  }

  it("an agent's recorded fields are its current shape's, not history, paths or other tables", () => {
    const l = readRenameLock(HISTORY_LOCK);
    assert.deepStrictEqual(l.agents.get("shop.Cart")?.fields, ["owner"]);
  });

  it("a lock whose version line is not an integer is unreadable", () => {
    assert.strictEqual(readRenameLock(`version = "2"\n[events."a.E"]\n`).state, "unreadable");
  });

  it("an agent with no shape at its current version records no field", () => {
    const l = readRenameLock(`version = 2\n[agents."a.A"]\nversion = 3\n[[agents."a.A".shapes]]\nversion = 1\n[[agents."a.A".shapes.fields]]\nname = "x"\n`);
    assert.deepStrictEqual(l.agents.get("a.A")?.fields, []);
  });

  it("a stray sub-table does not invent a locked symbol", () => {
    const l = readRenameLock(`version = 2\n[[agents."shop.Ghost".fields]]\nname = "x"\n`);
    assert.strictEqual(l.state, "ok");
    assert.strictEqual(l.agents.has("shop.Ghost"), false);
  });

  it("ignores other tables, comments and CRLF", () => {
    const l = readRenameLock(`version = 2\r\n# note\r\n[services."a.b"]\r\nname = "nope"\r\n[events."a.E"]\r\n[[events."a.E".fields]]\r\nname = "f" # trailing\r\n`);
    assert.deepStrictEqual([...l.events.keys()], ["a.E"]);
    assert.deepStrictEqual(l.events.get("a.E")?.fields, ["f"]);
    assert.strictEqual(l.agents.size, 0);
  });

  it("a quoted key may contain a bracket", () => {
    const l = readRenameLock(`version = 2\n[agents."a.B]c"]\n`);
    assert.ok(l.agents.has("a.B]c"));
  });
});

describe("renameContractCore: declaration scan (#227)", () => {
  const kinds: [string, number, string][] = [
    ["agent class", at(SRC, "Cart {"), "agent"],
    ["store field", at(SRC, "owner: Cell"), "storeField"],
    ["event field", at(SRC, "orderId"), "eventField"],
    ["record field", at(SRC, "street"), "recordField"],
    ["agent with a replaces clause", at(SRC, "Basket"), "agent"],
    ["a removed agent", at(SRC, "Gone"), "other"],
    ["a fn name", at(SRC, "helper"), "other"],
    ["a use site (self.owner)", at(SRC, "owner", 1), "other"],
    ["a method name inside an agent", at(SRC, "touch"), "other"],
    ["a type name", at(SRC, "Address"), "other"],
    ["out of range", 99999, "other"],
    ["mid-identifier", at(SRC, "owner: Cell") + 1, "other"],
  ];
  for (const [label, off, kind] of kinds) {
    it(`${label} -> ${kind}`, () => {
      assert.strictEqual(scanDeclaration(SRC, off).kind, kind);
    });
  }

  it("reads the unit, owner and existing replaces clauses", () => {
    const s = scanDeclaration(SRC, at(SRC, "notes"));
    assert.ok(s.kind === "storeField");
    assert.strictEqual(s.unit, "shop");
    assert.strictEqual(s.agent, "Cart");
    assert.strictEqual(s.hasReplaces, true);
    const b = scanDeclaration(SRC, at(SRC, "Basket"));
    assert.ok(b.kind === "agent" && b.hasReplaces);
    const o = scanDeclaration(SRC, at(SRC, "owner: Cell"));
    assert.ok(o.kind === "storeField" && !o.hasReplaces);
  });

  it("is not fooled by braces or keywords in comments and strings", () => {
    const t = `context a\n// agent Fake {\nagent Real {\n  store x: Cell[String] // }\n  store y: Cell[String]\n}\n`;
    const s = scanDeclaration(t, at(t, "y:"));
    assert.ok(s.kind === "storeField" && s.agent === "Real");
    assert.strictEqual(scanDeclaration(t, at(t, "Fake")).kind, "other");
  });

  it("no context line leaves the unit undefined", () => {
    const s = scanDeclaration(`agent Cart {\n}\n`, 6);
    assert.ok(s.kind === "agent" && s.unit === undefined);
  });
});

describe("renameContractCore: decision table (#227, design 4.2)", () => {
  const agent = scanDeclaration(SRC, at(SRC, "Cart {"));
  const store = scanDeclaration(SRC, at(SRC, "owner: Cell"));
  const event = scanDeclaration(SRC, at(SRC, "orderId"));
  const record = scanDeclaration(SRC, at(SRC, "street"));
  const other = scanDeclaration(SRC, at(SRC, "helper"));
  const unlockedAgent = scanDeclaration(SRC, at(SRC, "Basket"));
  const tmWire: TypeModelAnswer = { status: "ok", boundary: { wire: true, store: [] } };
  const tmLocked: TypeModelAnswer = { status: "ok", boundary: { wire: false, locked: "event", store: [] } };
  const tmStored: TypeModelAnswer = { status: "ok", boundary: { wire: false, store: ["Cart"] } };
  const tmNone: TypeModelAnswer = { status: "ok", boundary: { wire: false, store: [] } };

  const rows: { label: string; in: ClassifyInput; kind: RenameContext["kind"]; where?: string[] }[] = [
    { label: "agent class recorded in the lock", in: input(agent), kind: "agentClass" },
    { label: "agent class absent from the lock", in: input(unlockedAgent), kind: "plain" },
    { label: "agent class, lock absent", in: input(agent, { lock: emptyLock("absent") }), kind: "plain" },
    { label: "agent class, lock unreadable", in: input(agent, { lock: emptyLock("unreadable") }), kind: "plain" },
    { label: "agent class, typeModel failed (not consulted)", in: input(agent, { typeModel: { status: "failed" } }), kind: "agentClass" },
    { label: "store field of a locked class", in: input(store), kind: "field", where: ["store", "locked"] },
    { label: "store field, lock absent", in: input(store, { lock: emptyLock("absent") }), kind: "plain" },
    { label: "event field of a locked event", in: input(event), kind: "field", where: ["event", "locked"] },
    { label: "event field, lock unreadable", in: input(event, { lock: emptyLock("unreadable") }), kind: "plain" },
    { label: "record field on the wire (typeModel)", in: input(record, { typeModel: tmWire }), kind: "field", where: ["wire"] },
    { label: "record field of a locked type", in: input(record, { typeModel: tmLocked }), kind: "field", where: ["locked"] },
    { label: "record field stored by an agent", in: input(record, { typeModel: tmStored }), kind: "field", where: ["store"] },
    { label: "record field on no boundary", in: input(record, { typeModel: tmNone }), kind: "plain" },
    { label: "record field, typeModel missing, wire says wire", in: input(record, { wire: { status: "ok", wire: true } }), kind: "field", where: ["wire"] },
    { label: "record field, typeModel missing, wire says not wire", in: input(record, { wire: { status: "ok", wire: false } }), kind: "unknown" },
    { label: "record field, typeModel and wire missing (old server)", in: input(record), kind: "unknown" },
    { label: "record field, typeModel request failed", in: input(record, { typeModel: { status: "failed" }, wire: { status: "ok", wire: true } }), kind: "unknown" },
    { label: "record field, typeModel missing, wire request failed", in: input(record, { wire: { status: "failed" } }), kind: "unknown" },
    { label: "fn, method, local: anything else", in: input(other), kind: "plain" },
    { label: "agent with no context line (no unit)", in: input({ ...(agent as object), unit: undefined } as DeclSyntax), kind: "unknown" },
  ];
  for (const r of rows) {
    it(r.label, () => {
      const ctx = classifyRename(r.in);
      assert.strictEqual(ctx.kind, r.kind);
      if (r.where && ctx.kind === "field") assert.deepStrictEqual(ctx.where, r.where);
      // An unknown answer is the plain rename: no modal.
      if (ctx.kind === "plain" || ctx.kind === "unknown") assert.strictEqual(raisesModal(ctx), false);
      else assert.strictEqual(raisesModal(ctx), true);
    });
  }

  it("a locked agent class needs no request: the lock alone decides", () => {
    assert.strictEqual(needsTypeModel(agent), false);
    assert.strictEqual(needsTypeModel(store), false);
    assert.strictEqual(needsTypeModel(event), false);
    assert.strictEqual(needsTypeModel(other), false);
    assert.strictEqual(needsTypeModel(record), true);
  });

  it("a non-candidate pays nothing", () => {
    assert.strictEqual(isCandidate(other), false);
    for (const s of [agent, store, event, record]) assert.strictEqual(isCandidate(s), true);
  });

  it("an entry that lists no field names records no field (fail closed)", () => {
    const empty = readRenameLock(`version = 2\n[agents."shop.Cart"]\nversion = 1\nfloor = 1\n`);
    const c = classifyRename({ syntax: store, lock: empty, typeModel: noTm, wire: noWire });
    assert.ok(c.kind === "field" && !c.lockRecordsField, "still a contract field (the modal warns)");
    assert.ok(!replacesOffer(c, "0.884.8").ok);
  });

  it("a record field never offers replaces, even if a same-named field is locked elsewhere", () => {
    const sameName = readRenameLock(LOCK.replace('name = "orderId"', 'name = "street"'));
    const c = classifyRename({ syntax: record, lock: sameName, typeModel: tmWire, wire: noWire });
    assert.ok(c.kind === "field" && c.lockRecordsField === false);
    const offer = replacesOffer(c, "0.884.8");
    assert.ok(!offer.ok);
  });

  it("a locked field records whether the lock names it", () => {
    const named = classifyRename(input(store));
    assert.ok(named.kind === "field" && named.lockRecordsField);
    const notes = scanDeclaration(SRC, at(SRC, "notes"));
    const c = classifyRename(input(notes));
    assert.ok(c.kind === "field" && !c.lockRecordsField && c.hasReplaces);
  });
});

describe("renameContractCore: version gate (#227, Q6)", () => {
  const cases: [string | undefined, boolean, boolean][] = [
    // version, field replaces writable, plain rename kept
    ["0.902.18", true, false],
    ["v0.902.18", true, false],
    ["0.902.17", true, true],
    ["0.884.8", true, true],
    ["v0.884.8", true, true],
    ["0.791.0", true, true],
    ["0.790.9", false, true],
    ["0.434.0", false, true],
    ["1.0.0", true, false],
    ["0.902.18-rc.1", true, false],
    [undefined, false, true],
    ["", false, true],
    ["bynk-lsp 0.902.18", true, false],
    ["bynk-lsp 0.790.0", false, true],
    ["latest", false, true],
  ];
  for (const [v, field, plain] of cases) {
    it(`${JSON.stringify(v)}: field replaces ${field}, plain rename kept ${plain}`, () => {
      assert.strictEqual(fieldReplacesSupported(v), field);
      assert.strictEqual(keepsPlainRename(v), plain);
    });
  }

  it("parses X.Y.Z only", () => {
    assert.deepStrictEqual(parseServerVersion("v0.791.0"), [0, 791, 0]);
    assert.strictEqual(parseServerVersion("0.791"), undefined);
  });
});

describe("renameContractCore: the supported minimum (#227)", () => {
  it("equals bynkServerMinVersion in package.json", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pkg = require("../../../package.json");
    assert.strictEqual(RENAME_MIN_SERVER_VERSION, String(pkg.bynkServerMinVersion).replace(/^v/, ""));
  });
});

describe("renameContractCore: what may be offered (#227)", () => {
  const agentCtx = classifyRename(input(scanDeclaration(SRC, at(SRC, "Cart {"))));
  const storeCtx = classifyRename(input(scanDeclaration(SRC, at(SRC, "owner: Cell"))));
  const notesCtx = classifyRename(input(scanDeclaration(SRC, at(SRC, "notes"))));

  it("an agent class is offered replaces on any supported server", () => {
    assert.deepStrictEqual(replacesOffer(agentCtx, "0.434.0"), { ok: true });
    assert.deepStrictEqual(replacesOffer(agentCtx, undefined), { ok: true });
  });

  it("a field is offered replaces only on a new enough server", () => {
    assert.deepStrictEqual(replacesOffer(storeCtx, "0.884.8"), { ok: true });
    const old = replacesOffer(storeCtx, "0.790.0");
    assert.ok(!old.ok && /0\.791\.0/.test(old.reason));
    const unparsed = replacesOffer(storeCtx, "weird");
    assert.ok(!unparsed.ok);
  });

  it("a field with a clause, or one the lock does not name, is refused with a reason", () => {
    const r = replacesOffer(notesCtx, "0.884.8");
    assert.ok(!r.ok);
    assert.ok(/already has/.test(r.reason));
  });

  it("a store field with no clause that the lock does not list is refused for that reason", () => {
    const c = classifyRename(input(scanDeclaration(SRC, at(SRC, "fresh"))));
    assert.ok(c.kind === "field" && !c.hasReplaces && !c.lockRecordsField);
    const r = replacesOffer(c, "0.884.8");
    assert.ok(!r.ok && /does not record/.test(r.reason));
  });

  it("an agent class that already has a clause is refused", () => {
    const l = readRenameLock(LOCK.replace("shop.Cart", "shop.Basket"));
    const ctx = classifyRename({
      syntax: scanDeclaration(SRC, at(SRC, "Basket")),
      lock: l,
      typeModel: noTm,
      wire: noWire,
    });
    assert.strictEqual(ctx.kind, "agentClass");
    assert.ok(!replacesOffer(ctx, "0.884.8").ok);
  });

  it("plain and unknown offer nothing", () => {
    assert.ok(!replacesOffer({ kind: "plain" }, "0.884.8").ok);
    assert.ok(!replacesOffer({ kind: "unknown" }, "0.884.8").ok);
  });
});

describe("renameContractCore: never names a contract lock (#227)", () => {
  const names: [string, boolean][] = [
    ["file:///w/bynk.schema.lock", true],
    ["file:///w/sub/bynk.deploy.lock", true],
    ["/w/bynk.schema.lock", true],
    ["C:\\w\\bynk.deploy.lock", true],
    ["file:///w/bynk.schema.lock.bak", false],
    ["file:///w/src/shop.bynk", false],
    ["file:///w/not-bynk.schema.lock.bynk", false],
  ];
  for (const [uri, hit] of names) {
    it(`${uri} -> ${hit}`, () => assert.strictEqual(touchesContractLock(uri), hit));
  }

  it("an edit set with a lock in it is refused", () => {
    assert.strictEqual(editSetAvoidsLocks(["file:///w/src/a.bynk", "file:///w/src/b.bynk"]), true);
    assert.strictEqual(editSetAvoidsLocks(["file:///w/src/a.bynk", "file:///w/bynk.schema.lock"]), false);
    assert.strictEqual(editSetAvoidsLocks(["file:///w/bynk.deploy.lock"]), false);
  });

  it("the module has no way to write: no fs, vscode or child_process import", () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src: string = require("fs").readFileSync(require("path").join(__dirname, "../../../src/renameContractCore.ts"), "utf8");
    assert.ok(!/^\s*import\b[^;]*from\s+["'](?:vscode|fs|node:|child_process|path)/m.test(src));
  });
});

// Recorded answers of `bynk/lockedSymbol`, as the server serialises them
// (`WireLockedSymbol`, camelCase). Source: bynk-lang/bynk on main at 449db57e,
// `bynk-lsp/src/locked_symbol_request.rs` (the `LOCK` constant and the tests
// `an_agent_class_and_an_event_are_recorded_under_their_own_names`,
// `a_field_is_recorded_when_the_current_shape_holds_it`,
// `a_field_only_an_older_shape_held_is_not_recorded`,
// `a_position_inside_a_value_is_recorded_by_its_path`) and `bynk-lsp/src/lib.rs`
// (`locked_symbol_answers_from_the_lock_by_name_and_by_position`: absent and
// unreadable locks are `recorded: false`, "not unknown").
const LS = {
  classCart: { lock: "read", recorded: true, kind: "agent", name: "Cart", renamedFrom: ["Basket"] },
  storeTotal: { lock: "read", recorded: true, kind: "storeField", name: "total", renamedFrom: ["amount", "cost"] },
  eventOrderId: { lock: "read", recorded: true, kind: "eventField", name: "orderId", renamedFrom: ["id", "legacyId"] },
  storeOwnerOlderShape: { lock: "read", recorded: false, kind: "storeField", renamedFrom: [] },
  eventFieldNew: { lock: "read", recorded: false, kind: "eventField", renamedFrom: [] },
  nestedPayerEmail: { lock: "read", recorded: true, kind: "nestedField", name: "email", renamedFrom: ["mail"] },
  absent: { lock: "absent", recorded: false, renamedFrom: [] },
  unreadable: { lock: "unreadable", recorded: false, renamedFrom: [] },
};

describe("renameContractCore: bynk/lockedSymbol is the authority when advertised (#227, Q8)", () => {
  const SRC2 = "context shop\n\ntype Address = {\n  street: String,\n}\n\nevent Sent = {\n  orderId: String,\n}\n\nagent Cart {\n  key id: String\n  store total: Cell[Int]\n}\n";
  const agent = scanDeclaration(SRC2, SRC2.indexOf("Cart {"));
  const store = scanDeclaration(SRC2, SRC2.indexOf("total:"));
  const event = scanDeclaration(SRC2, SRC2.indexOf("orderId:"));
  const record = scanDeclaration(SRC2, SRC2.indexOf("street:"));
  const answered = (raw: unknown) => readLockedSymbol(raw);
  const absent = emptyLock("absent");
  const wireTm: TypeModelAnswer = { status: "ok", boundary: { wire: true, store: [] } };
  const classify = (syntax: DeclSyntax, ls: ReturnType<typeof readLockedSymbol>, tm: TypeModelAnswer = noTm) =>
    classifyRename({ syntax, lock: absent, typeModel: tm, wire: noWire, lockedSymbol: ls });

  it("reads the recorded answers", () => {
    for (const [name, raw] of Object.entries(LS)) {
      const r = readLockedSymbol(raw);
      assert.ok(r.status === "answered" && r.answer, name);
      assert.deepStrictEqual(r.answer, raw, name);
    }
    assert.deepStrictEqual(readLockedSymbol(null), { status: "answered", answer: null });
  });

  for (const [label, raw] of [
    ["a string", "yes"],
    ["no lock field", { recorded: true, renamedFrom: [] }],
    ["an unknown lock state", { lock: "maybe", recorded: true, renamedFrom: [] }],
    ["recorded not a boolean", { lock: "read", recorded: "yes", renamedFrom: [] }],
    ["an unknown kind", { lock: "read", recorded: true, kind: "type", renamedFrom: [] }],
    ["renamedFrom missing", { lock: "read", recorded: true }],
    ["renamedFrom not strings", { lock: "read", recorded: true, renamedFrom: [1] }],
    ["name not a string", { lock: "read", recorded: true, name: 3, renamedFrom: [] }],
  ] as const) {
    it(`a reply that is ${label} is failed (unknown)`, () => {
      assert.deepStrictEqual(readLockedSymbol(raw), { status: "failed" });
    });
  }

  it("a recorded class is locked on the server's word, whatever the lock reader would say", () => {
    // `absent` is the reader's lock here: it is not consulted.
    const c = classify(agent, answered(LS.classCart));
    assert.strictEqual(c.kind, "agentClass");
    assert.deepStrictEqual(replacesOffer(c, "0.884.8"), { ok: true });
  });

  it("a class the server says nothing about, or that is unrecorded, or whose lock is absent or unreadable, renames plainly", () => {
    for (const ls of [answered(null), answered(LS.absent), answered(LS.unreadable), answered({ ...LS.classCart, recorded: false })]) {
      assert.strictEqual(classify(agent, ls).kind, "plain");
    }
    assert.strictEqual(classify(agent, answered(LS.eventOrderId)).kind, "plain", "a kind that is not an agent");
  });

  it("a recorded class with no unit (no context line) is unknown, as on the fallback path", () => {
    const noUnit = scanDeclaration("agent Cart {\n  key id: String\n}\n", 6);
    assert.ok(noUnit.kind === "agent" && noUnit.unit === undefined);
    assert.strictEqual(classify(noUnit, answered(LS.classCart)).kind, "unknown");
    assert.strictEqual(classify(noUnit, answered(null)).kind, "plain", "an unrecorded class is still plain");
  });

  it("a failed request is unknown for a class, an event field and a store field", () => {
    for (const s of [agent, store, event]) assert.strictEqual(classify(s, { status: "failed" }).kind, "unknown");
  });

  it("a recorded event field and store field offer replaces with the field recorded", () => {
    const e = classify(event, answered(LS.eventOrderId));
    assert.ok(e.kind === "field" && e.lockRecordsField && e.where.join() === "event,locked");
    assert.deepStrictEqual(replacesOffer(e, "0.884.8"), { ok: true });
    const st = classify(store, answered(LS.storeTotal));
    assert.ok(st.kind === "field" && st.lockRecordsField && st.where.join() === "store,locked");
    assert.strictEqual(st.lockedSymbolAnswered, true);
    assert.strictEqual(st.storeDecl, true, "the server-answered path marks the store declaration");
    assert.strictEqual((e as { storeDecl?: true }).storeDecl, undefined, "an event field is not one");
    assert.deepStrictEqual(fieldOffer(st, "0.902.18", true, fieldReplacesInsertion("  store total: Cell[Int]", 8, "total")), { ok: true });
  });

  it("the lock reader's store field is not marked as the server's answer, so it is never offered replaces", () => {
    const viaReader = classifyRename({ syntax: scanDeclaration(SRC, at(SRC, "owner: Cell")), lock: readRenameLock(LOCK), typeModel: noTm, wire: noWire });
    assert.ok(viaReader.kind === "field" && viaReader.lockRecordsField && !viaReader.lockedSymbolAnswered);
    assert.strictEqual(viaReader.storeDecl, true, "the lock-reader path marks it too");
    const heldRecord = classifyRename({ syntax: scanDeclaration(SRC, at(SRC, "street")), lock: readRenameLock(LOCK), typeModel: { status: "ok", boundary: { wire: false, store: ["Cart"] } }, wire: noWire });
    assert.ok(heldRecord.kind === "field" && heldRecord.where.includes("store") && heldRecord.storeDecl === undefined, "a record field an agent stores is not a store declaration");
    assert.ok(!fieldOffer(viaReader, "0.902.18", true, fieldReplacesInsertion("  store owner: Cell[String]", 8, "owner")).ok);
  });

  it("a field the locked owner does not record yet is warn-only; the wrong kind is plain", () => {
    const e = classify(event, answered(LS.eventFieldNew));
    assert.ok(e.kind === "field" && !e.lockRecordsField);
    assert.ok(!replacesOffer(e, "0.884.8").ok);
    const older = classify(store, answered(LS.storeOwnerOlderShape));
    assert.ok(older.kind === "field" && !older.lockRecordsField, "a name only an older shape held");
    assert.strictEqual(classify(event, answered(LS.storeTotal)).kind, "plain", "a store field's answer for an event field");
  });

  it("a record field is offered replaces only when the server says the lock records it", () => {
    const yes = classify(record, answered(LS.nestedPayerEmail), wireTm);
    assert.ok(yes.kind === "field" && yes.lockRecordsField);
    assert.deepStrictEqual(replacesOffer(yes, "0.884.8"), { ok: true });
    for (const ls of [answered(null), answered(LS.absent), answered(LS.eventFieldNew), { status: "failed" } as const, { status: "missing" } as const]) {
      const c = classify(record, ls, wireTm);
      assert.ok(c.kind === "field" && !c.lockRecordsField, JSON.stringify(ls));
      assert.ok(!replacesOffer(c, "0.884.8").ok);
    }
    // An answer that is about a class or an event is not about this field.
    const wrong = classify(record, answered(LS.classCart), wireTm);
    assert.ok(wrong.kind === "field" && !wrong.lockRecordsField);
  });

  it("without typeModel, a record field the server says is recorded is still a contract field", () => {
    const c = classify(record, answered(LS.nestedPayerEmail));
    assert.ok(c.kind === "field" && c.where.join() === "locked" && c.lockRecordsField);
    assert.strictEqual(classify(record, answered(null)).kind, "unknown");
  });

  it("not advertised: the lock reader decides, as before", () => {
    const missing = { status: "missing" } as const;
    const recording = classifyRename({ syntax: agent, lock: readRenameLock(LOCK), typeModel: noTm, wire: noWire, lockedSymbol: missing });
    assert.strictEqual(recording.kind, "agentClass", "a lock that records shop.Cart");
    const other = readRenameLock(LOCK.replace("shop.Cart", "shop.Other"));
    const unrecorded = classifyRename({ syntax: agent, lock: other, typeModel: noTm, wire: noWire, lockedSymbol: missing });
    assert.strictEqual(unrecorded.kind, "plain", "a lock that does not");
    // And with no lockedSymbol field at all, the same.
    assert.strictEqual(classifyRename({ syntax: agent, lock: readRenameLock(LOCK), typeModel: noTm, wire: noWire }).kind, "agentClass");
  });
});

describe("renameContractCore: field replaces flag, then version (#227, Q6)", () => {
  it("the flag wins over a version that is old or unreadable", () => {
    assert.strictEqual(fieldReplacesAvailable(true, "0.700.0"), true);
    assert.strictEqual(fieldReplacesAvailable(true, undefined), true);
    assert.strictEqual(fieldReplacesAvailable(true, "weird"), true);
  });
  it("without the flag, the version gate decides", () => {
    assert.strictEqual(fieldReplacesAvailable(undefined, "0.884.8"), true);
    assert.strictEqual(fieldReplacesAvailable(false, "0.884.8"), true);
    assert.strictEqual(fieldReplacesAvailable(undefined, "0.790.9"), false);
    assert.strictEqual(fieldReplacesAvailable(undefined, undefined), false);
  });
  it("replacesOffer takes the flag", () => {
    const text = "context shop\n\nagent Cart {\n  key id: String\n  store owner: Cell[String]\n}\n";
    const store = scanDeclaration(text, text.indexOf("owner:"));
    const c = classifyRename({ syntax: store, lock, typeModel: noTm, wire: noWire });
    assert.ok(c.kind === "field");
    assert.ok(!replacesOffer(c, "0.790.0").ok);
    assert.deepStrictEqual(replacesOffer(c, "0.790.0", true), { ok: true });
  });
});

describe("renameContractCore: fieldOffer (#227, slice 2)", () => {
  const field = (over: Partial<Extract<RenameContext, { kind: "field" }>> = {}): RenameContext => ({
    kind: "field",
    owner: "Sent",
    name: "orderId",
    where: ["event", "locked"],
    hasReplaces: false,
    lockRecordsField: true,
    declRange: { start: 0, end: 1 },
    ...over,
  });
  const ok = fieldReplacesInsertion("  orderId: String,", 2, "orderId");
  const multi = fieldReplacesInsertion("  a: Int /* x */,", 2, "a");
  assert.ok(ok.ok && !multi.ok);

  it("an agent class is offered on any supported server, with no insertion", () => {
    const text = "context shop\n\nagent Cart {\n  key id: String\n}\n";
    const cls = classifyRename({ syntax: scanDeclaration(text, text.indexOf("Cart {")), lock: readRenameLock(LOCK), typeModel: noTm, wire: noWire });
    assert.strictEqual(cls.kind, "agentClass");
    assert.deepStrictEqual(fieldOffer(cls, "0.434.0", false, undefined), { ok: true });
  });

  it("a recorded event field with a recognised insertion is offered; the flag wins over an old version", () => {
    assert.deepStrictEqual(fieldOffer(field(), "0.884.8", false, ok), { ok: true });
    assert.deepStrictEqual(fieldOffer(field(), "0.100.0", true, ok), { ok: true });
  });

  describe("a stored field (bynk-lang/bynk#4980)", () => {
    const store = (over: Partial<Extract<RenameContext, { kind: "field" }>> = {}) =>
      field({ owner: "Cart", name: "total", where: ["store", "locked"], lockedSymbolAnswered: true, storeDecl: true, ...over });

    it("is offered on the server's flag and its lockedSymbol answer, whatever the version", () => {
      assert.deepStrictEqual(fieldOffer(store(), "0.902.18", true, ok), { ok: true });
      assert.deepStrictEqual(fieldOffer(store(), "0.100.0", true, ok), { ok: true });
    });

    it("is refused without the fieldReplaces flag, though the version would allow a record or event field", () => {
      const offer = fieldOffer(store(), "0.902.18", false, ok);
      assert.ok(!offer.ok && /experimental\.fieldReplaces/.test(offer.reason));
      assert.ok(fieldOffer(field(), "0.902.18", false, ok).ok, "control: an event field still goes by version");
    });

    it("a record field held in agent state is not a store declaration: refused with the #4981 reason, even with flag and answer", () => {
      const held = field({ owner: "Address", name: "street", where: ["store"], lockedSymbolAnswered: true });
      const offer = fieldOffer(held, "0.902.18", true, ok);
      assert.ok(!offer.ok && /record field held in agent state/.test(offer.reason) && /#4981/.test(offer.reason));
      assert.ok(!/bynk\/lockedSymbol/.test(offer.reason), "not the store declaration's reasons");
    });

    it("is refused when the answer was not the server's (the lock reader, or an answer from no request)", () => {
      for (const answered of [false, undefined]) {
        const offer = fieldOffer(store({ lockedSymbolAnswered: answered }), "0.902.18", true, ok);
        assert.ok(!offer.ok && /bynk\/lockedSymbol/.test(offer.reason), String(answered));
      }
    });

    it("is refused when the lock does not record it, or a clause exists, or the insertion is refused", () => {
      const notRecorded = fieldOffer(store({ lockRecordsField: false }), "0.902.18", true, ok);
      assert.ok(!notRecorded.ok && /does not record/.test(notRecorded.reason));
      const clause = fieldOffer(store({ hasReplaces: true }), "0.902.18", true, ok);
      assert.ok(!clause.ok && /already has/.test(clause.reason));
      const refused = fieldOffer(store(), "0.902.18", true, multi);
      assert.ok(!refused.ok && /block comment/.test(refused.reason));
      assert.ok(!fieldOffer(store(), "0.902.18", true, undefined).ok);
    });
  });

  it("a refused insertion carries its own reason", () => {
    const offer = fieldOffer(field(), "0.884.8", false, multi);
    assert.ok(!offer.ok && /block comment/.test(offer.reason));
  });

  it("a missing insertion (the declaration could not be read) is refused", () => {
    const offer = fieldOffer(field(), "0.884.8", false, undefined);
    assert.ok(!offer.ok && /not read/.test(offer.reason));
  });

  it("the lock, the clause and the version gate a field before the insertion does", () => {
    const notRecorded = fieldOffer(field({ lockRecordsField: false }), "0.884.8", false, ok);
    assert.ok(!notRecorded.ok && /does not record/.test(notRecorded.reason));
    const hasClause = fieldOffer(field({ hasReplaces: true }), "0.884.8", false, ok);
    assert.ok(!hasClause.ok && /already has/.test(hasClause.reason));
    const old = fieldOffer(field(), "0.790.0", false, ok);
    assert.ok(!old.ok && /0\.791\.0/.test(old.reason));
  });

  it("plain and unknown are not contract renames", () => {
    for (const ctx of [{ kind: "plain" }, { kind: "unknown" }] as RenameContext[]) {
      assert.ok(!fieldOffer(ctx, "0.884.8", true, ok).ok);
    }
  });
});
