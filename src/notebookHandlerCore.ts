// #191: Bynk notebooks, handler cells: the pure part. No `vscode` import.
//
// A handler cell is ordinary Bynk source, marked by `// @handler`: `stub` lines,
// then a typed call the way a unit-tier case calls a handler by its surface
// (ADR 0205), with the actor it runs as:
//
//     // @handler
//     stub Mailer.send(_) returns true
//     let r <- api.POST("/todos", Todo { title: "buy milk", done: false }) by User(UserId.unsafe("bob"))
//
// `bynk eval` returns the value of the snippet's last expression, so when the
// cell's last statement is the call, its binding is appended as the last
// expression and the call's value comes back. A handler of another kind (#213) is
// called by its own address (`svc.call(…)`, `svc.schedule("<expr>")`,
// `svc.message(m)`, `svc.event(e)`) and is read the same way. A cell whose last
// statement is something else (a `match` of the user's own, a field of the
// response, `trace(Cap.op)`) is run as written and shown as an expression is.
//
// An `HttpResult` is reported as `{ "variant", "status", … }` with what the
// variant carries (bynk-lang/bynk#3700, v0.884.8): `payload`, `message` or
// `location`, or the fields of a raw, streamed or page answer. `decodeResponse`
// reads that. A type that still has no wire shape (an `HttpResult` inside another
// value) is said so plainly, with no value.

import { HTTP_VARIANTS } from "./scenarioPromoteCore";
import { analyseCell, renderValue } from "./notebookCore";

const HTTP_METHODS = "GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS";
/** The last statement as a call to a service's HTTP surface, bound or bare. */
const HTTP_CALL = new RegExp(`^(?:let\\s+([A-Za-z_][A-Za-z0-9_]*)\\s*(?::[^<]*?)?<-\\s*)?[A-Za-z_][A-Za-z0-9_]*\\.(?:${HTTP_METHODS})\\s*\\(`);
/** The last statement as a call to a service's other unit-tier addresses (#213). */
const OTHER_CALL = /^(?:let\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?::[^<]*?)?<-\s*)?[A-Za-z_][A-Za-z0-9_]*\.(?:schedule|message|event|call)\s*\(/;
/** What a bare call is bound to, so the response can be read. */
const BOUND = "response__";

/** The call a handler cell ends in: an `HttpResult` one (its value is read as a
 *  response) or any other kind (its value is shown as it is). */
function callOf(text: string): { binding: string | undefined; http: boolean } | undefined {
  const t = text.trimStart();
  const h = HTTP_CALL.exec(t);
  if (h) return { binding: h[1], http: true };
  const o = OTHER_CALL.exec(t);
  return o ? { binding: o[1], http: false } : undefined;
}

export interface HandlerCell {
  /** What an HTTP call's response is bound to; undefined when the cell ends in something else. */
  response?: string;
  /** What a call that is not an HTTP one is bound to. */
  value?: string;
  /** Zero-based line of a bare call that was given a binding (its columns shift). */
  rewritten?: number;
  /** Zero-based line of the appended binding, the cell's last expression: a diagnostic at or after it
   *  is in the extension's own code, not the user's. */
  appendedFrom?: number;
}

/** The source to send in place of the cell's own, and what it did to it.
 *  When the last statement is a call to a handler, a bare call is bound to
 *  `response__` (on the same line, so every line stays where it was) and the
 *  binding follows as the last expression. Any other cell is returned as written. */
export function handlerSource(source: string): { text: string; cell: HandlerCell } {
  const cell = analyseCell(source);
  // The `expect` lines (#209) after the call are checks on it, not the cell's
  // last statement: the call is the last statement that isn't one.
  const tail = cell.body[cell.body.length - 1];
  const last = [...cell.body].reverse().find((s) => !/^expect\b/.test(s.text));
  if (!last || !tail) return { text: source, cell: {} };
  const m = callOf(last.text);
  if (!m) return { text: source, cell: {} };
  const lines = source.split("\n");
  let name = m.binding;
  let rewritten: number | undefined;
  if (name === undefined) {
    name = BOUND;
    lines[last.start] = `let ${BOUND} <- ${lines[last.start]}`;
    rewritten = last.start;
  }
  // Up to the end of the last statement (the `expect`s after the call included):
  // lines after it (comments) stay out of the way.
  const head = lines.slice(0, tail.end + 1).join("\n");
  return { text: `${head}\n${name}`, cell: { ...(m.http ? { response: name } : { value: name }), rewritten, appendedFrom: tail.end + 1 } };
}

/** A name the source has not bound with `let` already: `base`, then `base2`, … */
export function freshName(source: string, base: string): string {
  const taken = new Set([...source.matchAll(new RegExp(`\\blet\\s+(${base}\\d*)\\b`, "g"))].map((m) => m[1]));
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}${n}`;
  return name;
}

/** The cell as a case writes its call (#210): the same call `handlerSource`
 *  finds, bound (a bare call is bound to a fresh `response`, since a case cannot
 *  leave an effect's answer unbound), with nothing appended: a promoted case
 *  asserts on the response itself. `response` is what an HTTP call is bound to,
 *  `value` what a call of another kind (#213) is; neither when the cell does not
 *  end in a call. */
export function caseSource(source: string): { text: string; response?: string; value?: string } {
  const cell = analyseCell(source);
  const last = [...cell.body].reverse().find((s) => !/^expect\b/.test(s.text));
  const m = last ? callOf(last.text) : undefined;
  if (!last || !m) return { text: source };
  const bound = (name: string): { response?: string; value?: string } => (m.http ? { response: name } : { value: name });
  if (m.binding !== undefined) return { text: source, ...bound(m.binding) };
  const name = freshName(source, "response");
  const lines = source.split("\n");
  lines[last.start] = `let ${name} <- ${lines[last.start]}`;
  return { text: lines.join("\n"), ...bound(name) };
}

export interface Response {
  /** The `HttpResult` variant. */
  variant: string;
  /** The status it answers with. */
  status?: number;
  /** Whether the variant carries one payload: a value, a message or a location
   *  (`NoContent` and `NotFound` carry none, and a raw or page answer has `fields`). */
  hasPayload: boolean;
  payload?: unknown;
  /** What a raw, streamed, partial or page answer carries, by name (`body`, `contentType`, `html`, …). */
  fields?: Record<string, unknown>;
}

/** The response from the value `bynk eval` reported for an `HttpResult`:
 *  `{ variant, status, … }`. `undefined` when it is not that. */
export function decodeResponse(value: unknown): Response | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { variant, status, ...rest } = value as Record<string, unknown>;
  if (typeof variant !== "string") return undefined;
  const base = { variant, status: typeof status === "number" ? status : HTTP_VARIANTS[variant]?.status };
  const names = Object.keys(rest);
  if (names.length === 0) return { ...base, hasPayload: false };
  if (names.length === 1 && /^(payload|message|location)$/.test(names[0])) return { ...base, hasPayload: true, payload: rest[names[0]] };
  return { ...base, hasPayload: false, fields: rest };
}

/** The response as Bynk writes it: `Created({ done: false, title: "buy milk" })`,
 *  `NoContent`, then the status line. A raw or page answer shows its fields by name. */
export function renderResponse(r: Response): string {
  const carried = r.hasPayload ? (r.payload === null ? "()" : renderValue(r.payload)) : r.fields ? renderValue(r.fields) : undefined;
  return `${carried === undefined ? r.variant : `${r.variant}(${carried})`}\n: HttpResult${r.status !== undefined ? ` · ${r.status}` : ""}`;
}

/** The response as the cell's `application/json` output. */
export function responseJson(r: Response): unknown {
  return { variant: r.variant, ...(r.status !== undefined ? { status: r.status } : {}), ...(r.hasPayload ? { payload: r.payload } : {}), ...r.fields };
}

/** The unit has no unit-tier suite for `--suite` to build the snippet into:
 *  none at all, or only of another tier. The two errors `bynk eval` gives
 *  (v0.639.1, `bynk/src/cli.rs`). */
export function noUnitSuite(message: string): boolean {
  return /has no unit suite|there is no suite for/.test(message);
}

/** What a handler cell's output says about the suite it ran in. */
export function suiteNote(unit: string, usedSuite: boolean, hasStubs: boolean): string {
  if (!usedSuite) return `Ran without a suite: \`${unit}\` has no unit-tier suite, so only this cell's \`stub\`s apply.`;
  return `Ran inside the unit-tier suite of \`${unit}\` (\`--suite\`): its \`stub\`s, \`fn\`s and fixtures apply.${hasStubs ? " Where the suite stubs the same operation as a `stub` in this cell, the suite's stub is the one that answers." : ""}`;
}

