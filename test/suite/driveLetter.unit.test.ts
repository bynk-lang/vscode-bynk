// #220 / #223: the one rule for the case of a Windows drive letter (src/driveLetter.ts).

import * as assert from "assert";

import { lowerDriveLetter } from "../../src/driveLetter";
import { canonicalPath } from "../../src/tailProblemsCore";

describe("lowerDriveLetter", () => {
  it("lowercases a leading drive letter and nothing else", () => {
    assert.strictEqual(lowerDriveLetter("C:\\Work\\A.bynk"), "c:\\Work\\A.bynk");
    assert.strictEqual(lowerDriveLetter("c:/x"), "c:/x");
    assert.strictEqual(lowerDriveLetter("/C:/x"), "/C:/x", "not at the start");
    assert.strictEqual(lowerDriveLetter("CD:/x"), "CD:/x", "two letters are no drive");
    assert.strictEqual(lowerDriveLetter("/home/Work"), "/home/Work");
    assert.strictEqual(lowerDriveLetter(""), "");
  });

  it("is what canonicalPath does on Windows, and only there", () => {
    assert.strictEqual(canonicalPath("C:\\Work\\a.bynk", "win32"), "c:\\Work\\a.bynk");
    assert.strictEqual(canonicalPath("/C:/work", "linux"), "/C:/work");
  });
});
