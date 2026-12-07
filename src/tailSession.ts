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
import { type Mapping, parseTailEvent, type TailEvent } from "./tailEventsCore";
import { inHappenedOrder, ReconnectDedupe } from "./tailOrderCore";
import { tailFlagRefusal } from "./tailArgsCore";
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

/** A stretch in which Cloudflare said it was dropping messages for a Worker (`tail_info` `overload`, until
 *  `overload-stop`, #5046): counts for that Worker across it are incomplete, and this is the evidence. */
export interface OverloadSpan {
  worker: string;
  /** The event's time where it had one, else when it was read. */
  from: number;
  /** Undefined while still overloaded. */
  to?: number;
}

/** One Worker of a run, as its `tail_started` described it. */
export interface WorkerInfo {
  worker: string;
  context: string;
  /** The `--env` bynk reports (#5047). */
  environment?: string;
  /** The deployed script name (#5047). */
  script?: string;
  mapping: Mapping;
  /** What the last recorded deploy samples, as a fraction (#5052). */
  traceSample?: number;
  /** Its `wrangler tail` ended with this exit code while the run carried on (#5048). */
  endedCode?: number;
  /** Cloudflare is dropping messages for it now. */
  overloaded: boolean;
}

export interface SessionInfo {
  environment: string;
  /** The contexts the watch named, or undefined for the project's only Worker. */
  contexts: readonly string[] | undefined;
  /** The first of `contexts`, for a message that names one. */
  context: string | undefined;
  state: SessionState;
  /** The retry in progress, 1-based, of `MAX_ATTEMPTS`. */
  attempt: number | undefined;
  /** The first Worker `tail_started` named. */
  worker: string | undefined;
  /** Every Worker of the run that has started (a run of several has a `tail_started` for each). */
  workers: readonly WorkerInfo[];
  overloads: readonly OverloadSpan[];
  /** Events dropped as replays after a reconnect (event time, #5045). */
  duplicates: number;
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

/** An event read from the stream, with the extension's clock when it was read. The event's own time is on
 *  the event (`at`); `whenHappened` says which of the two to use. */
export interface Received {
  event: TailEvent;
  at: number;
}

export interface TailSessionOptions {
  environment: string;
  /** The contexts the run tails; absent for a project with one Worker. */
  contexts?: readonly string[];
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
  private readonly workers = new Map<string, WorkerInfo>();
  private readonly overloads: OverloadSpan[] = [];
  private readonly dedupe = new ReconnectDedupe();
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
      contexts: this.opts.contexts,
      context: this.opts.contexts?.[0],
      state: this.state,
      attempt: this.attempt,
      worker: this.workers.keys().next().value,
      workers: [...this.workers.values()].map((w) => ({ ...w })),
      overloads: this.overloads.map((o) => ({ ...o })),
      duplicates: this.dedupe.duplicates,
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
        // A new tail of a Worker knows nothing of an overload of the last one.
        this.closeOverload(event.worker, at);
        this.workers.set(event.worker, {
          worker: event.worker,
          context: event.context,
          ...(event.environment !== undefined ? { environment: event.environment } : {}),
          ...(event.script !== undefined ? { script: event.script } : {}),
          mapping: event.mapping,
          ...(event.traceSample !== undefined ? { traceSample: event.traceSample } : {}),
          overloaded: false,
        });
        const open = this.gaps[this.gaps.length - 1];
        if (open && open.to === undefined) open.to = at;
        this.set("streaming");
        return;
      }
      case "tail_ended": {
        // One Worker's tail ended and the run carries on (#5048); a run of one ends with the process.
        const w = this.workers.get(event.worker);
        if (w) w.endedCode = event.code;
        this.closeOverload(event.worker, at);
        this.changed();
        return;
      }
      case "tail_info": {
        this.tailInfo(event, at);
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

  /** Cloudflare's overload message for a Worker (#5046), and the end of it. Anything else it sends about
   *  the tail is ignored: only what the extension knows the meaning of changes what it says. */
  private tailInfo(event: Extract<TailEvent, { event: "tail_info" }>, received: number): void {
    const w = this.workers.get(event.worker);
    if (event.kind === "overload") {
      if (!w || w.overloaded) return;
      w.overloaded = true;
      this.overloads.push({ worker: event.worker, from: event.at ?? received });
      if (this.overloads.length > 50) this.overloads.shift(); // bounded: a flapping tail is not a leak
    } else if (event.kind === "overload-stop") {
      this.closeOverload(event.worker, event.at ?? received);
    } else {
      return;
    }
    this.changed();
  }

  private closeOverload(worker: string, at: number): void {
    const w = this.workers.get(worker);
    if (w) w.overloaded = false;
    for (let i = this.overloads.length - 1; i >= 0; i--) {
      const span = this.overloads[i];
      if (span.worker === worker && span.to === undefined) span.to = Math.max(at, span.from);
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
    // A replay after a reconnect is dropped, and the rest are applied in the order they happened, not
    // the order they were read (Workers of one run interleave).
    const batch = inHappenedOrder(this.queue.drain(n).filter((r) => !this.dedupe.isDuplicate(r.event)));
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
        this.set("failed", { reason: spawnFailure ?? tailFlagRefusal(this.stderr) ?? "`bynk tail` ended before it started" });
        return;
      case "give-up":
        this.set("failed", { reason: `the stream dropped and ${decision.attempts} reconnect attempts did not restore it` });
        return;
      case "retry": {
        const open = this.gaps[this.gaps.length - 1];
        if (!open || open.to !== undefined) this.gaps.push({ from: now });
        this.dedupe.dropped();
        for (const w of this.workers.values()) this.closeOverload(w.worker, now);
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
    this.dedupe.clear();
    this.child = undefined;
    const open = this.gaps[this.gaps.length - 1];
    if (open && open.to === undefined) open.to = this.now();
    this.set("stopped");
    this.stoppedResolve?.();
  }
}
