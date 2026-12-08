// #227, #333 slice 7: the cheap check the rename shell makes before it loads the contract-aware body
// (`renameContract.ts`). The body's first step is a line prefilter over the server's edit; this is that
// prefilter, so the shell and the body cannot drift. No `vscode` import, so it is unit tested.

/** The line prefilter: only a line that could hold an agent class, a `store` field or a `name:` field is
 *  scanned, so a rename of a fn or a type does not scan every use site. `scanDeclaration`
 *  (`renameContractCore.ts`) decides what a line that passes really is; a line that fails is never a
 *  declaration the body acts on, so the shell may forward the server's edit without loading it. */
export const CANDIDATE_LINE = /\bagent\s+[A-Za-z_]|^\s*(?:store\s+)?[A-Za-z_][A-Za-z0-9_]*\s*:/;

/** Whether `lineText` could hold a declaration the contract-aware rename acts on. */
export function isCandidateLine(lineText: string): boolean {
  return CANDIDATE_LINE.test(lineText);
}
