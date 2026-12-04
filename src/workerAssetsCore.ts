// A Worker's static assets as the deploy plan reports them (bynk v0.902.12 and
// later, bynk-lang/bynk#4965; read from v0.902.18). Pure: no
// `vscode`, no Node.
//
// The plan's shape, per context:
//
//   "assets": { "directory": "workers/shop/assets", "files": 12, "bytes": 40960,
//               "action": "create" }       // `action` only for a Worker not yet deployed
//
// A Worker with no assets has NO `assets` key. So an absent key means "none" for a
// new `bynk` and "unknown" for an old one, and a plan cannot say which: the
// diagram draws a line only when the key is present, and never says "no assets".
// `directory` is the project's or the CLI's text: it is shown as text only.

import { formatBytes } from "./workerSizeCore";

export interface WorkerAssets {
  /** Relative to the build output. Untrusted text. */
  directory: string;
  files: number;
  bytes: number;
  /** `create`: every file uploads, because the Worker is not deployed yet. Absent
   *  for a deployed Worker (the plan cannot tell an update from no change). */
  action?: "create";
}

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/** The assets of one context from the plan's `assets` value; `undefined` when it is
 *  absent or malformed (a count that is not a non-negative integer, a missing
 *  directory), so a bad entry draws nothing rather than "0 files". An unknown
 *  `action` is dropped on its own. */
export function parseWorkerAssets(raw: unknown): WorkerAssets | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const o = raw as Record<string, unknown>;
  if (typeof o.directory !== "string" || o.directory === "" || !isCount(o.files) || !isCount(o.bytes)) return undefined;
  return { directory: o.directory, files: o.files, bytes: o.bytes, ...(o.action === "create" ? { action: "create" as const } : {}) };
}

/** `assets: 12 files, 40 KiB, new`: one line, without the directory (see `assetsDetail`). */
export function assetsLine(a: WorkerAssets): string {
  const files = `${a.files} file${a.files === 1 ? "" : "s"}`;
  return `assets: ${files}, ${formatBytes(a.bytes)}${a.action === "create" ? ", new" : ""}`;
}

/** The tooltip: the directory, and what `new` means. */
export function assetsDetail(a: WorkerAssets): string {
  return [`Static assets from ${a.directory}`, ...(a.action === "create" ? ["New Worker: every file uploads."] : [])].join("\n");
}
