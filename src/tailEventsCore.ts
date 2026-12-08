// #223/#224 slice 0 (docs/design/production-observability.md, 2.2 and 3.4): the line-delimited
// events `bynk tail --format json` writes, as bynk v0.909.1 writes them (`bynk/src/tail.rs`
// `TailEvent`; #328 slice 6 reads what v0.902.18 did not carry: `at`, `tail_info`, `tail_ended`, and
// `tail_started`'s environment, script, mapping and trace_sample). Parsers are total: a field bynk
// adds is ignored, anything malformed is `undefined`, and nothing here throws. No `vscode` import, so
// the unit tests compile against it directly.
//
// Privacy (P2, P5): a `log` event is parsed for its level and nothing else, so its text is
// never held; an `exception` is turned into a record whose text has been redacted and
// truncated before anything else sees it (3.4).

import { parseRequestEvent, type RequestTrace } from "./requestTraceCore";
import { cleanFrame, MAX_FRAMES, type MessageMode, redactMessage, safeName, stripControl, truncateChars } from "./tailRedactCore";

export type LogLevel = "info" | "warn" | "error";

/** The longest request id kept (a trace key is built from it). */
export const MAX_ID = 64;

/** At most this many steps of a `request` are kept (bynk keeps 200, `bynk-cli.md:509-511`). */
export const MAX_STEPS = 200;

/** Whether the frames this run maps are read from a build of the same sources as the last recorded
 *  deploy (bynk-lang/bynk#5049). Anything but the two claims is `unknown`: nothing is claimed. */
export type Mapping = "same" | "differs" | "unknown";

export interface TailStarted {
  event: "tail_started";
  worker: string;
  context: string;
  samplingRate?: number;
  status: string[];
  method: string[];
  /** The `--env` the tail was asked for (#5047), when bynk says it. */
  environment?: string;
  /** The deployed script name passed to `wrangler tail` (#5047). */
  script?: string;
  mapping: Mapping;
  /** The fraction of requests the last recorded deploy samples, 0 to 1 (#5052); absent when the lock
   *  records none. The Cloudflare account id on this event is deliberately not read: nothing here
   *  needs it. */
  traceSample?: number;
}

/** A Worker's `wrangler tail` ended in a run of several (#5048); the others carry on. */
export interface TailEnded {
  event: "tail_ended";
  worker: string;
  /** Wrangler's exit code. */
  code: number;
}

/** A tail-info message Wrangler sent about the tail itself (#5046). Its `message` is free text and is
 *  never read. Any type but the two the extension acts on is `other`. */
export interface TailInfo {
  event: "tail_info";
  kind: "overload" | "overload-stop" | "other";
  worker: string;
  /** When Cloudflare said it (epoch ms), or null. */
  at: number | null;
}

/** A `log` event reduced to what is allowed to be kept: that one happened, and how severe. */
export interface TailLog {
  event: "log";
  level: LogLevel;
}

/** An `exception` as the extension may keep it. */
export interface TailException {
  event: "exception";
  worker: string;
  context: string;
  outcome: string | null;
  method: string | null;
  /** The declared route pattern (`/orders/:id`), as bynk reports it; never a raw path. */
  route: string | null;
  status: number | null;
  /** When it was thrown (epoch ms, bynk's `at`, #5045), or null when bynk gave none or one that is not a
   *  plausible time. Ordering and "when it happened" use this; receipt time is the fallback. */
  at: number | null;
  /** Identifier-shaped, else `Error` (P4): what a diagnostic or a lens may say. */
  name: string;
  /** The raw name, redacted and truncated like a message, when it differed from `name`; for
   *  the tree only (P6). */
  nameDetail?: string;
  /** Redacted and truncated (P6); empty in `hidden` mode. */
  message: string;
  /** True when bynk's `message` was a stack frame, not text (bynk-lang/bynk#5185): there is no message. */
  noMessage?: true;
  /** Cleaned frames, at most `MAX_FRAMES`; frames into generated code stay as bynk gave them. */
  frames: string[];
}

export interface TailRequest {
  event: "request";
  trace: RequestTrace;
  /** When it happened (epoch ms, #5045), or null as for `TailException.at`. */
  at: number | null;
}

export type TailEvent = TailStarted | TailEnded | TailInfo | TailLog | TailException | TailRequest;

export interface ParseOptions {
  /** The extension's clock when the line was read: the fallback time, and what an event's own time is
   *  checked against. */
  now: number;
  messages?: MessageMode;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** An HTTP status, or null for anything else (a missing, non-integer or out-of-range value). */
function parseStatus(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 100 && v <= 599 ? v : null;
}

/** Events dated before this are not times (a counter, a zero, a seconds value read as milliseconds). */
const EARLIEST_AT = Date.UTC(2020, 0, 1);
/** How far past the extension's clock an event's time may be before it is not believed: clock skew
 *  between Cloudflare and this machine is allowed for, a date in the future is not. */
export const MAX_SKEW_MS = 10 * 60 * 1000;

/** An event's `at` (bynk-lang/bynk#5045): epoch milliseconds as an integer, within what is plausible
 *  against `now`, else null. Null makes the event fall back to its receipt time, never to a guess. */
export function parseEventTime(v: unknown, now: number): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= EARLIEST_AT && v <= now + MAX_SKEW_MS ? v : null;
}

/** A bynk-written name for display (an environment, a script): one line, bounded; or undefined. */
function plain(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const text = truncateChars(stripControl(v).trim(), 128);
  return text === "" ? undefined : text;
}

/** A V8 stack frame: `at fn (file:line:col)` or `at file:line:col`, one line, `line:col` and a file-like path
 *  required. Anything looser would move Worker text into `frames`, which are not redacted. */
