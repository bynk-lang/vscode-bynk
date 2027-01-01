// The shared `bynk` CLI runner (#2094): one place that spawns the driver with
// the extension's settings applied, so every editor command that drives the CLI
// (`bynk dev`, and the deploy, doctor and coverage commands built on it) resolves
// `bynk` the same way, finds the project the same way, and
// stops a process tree the same way.
//
// Two shapes: `runBynk` for a one-shot command whose output is read once it
// exits (a `--format json` document, `--format short` diagnostics), and
// `spawnBynk` for a long-running one whose output is streamed (`bynk dev`).

import { ChildProcess } from "node:child_process";
import * as vscode from "vscode";

import { contextNames } from "./devEvents";
import { killTree, OutputSink, spawnTree } from "./proc";
import { MISSING_CWD } from "./procCore";
import { activeProjectRoot } from "./projectRoots";
import { bynkPath } from "./tasks";

/** The names `extract` finds in the project's `.bynk` sources, sorted. With
 *  `preferOpen`, a file that is open in the editor is read from the editor, so
 *  an unsaved declaration counts. */
export async function projectNames(
  root: vscode.Uri,
  extract: (source: string) => string[],
  preferOpen = false,
): Promise<string[]> {
  const files = await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, "**/*.bynk"),
    "**/{node_modules,.bynk}/**",
  );
  const names = new Set<string>();
  for (const file of files) {
    try {
      const open = preferOpen ? vscode.workspace.textDocuments.find((d) => d.uri.toString() === file.toString()) : undefined;
      const text = open ? open.getText() : new TextDecoder().decode(await vscode.workspace.fs.readFile(file));
      for (const n of extract(text)) names.add(n);
    } catch {
      /* unreadable: skip */
    }
  }
  return [...names].sort();
}

/** The contexts the project's `.bynk` sources declare, sorted: what a
 *  `--context` picker offers. */
export function projectContexts(root: vscode.Uri): Promise<string[]> {
  return projectNames(root, contextNames);
}

/** The environment a `bynk` child runs with: the extension host's. The
 *  deprecated `bynk.compilerPath` is not passed on as `BYNK_BYNKC`: `bynk`
 *  compiles in-process since v0.510.34 and ignores it. */
export function bynkEnv(): NodeJS.ProcessEnv {
  return { ...process.env };
}

/** A finished one-shot `bynk` run. `code` is `null` when it died of a signal. */
export interface BynkResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Thrown when `bynk` itself could not be started (not on PATH, a bad
 *  `bynk.bynkPath`): the failure the Doctor cannot diagnose, because it runs
 *  through `bynk` too. */
export class BynkNotFoundError extends Error {
  constructor(readonly command: string, cause: unknown) {
    super(
      `could not run \`${command}\` (${String(cause)}). Install the Bynk toolchain, ` +
        "or point the `bynk.bynkPath` setting at the `bynk` executable.",
    );
  }
}

/** Run `bynk <args>` in `cwd` to completion and collect its output. A non-zero
 *  exit resolves normally (many commands use it for "found problems"); only a
 *  failure to start rejects: with a `BynkNotFoundError`, or, when `cwd` no longer
 *  exists, with an error coded `BYNK_MISSING_CWD` naming it. Cancelling the token
 *  stops the process tree. */
export function runBynk(
  args: string[],
  cwd: string,
  token?: vscode.CancellationToken,
  /** Text written to the child's stdin (then closed): `--sources-stdin`'s
   *  unsaved buffers. Without it stdin is ignored. */
  stdin?: string,
  /** Added to the child's environment. */
  env?: Record<string, string>,
): Promise<BynkResult> {
  return new Promise((resolve, reject) => {
    const command = bynkPath();
    let child: ChildProcess;
    try {
      child = spawnBynk(args, cwd, { stdin: stdin === undefined ? "ignore" : "pipe", env });
    } catch (e) {
      reject(new BynkNotFoundError(command, e));
      return;
    }
    if (stdin !== undefined) {
      // A child that exits before reading all of it (a bad flag) closes the
      // pipe: that is its exit code's story, not an unhandled `EPIPE`.
      child.stdin?.on("error", () => {});
      child.stdin?.end(stdin);
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr?.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    const sub = token?.onCancellationRequested(() => stopTree(child));
    child.once("error", (e) => {
      sub?.dispose();
      reject((e as { code?: unknown }).code === MISSING_CWD ? e : new BynkNotFoundError(command, e));
    });
    child.once("close", (code) => {
      sub?.dispose();
      resolve({ code, stdout, stderr });
    });
  });
}

/** How long `bynk --version` may take before it counts as unreadable. */
const VERSION_TIMEOUT_MS = 5000;

/** What `bynk --version` prints, or `undefined` when it cannot be run. Bounded: a `bynk` that hangs here
 *  (a wrapper script, a stuck managed binary) must not stop what asks, such as `bynk dev` or a watch of
 *  production, from starting. */
export async function bynkVersionOutput(cwd: string): Promise<string | undefined> {
  const cts = new vscode.CancellationTokenSource();
  const timer = setTimeout(() => cts.cancel(), VERSION_TIMEOUT_MS);
  try {
    const run = await runBynk(["--version"], cwd, cts.token);
    return run.code === 0 ? run.stdout : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    cts.dispose();
  }
}

/** Spawn `bynk <args>` in `cwd` with the extension's settings applied, through
 *  the shared `spawnTree` so `stopTree` reaches everything it starts (`bynk` →
 *  `wrangler` → `workerd`) and its output is always drained. */
export function spawnBynk(
  args: string[],
  cwd: string,
  opts: { stdin?: "ignore" | "pipe"; output?: OutputSink; env?: Record<string, string> } = {},
): ChildProcess {
  return spawnTree(bynkPath(), args, { cwd, ...opts, env: { ...bynkEnv(), ...opts.env } });
}

/** Stop a `spawnBynk` child and its process tree. */
export const stopTree = killTree;

/** The project the user is working in (see `activeProjectRoot`). */
export const findProjectRoot = activeProjectRoot;
