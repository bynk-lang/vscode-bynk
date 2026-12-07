// Bynk Test Explorer (v0.59): the surface the integration tests and `testCodeLens.ts` reach through here.
//
// The implementation is split (#333): `testingShell.ts` is what VS Code needs at activation and
// stays in `extension.js`; `testingBody.ts` is built as `out/features/testing.js` and loads on the
// first run, debug, coverage or discovery. This module is neither: it names the API the shell
// exposes and re-exports what the tests import, and `extension.ts` does not import it except as a
// type, so those re-exports do not reach the core bundle.
import type * as vscode from "vscode";

export { applyDocument, placeHandlers, type HandlerLookup, type RunSink } from "./testReport";
export { runBynkcTestStream } from "./testDriver";
export { upsertCase } from "./testTree";

/** The slice — v0.78 — surface the discovered test locations + a change signal so the
 *  Test CodeLens provider (testCodeLens.ts) can place and refresh its lenses. */
export interface TestApi {
  /** Case declarations in `uri` — range + name (suites carry no discovered
   *  location). v0.127: the name feeds the per-case run/debug commands. */
  testCases(uri: vscode.Uri): { range: vscode.Range; name: string }[];
  /** Fires after a discovery settles (the tree may have changed). */
  onDidChangeTests: vscode.Event<void>;
}
