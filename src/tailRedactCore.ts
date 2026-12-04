// #223/#224 slice 0 (docs/design/production-observability.md, P4 and P6): what is done to
// Worker-authored text before the extension keeps or shows any of it. A production
// exception's `message`, its `name` and a frame's text are free text the Worker's author
// (or whoever can make the Worker echo input) wrote; only the route is redacted by bynk.
// No `vscode` import, so the unit tests compile against it directly.
//
// Redaction is best effort and says so in the UI: a message can carry anything. These
// functions are total and never throw.

/** The longest message kept, in characters (P6). */
export const MAX_MESSAGE_CHARS = 300;
/** The longest frame kept, in characters. */
export const MAX_FRAME_CHARS = 300;
/** Frames kept per exception. */
export const MAX_FRAMES = 30;
/** A name is shown in a diagnostic only when it is identifier-shaped (P4). */
export const SAFE_NAME = /^[A-Za-z_$][\w$]{0,63}$/;

/** Input beyond this is cut before any pattern runs: nothing kept is longer than
 *  `MAX_MESSAGE_CHARS`, and it keeps the patterns' work bounded on a hostile string. The cut is
 *  taken back to the last whitespace (see `capInput`), so it never leaves half a secret. */
const INPUT_CAP = 4096;

/** `text` cut to `INPUT_CAP` characters at a word boundary. A secret that crossed the cap would
 *  otherwise be left as a fragment below the patterns' thresholds (a 5-digit stub of a card, a
 *  20-character stub of a token) and could be shown when the text before it collapsed under
 *  redaction. With no whitespace at all in the kept part, the whole thing is one run, which
 *  redaction would have made a placeholder anyway. */
function capInput(text: string): string {
  if (text.length <= INPUT_CAP) return text;
  const cut = text.slice(0, INPUT_CAP);
  let end = cut.length;
  while (end > 0 && !/\s/.test(cut[end - 1])) end--;
  return end === 0 ? "‹token›" : cut.slice(0, end);
}

export type MessageMode = "redacted" | "hidden";

/** Control characters (newlines and tabs become one space, the rest vanish), so a
 *  message is one line and cannot carry terminal or bidirectional-override tricks. */
export function stripControl(text: string): string {
  return text.replace(LINE_BREAKS, " ").replace(CONTROL, "");
}

// Built from strings: the compiled output would otherwise carry a literal U+2028 inside a
// regular expression literal, which is not valid JavaScript.
const LINE_BREAKS = new RegExp("[\\r\\n\\t\\u2028\\u2029]+", "g");
// C0, DEL, C1, and the bidirectional controls and zero-width characters.
const CONTROL = new RegExp(
  "[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff]",
  "g",
);

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** Three dot-separated base64url parts: a JWT, or something shaped like one. */
const JWT = /\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
/** A hex or base64(url) run of 24 or more characters: a key, a hash, a token. */
const LONG_TOKEN = /[A-Za-z0-9+/_=-]{24,}/g;
const DIGITS = /\d{6,}/g;

/** `text` with email-shaped strings, UUIDs, JWT-shaped tokens, long hex or base64 runs and
 *  runs of six or more digits replaced by a placeholder. Order matters: an email and a UUID
 *  go before the long-run pattern would swallow part of them. */
export function redactPatterns(text: string): string {
  return text
    .replace(EMAIL, "‹email›")
    .replace(UUID, "‹id›")
    .replace(JWT, "‹token›")
    .replace(LONG_TOKEN, "‹token›")
    .replace(DIGITS, "‹number›");
}

/** At most `max` characters, never splitting a surrogate pair (an emoji at the cut is
 *  dropped whole), with `…` when anything was cut. */
export function truncateChars(text: string, max: number): string {
  const chars = Array.from(text);
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join("")}…`;
}

/** The message as the extension may keep it: control characters stripped, patterns
 *  redacted, then truncated, in that order (so a secret cut by the truncation is never
 *  half shown). `hidden` keeps nothing (P6). */
export function redactMessage(text: string, mode: MessageMode = "redacted", max = MAX_MESSAGE_CHARS): string {
  if (mode === "hidden") return "";
  return truncateChars(redactPatterns(capInput(stripControl(text))).trim(), max);
}

/** A name for a diagnostic or a lens: the exception's `name` when it is identifier-shaped,
 *  otherwise `Error` (P4). */
export function safeName(name: string | null | undefined): string {
  return typeof name === "string" && SAFE_NAME.test(name) ? name : "Error";
}

/** A frame line as kept: control characters stripped and truncated. Frames are not pattern
 *  redacted: a `.bynk` location must stay readable, and a frame carries a function name
 *  and a path, not a request's data. */
export function cleanFrame(frame: string): string {
  return truncateChars(stripControl(frame.slice(0, INPUT_CAP)).trim(), MAX_FRAME_CHARS);
}
