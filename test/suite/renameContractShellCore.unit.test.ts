// #333 slice 7: the cheap check the rename shell makes before it loads the contract-aware body. It must pass every line
// the body could act on (so the body is never skipped for a rename it would have raised a modal for), and fail the lines
// of an ordinary rename (so those load nothing).

import * as assert from "assert";

import { scanDeclaration } from "../../src/renameContractCore";
import { CANDIDATE_LINE, isCandidateLine } from "../../src/renameContractShellCore";

describe("the rename shell's candidate-line check (#333, slice 7)", () => {
  /** Declarations as the body's scan reads them, with the offset of the name being renamed. */
  const DECLARATIONS: { label: string; text: string; name: string }[] = [
    { label: "an agent class", text: "context shop\n\nagent Cart {\n  store items: List<Item>\n}\n", name: "Cart" },
    { label: "a store field", text: "context shop\n\nagent Cart {\n  store items: List<Item>\n}\n", name: "items" },
    { label: "a store field with a refinement", text: "context shop\n\nagent Cart {\n  store total: Int where total >= 0\n}\n", name: "total" },
    { label: "an event field", text: "context shop\n\nevent Placed {\n  order: OrderId,\n  total: Int\n}\n", name: "total" },
    { label: "a record field", text: "context shop\n\ntype Line = {\n  sku: String,\n  qty: Int\n}\n", name: "qty" },
    { label: "an agent class with replaces", text: "context shop\n\nagent Basket replaces Cart {\n  store items: List<Item>\n}\n", name: "Basket" },
  ];

  it("a declaration the body does read is never filtered out: the check admits each kind the scan names", () => {
    // The kinds are the scan's own: an agent, a store field, an event field and a record field.
    const kinds = new Set<string>();
    for (const d of DECLARATIONS) {
      const offset = d.text.indexOf(d.name, d.text.indexOf("\n\n"));
      const syntax = scanDeclaration(d.text, offset);
      if (syntax.kind === "other") continue;
      kinds.add(syntax.kind);
      const line = d.text.slice(d.text.lastIndexOf("\n", offset - 1) + 1, d.text.indexOf("\n", offset));
      assert.ok(isCandidateLine(line), `${d.label}: "${line}"`);
    }
    assert.ok(kinds.size >= 3, `the samples reach several declaration kinds (${[...kinds].join(", ")})`);
  });

  it("a rename of a fn, a type, a parameter or a local passes no line, so it loads nothing", () => {
    for (const line of [
      "fn total(items: List<Item>) -> Int {",
      "  let sum = items.fold(0, add)",
      "  return sum + 1",
      "type Money = Int",
      "service Orders {",
      "  on POST /orders (body: NewOrder) -> Order {",
      "context shop",
      "  helper(cart)",
    ]) {
      assert.ok(!isCandidateLine(line), `"${line}" is an ordinary rename`);
    }
  });

  it("the check is the one the body uses", () => {
    assert.ok(CANDIDATE_LINE.test("  agent Cart {"));
    assert.ok(CANDIDATE_LINE.test("  store items: List<Item>"));
    assert.ok(CANDIDATE_LINE.test("  qty: Int,"));
  });
});
