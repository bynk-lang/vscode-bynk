// #270: virtual workspaces (a folder on a non-`file:` file system, such as GitHub
// Repositories or vscode.dev). Everything that runs `bynk` or `bynk-lsp` needs a
// local folder, so each such command refuses, with one message, instead of failing
// obscurely or spawning a process. These are the pure decisions; the `vscode`
// plumbing is in `virtualWorkspace.ts`.

/** What a refused command tells the user. */
export const UNAVAILABLE_MESSAGE =
  "This Bynk feature runs the `bynk` command-line tool, so it is unavailable in a virtual workspace (such as GitHub Repositories). Open a local folder to use it.";

/** The only scheme `bynk` can run against: a path on the local disk. */
export function isLocalScheme(scheme: string): boolean {
  return scheme === "file";
}

/** Whether the workspace has folders and none of them is local. No folders (an
 *  empty window, a loose file) is not a virtual workspace. */
export function allFoldersVirtual(folderSchemes: readonly string[]): boolean {
  return folderSchemes.length > 0 && folderSchemes.every((s) => !isLocalScheme(s));
}

/** Schemes of editor-internal documents (an unsaved buffer, a notebook cell, output)
 *  that live in no file system, virtual or not. They name no folder, so a command on
 *  one is decided by the workspace's folders like a command with no target. */
const IN_MEMORY_SCHEMES: ReadonlySet<string> = new Set([
  "untitled",
  "vscode-notebook-cell",
  "vscode-notebook-cell-metadata",
  "vscode-notebook-cell-output",
  "output",
  "walkThrough",
  "walkThroughSnippet",
]);

export type GuardResult = { ok: true } | { ok: false; message: string };

/** Whether a command may run. `targetScheme` is the scheme of the document or
 *  folder the command acts on, when it has one. A named target must be local; with
 *  no target the command resolves its own root among the workspace's folders, so it
 *  needs at least one local folder to do so (it fails closed when every folder is
 *  virtual). */
export function checkTarget(targetScheme: string | undefined, folderSchemes: readonly string[]): GuardResult {
  if (targetScheme !== undefined && !IN_MEMORY_SCHEMES.has(targetScheme)) {
    return isLocalScheme(targetScheme) ? { ok: true } : { ok: false, message: UNAVAILABLE_MESSAGE };
  }
  return allFoldersVirtual(folderSchemes) ? { ok: false, message: UNAVAILABLE_MESSAGE } : { ok: true };
}

/** The scheme of the resource a command was invoked on: the first argument when it
 *  is a `Uri` or a URI string, or a tree node or editor context carrying one as `uri` or
 *  `resourceUri`. */
export function targetSchemeOf(args: readonly unknown[]): string | undefined {
  const first = args[0];
  // A URI string (`uri.toString()`, as several commands take): its scheme. A single
  // letter before the colon is a Windows drive (`c:\x`), which is a local path.
  if (typeof first === "string") {
    const m = /^([a-zA-Z][\w+.-]*):/.exec(first);
    if (!m) return undefined;
    return m[1].length === 1 ? "file" : m[1];
  }
  if (typeof first !== "object" || first === null) return undefined;
  const o = first as { scheme?: unknown; uri?: unknown; resourceUri?: unknown };
  if (typeof o.scheme === "string") return o.scheme;
  for (const nested of [o.uri, o.resourceUri]) {
    const s = (nested as { scheme?: unknown } | null | undefined)?.scheme;
    if (typeof s === "string") return s;
  }
  return undefined;
}
