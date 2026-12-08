// #333 slice 2: the Project view's shell answers from its body once loaded, loads it on
// the first call into the model, and is an empty tree (not an error) when it cannot load.

import * as assert from "assert";

import { DeferredTree, LOCKED_SHAPE_SCHEME, refreshNeedsBody } from "../../src/projectTreeShellCore";

interface Body {
  getChildren(node?: string): string[];
  getTreeItem(node: string): string;
}

const body = (): Body & { calls: (string | undefined)[] } => {
  const calls: (string | undefined)[] = [];
  return { calls, getChildren: (n) => (calls.push(n), n ? [`${n}/child`] : ["root"]), getTreeItem: (n) => `item:${n}` };
};

describe("DeferredTree (#333 slice 2)", () => {
  it("loads nothing until the first call into the model, then loads once", async () => {
    let loads = 0;
    const b = body();
    const tree: DeferredTree<string, string> = new DeferredTree(
      async () => {
        loads++;
        tree.bind(b);
        return true;
      },
      () => "placeholder",
    );
    assert.strictEqual(loads, 0, "constructing it loads nothing");
    assert.strictEqual(tree.isBound, false);
    assert.deepStrictEqual(await tree.children(), ["root"]);
    assert.deepStrictEqual(await tree.children("a"), ["a/child"]);
    assert.strictEqual(loads, 1);
    assert.strictEqual(tree.isBound, true);
    assert.deepStrictEqual(b.calls, [undefined, "a"], "the body answered both");
  });

  it("answers an item from the body, and a placeholder before there is one", async () => {
    const tree = new DeferredTree<string, string>(async () => true, () => "placeholder");
    assert.strictEqual(tree.item("x"), "placeholder");
    tree.bind(body());
    assert.strictEqual(tree.item("x"), "item:x");
  });

  it("fails closed: a body that cannot load is an empty tree, and the next call tries again", async () => {
    let ok = false;
    let attempts = 0;
    const b = body();
    const tree: DeferredTree<string, string> = new DeferredTree(
      async () => {
        attempts++;
        if (!ok) return false;
        tree.bind(b);
        return true;
      },
      () => "placeholder",
    );
    assert.deepStrictEqual(await tree.children(), []);
    assert.deepStrictEqual(await tree.children("a"), []);
    assert.strictEqual(attempts, 2);
    assert.strictEqual(tree.isBound, false);
    ok = true;
    assert.deepStrictEqual(await tree.children(), ["root"]);
  });

  it("is empty when the loader says it loaded but never bound a body", async () => {
    const tree = new DeferredTree<string, string>(async () => true, () => "placeholder");
    assert.deepStrictEqual(await tree.children(), []);
  });
});

describe("refreshNeedsBody (#333 slice 2)", () => {
  it("loads a body that is not loaded, only where a schema lock exists", () => {
    assert.strictEqual(refreshNeedsBody({ bound: false, hasSchemaLock: true }), true);
    assert.strictEqual(refreshNeedsBody({ bound: false, hasSchemaLock: false }), false);
  });
  it("has nothing to load once the body is loaded", () => {
    assert.strictEqual(refreshNeedsBody({ bound: true, hasSchemaLock: true }), false);
  });
});

describe("the stored-shape scheme", () => {
  it("is the scheme the documents have always had", () => {
    assert.strictEqual(LOCKED_SHAPE_SCHEME, "bynk-locked-shape");
  });
});
