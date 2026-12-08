// Question 1 and 2 of the spike, on tiny extensions (no Bynk code): can the extension host load an ES module
// as `main`, and does `import()` work from it and from a CommonJS stub?
//   xvfb-run -a node docs/design/esm-spike/probes/run-probes.cjs <vscode-version> <result-dir>
// a  "type": "module", main ext.js          import * as vscode
// b  main ext.mjs, no "type"                import * as vscode
// c  main ext.mjs                           import vscode (default)  -> expected to fail: no default export
// d  CommonJS stub that import()s an ESM core, which import()s an ESM "feature"
// e  CommonJS that require()s an ES module (Node's require(esm))
// f  ESM core + ESM "feature" sharing a module: one instance, and the same `vscode` namespace
const path = require("path");
const fs = require("fs");
const { runTests } = require(path.join(__dirname, "../../../../node_modules/@vscode/test-electron"));
const [, , version, outdir] = process.argv;
fs.mkdirSync(outdir, { recursive: true });
const exts = ["a", "b", "c", "d", "e", "f"].map((n) => path.join(__dirname, n));
runTests({
  version,
  extensionDevelopmentPath: exts,
  extensionTestsPath: path.join(__dirname, "runner.cjs"),
  launchArgs: ["--no-sandbox", "--disable-gpu", "--disable-extensions", "--user-data-dir=" + path.join(outdir, "ud"), "--extensions-dir=" + path.join(outdir, "ex")],
  extensionTestsEnv: { PROBE_OUT: outdir },
  cachePath: process.env.VSC_CACHE,
}).then(() => console.log("probes finished: see " + outdir), (e) => { console.error(e.message); process.exit(1); });
