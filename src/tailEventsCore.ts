// #223/#224 slice 0 (docs/design/production-observability.md, 2.2 and 3.4): the line-delimited
// events `bynk tail --format json` writes, as bynk v0.902.18 writes them (`bynk/src/tail.rs`
// `TailEvent`, :46-98; `bynk-cli.md` "bynk tail"). Parsers are total: a field bynk adds is
// ignored, anything malformed is `undefined`, and nothing here throws. No `vscode` import, so
// the unit tests compile against it directly.
//
// Privacy (P2, P5): a `log` event is parsed for its level and nothing else, so its text is
// never held; an `exception` is turned into a record whose text has been redacted and
// truncated before anything else sees it (3.4).

import { parseRequestEvent, type RequestTrace } from "./requestTraceCore";
import { cleanFrame, MAX_FRAMES, type MessageMode, redactMessage, safeName } from "./tailRedactCore";

export type LogLevel = "info" | "warn" | "error";

/** The longest request id kept (a trace key is built from it). */
export const MAX_ID = 64;

/** At most this many steps of a `request` are kept (bynk keeps 200, `bynk-cli.md:509-511`). */
export const MAX_STEPS = 200;

export interface TailStarted {
  event: "tail_started";
  worker: string;
  context: string;
  samplingRate?: number;
  status: string[];
  method: string[];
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
  /** Identifier-shaped, else `Error` (P4): what a diagnostic or a lens may say. */
  name: string;
  /** The raw name, redacted and truncated like a message, when it differed from `name`; for
   *  the tree only (P6). */
  nameDetail?: string;
  /** Redacted and truncated (P6); empty in `hidden` mode. */
  message: string;
  /** Cleaned frames, at most `MAX_FRAMES`; frames into generated code stay as bynk gave them. */
  frames: string[];
}

export interface TailRequest {
  event: "request";
  trace: RequestTrace;
}

export type TailEvent = TailStarted | TailLog | TailException | TailRequest;

export interface ParseOptions {
  /** The extension's clock when the line was read; bynk's events carry no time (F1). */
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
      return {
        event: "tail_started",
        worker,
        context,
        ...(typeof rate === "number" && Number.isFinite(rate) ? { samplingRate: rate } : {}),
        status: strings(raw.status),
        method: strings(raw.method),
      };
    }
    case "log": {
      // The text is never read (P5).
      const level = raw.level === "warn" || raw.level === "error" ? raw.level : "info";
      return { event: "log", level };
    }
    case "exception": {
      const worker = str(raw.worker);
      const context = str(raw.context);
      if (worker === null || context === null || typeof raw.message !== "string") return undefined;
      const mode = opts.messages ?? "redacted";
      const rawName = str(raw.name);
      const name = safeName(rawName);
      const frames = (Array.isArray(raw.frames) ? raw.frames : [])
        .filter((f): f is string => typeof f === "string")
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
        name,
        message: redactMessage(raw.message, mode),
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
      if (trace.parent !== null) trace.parent = trace.parent.slice(0, MAX_ID);
      for (const step of trace.steps) if (step.request !== undefined) step.request = step.request.slice(0, MAX_ID);
      // A fault's message is Worker-authored text like an exception's (fact 5, P6).
      if (trace.fault) {
        trace.fault = {
          message: redactMessage(trace.fault.message, opts.messages ?? "redacted"),
          frames: trace.fault.frames.slice(0, MAX_FRAMES).map(cleanFrame).filter((f) => f !== ""),
        };
      }
      return { event: "request", trace };
    }
    default:
      return undefined;
  }
}
