// Contract-aware rename, slice 3 (#227; docs/design/contract-aware-rename.md,
// section 7): the quick fix for `bynk.field.replaces_settled`, the compiler's
// warning that a `store` field's `replaces old` clause is no longer read and can
// be deleted. Pure: no `vscode` import and no Node import.
//
// The diagnostic's range is the old-name identifier after `replaces` (the clause's
// span in `bynk-check`'s `store_renames`). The fix deletes exactly ` replaces old`,
// the clause with its leading whitespace, and nothing else. Anything that is not
// that shape is refused: the fix is not offered rather than guessed.

/** The diagnostic code this fix answers. */
export const REPLACES_SETTLED_CODE = "bynk.field.replaces_settled";
/** The source the language server gives its diagnostics (`bynk-lsp`, observed on
 *  the real server at v0.884.8). */
export const REPLACES_SETTLED_SOURCE = "bynk-lsp";

export type ClauseDeletion = { ok: true; start: number; end: number } | { ok: false; reason: string };

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const WORD = /[A-Za-z0-9_]/;

/** The offsets to delete for a diagnostic whose range is `[identStart, identEnd)`
 *  in `text`: from the whitespace before `replaces` through the end of the old
 *  name. Refused when the range is not an identifier, the word before it is not
 *  `replaces`, `replaces` is not a whole word, or it starts its own line or the
 *  text (so there is no same-line whitespace to take with it). */
export function settledClauseDeletion(text: string, identStart: number, identEnd: number): ClauseDeletion {
  if (identStart < 0 || identEnd > text.length || identStart >= identEnd) return { ok: false, reason: "the range is not in the text." };
  const ident = text.slice(identStart, identEnd);
  if (!IDENT.test(ident)) return { ok: false, reason: "the range is not an identifier." };
  // The identifier must be the whole word (the range is exact).
  if (identStart > 0 && WORD.test(text[identStart - 1])) return { ok: false, reason: "the range starts inside a word." };
  if (identEnd < text.length && WORD.test(text[identEnd])) return { ok: false, reason: "the range ends inside a word." };
  // Back over the whitespace between `replaces` and the name (spaces and tabs).
  let i = identStart;
  while (i > 0 && (text[i - 1] === " " || text[i - 1] === "\t")) i--;
  if (i === identStart) return { ok: false, reason: "there is no space between `replaces` and the name." };
  const kwEnd = i;
  const kwStart = kwEnd - "replaces".length;
  if (kwStart < 0 || text.slice(kwStart, kwEnd) !== "replaces") return { ok: false, reason: "the word before the name is not `replaces`." };
  if (kwStart > 0 && WORD.test(text[kwStart - 1])) return { ok: false, reason: "`replaces` is part of a longer word." };
  // The whitespace before `replaces`, on the same line.
  let start = kwStart;
  while (start > 0 && (text[start - 1] === " " || text[start - 1] === "\t")) start--;
  if (start === kwStart) return { ok: false, reason: "`replaces` is not set off from the type before it." };
  if (start === 0 || text[start - 1] === "\n") return { ok: false, reason: "`replaces` starts its own line." };
  return { ok: true, start, end: identEnd };
}

/** The diagnostic code as a string, whether the server sent it bare or as the
 *  `{ value, target }` form VS Code keeps for a code with a link. */
export function diagnosticCodeText(code: unknown): string | undefined {
  if (typeof code === "string") return code;
  if (typeof code === "number") return String(code);
  if (code && typeof code === "object" && "value" in code) {
    const v = (code as { value: unknown }).value;
    return typeof v === "string" || typeof v === "number" ? String(v) : undefined;
  }
  return undefined;
}

/** Whether a diagnostic is the one this fix answers: its code and its source. */
export function isSettledDiagnostic(code: unknown, source: string | undefined): boolean {
  return diagnosticCodeText(code) === REPLACES_SETTLED_CODE && source === REPLACES_SETTLED_SOURCE;
}
