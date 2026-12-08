// #149: the pure part of request scenarios, the `.bynk-http` files. No `vscode`
// import: the unit tests compile against it. `scenario.ts` is the editor side
// (diagnostics, CodeLens, the run command, "Save to scenario").
//
// A scenario is an ordered list of HTTP requests, one `###` block each, which
// diffs a line at a time and keeps the body as raw JSON, exactly as Send
// Request sends it:
//
//     @context shop
//
//     ### create
//     POST /items
//     Content-Type: application/json
//
//     { "name": "widget", "qty": 2 }
//
//     ? status == 201
//     ? body.id exists
//
//     ### fetch
//     GET /items/{{create.body.id}}
//     ? body.name == "widget"
//
// * `@context <unit>` names the context that serves the route: a file-level
//   default before the first step, and an override per step, before its
//   request line. Without one, the route alone must identify the handler.
// * `{{step.status}}`, `{{step.body.a.b[0]}}`, `{{step.header.location}}` read
//   an earlier step's response; `{{env.NAME}}` reads a process environment
//   variable. Either can appear in the path, header values and body.
// * `? <subject> <op> [<json>]` expects something of the response. Subjects
//   are `status`, `body.<path>` and `header <name>`; operators are `==`,
//   `!=`, `exists`, `absent` and `contains`. A value is always JSON.

import type { WcHttpMethod, WcModel, WcRef } from "./webview/wireContractTypes";

// ---------------------------------------------------------------------------
// The file

export interface Problem {
  /** Zero-based line, and the columns within it (the whole line by default). */
  line: number;
  start: number;
  end: number;
  message: string;
  severity: "error" | "warning";
}

export type Subject =
  | { kind: "status" }
  | { kind: "body"; path: PathSeg[]; text: string }
  | { kind: "header"; name: string };

export type Op = "==" | "!=" | "exists" | "absent" | "contains";

export interface Expectation {
  line: number;
  subject: Subject;
  op: Op;
  /** The JSON value, for the operators that take one. */
  value?: unknown;
}

export type PathSeg = string | number;

export interface Step {
  name: string;
  /** The `###` line. */
  line: number;
  /** The `@context` that applies to this step (its own, else the file's). */
  context?: string;
  /** Whether this step names its own `@context`. */
  ownContext: boolean;
  method: WcHttpMethod;
  path: string;
  /** The request line. */
  requestLine: number;
  headers: { name: string; value: string; line: number }[];
  /** The body text as written (without the blank line that precedes it), and
   *  the line it starts on. */
  body?: { text: string; line: number };
  expects: Expectation[];
  /** The last line of the block, for a lens range and edits. */
  endLine: number;
}

export interface Scenario {
  /** The file-level `@context`, if any. */
  context?: string;
  steps: Step[];
  problems: Problem[];
}

export interface Ref {
  /** The text between `{{` and `}}`, trimmed. */
  text: string;
  /** Offsets of the whole `{{…}}` in the source string. */
  start: number;
  end: number;
}

/** The `{{…}}` references in a string. */
export function findRefs(text: string): Ref[] {
  return [...text.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => ({
    text: m[1].trim(),
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
  }));
}

export type ParsedRef =
  | { kind: "env"; name: string }
  | { kind: "status"; step: string }
  | { kind: "body"; step: string; path: PathSeg[] }
  | { kind: "header"; step: string; name: string };

/** What a finished step offers to later ones. */
export interface Outcome {
  status: number;
  /** Header names lower-cased. */
  headers: Record<string, string>;
  /** The body text, as received. */
  body: string;
}

/** The environment's values that were substituted, to be kept out of output. */
export type Secrets = Map<string, string>;

export type Substitution = { text: string } | { unresolved: string };

export interface Check {
  line: number;
  ok: boolean;
  /** What was expected and, if it failed, what was found. */
  message: string;
}

/** What a step sends: the host adds the base URL of the context's dev server. */
export interface Prepared {
  /** `http://localhost:PORT`, or why the request can't go. */
  base: string;
  /** The media type to send a body as, unless a header sets one. */
  contentType: string;
}

export interface Sent {
  method: string;
  url: string;
  status: number;
  statusText: string;
  ms: number;
  headers: [string, string][];
  body: string;
}

export interface RunHost {
  /** Where `step` goes, or why it can't. */
  prepare(step: Step): Prepared | { error: string };
  send(request: { method: string; url: string; headers: [string, string][]; body?: string }): Promise<Sent | { error: string }>;
  env: Readonly<Record<string, string | undefined>>;
  /** Variables whose values are hidden from every result even when no step
   *  mentions them, such as the secrets a deployed target declares. */
  redactEnv?: readonly string[];
  cancelled(): boolean;
}

export type StepState = "passed" | "failed" | "skipped" | "error";

export interface StepResult {
  step: string;
  state: StepState;
  /** Why it was skipped or couldn't be sent, or the failing checks. */
  message?: string;
  checks: Check[];
  /** `GET http://…/items/1`, with environment values hidden. */
  request?: string;
  status?: number;
  ms?: number;
  /** The response body shown (hidden values redacted), cut at `BODY_LIMIT`. */
  body?: string;
}

/** What a route's wire contract says about the request. */
export interface RouteInfo {
  unit: string;
  method: WcHttpMethod;
  /** As declared, `/items/:id`. */
  path: string;
  model: Pick<WcModel, "envelope" | "types" | "instantiations" | "success">;
  /** The service the handler is in, what a test case addresses. */
  service?: string;
  /** The statuses the handler can answer, from the contract. */
  responses?: WcModel["responses"];
  /** The actors the handler's header names (`by u: User`): what a case may run as. */
  actors?: string[];
  /** Each actor's identity type, from its declaration (`actor User { …, identity = UserId }`). */
  identities?: Record<string, string>;
}

