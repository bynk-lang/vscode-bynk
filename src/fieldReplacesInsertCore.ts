// Contract-aware rename, slices 2 and 3 (#227; docs/design/contract-aware-rename.md,
// 4.5): where the ` replaces Old` clause goes on a field declaration, single-line
// or multi-line, or why it cannot be written. Pure: no `vscode` import and no Node
// import. A declaration shape this does not recognise is refused, never guessed:
// the caller then offers **Rename anyway** and **Cancel** only.
//
// Grammar (bynk-syntax, `parse_field_replaces`): the clause comes after the
// field's type and its `where` refinement, and before an `= <init>`; on a `store`
// field, after the annotations (`@ttl(…)`, `@retain(…)`, `@indexed(…)`) too; the
// old name is one identifier.

export type FieldInsertion = { ok: true; offset: number; text: string } | { ok: false; reason: string };

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A span ending in one of these continues on the next line (a binary operator, a
 *  member access, an opening bracket): the declaration is not on this line alone. */
const CONTINUES = /[&|+\-*/<>=!.:(\[{]$/;

/** What may start the line after a field that ends at a newline: a new field
 *  (`name:`), an annotation, a keyword that starts a declaration inside an
 *  agent or a type, or a closing bracket. A `where` starts a continuation of
 *  the refinement instead. Anything else is not certain either way. */
const NEXT_DECL = /^(?:@|[}\])]|(?:store|key|on|fn|let)\b|[A-Za-z_][A-Za-z0-9_]*[ \t]*:)/;
const NEXT_CONTINUES = /^where\b/;

/** The insertion for a field whose name starts at `nameStart` in `text`. The
 *  declaration may span lines: the scan runs across them with the same bracket
 *  depth as on one line, and a field ends at a depth-0 `,` or `}`, or at a newline
 *  at depth 0 when the span so far does not end in an operator and the next line
 *  starts a new field (`NEXT_DECL`) or the text ends. A next line that starts with
 *  `where` continues the refinement. Anything not certain is refused with the
 *  reason, never guessed: a next line of another shape (a leading operator, a
 *  stray token), a type or refinement still open at the end of the text, a block
 *  comment, a string left open on its line, a `where` refinement together with
 *  an `=` initialiser (the refinement's own `=` cannot be told from the
 *  initialiser's), and a clause already there. For a `store` field (`opts.store`)
 *  the clause follows the annotations on the field's line, and an annotation on a
 *  later line is refused. */
export function fieldReplacesInsertion(text: string, nameStart: number, oldName: string, opts: { store?: boolean } = {}): FieldInsertion {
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
  let lastCode = -1; // the offset just after the last character that is code
  let stop = -1;
  let assignment = false;
  // The span's own text without `//` comments, so a comment that mentions
  // `replaces` or `where` cannot change what the span is taken to be.
  let codeBuf = "";
  let codeLen = 0; // `codeBuf`'s length after the last code character
  const spanSoFar = () => codeBuf.slice(0, codeLen);
  for (; i < text.length; i++) {
    const c = text[i];
    const here = i;
    if (c === "\n") {
      codeBuf += c;
      if (depth > 0 || lastCode < 0 || CONTINUES.test(spanSoFar())) continue;
      // Depth 0 and the span is complete as far as this line goes: does the next line start something else?
      let j = i + 1;
      for (;;) {
        while (j < text.length && /[ \t\r\n]/.test(text[j])) j++;
        if (text.startsWith("//", j)) {
          const e = text.indexOf("\n", j);
          if (e < 0) {
            j = text.length;
            break;
          }
          j = e + 1;
          continue;
        }
        break;
      }
      if (j >= text.length) {
        stop = lastCode;
        break;
      }
      const rest = text.slice(j, j + 40);
      if (NEXT_CONTINUES.test(rest)) continue;
      // A `store` field's annotations (`@ttl`, `@indexed`) come before the clause;
      // one on the next line may belong to this field, which is not verified.
      if (opts.store && rest.startsWith("@")) {
        return { ok: false, reason: "an annotation starts the next line, and whether it belongs to this stored field is not certain." };
      }
      if (NEXT_DECL.test(rest)) {
        stop = lastCode;
        break;
      }
      return { ok: false, reason: "the line after the field does not clearly start a new one, so where the type ends is not certain." };
    }
    if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"' && text[i] !== "\n") {
        if (text[i] === "\\") i++;
        i++;
      }
      if (i >= text.length || text[i] === "\n") return { ok: false, reason: "a string is left open at the end of the line." };
      lastCode = i + 1;
      codeBuf += text.slice(here, i + 1);
      codeLen = codeBuf.length;
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      i--; // the newline is handled next
      continue;
    }
    if (c === "/" && text[i + 1] === "*") return { ok: false, reason: "a block comment is in the declaration." };
    if (c === " " || c === "\t" || c === "\r") {
      codeBuf += c;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") {
      depth++;
    } else if (c === ")" || c === "]" || c === "}") {
      if (depth === 0) {
        stop = lastCode;
        break;
      }
      depth--;
    } else if (depth === 0 && c === ",") {
      stop = lastCode;
      break;
    } else if (depth === 0 && c === "=") {
      const next = text[i + 1];
      const prev = text[i - 1];
      if (next === "=" || next === ">") {
        i++; // `==` or `=>`
        lastCode = i + 1;
        codeBuf += text.slice(here, i + 1);
        codeLen = codeBuf.length;
        continue;
      }
      if (prev === "=" || prev === "!" || prev === "<" || prev === ">") {
        // the second half of `==`, or `!=`, `<=`, `>=`
      } else {
        assignment = true;
        stop = lastCode;
        break;
      }
    }
    lastCode = i + 1;
    codeBuf += c;
    codeLen = codeBuf.length;
  }
  if (stop < 0) {
    if (depth > 0) return { ok: false, reason: "the type is left open: it does not close before the text ends." };
    stop = lastCode;
  }
  if (lastCode < 0 || stop <= spanStart) return { ok: false, reason: "the field has no type." };
  // The code of the span, without comments (stop is the end of the last code character).
  const span = spanSoFar();
  if (span.trim() === "") return { ok: false, reason: "the field has no type." };
  if (CONTINUES.test(span)) return { ok: false, reason: "the declaration continues past where it was read." };
  if (/\breplaces\b/.test(span)) return { ok: false, reason: "the field already has a replaces clause." };
  if (assignment && /\bwhere\b/.test(span)) {
    return { ok: false, reason: "a where refinement and an initialiser are in one declaration, so the clause's place is not certain." };
  }
  return { ok: true, offset: stop, text: ` replaces ${oldName}` };
}
