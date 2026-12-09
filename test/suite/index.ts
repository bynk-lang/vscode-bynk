import * as fs from "fs";
import * as path from "path";

import { glob } from "glob";
import Mocha from "mocha";

// The extension-host entry point: discover and run every compiled `*.test.js`
// spec under this directory with Mocha. Invoked by @vscode/test-electron via
// `extensionTestsPath` (see test/runTest.ts).
export async function run(): Promise<void> {
  // #2353: tell the launcher the host came up, so it retries only a window that
  // never did (see test/runTest.ts).
  const marker = process.env.BYNK_TEST_STARTED_MARKER;
  if (marker) fs.writeFileSync(marker, "");
  // BYNK_TEST_GREP narrows a local run to the tests whose title matches (Mocha's
  // `grep`); unset, every test runs, as in CI.
  const mocha = new Mocha({ ui: "bdd", color: true, timeout: 60_000, grep: process.env.BYNK_TEST_GREP || undefined });
  const testsRoot = __dirname;

  // Sort by name so the run order never depends on the order glob happens to return
  // (it changed between glob 14 and 15): tests must not rely on another file's leftovers.
  const files = (await glob("**/*.test.js", { cwd: testsRoot })).sort();
  // #326: the tests of what a lazily loaded feature does as the first thing to touch it
  // (`*.first_use.test.js`) run before the rest, which load those features.
  const firstUse = (f: string): number => (/\.first_use\.test\.js$/.test(f) ? 0 : 1);
  for (const file of [...files].sort((a, b) => firstUse(a) - firstUse(b))) {
    mocha.addFile(path.resolve(testsRoot, file));
  }

  await new Promise<void>((resolve, reject) => {
    try {
      mocha.run((failures) => {
        if (failures > 0) {
          reject(new Error(`${failures} test(s) failed.`));
        } else {
          resolve();
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}