/** A handler of a unit that is not an HTTP route, as a notebook's handler cell
 *  calls it (#213): the kind says which unit-tier address drives it. */
export interface HandlerInfo {
  unit: string;
  /** The service the handler is in, what a test case addresses. */
  service: string;
  /** `websocket` covers `open`, `message` and `close` of a `from websocket`
   *  service: listed, not callable from a cell yet. */
  kind: "call" | "cron" | "queue" | "event" | "websocket";
  /** A cron handler's schedule, exactly as declared. */
  expr?: string;
  model: Pick<WcModel, "envelope" | "types" | "instantiations">;
  /** The actors the handler's header names (`by c: Clock`). */
  actors: string[];
  /** Each actor's identity type, from its declaration. */
  identities: Record<string, string>;
}

/** Whether a scenario path (its `{{…}}` segments stand for anything) is a
 *  request for `route`'s path. */
export function pathMatches(route: string, scenarioPath: string): boolean {
  const strip = (p: string): string => p.split(/[?#]/, 1)[0].replace(/\/+$/, "");
  const a = strip(route).split("/");
  const b = strip(scenarioPath).split("/");
  if (a.length !== b.length) return false;
  return a.every((seg, i) => (seg.startsWith(":") ? b[i] !== "" : seg === b[i]));
}

export type Resolved = { route: RouteInfo } | { error: string; severity?: Problem["severity"] };

/** The one route a step is for: its method and path, in its context if it
 *  names one. A route several contexts serve, with none named, is an error
 *  that lists them: a scenario never guesses. */
export function resolveRoute(routes: readonly RouteInfo[], step: Pick<Step, "method" | "path" | "context">): Resolved {
  const byRoute = routes.filter((r) => r.method === step.method && pathMatches(r.path, step.path));
  // The most specific route wins within a context: `/items/new` over `/items/:id`.
  const best = (rs: RouteInfo[]): RouteInfo[] => {
    const literal = (r: RouteInfo): number => r.path.split("/").filter((s) => !s.startsWith(":")).length;
    const top = Math.max(...rs.map(literal));
    return rs.filter((r) => literal(r) === top);
  };
  if (byRoute.length === 0) {
    return { error: `No handler serves \`${step.method} ${step.path}\`${step.context ? ` in ${step.context}` : ""}.` };
  }
  const inContext = step.context ? byRoute.filter((r) => unitMatches(r.unit, step.context!)) : byRoute;
  if (inContext.length === 0) {
    return { error: `\`${step.method} ${step.path}\` is not served by ${step.context}; it is served by ${[...new Set(byRoute.map((r) => r.unit))].join(", ")}.` };
  }
  const cands = best(inContext);
  const units = [...new Set(cands.map((r) => r.unit))];
  if (units.length > 1) {
    return { error: `\`${step.method} ${step.path}\` is served by ${units.join(", ")}. Name one with \`@context\`.` };
  }
  return { route: cands[0] };
}

/** A context named in dotted (`a.b`) or worker-dir (`a-b`) form. */
export function unitMatches(unit: string, named: string): boolean {
  return unit === named || unit.replace(/\./g, "-") === named.replace(/\./g, "-");
}

/** An earlier step, and the route it resolved to (when the server could say). */
export interface EarlierStep {
  step: Step;
  route?: RouteInfo;
}

/** What a route's answer carries, for the checks below. */
export type ResponseShape =
  /** A value of this type, JSON-encoded. */
  | { kind: "value"; ref: WcRef }
  /** `{ "error": String }`. */
  | { kind: "message" }
  /** Raw, a stream, a redirect, nothing, or not known: not checked. */
  | { kind: "skip" };

/** Headers whose values are credentials: saved as `{{env.NAME}}`, so a token
 *  is never committed. */
export function isSensitiveHeader(name: string): boolean {
  return /^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(name) || /(token|secret|api-?key|password|auth)/i.test(name);
}

export interface SaveSpec {
  /** The context's unit. */
  unit: string;
  method: WcHttpMethod;
  /** The route with its path parameters filled in. A parameter left empty
   *  stays as `:name`. */
  path: string;
  /** `Name: value` lines (comments and blanks are dropped). */
  headers: string;
  body?: string;
  /** The status of the response being saved, to expect. */
  status?: number;
}

/** The step as text, for appending to a scenario file; and the environment
 *  variables the save replaced credentials with. */
export function formatStep(spec: SaveSpec, name: string, fileContext: string | undefined): { text: string; env: string[] } {
  const lines = [`### ${name}`];
  if (spec.unit !== fileContext) lines.push(`@context ${spec.unit}`);
  lines.push(`${spec.method} ${spec.path}`);
  const env: string[] = [];
  for (const raw of spec.headers.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    const m = /^([^:\s]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    if (isSensitiveHeader(m[1]) && findRefs(m[2]).length === 0) {
      const variable = m[1].toUpperCase().replace(/[^A-Z0-9]+/g, "_");
      env.push(variable);
      lines.push(`${m[1]}: {{env.${variable}}}`);
    } else {
      lines.push(`${m[1]}: ${m[2]}`);
    }
  }
  if (spec.body !== undefined && spec.body.trim() !== "") {
    lines.push("", spec.body.replace(/\s+$/, ""));
  }
  if (spec.status !== undefined) {
    if (spec.body !== undefined && spec.body.trim() !== "") lines.push("");
    lines.push(`? status == ${spec.status}`);
  }
  return { text: lines.join("\n") + "\n", env };
}
