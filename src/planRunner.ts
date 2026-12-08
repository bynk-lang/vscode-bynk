// #333 slice 3: every deploy plan and revert dry run goes through here, one at a time, and leaves
// `bynk.schema.lock` as it found it. In the core because the deploy body, the deployment diagram and
// Revert are separate bundles and share this state (the queue, the running count); a copy in each would
// let two plans overlap.

import * as vscode from "vscode";

import { type BynkResult, runBynk } from "./cli";
import { isOwnLockEvent, SerialQueue } from "./planQueueCore";

const SCHEMA_LOCK = "bynk.schema.lock";

/** Every plan runs through here, one at a time (see `SerialQueue`). */
const planQueue = new SerialQueue();
let plansRunning = 0;
let lastPlanEnded = 0;

/** Run `task` when no plan is running, and let none start until it is done (#222):
 *  a real revert rewrites the ledger and may touch `bynk.schema.lock`, and a plan's
 *  snapshot must not be put back over it. */
export function runExclusiveWithPlans<T>(task: () => Promise<T>): Promise<T> {
  return planQueue.run(task);
}

/** Whether a change to `bynk.schema.lock` now is the echo of a plan run. */
export function isPlanLockEvent(now = Date.now()): boolean {
  return isOwnLockEvent(now, plansRunning > 0, lastPlanEnded);
}

/** Whether a terminal the extension opened to deploy or build is open: it may be
 *  rewriting the lock for real, and a stale snapshot must not be put over that. */
function deployTerminalOpen(): boolean {
  return vscode.window.terminals.some((t) => /^Bynk (Deploy|Dev)\b/.test(t.name));
}

/** Run the deploy plan (`bynk deploy --dry-run --format json`) and leave
 *  `bynk.schema.lock` as it found it. The driver records the build's schema there
 *  even on a dry run and even when it then refuses (bynk v0.639.1); a preview
 *  must not leave a committed file changed. */
export function runPlanReadOnly(
  root: vscode.Uri,
  args: string[],
  token?: vscode.CancellationToken,
): Promise<BynkResult> {
  return planQueue.run(async () => {
    plansRunning++;
    try {
      return await runPlanOnce(root, args, token);
    } finally {
      plansRunning--;
      lastPlanEnded = Date.now();
    }
  });
}

async function runPlanOnce(root: vscode.Uri, args: string[], token?: vscode.CancellationToken): Promise<BynkResult> {
  const lock = vscode.Uri.joinPath(root, SCHEMA_LOCK);
  let before: Uint8Array | undefined;
  try {
    before = await vscode.workspace.fs.readFile(lock);
  } catch {
    before = undefined; // none yet: there is nothing to put back
  }
  try {
    return await runBynk(args, root.fsPath, token);
  } finally {
    try {
      const after = await vscode.workspace.fs.readFile(lock).then(
        (b) => b,
        () => undefined,
      );
      // Byte for byte, and only a file that existed before: a lock the run
      // creates is the driver's, and is left alone. Not while a deploy or dev
      // terminal is open: it may have rewritten the lock for real, and the
      // snapshot would undo that.
      if (!deployTerminalOpen() && before !== undefined && (after === undefined || !sameBytes(before, after))) {
        await vscode.workspace.fs.writeFile(lock, before);
      }
    } catch {
      /* best effort: the lock is the driver's to rewrite on the next build */
    }
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
