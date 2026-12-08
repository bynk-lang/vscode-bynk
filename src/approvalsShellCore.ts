// #333 slice 4: the `vscode`-free logic of the approvals' shell (`approvalsShell.ts`): how a driver's
// output says an npm requirement awaits approval. The shell reads it for every `bynk check`, `dev` and
// `deploy` run, so it stays in the core; the listing, the review and the Problems entries are the body's
// (`approveRequirements.ts`, `out/features/approvals.js`).

import { parseShortDiagnostic } from "./cliCore";

/** The code the compile gives a reached adapter's unapproved requirement. */
export const UNAPPROVED_CODE = "bynk.requires.unapproved";

/** Whether `output` — a `bynk check`/`dev`/`deploy` run's text — reports an
 *  unapproved requirement (DECISION B): a `--format short` diagnostic with its
 *  code, or the code named anywhere else (a deploy's failure text). */
export function reportsUnapproved(output: string): boolean {
  if (output.includes(UNAPPROVED_CODE)) return true;
  return output.split(/\r?\n/).some((line) => parseShortDiagnostic(line)?.code === UNAPPROVED_CODE);
}
