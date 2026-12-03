// #2097, #40: which Bynk project a file belongs to — the directory of the
// nearest `bynk.toml` at or above it, bounded by the workspace folder that
// holds the file (see projectRootsCore.ts for the rule and for loose files).
// This is the one root resolver: the project sidebar groups files by it, the
// architecture-model cache keys on it, and everything that runs `bynk` roots
// at it, so a stray manifest in a parent directory is never a project.

import * as vscode from "vscode";

import { isLocalScheme } from "./virtualWorkspaceCore";
import { inWorkspace, isWorkspaceManifest, resolveRoot, RootCache, type RootOptions } from "./projectRootsCore";

// No `node:` import: the web build bundles this module, where there is no home.
function homeDir(): string | undefined {
  const home = typeof process === "undefined" ? undefined : process.env.HOME || process.env.USERPROFILE;
  return home ? vscode.Uri.file(home).path : undefined;
}

const options = (): RootOptions => ({
  home: homeDir(),
  caseInsensitive: typeof process !== "undefined" && process.platform === "win32",
});

const cache = new RootCache<vscode.Uri>();

async function exists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** Whether `dir` is a Bynk workspace root: its `bynk.toml` has a top-level
 *  `workspace` table (`isWorkspaceManifest`). Such a directory groups projects and
 *  is not one, so nothing that runs a project command should root at it. */
export async function isWorkspaceRoot(dir: vscode.Uri): Promise<boolean> {
  try {
    return isWorkspaceManifest(new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(dir, "bynk.toml"))));
  } catch {
    return false;
  }
}

/** The project root (the directory holding the nearest `bynk.toml`, no higher
 *  than the file's workspace folder) for a file, or `undefined`. */
export function projectRootFor(file: vscode.Uri): Promise<vscode.Uri | undefined> {
  const folders = (vscode.workspace.workspaceFolders ?? [])
    .filter((f) => f.uri.scheme === file.scheme && f.uri.authority === file.authority)
    .map((f) => f.uri.path);
  const key = `${file.with({ path: "", query: "", fragment: "" }).toString()}|${folders.join(",")}|${file.path}`;
  const manifest = (dir: vscode.Uri) => exists(vscode.Uri.joinPath(dir, "bynk.toml"));
  return cache.get(
    key,
    () =>
      resolveRoot(file.path, folders, (dir) => manifest(file.with({ path: dir })), options()).then((dir) =>
        dir === undefined ? undefined : file.with({ path: dir, query: "", fragment: "" }),
      ),
    manifest,
  );
}

/** Whether `file` lies in a workspace folder. */
export function inWorkspaceFolder(file: vscode.Uri): boolean {
  return inWorkspace(
    file.path,
    (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === file.scheme).map((f) => f.uri.path),
    options(),
  );
}

/** `projectRootFor`, for what an agent steers (LM tools, `/fix`): a file
 *  outside every workspace folder has no project, loose or not. */
export async function workspaceRootFor(file: vscode.Uri): Promise<vscode.Uri | undefined> {
  return inWorkspaceFolder(file) ? projectRootFor(file) : undefined;
}

/** The project the user is working in: the root of the active `.bynk` file,
 *  else the first workspace folder that is itself a project (not a Bynk
 *  workspace root, which only groups projects). With
 *  `workspaceOnly`, an active file outside the workspace doesn't count. */
export async function activeProjectRoot(workspaceOnly = false): Promise<vscode.Uri | undefined> {
  const active = vscode.window.activeTextEditor?.document;
  if (active?.languageId === "bynk" && active.uri.scheme === "file" && !(workspaceOnly && !inWorkspaceFolder(active.uri))) {
    const root = await projectRootFor(active.uri);
    if (root) return root;
  }
  // A workspace folder that is a Bynk workspace root is not a project: a project
  // command run there is refused, so it is no fallback.
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    // #270: `bynk` runs only on a local folder; a virtual one is never the project.
    if (!isLocalScheme(folder.uri.scheme)) continue;
    if (await exists(vscode.Uri.joinPath(folder.uri, "bynk.toml")) && !(await isWorkspaceRoot(folder.uri))) return folder.uri;
  }
  return undefined;
}

/** Forget cached lookups (a `bynk.toml` was created, deleted or moved). */
export function clearProjectRoots(): void {
  cache.clear();
}

/** Keep the cache honest: a manifest created, deleted or renamed, or a
 *  directory holding one moved, or the workspace folders changing. */
export function watchProjectRoots(context: vscode.ExtensionContext): void {
  const manifests = vscode.workspace.createFileSystemWatcher("**/bynk.toml");
  context.subscriptions.push(
    manifests,
    manifests.onDidCreate(clearProjectRoots),
    manifests.onDidDelete(clearProjectRoots),
    vscode.workspace.onDidCreateFiles(clearProjectRoots),
    vscode.workspace.onDidDeleteFiles(clearProjectRoots),
    vscode.workspace.onDidRenameFiles(clearProjectRoots),
    vscode.workspace.onDidChangeWorkspaceFolders(clearProjectRoots),
  );
}
