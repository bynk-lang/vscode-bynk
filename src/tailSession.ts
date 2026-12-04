// #223/#224 slice 1 (docs/design/production-observability.md, 3.1 to 3.3): one `bynk tail` child for
// one (environment, Worker): spawn, read, stop, and reconnect. No `vscode` import: the child is
// started by an injected function, the clock, the random source and the timers are injectable, so a
// unit test drives it against the stand-in `bynk` (test/fixtures/fake-bynk) with real processes and
// no Cloudflare, and the hub wires the same code to the editor.
//
// What it keeps: parsed events waiting in a bounded queue, the last 20 stderr lines in memory, and
// counters. Nothing is written to disk, and no event text goes to any log or output channel (P5).

import type { ChildProcess } from "node:child_process";

import { killTree } from "./proc";
import { type MessageMode, stripControl, truncateChars } from "./tailRedactCore";
import { parseTailEvent, type TailEvent } from "./tailEventsCore";
import {
  BATCH,
  emptyCounters,
  IngestQueue,
  LineFramer,
  MAX_LINE_BYTES,
  MAX_QUEUE,
  ReconnectPolicy,
  type StreamCounters,
} from "./tailStreamCore";

export type SessionState = "starting" | "streaming" | "reconnecting" | "failed" | "stopped";

/** A stretch in which the stream was down and nothing was read (3.3): counts across it may be
 *  incomplete. */
export interface Gap {
  from: number;
  /** Undefined while still disconnected. */
  to?: number;
}

export interface SessionInfo {
  environment: string;
  context: string | undefined;
  state: SessionState;
  /** The retry in progress, 1-based, of `MAX_ATTEMPTS`. */
  attempt: number | undefined;
  /** The Worker `tail_started` named. */
  worker: string | undefined;
  /** Why it failed, in a sentence, when `state` is `failed`. */
  reason: string | undefined;
  /** The last stderr lines (in memory only), shown only when the user asks. */
  stderr: readonly string[];
  gaps: readonly Gap[];
  counters: Readonly<StreamCounters>;
  /** Log events seen: counted, never kept (P5). */
  logs: number;
  /** When anything was last read (the extension's clock), for the idle stop. */
  lastActivity: number;
}

/** An event read from the stream, with the extension's clock when it was read (bynk's events carry
 *  no time, F1). */
export interface Received {
  event: TailEvent;
  at: number;
}

export interface TailSessionOptions {
  environment: string;
  context?: string;
  /** Start the child; it is stopped with `killTree`. */
  spawn: () => ChildProcess;
  messages?: MessageMode;
  now?: () => number;
  random?: () => number;
  /** How often queued events are applied (design: 250 ms). */
  tickMs?: number;
  /** After SIGTERM, how long before SIGKILL (design: 3 s). */
  killGraceMs?: number;
  /** Scale the reconnect delays: a test passes a small number to avoid waiting seconds. */
  delayScale?: number;
  /** Applied events, in batches (the hub's stores). */
  onEvents?: (events: Received[]) => void;
  /** Every change of `info()`. */
  onChange?: (info: SessionInfo) => void;
}

const STDERR_LINES = 20;
const STDERR_CHARS = 300;

export class TailSession {
  private state: SessionState = "starting";
  private attempt: number | undefined;
  private worker: string | undefined;
  private reason: string | undefined;
  private lastActivity: number;
  private logs = 0;
  private readonly gaps: Gap[] = [];
  private readonly stderr: string[] = [];
  private readonly counters: StreamCounters = emptyCounters();
  private readonly queue = new IngestQueue<Received>(MAX_QUEUE, this.counters);
  private readonly policy: ReconnectPolicy;
  private child: ChildProcess | undefined;
  private tick: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private killTimer: ReturnType<typeof setTimeout> | undefined;
  private stopping = false;
  private stoppedResolve: (() => void) | undefined;
  private readonly stoppedPromise: Promise<void>;
  private readonly now: () => number;

  constructor(private readonly opts: TailSessionOptions) {
    this.now = opts.now ?? Date.now;
    this.lastActivity = this.now();
    this.policy = new ReconnectPolicy(opts.random);
    this.stoppedPromise = new Promise((resolve) => (this.stoppedResolve = resolve));
  }

  info(): SessionInfo {
    return {
      environment: this.opts.environment,
      context: this.opts.context,
      state: this.state,
      attempt: this.attempt,
      worker: this.worker,
      reason: this.reason,
      stderr: [...this.stderr],
      gaps: this.gaps.map((g) => ({ ...g })),
      counters: { ...this.counters },
      logs: this.logs,
      lastActivity: this.lastActivity,
    };
  }

  /** Whether the session is over for good (stopped, or failed with nothing left to try). */
  get finished(): boolean {
    return this.state === "stopped" || this.state === "failed";
  }

  /** Resolves once the child has exited after `stop` (or at once when there was none). */
  get stopped(): Promise<void> {
    return this.stoppedPromise;
  }

  start(): void {
    this.launch();
  }

