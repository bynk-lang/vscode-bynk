// Run a staged extension (build-esm.mjs or stage-baseline.mjs) in a real VS Code host and exercise its lazy
// paths. Needs a display (xvfb-run) and network the first time (it downloads VS Code).
//   xvfb-run -a node docs/design/esm-spike/host-run.cjs <vscode-version> <stage-dir> <result-dir>
// Writes <result-dir>/result.json. The extension's own `activationEvents` are removed so the runner times
// the first `activate()`; `bynk.executablePath` points nowhere, so no server starts (as in measure-bundle).
const fs = require("fs");
const os = require("os");
const path = require("path");
const [, , version, stageArg, outdir] = process.argv;
// The runner rewrites <stage>/package.json: refuse the repository itself, anything inside it or above it.
const root = path.resolve(__dirname, "../../..");
if (!version || !stageArg || !outdir) { console.error("usage: host-run.cjs <vscode-version> <stage-dir> <result-dir>"); process.exit(2); }
const stage = path.resolve(stageArg);
const within = (r) => r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
if (within(path.relative(root, stage)) || within(path.relative(stage, root))) {
  console.error("stage " + stage + " is the repository, inside it or above it; use the folder build-esm.mjs or stage-baseline.mjs staged elsewhere");
  process.exit(2);
}
const { runTests } = require(path.join(__dirname, "../../../node_modules/@vscode/test-electron"));

fs.mkdirSync(outdir, { recursive: true });
const pkgPath = path.join(stage, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
pkg.activationEvents = [];
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));

const ws = fs.mkdtempSync(path.join(os.tmpdir(), "esm-spike-ws-"));
fs.writeFileSync(path.join(ws, "bynk.toml"), '[project]\nname = "spike"\n');
fs.mkdirSync(path.join(ws, "src"));
fs.writeFileSync(path.join(ws, "src", "a.bynk"), "context spike\n");
fs.writeFileSync(path.join(ws, "ping.bynk-http"), "GET /ping\n");
fs.writeFileSync(path.join(ws, "tour.bynknb"), JSON.stringify({ cells: [] }));
const ud = path.join(outdir, "ud");
fs.rmSync(ud, { recursive: true, force: true });
fs.mkdirSync(path.join(ud, "User"), { recursive: true });
fs.writeFileSync(path.join(ud, "User", "settings.json"), JSON.stringify({ "bynk.executablePath": "/nonexistent/bynk-lsp", "telemetry.telemetryLevel": "off", "workbench.startupEditor": "none", "update.mode": "none" }));
fs.writeFileSync(path.join(outdir, "runner.cjs"), `
const vscode = require("vscode"), fs = require("fs"), path = require("path");
exports.run = async () => {
  const r = { vscodeVersion: vscode.version, node: process.versions.node, electron: process.versions.electron };
  const ext = vscode.extensions.getExtension("bynk-lang.bynk-vscode");
  r.found = !!ext;
  const t0 = performance.now();
  try { await ext.activate(); r.activateMs = Math.round(performance.now() - t0); r.active = ext.isActive; }
  catch (e) { r.activateError = String(e && e.stack || e).slice(0, 600); fs.writeFileSync(${JSON.stringify(path.join(outdir, "result.json"))}, JSON.stringify(r, null, 1)); return; }
  const loaded = () => vscode.commands.executeCommand("bynk._lazyFeatures");
  const wait = async (pred, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await loaded(); if (pred(v)) return v; await new Promise((s) => setTimeout(s, 100)); } return await loaded(); };
  r.afterActivate = await loaded();
  try { await vscode.commands.executeCommand("bynk._watchTests", false); } catch (e) { r.watchTestsError = String(e).slice(0, 300); }
  r.afterTestingCommand = await wait((v) => v.includes("testing"));
  const doc = await vscode.workspace.openTextDocument(path.join(${JSON.stringify(ws)}, "ping.bynk-http"));
  await vscode.window.showTextDocument(doc);
  r.afterScenarioOpen = await wait((v) => v.includes("scenario"));
  try {
    const nb = await vscode.workspace.openNotebookDocument(vscode.Uri.file(path.join(${JSON.stringify(ws)}, "tour.bynknb")));
    await vscode.window.showNotebookDocument(nb);
    r.afterNotebookOpen = await wait((v) => v.includes("notebook"));
  } catch (e) { r.notebookError = String(e).slice(0, 300); }
  const cmds = await vscode.commands.getCommands(true);
  r.bynkCommands = cmds.filter((c) => c.startsWith("bynk.")).length;
  fs.writeFileSync(${JSON.stringify(path.join(outdir, "result.json"))}, JSON.stringify(r, null, 1));
};
`);
runTests({
  version,
  extensionDevelopmentPath: stage,
  extensionTestsPath: path.join(outdir, "runner.cjs"),
  launchArgs: [ws, "--disable-extensions", "--disable-gpu", "--disable-dev-shm-usage", "--no-sandbox", "--user-data-dir=" + ud, "--extensions-dir=" + path.join(outdir, "ex")],
  cachePath: process.env.VSC_CACHE,
}).then(() => console.log("host run finished"), (e) => { console.error("host run failed:", e.message); process.exit(1); });
