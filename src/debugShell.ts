// #333 slice 4: what stays eager of Bynk debugging (v0.72, ADR 0104). VS Code asks for a debug
// configuration provider for the `bynk` type when a session starts (F5, `launch.json`, the Test Explorer's
// Debug profile) and for a tracker factory for every debug session of any type. Both are shells here:
// the provider's first call loads the body (`debug.ts`, part of `out/features/devServer.js`, which shares
// the `bynk dev` decision with the dev server) and answers from it; the tracker factory answers `undefined`
// for any session that is not Bynk's and, for one that is, from the body, which that session's own
// configuration resolve has already loaded.
//
// `debugBynkTests` is the Test Explorer's way in (it only calls `startDebugging`), so it lives here, and the
// testing body takes it from the core. This module imports the body for its types only.

import * as vscode from "vscode";

export const BYNK_TYPE = "bynk";

/** Which tests a debug run is narrowed to: one case by name, or a set of suites and
 *  cases (a repeatable `--suite` and `--case`, which combine as "and"). */
export interface DebugFilter {
  caseName?: string;
  suites?: string[];
  cases?: string[];
}

/** What the shell asks of the loaded body. */
export interface DebugBody {
  resolveDebugConfiguration(
    folder: vscode.WorkspaceFolder | undefined,
    config: vscode.DebugConfiguration,
  ): Promise<vscode.DebugConfiguration | undefined>;
  /** The tracker of a Bynk-launched session. */
  tracker(session: vscode.DebugSession): vscode.DebugAdapterTracker;
}

/** The `__bynkChild` marker of a session or its nearest Bynk ancestor (the cache key). */
export function bynkKey(session: vscode.DebugSession | undefined): string | undefined {
  for (let s = session; s; s = s.parentSession) {
    const k = (s.configuration as { __bynkChild?: string })?.__bynkChild;
    if (k) return k;
  }
  return undefined;
}

/** A Bynk-launched debug session, or a descendant of one — js-debug spawns a child
 *  session for the debuggee, and only the parent we configured carries the marker. */
export function isBynkSession(session: vscode.DebugSession | undefined): boolean {
  return bynkKey(session) !== undefined;
}

/** Start a Bynk test-debug session at `root`: shells `bynk test --inspect`,
 *  attaches, and a breakpoint in a test body or the code it exercises pauses.
 *  The Test Explorer's Debug profile (testing.ts) routes here via `startDebugging`.
 *  v0.127: an optional `caseName` filters the run to a single case (`--case`) —
 *  the per-case `Debug Test` lens. */
export async function debugBynkTests(filter?: string | DebugFilter): Promise<void> {
  const { caseName, suites, cases } = typeof filter === "string" ? { caseName: filter } : (filter ?? {});
  const several = (suites?.length ?? 0) + (cases?.length ?? 0) > 0;
  await vscode.debug.startDebugging(undefined, {
    type: BYNK_TYPE,
    request: "launch",
    name: caseName
      ? `Debug Bynk test: ${caseName}`
      : several
        ? "Debug selected Bynk tests"
        : "Debug Bynk tests",
    mode: "test",
    caseName,
    suites,
    cases,
  });
}

/** Register the provider and the tracker factory. `load` loads the body (`lazyDevServer`); `bind` is called
 *  by the body's registration, so the tracker has the body once a session of ours exists. */
export function registerDebugShell(context: vscode.ExtensionContext, load: () => Promise<boolean>): (body: DebugBody) => void {
  let body: DebugBody | undefined;
  context.subscriptions.push(
    vscode.debug.registerDebugConfigurationProvider(BYNK_TYPE, {
      resolveDebugConfiguration: async (folder, config) => {
        if (!(await load()) || !body) {
          void vscode.window.showErrorMessage("Bynk debug: the debugger could not be loaded; see the error message.");
          return undefined;
        }
        return body.resolveDebugConfiguration(folder, config);
      },
    }),
    vscode.debug.registerDebugAdapterTrackerFactory("*", {
      // js-debug runs the debuggee in a *child* session (the parent is the one we configured), so match the
      // session or any ancestor carrying our marker; the marker is set by the body's resolve, so it is loaded.
      createDebugAdapterTracker: (session) => (isBynkSession(session) ? body?.tracker(session) : undefined),
    }),
    { dispose: () => (body = undefined) },
  );
  return (next) => {
    body = next;
  };
}
