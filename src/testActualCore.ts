// The tested value of a failed `expect <subject> is …` (bynk-lang/bynk#3980), as a
// case record carries it in `bynk test --format json`. No `vscode` import.

/** The case's `actual` text, whole. Defensive: only a non-empty string counts. A
 *  record from a toolchain that predates the field, or one whose `actual` has any
 *  other type, yields `undefined`, and the failure message stays as it was. */
export function actualOf(c: { actual?: unknown }): string | undefined {
  return typeof c.actual === "string" && c.actual.length > 0 ? c.actual : undefined;
}