const FRAME_FILE = String.raw`[^\s()]*[./\\][^\s()]*:\d+:\d+`;
const STACK_FRAME = new RegExp(String.raw`^at (?:(?:async |new )?[^\s()]+(?: \[as [^\s\]]+\])? \(${FRAME_FILE}\)|${FRAME_FILE})$`);

export function isStackFrame(text: string): boolean {
  return STACK_FRAME.test(text.trim());
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** Parse one stdout line of `bynk tail --format json`, or `undefined` for anything that is not a
 *  known event (an unknown event, a non-object, malformed JSON, a missing required field). */
export function parseTailEvent(line: string, opts: ParseOptions): TailEvent | undefined {
  const text = line.trim();
  if (!text.startsWith("{")) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isObject(raw)) return undefined;
  switch (raw.event) {
    case "tail_started": {
      const worker = str(raw.worker);
      const context = str(raw.context);
      if (worker === null || context === null) return undefined;
      const rate = raw.sampling_rate;
      const sample = raw.trace_sample;
      const environment = plain(raw.environment);
      const script = plain(raw.script);
      return {
        event: "tail_started",
        worker,
        context,
        ...(typeof rate === "number" && Number.isFinite(rate) ? { samplingRate: rate } : {}),
        status: strings(raw.status),
        method: strings(raw.method),
        ...(environment !== undefined ? { environment } : {}),
        ...(script !== undefined ? { script } : {}),
        mapping: raw.mapping === "same" || raw.mapping === "differs" ? raw.mapping : "unknown",
        ...(typeof sample === "number" && Number.isFinite(sample) && sample >= 0 && sample <= 1 ? { traceSample: sample } : {}),
      };
    }
    case "tail_ended": {
      const worker = str(raw.worker);
      if (worker === null) return undefined;
      const code = typeof raw.code === "number" && Number.isInteger(raw.code) && raw.code >= 0 && raw.code <= 255 ? raw.code : 1;
      return { event: "tail_ended", worker: worker.slice(0, MAX_ID), code };
    }
    case "tail_info": {
      // The message is Cloudflare's free text and is not read (P5); the type says what happened.
      const worker = str(raw.worker);
      if (worker === null) return undefined;
      const kind = raw.type === "overload" || raw.type === "overload-stop" ? raw.type : "other";
      return { event: "tail_info", kind, worker: worker.slice(0, MAX_ID), at: parseEventTime(raw.at, opts.now) };
    }
    case "log": {
      // The text is never read (P5).
      const level = raw.level === "warn" || raw.level === "error" ? raw.level : "info";
      return { event: "log", level };
    }
    case "exception": {
      const worker = str(raw.worker);
      const context = str(raw.context);
      if (worker === null || context === null) return undefined;
      // `--omit-text` (#5050) leaves the message out altogether; that is an empty message, not a bad event.
      const text = typeof raw.message === "string" ? raw.message : "";
      const mode = opts.messages ?? "redacted";
      const rawName = str(raw.name);
      const name = safeName(rawName);
      // bynk v0.909.1 sends the first frame as `message` and leaves it out of `frames` (bynk-lang/bynk#5185):
      // it is no message, and it is the real top frame.
      // Never in `hidden` mode: text is not moved into frames there, whatever it looks like.
      const messageIsFrame = mode !== "hidden" && isStackFrame(text);
      const rawFrames = (Array.isArray(raw.frames) ? raw.frames : []).filter((f): f is string => typeof f === "string");
      const frames = (messageIsFrame ? [text, ...rawFrames] : rawFrames)
        .slice(0, MAX_FRAMES)
        .map(cleanFrame)
        .filter((f) => f !== "");
      const out: TailException = {
        event: "exception",
        worker,
        context,
        outcome: str(raw.outcome),
        method: str(raw.method),
        route: str(raw.route),
        status: parseStatus(raw.status),
        at: parseEventTime(raw.at, opts.now),
        name,
        message: messageIsFrame ? "" : redactMessage(text, mode),
        ...(messageIsFrame ? { noMessage: true as const } : {}),
        frames,
      };
      if (rawName !== null && rawName !== name && mode === "redacted") {
        const detail = redactMessage(rawName, mode);
        if (detail !== "") out.nameDetail = detail;
      }
      return out;
    }
    case "request": {
      const trace = parseRequestEvent(raw, opts.now);
      if (!trace) return undefined;
      // `parseRequestEvent` keeps every step it can read; bound them here.
      if (trace.steps.length > MAX_STEPS) {
        trace.steps = trace.steps.slice(0, MAX_STEPS);
        trace.truncated = true; // more steps happened than are listed
      }
      if (parseStatus(trace.status) === null) trace.status = 0;
      // Ids are part of a trace key (`prod:<environment>:<worker>:<id>`), which is bounded where it is made.
      trace.id = trace.id.slice(0, MAX_ID);
      trace.context = trace.context.slice(0, MAX_ID);
      if (trace.worker !== undefined) trace.worker = trace.worker.slice(0, MAX_ID);
      if (trace.memberContext !== undefined) trace.memberContext = trace.memberContext.slice(0, MAX_ID);
      if (trace.parent !== null) trace.parent = trace.parent.slice(0, MAX_ID);
      for (const step of trace.steps) if (step.request !== undefined) step.request = step.request.slice(0, MAX_ID);
      // A fault's message is Worker-authored text like an exception's (fact 5, P6).
      if (trace.fault) {
        trace.fault = {
          message: redactMessage(trace.fault.message, opts.messages ?? "redacted"),
          frames: trace.fault.frames.slice(0, MAX_FRAMES).map(cleanFrame).filter((f) => f !== ""),
        };
      }
      return { event: "request", trace, at: parseEventTime(raw.at, opts.now) };
    }
    default:
      return undefined;
  }
}
