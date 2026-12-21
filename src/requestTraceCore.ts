// #143: the dependency-free core of request traces — the `request` event
// `bynk dev --trace-events` writes per request (bynk#3580, ADR 0860; shipped
// v0.627.1–v0.632.2), the bounded store the editor keeps them in, and how a
// trace is laid over a handler's sequence diagram. No `vscode` import, so the
// unit tests compile against it directly; `requestTraces.ts` wires it to the
// editor.
//
// The event is as bynk v0.639.1 writes it: `bynk/src/trace.rs` (`RawTrace`,
// `TraceStep`, `TraceFault`, :17–:80), `bynk/src/dev.rs` (the `request` event,
// pinned at :3001), and the `Request traces` reference in
// `site/src/content/docs/docs/bynk-cli.md` (:341). A step carries kinds,
// targets, spans, timings and outcomes, never argument values.
//
// Parsers are total: a field the driver adds is ignored, and anything
// malformed is `undefined`.

import { ownMessageIds, sameFile } from "./webview/sequence-model";
import type { Message, Position, Range, SequenceModel } from "./webview/types";

export type StepKind = "capability" | "call" | "agent";
export type StepOutcome = "ok" | "fault" | "pending";

/** The `.bynk` call site of a step: project-relative path, 1-based line and column. */
export interface TraceSpan {
  file: string;
  line: number;
  col: number;
}

export interface TraceStep {
  kind: StepKind;
  /** What was called: `Db.query`, `shop.payment.authorise`, `Ledger.tally`. */
  target: string;
  span: TraceSpan | null;
  /** Milliseconds from the start of its request to the start of the step, when the runtime reports it
   *  (`start_ms`, optional; absent from an older runtime). */
  startMs?: number;
  ms: number;
  outcome: StepOutcome;
  /** A `call` step (v0.632.2): the id of the callee's own request event. */
  request?: string;
}

export interface TraceFault {
  /** The error's first line. */
  message: string;
  /** Its stack frames, frames into generated code already at their `.bynk` location. */
  frames: string[];
}

/** Where a trace came from: the local dev server, or a deployed Worker watched through `bynk tail`
 *  (#224). Set by the host, never read from an event. */
export type TraceSource = { kind: "dev" } | { kind: "production"; environment: string; worker: string };

/** A trace's key: source-qualified, so a dev id and a production id, or the ids of two Workers, can
 *  never collide (a request id is four hex characters on the wire). The pages treat it as opaque:
 *  it is the `id` of a `TraceView`, and what they send back to pick or compare a trace. */
export function traceKey(trace: Pick<RequestTrace, "id" | "source">): string {
  const s = trace.source;
  return s && s.kind === "production" ? `prod:${s.environment}:${s.worker}:${trace.id}` : `dev:${trace.id}`;
}

/** The source a key names (`undefined` for anything that is not a key). The id may itself contain
 *  `:`, so only the first two separators of a production key are structure. */
export function parseTraceKey(key: string): { source: TraceSource; id: string } | undefined {
  if (key.startsWith("dev:")) return key.length > 4 ? { source: { kind: "dev" }, id: key.slice(4) } : undefined;
  const m = /^prod:([^:]+):([^:]+):(.+)$/.exec(key);
  return m ? { source: { kind: "production", environment: m[1], worker: m[2] }, id: m[3] } : undefined;
}

/** "Local" or "production (staging)": what a picker row and a note call a source. */
export function sourceLabel(source: TraceSource | undefined): string {
  return source && source.kind === "production" ? `production (${source.environment})` : "Local";
}

export function sameSource(a: TraceSource | undefined, b: TraceSource | undefined): boolean {
  const x = a ?? { kind: "dev" as const };
  const y = b ?? { kind: "dev" as const };
  return x.kind === "dev" ? y.kind === "dev" : y.kind === "production" && x.environment === y.environment;
}

