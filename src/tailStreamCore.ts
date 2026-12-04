// #223/#224 slice 0 (docs/design/production-observability.md, 3.2 and 3.3): framing a child's
// stdout into lines under a byte cap, the bounded queue between the parser and the stores,
// and the reconnect schedule. No process, no timers, no `vscode`: the clock and the random
// source are passed in, so a test runs an hour in no time.

/** One stdout line is at most this many bytes (Cloudflare caps a request's log data at 256 KB). */
export const MAX_LINE_BYTES = 512 * 1024;
/** Events waiting for the stores, per process. */
export const MAX_QUEUE = 1000;
/** Events applied per tick. */
export const BATCH = 200;

export interface StreamCounters {
  /** Lines dropped because they exceeded `MAX_LINE_BYTES`. */
  oversized: number;
  /** Events dropped because the queue was full. */
  overQueue: number;
}

export function emptyCounters(): StreamCounters {
  return { oversized: 0, overQueue: 0 };
}

/** Splits text chunks into lines (`\n` or `\r\n`). A line that grows past the cap is dropped whole,
 *  once, and the framer skips to the next newline; a final unterminated line is returned by
 *  `finish`. Memory is bounded by the cap however the chunks fall. */
export class LineFramer {
  private rest = "";
  private discarding = false;
  readonly counters: StreamCounters;

  constructor(
    private readonly maxBytes = MAX_LINE_BYTES,
    counters: StreamCounters = emptyCounters(),
  ) {
    this.counters = counters;
  }

  push(chunk: string): string[] {
    const lines: string[] = [];
    let start = 0;
    for (;;) {
      const nl = chunk.indexOf("\n", start);
      if (nl === -1) break;
      const piece = chunk.slice(start, nl);
      start = nl + 1;
      if (this.discarding) {
        this.discarding = false;
        this.rest = "";
        continue;
      }
      const line = this.rest + piece;
      this.rest = "";
      if (Buffer.byteLength(line) > this.maxBytes) {
        this.counters.oversized += 1;
        continue;
      }
      lines.push(line.endsWith("\r") ? line.slice(0, -1) : line);
    }
    const tail = chunk.slice(start);
    if (!this.discarding) {
      this.rest += tail;
      if (Buffer.byteLength(this.rest) > this.maxBytes) {
        this.counters.oversized += 1;
        this.rest = "";
        this.discarding = true;
      }
    }
    return lines;
  }

  /** The output ended: a last line with no newline, when it is whole and within the cap. */
  finish(): string | undefined {
    const last = this.rest;
    this.rest = "";
    this.discarding = false;
    return last === "" ? undefined : last;
  }
}

/** A bounded queue of events between the parser and the stores. When full, the oldest event is
 *  dropped (and counted), never the newest: the freshest events are the ones a user is
 *  waiting on. */
export class IngestQueue<T> {
  private items: T[] = [];
  constructor(
    private readonly max = MAX_QUEUE,
    readonly counters: StreamCounters = emptyCounters(),
  ) {}

  get length(): number {
    return this.items.length;
  }

  push(item: T): void {
    this.items.push(item);
    if (this.items.length > this.max) {
      this.items.shift();
      this.counters.overQueue += 1;
    }
  }

  /** Up to `n` events, oldest first. */
  drain(n = BATCH): T[] {
    return this.items.splice(0, n);
  }

  clear(): void {
    this.items = [];
  }
}

// -- Reconnection (3.3) --

/** Seconds before each retry. */
export const BACKOFF_SECONDS = [2, 4, 8, 16, 30] as const;
/** One attempt per entry of `BACKOFF_SECONDS`: the cap is the safety control, and a delay that
 *  no attempt could reach (the design note's first draft listed a sixth, 60 s) is not kept.
 *  `reconnectDelayMs` still clamps to the last entry, so a longer schedule is one edit. */
export const MAX_ATTEMPTS = BACKOFF_SECONDS.length;
/** A stream this long without a drop starts the attempts over. */
export const RESET_AFTER_MS = 10 * 60 * 1000;
/** Jitter: the delay is scaled by a factor in `[1 - JITTER, 1 + JITTER]`. */
export const JITTER = 0.2;

/** The delay before retry number `attempt` (1-based), jittered by `random()` in `[0, 1)`. */
export function reconnectDelayMs(attempt: number, random: () => number): number {
  const seconds = BACKOFF_SECONDS[Math.min(Math.max(attempt, 1), BACKOFF_SECONDS.length) - 1];
  const factor = 1 - JITTER + 2 * JITTER * Math.min(Math.max(random(), 0), 0.999999);
  return Math.round(seconds * 1000 * factor);
}

export type ExitDecision =
  /** Wait `delayMs`, then start again; `attempt` of `MAX_ATTEMPTS`. */
  | { action: "retry"; delayMs: number; attempt: number }
  /** The very first start ended before `tail_started`: it did not start. Show why; never retry
   *  automatically. (A *retry* that ends before `tail_started` is not this: it uses up an
   *  attempt and backs off.) */
  | { action: "failed-to-start" }
  /** The attempts are used up. */
  | { action: "give-up"; attempts: number }
  /** The user stopped it. */
  | { action: "stopped" };

/** The reconnect policy of one (environment, Worker) process: pure state, driven by `started`,
 *  `exited` and `stop`. After `stop` nothing is ever retried. */
export class ReconnectPolicy {
  private attempts = 0;
  private startedAt: number | undefined;
  private stopped = false;

  constructor(private readonly random: () => number = Math.random) {}

  /** `tail_started` was read at `now`. */
  started(now: number): void {
    this.startedAt = now;
  }

  /** The user stopped the watch (cancels any pending retry as well). */
  stop(): void {
    this.stopped = true;
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  /** The process ended at `now`. */
  exited(now: number): ExitDecision {
    if (this.stopped) return { action: "stopped" };
    const streamed = this.startedAt;
    this.startedAt = undefined;
    // Only the first start is "never retry": once a sequence has begun (`attempts > 0`), a retry
    // that ends before `tail_started` uses up an attempt like any other drop.
    if (streamed === undefined && this.attempts === 0) return { action: "failed-to-start" };
    if (streamed !== undefined && now - streamed >= RESET_AFTER_MS) this.attempts = 0;
    if (this.attempts >= MAX_ATTEMPTS) return { action: "give-up", attempts: this.attempts };
    this.attempts += 1;
    return { action: "retry", delayMs: reconnectDelayMs(this.attempts, this.random), attempt: this.attempts };
  }
}
