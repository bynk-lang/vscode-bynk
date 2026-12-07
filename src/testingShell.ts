// Bynk Test Explorer: the eager shell (#333).
//
// What VS Code needs at activation: the controller (id and label), the run profiles (Run, Run
// against…, Debug, Coverage) with their handlers, and the listeners that ask for discovery. Every
// handler loads `testingBody.ts` (`out/features/testing.js`, through `lazyFeature.ts`) on its first
// call and then hands over, so the Testing view, a run, a debug, coverage and the commands behave
// as they did; a resolve before the body has loaded loads it and then answers. Until then the tree
// is empty, as it was before the first discovery, so the case lookup answers nothing.
//
// Nothing here may import the body's modules other than as a type, or `extension.js` carries them.

import * as vscode from "vscode";

import { lazyFeature } from "./lazyFeature";
import { LAZY_COMMANDS } from "./lazyCommands";
import type { ViewRefresh } from "./viewRefresh";
import type { DriverSupport } from "./testStream";
import type * as TestingBodyModule from "./testingBody";
import type { TestApi } from "./testing";

export function registerTesting(context: vscode.ExtensionContext, hub: ViewRefresh, driverSupport: DriverSupport): TestApi {
  // What a driver understands is learned from its refusals (see `DriverSupport` in testStream.ts),
  // so it is forgotten when the user points the extension at a different binary.
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("bynk.bynkPath")) {
        driverSupport.ndjson = true;
        driverSupport.sets = true;
      }
    }),
  );
  const ctrl = vscode.tests.createTestController("bynk", "Bynk Tests");
  const changed = new vscode.EventEmitter<void>();
  context.subscriptions.push(ctrl, changed);

  let body: TestingBodyModule.TestingBody | undefined;
  // Slice E: the Run profile alone supports a continuous run (DECISION C), which the body decides.
  let runProfile: vscode.TestRunProfile | undefined;
  const feature = lazyFeature<typeof TestingBodyModule>(context, {
    name: "testing",
    label: "Test Explorer",
    commands: LAZY_COMMANDS.testing,
    register: (m) => {
      body = m.registerTestingBody(context, ctrl, changed, hub, driverSupport, () => runProfile!);
    },
  });
  /** Load the body if it has not loaded, then run `use` with it. A failed load was reported. */
  const withBody = async <T>(use: (b: TestingBodyModule.TestingBody) => T): Promise<Awaited<T> | undefined> =>
    (await feature.ensureLoaded()) && body ? await use(body) : undefined;

  runProfile = ctrl.createRunProfile("Run", vscode.TestRunProfileKind.Run, (request, token) => withBody((b) => b.run(request, token)).then(() => undefined), true, undefined, true);
  context.subscriptions.push(runProfile);
  // Slice B: one profile with a quick pick, run-only (the driver refuses `--against` with `--inspect` or `--coverage`).
  context.subscriptions.push(
    ctrl.createRunProfile("Run against…", vscode.TestRunProfileKind.Run, (request, token) => withBody((b) => b.against(request, token)).then(() => undefined), false),
  );
  // v0.72: the headline debug entry (ADR 0104, DECISION C).
  context.subscriptions.push(
    ctrl.createRunProfile("Debug", vscode.TestRunProfileKind.Debug, (request) => void withBody((b) => b.debug(request)), false),
  );
  // #2104: **Run with Coverage**.
  const coverageProfile = ctrl.createRunProfile("Coverage", vscode.TestRunProfileKind.Coverage, (request, token) => withBody((b) => b.coverage(request, token)).then(() => undefined), false);
  coverageProfile.loadDetailedCoverage = async (_run, fc) => (await withBody((b) => b.detailedCoverage(fc))) ?? [];
  context.subscriptions.push(coverageProfile);

  // Seed the tree when the Testing view first resolves its root, and back the Refresh control.
  ctrl.resolveHandler = async (item) => {
    if (item) return;
    await withBody((b) => b.discover());
  };
  ctrl.refreshHandler = async (token) => {
    await withBody((b) => b.discover(token));
  };

  // v0.78: eager discovery, so the test items (and the gutter glyphs and CodeLens) exist whenever a
  // `.bynk` file is on screen. The body debounces and discovers; these only ask.
  const isBynk = (d?: vscode.TextDocument): d is vscode.TextDocument => d?.languageId === "bynk";
  // Discovery compiles files on disk only, so other schemes (untitled, git, notebook cells) must not load the body.
  // After a failed load these triggers stay quiet (each would repeat the error message on every tab switch);
  // the run, debug and refresh handlers still report it.
  let loadFailed = false;
  const schedule = (doc: vscode.TextDocument): void => {
    if (doc.uri.scheme !== "file" || loadFailed) return;
    void feature.ensureLoaded().then((ok) => {
      if (ok && body) body.schedule(doc);
      else loadFailed = true;
    });
  };
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((d) => isBynk(d) && schedule(d)),
    vscode.window.onDidChangeActiveTextEditor((e) => e && isBynk(e.document) && schedule(e.document)),
    vscode.workspace.onDidSaveTextDocument((d) => isBynk(d) && schedule(d)),
  );
  // Discover now if a `.bynk` file is already the active document on activation.
  const activeDoc = vscode.window.activeTextEditor?.document;
  if (isBynk(activeDoc)) schedule(activeDoc);

  return { testCases: (uri) => body?.testCases(uri) ?? [], onDidChangeTests: changed.event };
}
