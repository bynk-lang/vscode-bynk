// Contract-aware rename, slice 2 (#227; docs/design/contract-aware-rename.md,
// 4.5): where the ` replaces Old` clause goes on a single-line field
// declaration, or why it cannot be written. Pure: no `vscode` import and no Node
// import. A declaration shape this does not recognise is refused, never guessed:
// the caller then offers **Rename anyway** and **Cancel** only.
//
// Grammar (bynk-syntax at v0.884.8, `parse_field_replaces`): the clause comes
// after the field's type and its `where` refinement, and before an `= <init>`;
// the old name is one identifier.

export type FieldInsertion = { ok: true; offset: number; text: string } | { ok: false; reason: string };

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A span ending in one of these continues on the next line (a binary operator, a
 *  member access, an opening bracket): the declaration is not on this line alone. */
const CONTINUES = /[&|+\-*/<>=!.:(\[{]$/;

/** The insertion for a field whose name starts at `nameStart` in `text`.
 *  Single-line declarations only: a type or refinement left open at the end of the
 *  line, a trailing operator, a block comment, a `where` refinement together with
 *  an `=` initialiser (the refinement's own `=` cannot be told from the
 *  initialiser's), or a clause already there are all refused with the reason. */
export function fieldReplacesInsertion(text: string, nameStart: number, oldName: string): FieldInsertion {
  if (!IDENT.test(oldName)) return { ok: false, reason: "the old name is not a plain identifier." };
  const lineEnd = (() => {
    const i = text.indexOf("\n", nameStart);
    return i < 0 ? text.length : i;
  })();
  let i = nameStart;
  while (i < lineEnd && /[A-Za-z0-9_]/.test(text[i])) i++;
  while (i < lineEnd && /[ \t]/.test(text[i])) i++;
  if (text[i] !== ":") return { ok: false, reason: "the declaration is not a `name: Type` field." };
  i++;
  const spanStart = i;
  let depth = 0;
  let stop = lineEnd;
  let assignment = false;
  for (; i < lineEnd; i++) {
    const c = text[i];
    if (c === '"') {
      i++;
      while (i < lineEnd && text[i] !== '"') {
        if (text[i] === "\\") i++;
        i++;
      }
      if (i >= lineEnd) return { ok: false, reason: "a string is left open at the end of the line." };
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      stop = i;
      break;
    }
    if (c === "/" && text[i + 1] === "*") return { ok: false, reason: "a block comment is in the declaration." };
    if (c === "(" || c === "[" || c === "{") {
      depth++;
    } else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) {
        stop = i;
        break;
      }
      depth--;
    } else if (depth === 0 && c === ",") {
      stop = i;
      break;
    } else if (depth === 0 && c === "=") {
      const next = text[i + 1];
      const prev = text[i - 1];
      if (next === "=" || next === ">") {
        i++; // `==` or `=>`
      } else if (prev === "=" || prev === "!" || prev === "<" || prev === ">") {
        // the second half of `==`, or `!=`, `<=`, `>=`
      } else {
        assignment = true;
        stop = i;
        break;
      }
    }
  }
  if (depth > 0) return { ok: false, reason: "the type is not closed on this line (a multi-line declaration)." };
  const span = text.slice(spanStart, stop).replace(/\s+$/, "");
  if (span.trim() === "") return { ok: false, reason: "the field has no type on this line." };
  if (CONTINUES.test(span)) return { ok: false, reason: "the declaration continues on the next line." };
  if (/\breplaces\b/.test(span)) return { ok: false, reason: "the field already has a replaces clause." };
  if (assignment && /\bwhere\b/.test(span)) {
    return { ok: false, reason: "a where refinement and an initialiser are on one line, so the clause's place is not certain." };
  }
  return { ok: true, offset: spanStart + span.length, text: ` replaces ${oldName}` };
}
