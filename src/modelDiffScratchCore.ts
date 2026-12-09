// #147, #333: how the client recognises a model-diff scratch checkout and keeps the dependency problems the server reports for it.
// This is the part of "Bynk: Compare Model with…" the core keeps: the client's diagnostics handler (`extension.ts`) drops the
// diagnostics under a scratch checkout, and `scratchProblems` is the one store the model diff body reads them from. The rest of the
// feature is in `modelDiffCore.ts`, which only the model diff body (`features/modelDiff.js`) uses. No `vscode` import.

/** The name every scratch checkout's directory starts with. The language server
 *  publishes diagnostics for the files of a project it analyses, and for this
 *  one it is the checkout's, so the client drops anything under such a
 *  directory (`isModelDiffScratch`) rather than let it reach the Problems panel
 *  and what reads it. */
export const SCRATCH_PREFIX = "bynk-model-diff-";

/** Whether `path` (a file path or a URI's path) lies under a scratch checkout. */
export function isModelDiffScratch(path: string): boolean {
  return path.replace(/\\/g, "/").split("/").some((seg) => seg.startsWith(SCRATCH_PREFIX));
}

/** The diagnostic codes of a project whose dependencies the toolchain could not
 *  read. `bynk` never fetches while compiling or in the editor: it reads the
 *  store `bynk fetch` fills (`$BYNK_HOME`, else `$XDG_CACHE_HOME/bynk`, else
 *  `~/.cache/bynk`, one content-addressed tree per locked checksum), so a
 *  revision whose `bynk.lock` names a tree the store lacks is analysed without
 *  that dependency. */
export const DEPENDENCY_PROBLEM_CODES: ReadonlySet<string> = new Set([
  "bynk.package.not_fetched",
  "bynk.registry.unavailable",
  "bynk.package.lock_invalid",
]);

/** The scratch checkout a path lies under (the directory whose name starts with
 *  `SCRATCH_PREFIX`), or `undefined`. */
export function scratchRoot(path: string): string | undefined {
  const segs = path.replace(/\\/g, "/").split("/");
  const at = segs.findIndex((seg) => seg.startsWith(SCRATCH_PREFIX));
  return at < 0 ? undefined : segs.slice(0, at + 1).join("/");
}

/** The dependency problems the server reports for model-diff checkouts. The
 *  client drops those diagnostics (`isModelDiffScratch`) so they never reach the
 *  Problems panel; this keeps the ones that say a dependency was not fetched, so
 *  the page can say the revision's model is incomplete. */
export class ScratchProblems {
  private readonly byRoot = new Map<string, Set<string>>();

  note(path: string, diagnostics: ReadonlyArray<{ code?: unknown; message: string }>): void {
    const root = scratchRoot(path);
    if (root === undefined) return;
    for (const d of diagnostics) {
      const raw = d.code;
      const code = typeof raw === "object" && raw !== null ? (raw as { value?: unknown }).value : raw;
      if (typeof code !== "string" || !DEPENDENCY_PROBLEM_CODES.has(code)) continue;
      let set = this.byRoot.get(root);
      if (!set) this.byRoot.set(root, (set = new Set()));
      set.add(d.message);
    }
  }

  /** The messages noted for the checkout at `dir` (a path inside the scratch
   *  directory), forgetting them. */
  take(dir: string): string[] {
    const root = scratchRoot(dir.replace(/\\/g, "/") + "/");
    if (root === undefined) return [];
    const found = [...(this.byRoot.get(root) ?? [])];
    this.byRoot.delete(root);
    return found;
  }
}

export const scratchProblems = new ScratchProblems();