/** The cell with `call` added: `// @handler` first when it is not a handler cell
 *  already, the call after what is there. Undefined when the cell is another
 *  kind (a refined-type cell), which a call would not belong in. */
export function withCall(source: string, call: string, kind: "expression" | "handler"): string {
  const directive = kind === "handler" ? [] : ["// @handler"];
  const body = source.replace(/\s+$/, "");
  // A name the cell has not bound already: `response`, then `response2`, …
  const name = freshName(source, "response");
  if (body === "") return [...directive, "// Add a `stub Cap.op(_) returns …` line above the call for each capability the handler uses.", `let ${name} <- ${call}`, ""].join("\n");
  const lines = kind === "handler" ? body : [...directive, body].join("\n");
  return `${lines}\nlet ${name} <- ${call}\n`;
}

/** What a value of a type with no wire shape stands for in a cell's output
 *  (`result.value`): the run completed, but `bynk eval` has no value to report. */
export const NO_VALUE: unique symbol = Symbol("no wire shape");

/** `bynk eval`'s refusal to report a value (v0.639.1): the snippet ran, but its
 *  type has no wire shape. The type it names, or undefined for any other result. */
export function noWireShape(message: string): string | undefined {
  const m = /^the snippet ran, but its value, of type `([^`]+)`, has no wire shape to report/.exec(message);
  return m ? m[1] : undefined;
}

/** What the output of a call whose value cannot be shown says. */
export function renderNoValue(type: string): string {
  return `The call ran. Its value, of type \`${type}\`, has no wire shape for \`bynk eval\` to report, so there is no value to show.`;
}

/** A queue handler's verdicts, as a case matches them (`testing.md`). */
export const QUEUE_RESULT_VARIANTS: Readonly<Record<string, string>> = {
  Ack: "Ack",
  Retry: "Retry(_)",
  RetryAfter: "RetryAfter(_, _)",
};
