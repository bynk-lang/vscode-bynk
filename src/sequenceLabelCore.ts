// #208: the label of a sequence-diagram message, built from the server's
// structured arguments (`head` and `args`, bynk-lang/bynk#3773, bynk v0.884.8):
// an argument that is simple (an identifier, a literal or a field path) is kept
// as written, a complex one is shown as its parameter name, and one whose
// parameter the server could not resolve as `…`. The full source text stays
// available for the tooltip and the accessible name.
//
// Dependency-free (no `vscode`, no DOM), so it is unit-tested. The server's
// fields are untrusted input: a server older than v0.884.8 sends none, and a
// malformed one is ignored, so the label falls back to today's full `label`
// (fail closed).

/** One argument of a call or constructor, as the server sends it. */
export interface MessageArgument {
  /** The argument's source text. */
  text: string;
  /** The parameter it binds; `null` when the server could not resolve it. */
  param: string | null;
  /** An identifier, a literal or a field path: shown as written. */
  simple: boolean;
}

/** What a message needs for its label; a `Message` satisfies it. `head` and
 *  `args` are `unknown` because they come off the wire and are checked here. */
export interface LabelledMessage {
  label: string;
  head?: unknown;
  args?: unknown;
}

/** Shown in place of a complex argument whose parameter is unknown. */
export const UNRESOLVED = "…";

const MAX_ARGS = 256;
const MAX_TEXT = 100_000;

/** The arguments if `args` is a well-formed list, otherwise `null`. Anything
 *  else (not an array, an entry of the wrong shape, an empty text) is refused
 *  whole: half-trusting a malformed list could mislabel an arrow. */
export function parseArguments(args: unknown): MessageArgument[] | null {
  if (!Array.isArray(args) || args.length > MAX_ARGS) return null;
  const out: MessageArgument[] = [];
  for (const a of args as unknown[]) {
    const e = a as { text?: unknown; param?: unknown; simple?: unknown } | null | undefined;
    if (typeof e !== "object" || e === null) return null;
    if (typeof e.text !== "string" || e.text === "" || e.text.length > MAX_TEXT) return null;
    if (typeof e.simple !== "boolean") return null;
    // `param` is `null` when unresolved; absent counts as unresolved too.
    if (e.param !== undefined && e.param !== null && (typeof e.param !== "string" || e.param === "")) return null;
    out.push({ text: e.text, param: e.param ?? null, simple: e.simple });
  }
  return out;
}

/** What one argument contributes to the short label. */
export function shortArgument(arg: MessageArgument, before = ""): string {
  if (arg.simple) return arg.text;
  // A record field's name is already written before its value (`y: f(2)`):
  // repeating it (`y: y`) would pass for real source, so mark the cut instead.
  if (arg.param && new RegExp(`(^|[^\\w$])${escapeRegExp(arg.param)}\\s*:\\s*$`).test(before)) return UNRESOLVED;
  return arg.param ?? UNRESOLVED;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Rewrite `label` with each argument as it is shown short, or `null` when the
 *  label is not `…head…argument…argument…` as the arguments say. The arguments
 *  are found in order from the head on, so a receiver before the head
 *  (`Monitor(t.name).history(since)`) and the punctuation between arguments
 *  (`, ` for a call, `: ` for a record's fields) are kept as the server wrote
 *  them. */
function shorten(label: string, head: string, args: MessageArgument[]): string | null {
  for (let at = label.indexOf(head); at >= 0; at = label.indexOf(head, at + 1)) {
    let cursor = at + head.length;
    let out = label.slice(0, cursor);
    let ok = true;
    for (const arg of args) {
      const found = label.indexOf(arg.text, cursor);
      if (found < 0) {
        ok = false;
        break;
      }
      const between = label.slice(cursor, found);
      out += between + shortArgument(arg, out + between);
      cursor = found + arg.text.length;
    }
    // Only closing punctuation may follow the last argument.
    if (ok && /^[\s)}\]]*$/.test(label.slice(cursor))) return out + label.slice(cursor);
  }
  return null;
}

/** The label to draw for `m`: its source text when `full`, or the server sent
 *  no (or malformed) arguments; otherwise the short form. */
export function messageLabel(m: LabelledMessage, full: boolean): string {
  if (full) return m.label;
  const head = m.head;
  if (typeof head !== "string" || head === "") return m.label;
  const args = parseArguments(m.args);
  if (!args || args.length === 0) return m.label;
  return shorten(m.label, head, args) ?? m.label;
}

/** Whether any of `messages` has a short label different from its source, so
 *  that the full-labels toggle has something to switch. */
export function hasShortLabels(messages: readonly LabelledMessage[]): boolean {
  return messages.some((m) => messageLabel(m, false) !== m.label);
}