  /** Stop: cancel any retry, end the child's whole process tree, and resolve when it has gone. */
  stop(): Promise<void> {
    // Idempotent: a second Stop (twice in a row, racing the idle stop, a removed folder, dispose)
    // returns the stop already under way, with no second signal and no second timer.
    if (this.stopping || this.state === "stopped") return this.stoppedPromise;
    this.stopping = true;
    this.policy.stop();
    if (this.retry) clearTimeout(this.retry);
    this.retry = undefined;
    const child = this.child;
    if (!child) {
      this.finishStop();
      return this.stoppedPromise;
    }
    killTree(child);
    // SIGTERM is what `bynk tail` traps; if it does not leave, end it (new code here: `killTree`
    // has no escalation). On Windows `killTree` is already `taskkill /T /F`.
    this.killTimer = setTimeout(() => {
      if (this.child === child) killTree(child, "SIGKILL");
      // Even a SIGKILL that does not reach it must not leave the caller waiting for ever.
      this.killTimer = setTimeout(() => this.finishStop(), 2000);
    }, this.opts.killGraceMs ?? 3000);
    return this.stoppedPromise;
  }

  private changed(): void {
    this.opts.onChange?.(this.info());
  }

  private set(state: SessionState, extra: { attempt?: number; reason?: string } = {}): void {
    this.state = state;
    this.attempt = extra.attempt;
    this.reason = extra.reason;
    this.changed();
  }

  private launch(): void {
    if (this.stopping) return;
    const reconnecting = this.gaps.length > 0 && this.gaps[this.gaps.length - 1].to === undefined;
    if (!reconnecting) this.set("starting");
    let child: ChildProcess;
    try {
      child = this.opts.spawn();
    } catch (e) {
      this.exited(undefined, `could not start \`bynk\`: ${truncateChars(stripControl(String(e)), STDERR_CHARS)}`);
      return;
    }
    this.child = child;
    const framer = new LineFramer(MAX_LINE_BYTES, this.counters);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      for (const line of framer.push(chunk)) this.line(line);
    });
    const errFramer = new LineFramer();
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      for (const line of errFramer.push(chunk)) this.stderrLine(line);
    });
    child.once("error", (e) => this.exited(child, `could not run \`bynk\`: ${truncateChars(stripControl(String(e.message ?? e)), STDERR_CHARS)}`));
    child.once("close", () => {
      const rest = framer.finish();
      if (rest !== undefined) this.line(rest);
      this.exited(child);
    });
  }

  private stderrLine(raw: string): void {
    const line = truncateChars(stripControl(raw).trim(), STDERR_CHARS);
    if (line === "") return;
    this.stderr.push(line);
    if (this.stderr.length > STDERR_LINES) this.stderr.shift();
  }

  private line(line: string): void {
    const at = this.now();
    const event = parseTailEvent(line, { now: at, messages: this.opts.messages });
    if (!event) return;
    this.lastActivity = at;
    switch (event.event) {
      case "tail_started": {
        this.policy.started(at);
        this.worker = event.worker;
        const open = this.gaps[this.gaps.length - 1];
        if (open && open.to === undefined) open.to = at;
        this.set("streaming");
        return;
      }
      case "log":
        this.logs += 1; // counted for the status, never kept (P5)
        return;
      default:
        this.queue.push({ event, at });
        this.schedule();
    }
  }

  private schedule(): void {
    if (this.tick) return;
    this.tick = setTimeout(() => {
      this.tick = undefined;
      this.flush(BATCH);
      if (this.queue.length > 0) this.schedule();
    }, this.opts.tickMs ?? 250);
  }

  private flush(n: number): void {
    const batch = this.queue.drain(n);
    if (batch.length > 0) this.opts.onEvents?.(batch);
  }

  private exited(child: ChildProcess | undefined, spawnFailure?: string): void {
    if (child !== undefined && child !== this.child) return; // an older child
    this.child = undefined;
    if (this.killTimer) clearTimeout(this.killTimer);
    this.killTimer = undefined;
    // What was read before it ended is applied, not lost.
    if (this.tick) clearTimeout(this.tick);
    this.tick = undefined;
    while (this.queue.length > 0) this.flush(BATCH);
    const now = this.now();
    const decision = this.policy.exited(now);
    switch (decision.action) {
      case "stopped":
        this.finishStop();
        return;
      case "failed-to-start":
        this.set("failed", { reason: spawnFailure ?? "`bynk tail` ended before it started" });
        return;
      case "give-up":
        this.set("failed", { reason: `the stream dropped and ${decision.attempts} reconnect attempts did not restore it` });
        return;
      case "retry": {
        const open = this.gaps[this.gaps.length - 1];
        if (!open || open.to !== undefined) this.gaps.push({ from: now });
        this.set("reconnecting", { attempt: decision.attempt });
        this.retry = setTimeout(() => {
          this.retry = undefined;
          this.launch();
        }, Math.round(decision.delayMs * (this.opts.delayScale ?? 1)));
      }
    }
  }

  private finishStop(): void {
    if (this.killTimer) clearTimeout(this.killTimer);
    this.killTimer = undefined;
    if (this.tick) clearTimeout(this.tick);
    this.tick = undefined;
    this.queue.clear();
    this.child = undefined;
    const open = this.gaps[this.gaps.length - 1];
    if (open && open.to === undefined) open.to = this.now();
    this.set("stopped");
    this.stoppedResolve?.();
  }
}