export interface RequestTrace {
  /** The worker directory that served it, as in `serving`. */
  context: string;
  /** The Worker's directory name as `worker` says it (bynk-lang/bynk#5051), when the event carries one. */
  worker?: string;
  /** The dotted context of the member that served it (#5051): in a Worker group, which member. */
  memberContext?: string;
  id: string;
  /** `null` for a request from outside; else the calling request's id. */
  parent: string | null;
  /** `<METHOD> <path>`. */
  route: string;
  status: number;
  durationMs: number;
  steps: TraceStep[];
  /** More steps happened than are listed (at most 200 are kept). */
  truncated: boolean;
  fault: TraceFault | null;
  /** When it happened (milliseconds): the event's own time where bynk gave one (`at`, #5045), else when
   *  the editor received it. Not on the wire as this name. */
  receivedAt: number;
  /** Where it came from; absent is the local dev server. */
  source?: TraceSource;
  /** The project root its `.bynk` paths resolve against, set by the host when it is recorded (not on the
   *  wire). Kept **on the trace**, so a trace from one project never resolves against another's root, and
   *  it goes when the trace is evicted. */
  root?: string;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseSpan(raw: unknown): TraceSpan | null {
  if (!isObject(raw) || typeof raw.file !== "string") return null;
  if (!Number.isInteger(raw.line) || !Number.isInteger(raw.col)) return null;
  const line = raw.line as number;
  const col = raw.col as number;
  return line >= 1 && col >= 1 ? { file: raw.file, line, col } : null;
}

const KINDS: readonly string[] = ["capability", "call", "agent"];

function parseStep(raw: unknown): TraceStep | undefined {
  if (!isObject(raw) || typeof raw.kind !== "string" || !KINDS.includes(raw.kind) || typeof raw.target !== "string") {
    return undefined;
  }
  const outcome: StepOutcome = raw.outcome === "fault" || raw.outcome === "pending" ? raw.outcome : "ok";
  const step: TraceStep = {
    kind: raw.kind as StepKind,
    target: raw.target,
    span: parseSpan(raw.span),
    ms: typeof raw.ms === "number" && Number.isFinite(raw.ms) ? raw.ms : 0,
    outcome,
  };
  if (typeof raw.request === "string") step.request = raw.request;
  if (typeof raw.start_ms === "number" && Number.isFinite(raw.start_ms) && raw.start_ms >= 0) step.startMs = raw.start_ms;
  return step;
}

/** The `fault` field: v0.639.1 writes `{ message, frames }`; `null` for none.
 *  A bare string (the Worker's raw stack, as before the driver maps it) is
 *  read too, its first line the message. */
function parseFault(raw: unknown): TraceFault | null {
  if (typeof raw === "string") {
    const [message = "", ...rest] = raw.split(/\r?\n/);
    return { message, frames: rest.map((l) => l.trim()).filter(Boolean) };
  }
  if (!isObject(raw)) return null;
  // `bynk tail --omit-text` (#5050) leaves the message out and keeps the frames.
  if (typeof raw.message !== "string" && !Array.isArray(raw.frames)) return null;
  const frames = Array.isArray(raw.frames) ? raw.frames.filter((f): f is string => typeof f === "string") : [];
  return { message: typeof raw.message === "string" ? raw.message : "", frames };
}

/** Read a `request` event's object (`event` already checked by the caller). */
export function parseRequestEvent(obj: Record<string, unknown>, receivedAt: number): RequestTrace | undefined {
  if (typeof obj.id !== "string" || typeof obj.route !== "string" || !Array.isArray(obj.steps)) return undefined;
  const steps: TraceStep[] = [];
  for (const s of obj.steps) {
    const step = parseStep(s);
    if (step) steps.push(step);
  }
  return {
    context: typeof obj.context === "string" ? obj.context : "",
    ...(typeof obj.worker === "string" && obj.worker !== "" ? { worker: obj.worker } : {}),
    ...(typeof obj.member_context === "string" && obj.member_context !== "" ? { memberContext: obj.member_context } : {}),
    id: obj.id,
    parent: typeof obj.parent === "string" ? obj.parent : null,
    route: obj.route,
    status: typeof obj.status === "number" ? obj.status : 0,
    durationMs: typeof obj.duration_ms === "number" && Number.isFinite(obj.duration_ms) ? obj.duration_ms : 0,
    steps,
    truncated: obj.truncated === true,
    fault: parseFault(obj.fault),
    receivedAt,
  };
}

/** How many traces are kept per route, and how many routes; the oldest go
 *  first. Held in memory only: nothing is written to disk or to a log, since a
 *  route can carry an id or a token. */
export const MAX_TRACES_PER_HANDLER = 20;
export const MAX_TRACED_HANDLERS = 100;

/** A path segment that is a value, not a name: all digits, a UUID, or a long
 *  token with a digit in it (`9f3a1c7e`, `ord_2024x9`). */
function looksLikeValue(segment: string): boolean {
  if (/^\d+$/.test(segment)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(segment)) return true;
  return segment.length >= 8 && /\d/.test(segment);
}

/** The route a concrete request belongs to: its method and path with each
 *  segment that looks like a value folded to `:`, so `GET /orders/1` and `GET
 *  /orders/2` share a bucket (the driver reports the concrete path, not the
 *  route's template) and a load of distinct ids cannot push every other
 *  handler out. A query string is dropped. */
export function routeShape(route: string): string {
  const [method = "", rest = ""] = route.split(/\s+/, 2);
  const path = rest.split(/[?#]/, 1)[0] ?? "";
  const shaped = path
    .split("/")
    .map((seg) => (seg.startsWith("*") ? "*" : seg.startsWith(":") || looksLikeValue(seg) ? ":" : seg))
    .join("/");
  return `${method.toUpperCase()} ${shaped}`;
}

/** A segment of a declared route pattern rather than of a concrete path: `:id`
 *  (one segment) or `*key` (the rest). A deployed Worker's `request` event
 *  reports its route this way (`POST /orders/:id`; bynk `tail.rs`
 *  `trace_route`), where `bynk dev` reports the concrete path. */
function isPatternSegment(segment: string): boolean {
  return segment.startsWith(":") || segment.startsWith("*");
}

/** The method and the path segments of a route, query dropped. */
function routeParts(route: string): { method: string; segments: string[] } {
  const [method = "", rest = ""] = route.split(/\s+/, 2);
  const path = rest.split(/[?#]/, 1)[0] ?? "";
  return { method: method.toUpperCase(), segments: path.replace(/^\//, "").split("/") };
}

/** A declared pattern with its parameter names dropped and its literal segments kept
 *  exactly (unlike `routeShape`, which folds a value-like literal such as `2024`):
 *  two patterns are the same route when these are equal. */
export function patternShape(route: string): string {
  const { method, segments } = routeParts(route);
  return `${method} /${segments.map((seg) => (seg.startsWith("*") ? "*" : seg.startsWith(":") ? ":" : seg)).join("/")}`;
}

/** Whether a route is a declared pattern (has a `:name` or `*rest` segment). */
export function isRoutePattern(route: string): boolean {
  return routeParts(route).segments.some(isPatternSegment);
}

/** Whether the concrete route `concrete` is served by the declared pattern
 *  `pattern`, segment by segment, as bynk's own matcher reads it (`tail.rs`
 *  `match_rank`): the methods are equal, a `:name` segment matches any one
 *  segment, a `*rest` segment matches the rest (none included), and any other
 *  segment must be equal. `routeShape` alone cannot say this: a local
 *  `/users/alice` does not look like a value, so it keeps its name and never
 *  equals the pattern `/users/:name`. */
export function routeMatchesPattern(concrete: string, pattern: string): boolean {
  const c = routeParts(concrete);
  const p = routeParts(pattern);
  if (c.method !== p.method) return false;
  for (let i = 0; i < p.segments.length; i++) {
    const seg = p.segments[i];
    if (seg.startsWith("*")) return true;
    const have = c.segments[i];
    if (have === undefined || have === "") return false;
    if (!seg.startsWith(":") && seg !== have) return false;
  }
  return c.segments.length === p.segments.length;
}

export interface TraceStoreLimits {
  perHandler: number;
  handlers: number;
  /** An estimate of the bytes held; the oldest are dropped past it. Unbounded when absent. */
  maxBytes?: number;
}

/** A cheap estimate of what a trace holds (not an exact size): enough to bound memory. */
export function estimateTraceBytes(trace: RequestTrace): number {
  let n = 256 + trace.route.length + trace.id.length;
  for (const step of trace.steps) n += 120 + step.target.length + (step.span ? step.span.file.length : 0);
  if (trace.fault) {
    n += trace.fault.message.length;
    for (const f of trace.fault.frames) n += f.length;
  }
  return n;
}

export class TraceStore {
  private readonly byHandler = new Map<string, RequestTrace[]>();
  private readonly keys = new Map<string, RequestTrace>();
  /** Production only: a request by environment and id, whichever Worker served it, so a call into
   *  another Worker finds its callee. Never crosses an environment. */
  private readonly byEnvironment = new Map<string, RequestTrace[]>();
  private bytes = 0;
  private readonly limits: TraceStoreLimits;

  constructor(limits: Partial<TraceStoreLimits> = {}) {
    this.limits = { perHandler: MAX_TRACES_PER_HANDLER, handlers: MAX_TRACED_HANDLERS, ...limits };
  }

  /** Add a trace; returns it. A route used again moves to the back of the eviction order. */
  add(trace: RequestTrace): RequestTrace {
    const source = trace.source && trace.source.kind === "production" ? `prod:${trace.source.environment}:${trace.source.worker}` : "dev";
    const key = `${source}\u0000${trace.context}\u0000${routeShape(trace.route)}`;
    const list = this.byHandler.get(key) ?? [];
    this.byHandler.delete(key);
    list.push(trace);
    this.keys.set(traceKey(trace), trace);
    if (trace.source && trace.source.kind === "production") {
      const env = `${trace.source.environment}\u0000${trace.id}`;
      this.byEnvironment.set(env, [...(this.byEnvironment.get(env) ?? []), trace]);
    }
    this.bytes += estimateTraceBytes(trace);
    while (list.length > this.limits.perHandler) this.forget(list.shift());
    this.byHandler.set(key, list);
    while (this.byHandler.size > this.limits.handlers) this.dropOldestHandler();
    // The byte budget: the oldest handler's oldest trace goes first (never the one just added).
    while (this.limits.maxBytes !== undefined && this.bytes > this.limits.maxBytes && this.size() > 1) this.dropOldestTrace(trace);
    return trace;
  }

  private size(): number {
    let n = 0;
    for (const l of this.byHandler.values()) n += l.length;
    return n;
  }

  private dropOldestHandler(): void {
    const oldest = this.byHandler.keys().next().value;
    if (oldest === undefined) return;
    for (const t of this.byHandler.get(oldest) ?? []) this.forget(t);
    this.byHandler.delete(oldest);
  }

  private dropOldestTrace(keep: RequestTrace): void {
    for (const [handler, list] of this.byHandler) {
      const victim = list.find((t) => t !== keep);
      if (!victim) continue;
      list.splice(list.indexOf(victim), 1);
      this.forget(victim);
      if (list.length === 0) this.byHandler.delete(handler);
      return;
    }
  }

  private forget(trace: RequestTrace | undefined): void {
    if (!trace) return;
    this.bytes -= estimateTraceBytes(trace);
    const key = traceKey(trace);
    if (this.keys.get(key) === trace) this.keys.delete(key);
    if (trace.source && trace.source.kind === "production") {
      const env = `${trace.source.environment}\u0000${trace.id}`;
      const rest = (this.byEnvironment.get(env) ?? []).filter((t) => t !== trace);
      if (rest.length > 0) this.byEnvironment.set(env, rest);
      else this.byEnvironment.delete(env);
    }
  }

  /** Every trace, newest first. */
  all(): RequestTrace[] {
    return [...this.byHandler.values()].flat().sort((a, b) => b.receivedAt - a.receivedAt);
  }

  /** One trace by its source-qualified key (`traceKey`), without walking the store. */
  byKey(key: string): RequestTrace | undefined {
    return this.keys.get(key);
  }

  /** One local trace by its request id. */
  byId(id: string): RequestTrace | undefined {
    return this.keys.get(`dev:${id}`);
  }

  /** A production request by environment and id, whichever Worker served it. A request id is short, so
   *  two Workers can reuse one within a watch: with `caller`, only a request that names it as its
   *  parent qualifies, and of those the newest received no later than the caller (a callee completes
   *  first), else the earliest after it (the callee's Worker is a separate stream and can arrive late).
   *  Without `caller`, the newest. */
  inEnvironment(environment: string, id: string, caller?: RequestTrace): RequestTrace | undefined {
    const all = this.byEnvironment.get(`${environment}\u0000${id}`) ?? [];
    if (!caller) return all[all.length - 1];
    const mine = all.filter((t) => t !== caller && (t.parent === null || t.parent === caller.id));
    const before = mine.filter((t) => t.receivedAt <= caller.receivedAt);
    if (before.length > 0) return before.reduce((a, b) => (b.receivedAt >= a.receivedAt ? b : a));
    return mine.reduce<RequestTrace | undefined>((a, b) => (a === undefined || b.receivedAt < a.receivedAt ? b : a), undefined);
  }

  /** The estimated bytes held. */
  get estimatedBytes(): number {
    return this.bytes;
  }

  /** Forget the traces of one production environment (Stop), or all of them. */
  clearEnvironment(environment?: string): void {
    for (const [handler, list] of [...this.byHandler]) {
      const kept = list.filter((t) => {
        const drop = environment === undefined || (t.source?.kind === "production" && t.source.environment === environment);
        if (drop) this.forget(t);
        return !drop;
      });
      if (kept.length === 0) this.byHandler.delete(handler);
      else this.byHandler.set(handler, kept);
    }
  }

  clear(): void {
    this.byHandler.clear();
    this.keys.clear();
    this.byEnvironment.clear();
    this.bytes = 0;
  }
}

// -- What the page is given: a trace with its locations resolved. --

/** A location in a `.bynk` file, as the page reveals it. */
export interface TraceLocation {
  uri: string;
  range: Range;
}

export interface StepView extends Omit<TraceStep, "span"> {
  /** The call site, resolved to a document and a 0-based range; `null` without a span. */
  at: TraceLocation | null;
}

export interface FrameView {
  text: string;
  /** Where the frame is, when it names a `.bynk` location. */
  at: TraceLocation | null;
}

export interface TraceView {
  context: string;
  /** The source-qualified key (`traceKey`), opaque to the page. */
  id: string;
  /** Where it came from; absent is the local dev server. */
  source?: TraceSource;
  parent: string | null;
  route: string;
  status: number;
  durationMs: number;
  steps: StepView[];
  truncated: boolean;
  fault: { message: string; frames: FrameView[] } | null;
  receivedAt: number;
  /** For each `call` step (by index), the callee's own request, when the
   *  editor saw it: the two events joined into one call tree. */
  callees: Record<number, { id: string; context: string; route: string; status: number; durationMs: number }>;
}

/** A location in 1-based `line:col` as a zero-width 0-based range. */
export function pointRange(line: number, col: number): Range {
  const p: Position = { line: Math.max(0, line - 1), character: Math.max(0, col - 1) };
  return { start: p, end: p };
}

/** Parse a stack frame the driver has put at a `.bynk` location:
 *  `at f (src/a.bynk:9:1)` or `at src/a.bynk:9:1` (project-relative or
 *  absolute). `undefined` for a frame that is not in a `.bynk` file. */
export function parseFrameLocation(frame: string): { file: string; line: number; col: number } | undefined {
  const m = /([^\s()]+\.bynk):(\d+):(\d+)\)?\s*$/.exec(frame.trim());
  if (!m) return undefined;
  const line = Number(m[2]);
  const col = Number(m[3]);
  return line >= 1 && col >= 1 ? { file: m[1], line, col } : undefined;
}

/** Turn a stored trace into what the page shows. `resolve` maps a path as the
 *  driver writes it to a document URI (the wrapper joins it onto the session's
 *  project root and refuses a path that leaves it); `joined` finds a call
 *  step's callee request by id. */
export function toTraceView(
  trace: RequestTrace,
  resolve: (file: string) => string | undefined,
  joined: (id: string) => RequestTrace | undefined,
): TraceView {
  const locate = (file: string, line: number, col: number): TraceLocation | null => {
    const uri = resolve(file);
    return uri ? { uri, range: pointRange(line, col) } : null;
  };
  const callees: TraceView["callees"] = {};
  const steps: StepView[] = trace.steps.map((s, i) => {
    const { span, ...rest } = s;
    if (s.request) {
      const callee = joined(s.request);
      if (callee) {
        callees[i] = { id: traceKey(callee), context: callee.context, route: callee.route, status: callee.status, durationMs: callee.durationMs };
      }
    }
    return { ...rest, at: span ? locate(span.file, span.line, span.col) : null };
  });
  return {
    context: trace.context,
    id: traceKey(trace),
    ...(trace.source ? { source: trace.source } : {}),
    parent: trace.parent,
    route: trace.route,
    status: trace.status,
    durationMs: trace.durationMs,
    steps,
    truncated: trace.truncated,
    fault: trace.fault
      ? {
          message: trace.fault.message,
          frames: trace.fault.frames.map((text) => {
            const f = parseFrameLocation(text);
            return { text, at: f ? locate(f.file, f.line, f.col) : null };
          }),
        }
      : null,
    receivedAt: trace.receivedAt,
    callees,
  };
}

/** `3.1 ms`, `12 ms`, `1.2 s`: three significant figures at most. */
export function formatMs(ms: number): string {
  if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10_000 ? 0 : 1)} s`;
  if (ms >= 100) return `${Math.round(ms)} ms`;
  if (ms >= 10) return `${ms.toFixed(0)} ms`;
  return `${ms.toFixed(1)} ms`;
}

// -- Laying a trace over a handler's sequence diagram. --

export type MarkState = "hit" | "fault" | "pending" | "miss";

/** What a trace did at one drawn element, by its IR id (`m3`, `b1`, `b1.0`). */
export interface Mark {
  state: MarkState;
  /** How many steps landed here (a call in a loop lands on one message many times). */
  count: number;
  /** Their total time. */
  ms: number;
}

export interface TraceOverlay {
  marks: Map<string, Mark>;
  /** Indices of steps that are on no message of this diagram (a call this
   *  diagram does not draw, a step with no span, or one in another file). */
  unmatched: number[];
}

function after(a: Position, b: Position): boolean {
  return a.line > b.line || (a.line === b.line && a.character >= b.character);
}

function contains(r: Range, p: Position): boolean {
  return after(p, r.start) && after(r.end, p);
}

function size(r: Range): number {
  return (r.end.line - r.start.line) * 100_000 + (r.end.character - r.start.character);
}

/** The message a step's call site is on: the smallest call or send whose range
 *  holds it; failing that, the first on the same line (a span may point at
 *  the callee name, where the model's range starts at the receiver, or the
 *  reverse). Replies and state writes are never a step, and nor is a message
 *  `inFile` says is in another file than the step. */
export function messageForStep(model: SequenceModel, at: Position, inFile: (m: Message) => boolean = () => true): number | undefined {
  let best: number | undefined;
  let bestSize = Infinity;
  let sameLine: number | undefined;
  model.messages.forEach((m: Message, i) => {
    if ((m.kind !== "Call" && m.kind !== "Send") || !inFile(m)) return;
    if (contains(m.range, at) && size(m.range) < bestSize) {
      best = i;
      bestSize = size(m.range);
    } else if (sameLine === undefined && m.range.start.line === at.line) {
      sameLine = i;
    }
  });
  return best ?? sameLine;
}

const SEVERITY: Record<MarkState, number> = { miss: 0, hit: 1, pending: 2, fault: 3 };

function worse(a: MarkState, b: MarkState): MarkState {
  return SEVERITY[b] > SEVERITY[a] ? b : a;
}

/** Lay `trace` over `model` (the sequence model of the document `uri`). Steps
 *  are matched to messages by call site, in this document or in the file of a
 *  helper function the diagram walks into.
 *  A message no step landed on is `miss`, to be drawn faded; a fragment is
 *  taken when something inside it was, and an operand that has calls of its
 *  own but none of them hit is `miss` too. An operand with no calls cannot be
 *  told either way, so it carries no mark: nothing here is inferred. */
export function overlayTrace(model: SequenceModel, uri: string, trace: TraceView): TraceOverlay {
  const marks = new Map<string, Mark>();
  const unmatched: number[] = [];
  const hits = new Map<number, Mark>();

  trace.steps.forEach((step, i) => {
    const at = step.at;
    const index = at ? messageForStep(model, at.range.start, (m) => sameFile(m.source ?? uri, at.uri)) : undefined;
    if (index === undefined) {
      unmatched.push(i);
      return;
    }
    const state: MarkState = step.outcome === "fault" ? "fault" : step.outcome === "pending" ? "pending" : "hit";
    const prev = hits.get(index);
    hits.set(index, {
      state: prev ? worse(prev.state, state) : state,
      count: (prev?.count ?? 0) + 1,
      ms: (prev?.ms ?? 0) + step.ms,
    });
  });

  model.messages.forEach((m, i) => {
    if (m.kind !== "Call" && m.kind !== "Send") return;
    marks.set(`m${i}`, hits.get(i) ?? { state: "miss", count: 0, ms: 0 });
  });

  // Fragments and operands, from the messages inside them (nested blocks included).
  const touched = (blockId: number, branch: number | null): { calls: number; hit: number } => {
    let calls = 0;
    let hit = 0;
    const block = model.blocks.find((b) => b.id === blockId);
    if (!block) return { calls, hit };
    block.branches.forEach((_, b) => {
      if (branch !== null && b !== branch) return;
      for (const id of ownMessageIds(model, block, b)) {
        const m = model.messages[id];
        if (m.kind !== "Call" && m.kind !== "Send") continue;
        calls++;
        if (hits.has(id)) hit++;
      }
      for (const child of model.blocks.filter((c) => c.parent === blockId && c.parentBranch === b)) {
        const inner = touched(child.id, null);
        calls += inner.calls;
        hit += inner.hit;
      }
    });
    return { calls, hit };
  };
  for (const block of model.blocks) {
    if (block.kind === "Collapsed") continue;
    const whole = touched(block.id, null);
    if (whole.calls > 0) marks.set(`b${block.id}`, { state: whole.hit > 0 ? "hit" : "miss", count: whole.hit, ms: 0 });
    block.branches.forEach((_, b) => {
      const op = touched(block.id, b);
      if (op.calls > 0) marks.set(`b${block.id}.${b}`, { state: op.hit > 0 ? "hit" : "miss", count: op.hit, ms: 0 });
    });
  }
  return { marks, unmatched };
}

/** Whether `trace` belongs on the diagram of `model` in `uri`: one of its steps
 *  is on a message here, or its route is what triggers the handler. */
export function traceRelevant(model: SequenceModel, uri: string, trace: TraceView): boolean {
  if (overlayTrace(model, uri, trace).unmatched.length < trace.steps.length) return true;
  const t = model.trigger;
  return t?.kind === "Request" && sameRoute(t.label, trace.route);
}

/** A handler's trigger label against a request's concrete route, ignoring
 *  case in the method and spacing: `GET /orders/:id` (or `{id}`) matches `GET
 *  /orders/42`, one path segment per parameter. */
export function sameRoute(label: string, route: string): boolean {
  const split = (s: string): [string, string[]] => {
    const [method = "", rest = ""] = s.trim().split(/\s+/, 2);
    return [method.toUpperCase(), (rest.split(/[?#]/, 1)[0] ?? "").split("/")];
  };
  const [lm, lp] = split(label);
  const [rm, rp] = split(route);
  if (lm !== rm || lp.length !== rp.length) return false;
  return lp.every((seg, i) => seg === rp[i] || /^(:[^/]+|\{[^/}]+\})$/.test(seg));
}

/** What **Bynk: Show Last Request Trace** should do for the newest trace in
 *  `views` (newest first): open the handler at its first located step; say
 *  that it has none (a request that made no calls, or none with a source
 *  location); or that there is no trace at all. */
export function newestTraceTarget(
  views: readonly TraceView[],
): { kind: "open"; uri: string; line: number; character: number } | { kind: "no-location"; route: string } | { kind: "none" } {
  const newest = views[0];
  if (!newest) return { kind: "none" };
  const at = newest.steps.find((s) => s.at)?.at;
  return at
    ? { kind: "open", uri: at.uri, line: at.range.start.line, character: at.range.start.character }
    : { kind: "no-location", route: newest.route };
}

// -- Comparing two traces. --

export interface CompareRow {
  kind: StepKind;
  target: string;
  /** Milliseconds in each trace (`undefined`: the step did not happen there). */
  a?: number;
  b?: number;
  /** `b - a` when both ran. */
  delta?: number;
  outcomeA?: StepOutcome;
  outcomeB?: StepOutcome;
  /** The step's index in each trace, for a view that draws the steps (#218). */
  indexA?: number;
  indexB?: number;
}

/** Align two traces' steps by kind and target, the n-th occurrence of each
 *  against the n-th, in the order of `a` then the steps only `b` took. */
export function compareTraces(a: TraceView, b: TraceView): CompareRow[] {
  const key = (s: StepView, seen: Map<string, number>): string => {
    const base = `${s.kind}\u0000${s.target}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return `${base}\u0000${n}`;
  };
  const seenA = new Map<string, number>();
  const bByKey = new Map<string, { step: StepView; index: number }>();
  const seenB = new Map<string, number>();
  b.steps.forEach((s, index) => bByKey.set(key(s, seenB), { step: s, index }));
  const rows: CompareRow[] = [];
  const used = new Set<string>();
  a.steps.forEach((s, indexA) => {
    const k = key(s, seenA);
    const hit = bByKey.get(k);
    const other = hit?.step;
    if (hit) used.add(k);
    rows.push({
      indexA,
      indexB: hit?.index,
      kind: s.kind,
      target: s.target,
      a: s.ms,
      b: other?.ms,
      delta: other ? other.ms - s.ms : undefined,
      outcomeA: s.outcome,
      outcomeB: other?.outcome,
    });
  });
  for (const [k, { step: s, index }] of bByKey) {
    if (!used.has(k)) rows.push({ kind: s.kind, target: s.target, b: s.ms, outcomeB: s.outcome, indexB: index });
  }
  return rows;
}
