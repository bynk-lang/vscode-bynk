// #227 slice 0: the contract-aware rename classifier (docs/design/
// contract-aware-rename.md, 4.2), its read-only lock reader and the version gate.
// Table-driven over the decision table, including a lock that is absent or
// unreadable, a missing `typeModel`, a failed request and an old server.

import * as assert from "assert";
import { fieldReplacesInsertion } from "../../src/fieldReplacesInsertCore";
import { modalSpec } from "../../src/renameContractPromptCore";
import {
  classifyRename,
  editSetAvoidsLocks,
  fieldOffer,
  fieldReplacesAvailable,
  recordFieldRecorded,
  readLockedSymbol,
  isCandidate,
  needsTypeModel,
  raisesModal,
  replacesOffer,
  scanDeclaration,
  touchesContractLock,
  type ClassifyInput,
  type DeclSyntax,
  type LockedSymbolResult,
  type RenameContext,
  type TypeModelAnswer,
  type WireAnswer,
} from "../../src/renameContractCore";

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

const noTm: TypeModelAnswer = { status: "missing" };
const noWire: WireAnswer = { status: "missing" };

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

/** What the server's `bynk/lockedSymbol` answers for each declaration in `SRC`, given a
 *  lock that records: class `Cart` is recorded, so are its store field `owner` and the
 *  event field `orderId`, and nothing else is. Recorded answers from the compiler's own
 *  request (`locked_symbol_request.rs`); an unrecorded name is still a read lock. */
function serverSays(syntax: DeclSyntax): LockedSymbolResult {
  const recorded = (kind: string, name: string) => readLockedSymbol({ lock: "read", recorded: true, kind, name, renamedFrom: [] });
  const unrecorded = (kind: string) => readLockedSymbol({ lock: "read", recorded: false, kind, renamedFrom: [] });
  switch (syntax.kind) {
    case "agent":
      return syntax.name === "Cart" ? recorded("agent", "Cart") : readLockedSymbol(null);
    case "storeField":
      return syntax.agent === "Cart" && syntax.name === "owner" ? recorded("storeField", "owner") : syntax.agent === "Cart" ? unrecorded("storeField") : readLockedSymbol(null);
    case "eventField":
      return syntax.name === "orderId" ? recorded("eventField", "orderId") : unrecorded("eventField");
    default:
      return readLockedSymbol(null);
  }
}

function input(syntax: DeclSyntax, over: Partial<ClassifyInput> = {}): ClassifyInput {
  return { syntax, typeModel: noTm, wire: noWire, lockedSymbol: serverSays(syntax), ...over };
}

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
    { label: "agent class the server says the lock records", in: input(agent), kind: "agentClass" },
    { label: "agent class the server says nothing records", in: input(unlockedAgent), kind: "plain" },
    { label: "agent class, lock absent", in: input(agent, { lockedSymbol: readLockedSymbol(LS.absent) }), kind: "plain" },
    { label: "agent class, lock unreadable", in: input(agent, { lockedSymbol: readLockedSymbol(LS.unreadable) }), kind: "plain" },
    { label: "agent class, lockedSymbol not advertised: the server's rename, whatever the lock holds", in: input(agent, { lockedSymbol: { status: "missing" } }), kind: "unknown" },
    { label: "agent class, lockedSymbol failed", in: input(agent, { lockedSymbol: { status: "failed" } }), kind: "unknown" },
    { label: "agent class, typeModel failed (not consulted)", in: input(agent, { typeModel: { status: "failed" } }), kind: "agentClass" },
    { label: "store field of a locked class", in: input(store), kind: "field", where: ["store", "locked"] },
    { label: "store field, lock absent", in: input(store, { lockedSymbol: readLockedSymbol(LS.absent) }), kind: "plain" },
    { label: "event field of a locked event", in: input(event), kind: "field", where: ["event", "locked"] },
    { label: "event field, lock unreadable", in: input(event, { lockedSymbol: readLockedSymbol(LS.unreadable) }), kind: "plain" },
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

  it("a locked agent class needs no typeModel request: lockedSymbol alone decides", () => {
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

  it("a field the server says the lock does not record is still a contract field, and is not offered replaces (fail closed)", () => {
    const c = classifyRename(input(store, { lockedSymbol: readLockedSymbol({ lock: "read", recorded: false, kind: "storeField", renamedFrom: [] }) }));
    assert.ok(c.kind === "field" && !c.lockRecordsField, "still a contract field (the modal warns)");
    assert.ok(!replacesOffer(c, true).ok);
  });

  it("a record field never offers replaces unless the server says the lock records it", () => {
    const c = classifyRename({ syntax: record, typeModel: tmWire, wire: noWire });
    assert.ok(c.kind === "field" && c.lockRecordsField === false);
    assert.ok(!replacesOffer(c, true).ok);
  });

  it("a locked field records whether the lock names it", () => {
    const named = classifyRename(input(store));
    assert.ok(named.kind === "field" && named.lockRecordsField);
    const notes = scanDeclaration(SRC, at(SRC, "notes"));
    const c = classifyRename(input(notes));
    assert.ok(c.kind === "field" && !c.lockRecordsField && c.hasReplaces);
  });
});

