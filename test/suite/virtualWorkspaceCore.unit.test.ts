// The virtual-workspace guard's decisions (src/virtualWorkspaceCore.ts, #270).

import * as assert from "assert";

import { allFoldersVirtual, checkTarget, isLocalScheme, targetSchemeOf, UNAVAILABLE_MESSAGE } from "../../src/virtualWorkspaceCore";

describe("virtual workspace guard (unit)", () => {
  it("treats only `file` as local", () => {
    assert.strictEqual(isLocalScheme("file"), true);
    for (const s of ["vscode-vfs", "vscode-remote", "untitled", "github", "memfs", ""]) {
      assert.strictEqual(isLocalScheme(s), false, s);
    }
  });

  it("is virtual only when there are folders and none is local", () => {
    assert.strictEqual(allFoldersVirtual([]), false);
    assert.strictEqual(allFoldersVirtual(["file"]), false);
    assert.strictEqual(allFoldersVirtual(["vscode-vfs"]), true);
    assert.strictEqual(allFoldersVirtual(["vscode-vfs", "github"]), true);
    assert.strictEqual(allFoldersVirtual(["vscode-vfs", "file"]), false);
  });

  describe("checkTarget", () => {
    it("accepts a local target", () => {
      assert.deepStrictEqual(checkTarget("file", ["file"]), { ok: true });
      assert.deepStrictEqual(checkTarget("file", ["file", "vscode-vfs"]), { ok: true });
    });

    it("refuses a virtual target", () => {
      assert.deepStrictEqual(checkTarget("vscode-vfs", ["vscode-vfs"]), { ok: false, message: UNAVAILABLE_MESSAGE });
    });

    it("refuses a virtual target in a mixed workspace", () => {
      assert.deepStrictEqual(checkTarget("vscode-vfs", ["file", "vscode-vfs"]), { ok: false, message: UNAVAILABLE_MESSAGE });
    });

    it("refuses a target of an unknown scheme (fails closed)", () => {
      assert.strictEqual(checkTarget("memfs", ["file"]).ok, false);
      assert.strictEqual(checkTarget("git", ["file"]).ok, false);
    });

    it("decides an editor-internal document (unsaved buffer, notebook cell) by the folders, not its scheme", () => {
      for (const s of ["untitled", "vscode-notebook-cell", "output"]) {
        assert.deepStrictEqual(checkTarget(s, ["file"]), { ok: true }, s);
        assert.deepStrictEqual(checkTarget(s, ["file", "vscode-vfs"]), { ok: true }, s);
        assert.deepStrictEqual(checkTarget(s, ["vscode-vfs"]), { ok: false, message: UNAVAILABLE_MESSAGE }, s);
      }
    });

    it("refuses no target when every folder is virtual", () => {
      assert.deepStrictEqual(checkTarget(undefined, ["vscode-vfs"]), { ok: false, message: UNAVAILABLE_MESSAGE });
      assert.strictEqual(checkTarget(undefined, ["vscode-vfs", "github"]).ok, false);
    });

    it("accepts no target when a local folder, or no folder, is open", () => {
      assert.deepStrictEqual(checkTarget(undefined, ["file"]), { ok: true });
      assert.deepStrictEqual(checkTarget(undefined, ["file", "vscode-vfs"]), { ok: true });
      assert.deepStrictEqual(checkTarget(undefined, []), { ok: true });
    });
  });

  describe("a trace key as a command argument (#224)", () => {
    it("reads as a URI when it is the first string, so the guard would refuse the command", () => {
      for (const key of ["dev:r1", "prod:staging:staging-shop-orders:5d5e"]) {
        const scheme = targetSchemeOf([key]);
        assert.ok(scheme !== undefined && !checkTarget(scheme, []).ok, `${key} is taken for a URI with scheme ${scheme}`);
      }
    });
    it("is not read as one inside an object, which is how `bynk.showRequestTiming` takes it", () => {
      assert.strictEqual(targetSchemeOf([{ id: "dev:r1", compareId: "prod:staging:w:1" }]), undefined);
      assert.ok(checkTarget(targetSchemeOf([{ id: "dev:r1" }]), []).ok);
    });
  });

  describe("targetSchemeOf", () => {
    it("reads the scheme of a Uri argument", () => {
      assert.strictEqual(targetSchemeOf([{ scheme: "vscode-vfs" }]), "vscode-vfs");
      assert.strictEqual(targetSchemeOf([{ scheme: "file" }, "ignored"]), "file");
    });

    it("reads a tree node's or editor context's uri", () => {
      assert.strictEqual(targetSchemeOf([{ uri: { scheme: "vscode-vfs" } }]), "vscode-vfs");
      assert.strictEqual(targetSchemeOf([{ resourceUri: { scheme: "file" } }]), "file");
    });

    it("reads the scheme of a URI string, so a virtual document is refused", () => {
      assert.strictEqual(targetSchemeOf(["vscode-vfs://github/o/r/a.bynk"]), "vscode-vfs");
      assert.strictEqual(checkTarget(targetSchemeOf(["vscode-vfs://github/o/r/a.bynk", 3]), ["file"]).ok, false);
      assert.strictEqual(targetSchemeOf(["github+7b22:/a.bynk"]), "github+7b22");
    });

    it("reads a `file:` string as local", () => {
      assert.strictEqual(targetSchemeOf(["file:///work/a.bynk"]), "file");
      assert.strictEqual(checkTarget(targetSchemeOf(["file:///work/a.bynk"]), ["file", "vscode-vfs"]).ok, true);
    });

    it("reads a Windows drive path as local", () => {
      assert.strictEqual(targetSchemeOf(["c:\\work\\a.bynk"]), "file");
      assert.strictEqual(targetSchemeOf(["C:/work/a.bynk"]), "file");
    });

    it("finds no target in other arguments", () => {
      assert.strictEqual(targetSchemeOf([]), undefined);
      assert.strictEqual(targetSchemeOf(["file"]), undefined);
      assert.strictEqual(targetSchemeOf(["src/a.bynk"]), undefined);
      assert.strictEqual(targetSchemeOf([null]), undefined);
      assert.strictEqual(targetSchemeOf([{ uri: 3 }]), undefined);
    });
  });

  it("names the limitation and the way out", () => {
    assert.match(UNAVAILABLE_MESSAGE, /virtual workspace/);
    assert.match(UNAVAILABLE_MESSAGE, /local folder/);
  });
});