describe("renameContractCore: the capability gate (#227, Q6)", () => {
  it("field replaces needs the server's own word", () => {
    assert.strictEqual(fieldReplacesAvailable(true), true);
    assert.strictEqual(fieldReplacesAvailable(false), false);
    assert.strictEqual(fieldReplacesAvailable(undefined), false);
  });
});

describe("renameContractCore: what may be offered (#227)", () => {
  const agentCtx = classifyRename(input(scanDeclaration(SRC, at(SRC, "Cart {"))));
  const storeCtx = classifyRename(input(scanDeclaration(SRC, at(SRC, "owner: Cell"))));
  const notesCtx = classifyRename(input(scanDeclaration(SRC, at(SRC, "notes"))));

  it("an agent class is offered replaces whatever the flag says: it needs only the lock entry", () => {
    assert.deepStrictEqual(replacesOffer(agentCtx), { ok: true });
    assert.deepStrictEqual(replacesOffer(agentCtx, true), { ok: true });
  });

  it("a field is offered replaces only when the server says it parses the clause", () => {
    assert.deepStrictEqual(replacesOffer(storeCtx, true), { ok: true });
    const missing = replacesOffer(storeCtx, undefined);
    assert.ok(!missing.ok && /needs a newer bynk/.test(missing.reason));
    assert.ok(!replacesOffer(storeCtx, false).ok);
  });

  it("a field with a clause, or one the lock does not name, is refused with a reason", () => {
    const r = replacesOffer(notesCtx, true);
    assert.ok(!r.ok);
    assert.ok(/already has/.test(r.reason));
  });

  it("a store field with no clause that the lock does not list is refused for that reason", () => {
    const c = classifyRename(input(scanDeclaration(SRC, at(SRC, "fresh"))));
    assert.ok(c.kind === "field" && !c.hasReplaces && !c.lockRecordsField);
    const r = replacesOffer(c, true);
    assert.ok(!r.ok && /does not record/.test(r.reason));
  });

  it("an agent class that already has a clause is refused", () => {
    const ctx = classifyRename(input(scanDeclaration(SRC, at(SRC, "Basket")), { lockedSymbol: readLockedSymbol({ lock: "read", recorded: true, kind: "agent", name: "Basket", renamedFrom: [] }) }));
    assert.strictEqual(ctx.kind, "agentClass");
    assert.ok(!replacesOffer(ctx).ok);
  });

  it("plain and unknown offer nothing", () => {
    assert.ok(!replacesOffer({ kind: "plain" }, true).ok);
    assert.ok(!replacesOffer({ kind: "unknown" }, true).ok);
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


describe("renameContractCore: bynk/lockedSymbol is the authority when advertised (#227, Q8)", () => {
  const SRC2 = "context shop\n\ntype Address = {\n  street: String,\n}\n\nevent Sent = {\n  orderId: String,\n}\n\nagent Cart {\n  key id: String\n  store total: Cell[Int]\n}\n";
  const agent = scanDeclaration(SRC2, SRC2.indexOf("Cart {"));
  const store = scanDeclaration(SRC2, SRC2.indexOf("total:"));
  const event = scanDeclaration(SRC2, SRC2.indexOf("orderId:"));
  const record = scanDeclaration(SRC2, SRC2.indexOf("street:"));
  const answered = (raw: unknown) => readLockedSymbol(raw);
  const recordedRecord = { lock: "read", recorded: true, kind: "recordField", name: "street", renamedFrom: [], carriers: [{ entry: "shop.Sent", kind: "event", path: "to.street", recorded: true, replaceable: true }] };
  const wireTm: TypeModelAnswer = { status: "ok", boundary: { wire: true, store: [] } };
  const classify = (syntax: DeclSyntax, ls: ReturnType<typeof readLockedSymbol>, tm: TypeModelAnswer = noTm) =>
    classifyRename({ syntax, typeModel: tm, wire: noWire, lockedSymbol: ls });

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

  it("a recorded class is locked on the server's word", () => {
    const c = classify(agent, answered(LS.classCart));
    assert.strictEqual(c.kind, "agentClass");
    assert.deepStrictEqual(replacesOffer(c), { ok: true });
  });

  it("a class the server says nothing about, or that is unrecorded, or whose lock is absent or unreadable, renames plainly", () => {
    for (const ls of [answered(null), answered(LS.absent), answered(LS.unreadable), answered({ ...LS.classCart, recorded: false })]) {
      assert.strictEqual(classify(agent, ls).kind, "plain");
    }
    assert.strictEqual(classify(agent, answered(LS.eventOrderId)).kind, "plain", "a kind that is not an agent");
  });

  it("a recorded class with no unit (no context line) is unknown", () => {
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
    assert.deepStrictEqual(replacesOffer(e, true), { ok: true });
    const st = classify(store, answered(LS.storeTotal));
    assert.ok(st.kind === "field" && st.lockRecordsField && st.where.join() === "store,locked");
    assert.strictEqual(st.storeDecl, true, "a store declaration is marked");
    assert.strictEqual((e as { storeDecl?: true }).storeDecl, undefined, "an event field is not one");
    assert.deepStrictEqual(fieldOffer(st, true, fieldReplacesInsertion("  store total: Cell[Int]", 8, "total")), { ok: true });
  });

  it("a record field an agent stores is not a store declaration, so it is never offered replaces", () => {
    const heldRecord = classifyRename({ syntax: scanDeclaration(SRC, at(SRC, "street")), typeModel: { status: "ok", boundary: { wire: false, store: ["Cart"] } }, wire: noWire });
    assert.ok(heldRecord.kind === "field" && heldRecord.where.includes("store") && heldRecord.storeDecl === undefined, "a record field an agent stores is not a store declaration");
    assert.ok(!fieldOffer(heldRecord, true, fieldReplacesInsertion("  street: String,", 2, "street")).ok);
  });

  it("a field the locked owner does not record yet is warn-only; the wrong kind is plain", () => {
    const e = classify(event, answered(LS.eventFieldNew));
    assert.ok(e.kind === "field" && !e.lockRecordsField);
    assert.ok(!replacesOffer(e, true).ok);
    const older = classify(store, answered(LS.storeOwnerOlderShape));
    assert.ok(older.kind === "field" && !older.lockRecordsField, "a name only an older shape held");
    assert.strictEqual(classify(event, answered(LS.storeTotal)).kind, "plain", "a store field's answer for an event field");
  });

  it("a record field is offered replaces only when the server says the lock records it", () => {
    const yes = classify(record, answered(recordedRecord), wireTm);
    assert.ok(yes.kind === "field" && yes.lockRecordsField);
    assert.deepStrictEqual(replacesOffer(yes, true), { ok: true });
    for (const ls of [answered(null), answered(LS.absent), answered(LS.eventFieldNew), answered(LS.nestedPayerEmail), { status: "failed" } as const, { status: "missing" } as const]) {
      const c = classify(record, ls, wireTm);
      assert.ok(c.kind === "field" && !c.lockRecordsField, JSON.stringify(ls));
      assert.ok(!replacesOffer(c, true).ok);
    }
    // An answer that is about a class or an event is not about this field.
    const wrong = classify(record, answered(LS.classCart), wireTm);
    assert.ok(wrong.kind === "field" && !wrong.lockRecordsField);
  });

  it("without typeModel, a record field the server says is recorded is still a contract field", () => {
    const c = classify(record, answered(recordedRecord));
    assert.ok(c.kind === "field" && c.where.join() === "locked" && c.lockRecordsField);
    assert.strictEqual(classify(record, answered(null)).kind, "unknown");
  });

  it("not advertised: nothing says what the lock records, so every candidate is the server's own rename (fails closed)", () => {
    const missing = { status: "missing" } as const;
    for (const syntax of [agent, store, event]) {
      assert.strictEqual(classify(syntax, missing).kind, "unknown");
      assert.strictEqual(classifyRename({ syntax, typeModel: noTm, wire: noWire }).kind, "unknown", "and with no lockedSymbol field at all");
    }
    const c = classify(record, missing, wireTm);
    assert.ok(c.kind === "field" && !c.lockRecordsField, "a record field is warn-only, never offered replaces");
    // The warning does not rest on the lock: a wire record field still raises the modal (Rename anyway / Cancel).
    assert.deepStrictEqual(c.kind === "field" ? c.where : [], ["wire"]);
    assert.strictEqual(raisesModal(c), true);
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

  it("an agent class is offered whatever the flag says, with no insertion", () => {
    const text = "context shop\n\nagent Cart {\n  key id: String\n}\n";
    const cls = classifyRename(input(scanDeclaration(text, text.indexOf("Cart {"))));
    assert.strictEqual(cls.kind, "agentClass");
    assert.deepStrictEqual(fieldOffer(cls, false, undefined), { ok: true });
  });

  it("a recorded event field with a recognised insertion is offered on the server's flag", () => {
    assert.deepStrictEqual(fieldOffer(field(), true, ok), { ok: true });
  });

  describe("a stored field (bynk-lang/bynk#4980)", () => {
    const store = (over: Partial<Extract<RenameContext, { kind: "field" }>> = {}) =>
      field({ owner: "Cart", name: "total", where: ["store", "locked"], storeDecl: true, ...over });

    it("is offered on the server's flag", () => {
      assert.deepStrictEqual(fieldOffer(store(), true, ok), { ok: true });
    });

    it("is refused without the fieldReplaces flag, with the reason", () => {
      const offer = fieldOffer(store(), false, ok);
      assert.ok(!offer.ok && /experimental\.fieldReplaces/.test(offer.reason));
      const event = fieldOffer(field(), false, ok);
      assert.ok(!event.ok && /needs a newer bynk/.test(event.reason), "an event field needs the flag too");
    });

    it("a record field held in agent state is offered the clause on the server's word, like any record field (#4981)", () => {
      const held = field({ owner: "Address", name: "street", where: ["store"] });
      assert.deepStrictEqual(fieldOffer(held, true, ok), { ok: true }, "field() records it by default");
      const unrecorded = fieldOffer(field({ owner: "Address", name: "street", where: ["store"], lockRecordsField: false }), true, ok);
      assert.ok(!unrecorded.ok && /does not record/.test(unrecorded.reason));
    });

    it("is refused when the lock does not record it, or a clause exists, or the insertion is refused", () => {
      const notRecorded = fieldOffer(store({ lockRecordsField: false }), true, ok);
      assert.ok(!notRecorded.ok && /does not record/.test(notRecorded.reason));
      const clause = fieldOffer(store({ hasReplaces: true }), true, ok);
      assert.ok(!clause.ok && /already has/.test(clause.reason));
      const refused = fieldOffer(store(), true, multi);
      assert.ok(!refused.ok && /block comment/.test(refused.reason));
      assert.ok(!fieldOffer(store(), true, undefined).ok);
    });
  });

  it("a refused insertion carries its own reason", () => {
    const offer = fieldOffer(field(), true, multi);
    assert.ok(!offer.ok && /block comment/.test(offer.reason));
  });

  it("a missing insertion (the declaration could not be read) is refused", () => {
    const offer = fieldOffer(field(), true, undefined);
    assert.ok(!offer.ok && /not read/.test(offer.reason));
  });

  it("the lock, the clause and the flag gate a field before the insertion does", () => {
    const notRecorded = fieldOffer(field({ lockRecordsField: false }), true, ok);
    assert.ok(!notRecorded.ok && /does not record/.test(notRecorded.reason));
    const hasClause = fieldOffer(field({ hasReplaces: true }), true, ok);
    assert.ok(!hasClause.ok && /already has/.test(hasClause.reason));
    const noFlag = fieldOffer(field(), false, ok);
    assert.ok(!noFlag.ok && /needs a newer bynk/.test(noFlag.reason));
  });

  it("plain and unknown are not contract renames", () => {
    for (const ctx of [{ kind: "plain" }, { kind: "unknown" }] as RenameContext[]) {
      assert.ok(!fieldOffer(ctx, true, ok).ok);
    }
  });
});

// --- Record fields: `kind: "recordField"` and `carriers` (bynk-lang/bynk#4981) ---------------------

/** Answers of `bynk/lockedSymbol` for the field `sku` of the record `Item`, asked by position, as the
 *  real `bynk-lsp` from bynk main (72229c64) sent them: `Item` is carried by the event `Ordered`
 *  (`primary`, `extras`) and the agent `Cart` (`lines`, `pending`). The source and the lock are the
 *  server's own `CARRIER_SRC` and `CARRIER_LOCK` (`bynk-lsp/src/lib.rs`). */
const RECORD_LS = {
  "recorded": {
    "carriers": [
      {
        "entry": "shop.cart.Cart",
        "kind": "agent",
        "path": "lines#1.sku",
        "recorded": true,
        "replaceable": true,
        "standing": "unchanged"
      },
      {
        "entry": "shop.cart.Cart",
        "kind": "agent",
        "path": "pending?.sku",
        "recorded": true,
        "replaceable": true,
        "standing": "unchanged"
      },
      {
        "entry": "shop.cart.Ordered",
        "kind": "event",
        "path": "extras?.sku",
        "recorded": true,
        "replaceable": true,
        "standing": "unchanged"
      },
      {
        "entry": "shop.cart.Ordered",
        "kind": "event",
        "path": "primary.sku",
        "recorded": true,
        "replaceable": true,
        "standing": "unchanged"
      }
    ],
    "kind": "recordField",
    "lock": "read",
    "name": "sku",
    "recorded": true,
    "renamedFrom": []
  },
  "partial": {
    "carriers": [
      {
        "entry": "shop.cart.Cart",
        "kind": "agent",
        "path": "lines#1.sku",
        "recorded": true,
        "replaceable": true,
        "standing": "changed"
      },
      {
        "entry": "shop.cart.Cart",
        "kind": "agent",
        "path": "pending?.sku",
        "recorded": false,
        "replaceable": true,
        "standing": "changed"
      },
      {
        "entry": "shop.cart.Ordered",
        "kind": "event",
        "path": "extras?.sku",
        "recorded": true,
        "replaceable": true,
        "standing": "unchanged"
      },
      {
        "entry": "shop.cart.Ordered",
        "kind": "event",
        "path": "primary.sku",
        "recorded": true,
        "replaceable": true,
        "standing": "unchanged"
      }
    ],
    "kind": "recordField",
    "lock": "read",
    "recorded": false,
    "renamedFrom": []
  },
  "predates": {
    "carriers": [
      {
        "entry": "shop.cart.Cart",
        "kind": "agent",
        "path": "lines#1.sku",
        "recorded": false,
        "replaceable": true,
        "standing": "unchanged"
      },
      {
        "entry": "shop.cart.Cart",
        "kind": "agent",
        "path": "pending?.sku",
        "recorded": false,
        "replaceable": true,
        "standing": "unchanged"
      },
      {
        "entry": "shop.cart.Ordered",
        "kind": "event",
        "path": "extras?.sku",
        "recorded": false,
        "replaceable": true,
        "standing": "unchanged"
      },
      {
        "entry": "shop.cart.Ordered",
        "kind": "event",
        "path": "primary.sku",
        "recorded": false,
        "replaceable": true,
        "standing": "unchanged"
      }
    ],
    "kind": "recordField",
    "lock": "read",
    "reason": "lockPredatesPaths",
    "recorded": false,
    "renamedFrom": []
  },
  "noLock": {
    "carriers": [
      {
        "entry": "shop.cart.Cart",
        "kind": "agent",
        "path": "lines#1.sku",
        "recorded": false,
        "replaceable": true
      },
      {
        "entry": "shop.cart.Cart",
        "kind": "agent",
        "path": "pending?.sku",
        "recorded": false,
        "replaceable": true
      },
      {
        "entry": "shop.cart.Ordered",
        "kind": "event",
        "path": "extras?.sku",
        "recorded": false,
        "replaceable": true
      },
      {
        "entry": "shop.cart.Ordered",
        "kind": "event",
        "path": "primary.sku",
        "recorded": false,
        "replaceable": true
      }
    ],
    "kind": "recordField",
    "lock": "absent",
    "recorded": false,
    "renamedFrom": []
  }
} as const;

describe("renameContractCore: a record field through its carriers (#227, bynk-lang/bynk#4981)", () => {
  const SRC3 = "context shop.cart\n\ntype Item = {\n  sku: String,\n  qty: Int,\n}\n\ntype Loose = {\n  note: String,\n}\n";
  const sku = scanDeclaration(SRC3, SRC3.indexOf("sku:"));
  const note = scanDeclaration(SRC3, SRC3.indexOf("note:"));
  const wireTm: TypeModelAnswer = { status: "ok", boundary: { wire: false, locked: "event", store: ["shop.cart.Cart.lines"] } };
  const classify = (syntax: DeclSyntax, raw: unknown, tm: TypeModelAnswer = wireTm) =>
    classifyRename({ syntax, typeModel: tm, wire: noWire, lockedSymbol: readLockedSymbol(raw) });
  const asField = (c: RenameContext) => {
    assert.strictEqual(c.kind, "field");
    return c as Extract<RenameContext, { kind: "field" }>;
  };
  const ins = fieldReplacesInsertion(SRC3, SRC3.indexOf("sku:"), "sku");

  it("reads each real answer exactly, carriers and reason included", () => {
    for (const [name, raw] of Object.entries(RECORD_LS)) {
      const r = readLockedSymbol(raw);
      assert.ok(r.status === "answered" && r.answer, name);
      assert.deepStrictEqual(r.answer, raw, name);
    }
  });

  for (const [label, carriers] of [
    ["carriers not a list", "x"],
    ["a carrier that is not an object", [1]],
    ["a carrier with no path", [{ entry: "a.B", kind: "agent", recorded: true, replaceable: true }]],
    ["a carrier of an unknown kind", [{ entry: "a.B", kind: "service", path: "x", recorded: true, replaceable: true }]],
    ["a carrier whose recorded is not a boolean", [{ entry: "a.B", kind: "agent", path: "x", recorded: "yes", replaceable: true }]],
    ["a carrier with no replaceable", [{ entry: "a.B", kind: "agent", path: "x", recorded: true }]],
  ] as const) {
    it(`a reply with ${label} is failed (unknown)`, () => {
      assert.deepStrictEqual(readLockedSymbol({ lock: "read", recorded: true, kind: "recordField", name: "sku", renamedFrom: [], carriers }), { status: "failed" });
    });
  }

  it("a reply whose reason is not a string is failed", () => {
    assert.deepStrictEqual(readLockedSymbol({ lock: "read", recorded: false, kind: "recordField", renamedFrom: [], reason: 3 }), { status: "failed" });
  });

  it("every carrier recorded: the field is recorded, and the clause is offered with the server's flag", () => {
    const f = asField(classify(sku, RECORD_LS.recorded));
    assert.strictEqual(f.lockRecordsField, true);
    assert.strictEqual(f.recordDecl, true);
    assert.deepStrictEqual(f.where.slice().sort(), ["locked", "store"]);
    assert.strictEqual(f.carriers?.length, 4);
    assert.deepStrictEqual(fieldOffer(f, true, ins), { ok: true });
    const noFlag = fieldOffer(f, false, ins);
    assert.ok(!noFlag.ok && /needs a newer bynk/.test(noFlag.reason), "the flag is still needed to write a clause");
  });

  it("the modal names the carriers, and what the clause does", () => {
    const f = asField(classify(sku, RECORD_LS.recorded));
    const spec = modalSpec(f, fieldOffer(f, true, ins), "stock")!;
    assert.match(spec.detail, /Carried by:\n- agent shop\.cart\.Cart, at lines#1\.sku\n- agent shop\.cart\.Cart, at pending\?\.sku\n- event shop\.cart\.Ordered, at extras\?\.sku\n- event shop\.cart\.Ordered, at primary\.sku/);
    assert.deepStrictEqual(spec.items.map((i) => i.title), ["Rename with replaces", "Rename anyway"]);
  });

  it("one carrier not recorded: warn-only, naming the entry and path (negative control)", () => {
    const f = asField(classify(sku, RECORD_LS.partial));
    assert.strictEqual(f.lockRecordsField, false);
    const offer = fieldOffer(f, true, ins);
    assert.ok(!offer.ok && /shop\.cart\.Cart \(pending\?\.sku\)/.test(offer.reason) && /every locked entry/.test(offer.reason), JSON.stringify(offer));
    const spec = modalSpec(f, offer, "stock")!;
    assert.deepStrictEqual(spec.items.map((i) => i.title), ["Cancel", "Rename anyway"]);
    assert.match(spec.detail, /pending\?\.sku \(not recorded in the lock\)/);
  });

  it("a lock written before per-path shapes cannot say: warn-only, and says to build", () => {
    const f = asField(classify(sku, RECORD_LS.predates));
    const offer = fieldOffer(f, true, ins);
    assert.ok(!offer.ok && /before it recorded per-field paths/.test(offer.reason) && /Build the project/.test(offer.reason), JSON.stringify(offer));
  });

  it("no lock at all: nothing is locked, so the carriers are not evidence of a contract", () => {
    assert.strictEqual(classify(sku, RECORD_LS.noLock, { status: "failed" }).kind, "unknown");
    const f = asField(classify(sku, RECORD_LS.noLock, { status: "ok", boundary: { wire: true, store: [] } }));
    assert.deepStrictEqual(f.where, ["wire"]);
    assert.strictEqual(f.lockRecordsField, false);
    const offer = fieldOffer(f, true, ins);
    assert.ok(!offer.ok && /There is no bynk\.schema\.lock/.test(offer.reason) && !/newer bynk/.test(offer.reason), JSON.stringify(offer));
    const unreadable = asField(classify(sku, { ...RECORD_LS.noLock, lock: "unreadable" }, { status: "ok", boundary: { wire: true, store: [] } }));
    const un = fieldOffer(unreadable, true, ins);
    assert.ok(!un.ok && /does not parse/.test(un.reason), JSON.stringify(un));
  });

  it("an older kind (store, event or nested field) with no carriers is never the clause for a record field", () => {
    for (const kind of ["storeField", "eventField", "nestedField"]) {
      const f = asField(classify(sku, { lock: "read", recorded: true, kind, name: "sku", renamedFrom: [] }, { status: "ok", boundary: { wire: true, store: [] } }));
      assert.strictEqual(f.lockRecordsField, false, kind);
      assert.ok(!fieldOffer(f, true, ins).ok, kind);
    }
  });

  it("a self-contradicting reply still gets a usable reason", () => {
    const raw = { lock: "read", recorded: false, kind: "recordField", renamedFrom: [], carriers: [{ entry: "a.B", kind: "agent", path: "x.sku", recorded: true, replaceable: true }] };
    const offer = fieldOffer(asField(classify(sku, raw)), true, ins);
    assert.ok(!offer.ok && /^The language server did not confirm/.test(offer.reason) && !/ at ;/.test(offer.reason), JSON.stringify(offer));
  });

  it("a carrier beneath a map key can never be recorded: warn-only, saying so", () => {
    const raw = {
      lock: "read",
      recorded: false,
      kind: "recordField",
      renamedFrom: [],
      carriers: [{ entry: "shop.cart.Cart", kind: "agent", path: "byKey#0.sku", recorded: false, replaceable: false }],
    };
    const offer = fieldOffer(asField(classify(sku, raw)), true, ins);
    assert.ok(!offer.ok && /beneath a map key/.test(offer.reason) && /byKey#0\.sku/.test(offer.reason), JSON.stringify(offer));
  });

  it("fails closed on an answer that contradicts itself", () => {
    const carrier = (over: object) => ({ entry: "shop.cart.Cart", kind: "agent", path: "lines#1.sku", recorded: true, replaceable: true, ...over });
    const base = { lock: "read", kind: "recordField", name: "sku", renamedFrom: [] };
    // Top-level recorded, but a carrier says not.
    assert.strictEqual(recordFieldRecorded(answer({ ...base, recorded: true, carriers: [carrier({}), carrier({ recorded: false })] })), false);
    // Top-level recorded, but a carrier cannot be replaced.
    assert.strictEqual(recordFieldRecorded(answer({ ...base, recorded: true, carriers: [carrier({ replaceable: false })] })), false);
    // Top-level recorded with no carriers at all.
    assert.strictEqual(recordFieldRecorded(answer({ ...base, recorded: true })), false);
    assert.strictEqual(recordFieldRecorded(answer({ ...base, recorded: true, carriers: [] })), false);
    // Carriers recorded, but the server's own flag says not.
    assert.strictEqual(recordFieldRecorded(answer({ ...base, recorded: false, carriers: [carrier({})] })), false);
    // Another kind, or an unreadable lock.
    assert.strictEqual(recordFieldRecorded(answer({ ...base, kind: "eventField", recorded: true, carriers: [carrier({})] })), false);
    assert.strictEqual(recordFieldRecorded(answer({ ...base, lock: "unreadable", recorded: true, carriers: [carrier({})] })), false);
    assert.strictEqual(recordFieldRecorded(null), false);
    assert.strictEqual(recordFieldRecorded(answer({ ...base, recorded: true, carriers: [carrier({})] })), true);
    function answer(raw: unknown) {
      const r = readLockedSymbol(raw);
      assert.ok(r.status === "answered" && r.answer);
      return r.answer;
    }
  });

  it("the carriers stand when typeModel cannot say", () => {
    const f = asField(classify(sku, RECORD_LS.recorded, { status: "failed" }));
    assert.deepStrictEqual(f.where, ["locked"]);
    assert.deepStrictEqual(fieldOffer(f, true, ins), { ok: true });
  });

  it("a record no locked entry reaches (null) or a server that does not answer by position: warn-only, never a clause", () => {
    assert.strictEqual(classify(note, null, { status: "ok", boundary: { wire: false, store: [] } }).kind, "plain");
    const wire = asField(classify(sku, null, { status: "ok", boundary: { wire: true, store: [] } }));
    assert.strictEqual(wire.lockRecordsField, false);
    const offer = fieldOffer(wire, true, ins);
    assert.ok(!offer.ok && /no locked event or agent carries this type, or the server needs a newer bynk/.test(offer.reason) && /#4981/.test(offer.reason), JSON.stringify(offer));
    assert.deepStrictEqual(modalSpec(wire, offer, "stock")!.items.map((i) => i.title), ["Cancel", "Rename anyway"]);
  });
});
