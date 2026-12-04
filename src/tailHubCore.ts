// #223/#224 slice 1 (docs/design/production-observability.md, 3.1, 3.5, 4.3 and 6): the hub that owns
// the watch sessions, the data they feed and the one idle timer, with the text the consent modal
// and the status bar show. No `vscode` import: timers and the clock are injected, so a unit test
// runs an hour in no time, and `tailHub.ts` wires it to the editor.
//
// Privacy (binding, P1 to P12): a watch starts only when asked; its data is in memory and goes with
// Stop (per environment) and with the window; the status line says what is being read.

import { buildTailArgs } from "./tailArgsCore";
import { type MessageMode } from "./tailRedactCore";
import { ErrorGroups } from "./tailGroupsCore";
import { MAX_ATTEMPTS } from "./tailStreamCore";
import { type Received, type SessionInfo, TailSession, type TailSessionOptions } from "./tailSession";
import type { ChildProcess } from "node:child_process";
import { resolveScope, type WorkerGroup } from "./workerGroups";

// -- Settings (P3, P6, P7, P12) --

export interface ProductionSettings {
  confirmStart: boolean;
  /** Processes at once; 1 by default until bynk builds per process (3.1, question 6). */
  maxWorkers: number;
  /** Stop after this many minutes with no event; 0 never stops on idle (P7). */
  idleMinutes: number;
  /** Wrangler statuses to keep; empty is no filter (P3). */
  status: string[];
  methods: string[];
  samplingRate: number | undefined;
  messages: MessageMode;
}

export const DEFAULT_SETTINGS: ProductionSettings = {
  confirmStart: true,
  maxWorkers: 1,
  idleMinutes: 60,
  status: [],
  methods: [],
  samplingRate: undefined,
  messages: "redacted",
};

/** The settings as the extension may use them: an invalid value is the default, a number is
 *  clamped, and the memory caps are not settings at all (P12). `get` reads one key of
 *  `bynk.production.*`. */
export function readSettings(get: (key: string) => unknown): ProductionSettings {
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const int = (v: unknown, d: number, min: number, max: number) =>
    typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d;
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const status = get("status");
  const rate = get("samplingRate");
  return {
    confirmStart: bool(get("confirmStart"), DEFAULT_SETTINGS.confirmStart),
    maxWorkers: int(get("maxWorkers"), DEFAULT_SETTINGS.maxWorkers, 1, 4),
    idleMinutes: int(get("idleMinutes"), DEFAULT_SETTINGS.idleMinutes, 0, 24 * 60),
    status: status === "error" ? ["error"] : [],
    methods: list(get("method")),
    samplingRate: typeof rate === "number" && Number.isFinite(rate) && rate > 0 && rate <= 1 ? rate : undefined,
    messages: get("messages") === "hidden" ? "hidden" : "redacted",
  };
}

// -- The hub --

export interface WatchRequest {
  root: string;
  environment: string;
  /** The context (or a Worker group's key) to tail; absent when the project has one Worker. */
  context?: string;
}

export type Notice =
  | { kind: "started"; environment: string }
  | { kind: "stopped"; environment: string; idle: boolean }
  | { kind: "reconnecting"; environment: string; attempt: number }
  | { kind: "failed"; environment: string; reason: string; context?: string }
  | { kind: "dropped"; environment: string; oversized: number; overQueue: number };

export interface HubOptions {
  settings: () => ProductionSettings;
  /** Start the `bynk tail` child for already-built arguments. */
  spawn: (args: string[], root: string) => ChildProcess;
  now?: () => number;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** A one-off announcement: a watch started, stopped, reconnecting, or dropping events. */
  notify?: (notice: Notice) => void;
  /** The summary changed (the status bar). */
  onChange?: () => void;
  /** Applied events, for the consumers: the production traces (#224) take the `request` events.
   *  Exceptions are also kept in `groups`. `worker` is the one `tail_started` named. */
  onEvents?: (environment: string, worker: string | undefined, events: Received[]) => void;
  /** An environment's data was cleared by Stop (or all of it, when `environment` is undefined): the
   *  consumers forget what they held for it. */
  onCleared?: (environment: string | undefined) => void;
  /** Passed to each session (tests make them fast). */
  sessionOptions?: Partial<TailSessionOptions>;
}

interface Entry {
  key: string;
  request: WatchRequest;
  session: TailSession;
  /** Whether a drop has been announced for this session, so it is said once. */
  droppedAnnounced: boolean;
  /** When the watch started (the extension's clock), for "line as of the build at…". */
  startedAt: number;
  /** Whether this reconnect sequence has been announced; reset when the stream is back, so one
   *  dropped stream is one notice, not one per attempt (the status bar counts the attempts). */
  reconnectAnnounced: boolean;
}

/** What `--context` should name for a Worker the user (or a preset) gave. `bynk tail` has no
 *  `--worker`: it selects among the built Worker directories, so a group is named by its key
 *  through `--context` (`deployPlan.tailArgs`), and a group member's own name finds no Worker. A
 *  member therefore becomes its group's key, and `member` says so, for the user to be told. */
export function resolveWatchContext(name: string, groups: readonly WorkerGroup[]): { context: string; group?: string; member: boolean } {
  const resolved = resolveScope(name, groups);
  return resolved.kind === "context" ? { context: resolved.context, member: false } : { context: resolved.worker, group: resolved.worker, member: resolved.member };
}

export interface HubSummary {
  sessions: SessionInfo[];
  /** Exceptions seen, summed over the groups (observed, not exact: 3.3, F2). */
  errors: number;
  /** Sampled requests seen. */
  requests: number;
  groups: number;
  oversized: number;
  overQueue: number;
  /** Whether any session is not stopped. */
  active: boolean;
  idleMinutes: number;
}

export type StartResult = { ok: true } | { ok: false; reason: string };

export class TailHubCore {
  readonly groups = new ErrorGroups();
  private readonly entries = new Map<string, Entry>();
  private requests = 0;
  /** Sampled requests seen, per environment: what the pages' note says is "seen" (apart from configured). */
  private readonly requestsByEnvironment = new Map<string, number>();
  /** Stops still finishing. A start is refused meanwhile: a stop can take seconds (SIGTERM ignored,
   *  then SIGKILL), and a start that replaced an entry being stopped would be dropped from the hub
   *  by that stop while its process kept running. */
  private stops = 0;
  private lastActivity = 0;
  private idleTimer: unknown;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(private readonly opts: HubOptions) {
    this.now = opts.now ?? Date.now;
    this.setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = opts.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  private static key(r: WatchRequest): string {
    return `${r.environment}\u0000${r.context ?? ""}`;
  }

  /** Sessions with a process or a retry pending: what counts against `maxWorkers`. A failed one
   *  has neither, so it does not block starting again (it stays listed until Stop). */
  private live(): Entry[] {
    return [...this.entries.values()].filter((e) => {
      const state = e.session.info().state;
      return state !== "stopped" && state !== "failed";
    });
  }

  /** Whether any session exists, failed ones included: what keeps the status bar item. */
  get active(): boolean {
    return [...this.entries.values()].some((e) => e.session.info().state !== "stopped");
  }

  /** Whether another Worker may be started now, and if not, why (the picker says so). */
  canStart(): StartResult {
    if (this.stops > 0) return { ok: false, reason: "a stop is still finishing; try again in a moment." };
    const max = this.opts.settings().maxWorkers;
    return this.live().length >= max
      ? { ok: false, reason: `${max} Worker${max === 1 ? " is" : "s are"} already being watched (\`bynk.production.maxWorkers\`). Stop one first.` }
      : { ok: true };
  }

  /** Start a watch. Refuses an argument the allow-list does not accept, a Worker already watched,
   *  and a start past `maxWorkers`. */
  start(request: WatchRequest): StartResult {
    const settings = this.opts.settings();
    const built = buildTailArgs({
      root: request.root,
      environment: request.environment,
      context: request.context,
      status: settings.status,
      methods: settings.methods,
      samplingRate: settings.samplingRate,
    });
    if (!built.ok) return built;
    const key = TailHubCore.key(request);
    const existing = this.entries.get(key);
    if (existing && this.live().includes(existing)) return { ok: false, reason: "that Worker is already being watched" };
    const room = this.canStart();
    if (!room.ok) return room;

    const entry: Entry = {
      key,
      request,
      droppedAnnounced: false,
      startedAt: this.now(),
      reconnectAnnounced: false,
      session: new TailSession({
        environment: request.environment,
        context: request.context,
        spawn: () => this.opts.spawn(built.args, request.root),
        messages: settings.messages,
        now: this.now,
        random: this.opts.random,
        onEvents: (batch) => this.apply(request.environment, entry.session.info().worker, batch),
        onChange: (info) => this.sessionChanged(entry, info),
        ...this.opts.sessionOptions,
      }),
    };
    this.entries.set(key, entry);
    this.touch();
    this.armIdle();
    entry.session.start();
    this.opts.notify?.({ kind: "started", environment: request.environment });
    this.opts.onChange?.();
    return { ok: true };
  }

  /** Stop one environment's sessions, or all. Data goes only once each child has exited (3.5). */
  async stop(environment?: string, idle = false): Promise<void> {
    const targets = [...this.entries.values()].filter((e) => environment === undefined || e.request.environment === environment);
    const names = [...new Set(targets.map((e) => e.request.environment))];
    this.stops += 1;
    try {
      await Promise.all(targets.map((e) => e.session.stop()));
    } finally {
      this.stops -= 1;
    }
    // Only an entry this call was stopping: never one a later start put in its place. And only what
    // this call removed is announced, so two overlapping Stops say "stopped" once.
    const removed = new Set<string>();
    for (const e of targets) {
      if (this.entries.get(e.key) !== e) continue;
      this.entries.delete(e.key);
      removed.add(e.request.environment);
    }
    this.groups.clear(environment);
    if (environment === undefined) {
      this.requests = 0;
      this.requestsByEnvironment.clear();
    } else {
      this.requests -= this.requestsByEnvironment.get(environment) ?? 0;
      this.requestsByEnvironment.delete(environment);
    }
    this.opts.onCleared?.(environment);
    if (!this.active) this.disarmIdle();
    for (const name of names) if (removed.has(name)) this.opts.notify?.({ kind: "stopped", environment: name, idle });
    this.opts.onChange?.();
  }

  /** Everything the status bar and the menu show. */
  summary(): HubSummary {
    const sessions = [...this.entries.values()].map((e) => e.session.info());
    let errors = 0;
    for (const g of this.groups.all()) errors += g.count;
    const sum = (f: (s: SessionInfo) => number) => sessions.reduce((a, s) => a + f(s), 0);
    return {
      sessions,
      errors,
      requests: this.requests,
      groups: this.groups.size,
      oversized: sum((s) => s.counters.oversized),
      overQueue: sum((s) => s.counters.overQueue),
      active: sessions.some((s) => s.state !== "stopped"),
      idleMinutes: this.opts.settings().idleMinutes,
    };
  }

  /** Sampled requests seen in `environment` in this watch. */
  requestsSeen(environment: string): number {
    return this.requestsByEnvironment.get(environment) ?? 0;
  }

  /** The environments with a session that is not over, in the order they started. */
  environments(): string[] {
    return [...new Set([...this.entries.values()].filter((e) => e.session.info().state !== "stopped").map((e) => e.request.environment))];
  }

  /** The project root a Worker's frames resolve against. Keyed by environment **and Worker**: two
   *  projects can watch the same environment, and a relative frame must not be resolved against the
   *  other one's root. The Worker is the name `tail_started` reported; with no match, an environment
   *  watched by exactly one session answers with its root, and an ambiguous one with none. */
  rootOf(environment: string, worker: string): string | undefined {
    const inEnvironment = [...this.entries.values()].filter((e) => e.request.environment === environment);
    const exact = inEnvironment.find((e) => e.session.info().worker === worker);
    if (exact) return exact.request.root;
    return inEnvironment.length === 1 ? inEnvironment[0].request.root : undefined;
  }

  /** When the earliest live watch started. */
  startedAt(): number | undefined {
    const times = [...this.entries.values()].map((e) => e.startedAt);
    return times.length > 0 ? Math.min(...times) : undefined;
  }

  /** The failed sessions' details for **Show details** (only on request, P5). */
  failure(environment: string): SessionInfo | undefined {
    return [...this.entries.values()].map((e) => e.session.info()).find((i) => i.environment === environment && i.state === "failed");
  }

  /** Stop everything and forget it: the window is closing. Each child is signalled before this
   *  returns (a `stop` signals synchronously); nothing is awaited. */
  dispose(): void {
    void this.stop();
  }

  private apply(environment: string, worker: string | undefined, batch: Received[]): void {
    this.touch();
    for (const { event, at } of batch) {
      if (event.event === "exception") this.groups.add(environment, event, at);
      else if (event.event === "request") {
        this.requests += 1;
        this.requestsByEnvironment.set(environment, (this.requestsByEnvironment.get(environment) ?? 0) + 1);
      }
    }
    this.opts.onEvents?.(environment, worker, batch);
    // Drops happen without a state change (the framer and the queue count them), so look here too.
    for (const entry of this.entries.values()) this.noteDropped(entry, entry.session.info());
    this.opts.onChange?.();
  }

  /** Say once per session that events are being dropped here (8: announced, never per event). */
  private noteDropped(entry: Entry, info: SessionInfo): void {
    if (entry.droppedAnnounced || (info.counters.oversized === 0 && info.counters.overQueue === 0)) return;
    entry.droppedAnnounced = true;
    this.opts.notify?.({ kind: "dropped", environment: info.environment, oversized: info.counters.oversized, overQueue: info.counters.overQueue });
  }

  private sessionChanged(entry: Entry, info: SessionInfo): void {
    this.touch();
    if (info.state === "reconnecting" && info.attempt !== undefined) {
      if (!entry.reconnectAnnounced) {
        entry.reconnectAnnounced = true;
        this.opts.notify?.({ kind: "reconnecting", environment: info.environment, attempt: info.attempt });
      }
    } else if (info.state === "streaming") {
      entry.reconnectAnnounced = false;
    } else if (info.state === "failed") {
      this.opts.notify?.({ kind: "failed", environment: info.environment, reason: info.reason ?? "it stopped", ...(info.context !== undefined ? { context: info.context } : {}) });
    }
    this.noteDropped(entry, info);
    this.opts.onChange?.();
  }

  // -- The idle stop (P7): no event for `idleMinutes`, then stop and say so --

  private touch(): void {
    this.lastActivity = this.now();
  }

  private armIdle(): void {
    this.disarmIdle();
    const minutes = this.opts.settings().idleMinutes;
    if (minutes <= 0) return;
    const wait = minutes * 60_000 - this.quietFor();
    this.idleTimer = this.setTimer(() => {
      this.idleTimer = undefined;
      if (this.quietFor() >= minutes * 60_000) void this.stop(undefined, true);
      else this.armIdle();
    }, Math.max(wait, 1000));
  }

  /** Time since anything was last read from any session (logs count: a quiet Worker is not an
   *  idle watch, a stream with no event at all is). */
  private quietFor(): number {
    let last = this.lastActivity;
    for (const e of this.entries.values()) last = Math.max(last, e.session.info().lastActivity);
    return this.now() - last;
  }

  private disarmIdle(): void {
    if (this.idleTimer !== undefined) this.clearTimer(this.idleTimer);
    this.idleTimer = undefined;
  }
}

// -- Text (P1, P8, P9, P10, 4.3) --

export interface ConsentInput {
  /** A sentence on the configured sampling, for **Watch Production Traces…** (5.2). */
  samplingLine?: string;
  environment: string;
  /** The Workers to be read: the deployed names where known, else the context. */
  workers: string[];
  idleMinutes: number;
}

/** The modal's message and detail (P1): what it reads, where it is kept, how it stops, which
 *  Workers and account, and the cost in plain sentences (P10). */
export function consentText(input: ConsentInput): { message: string; detail: string } {
  const workers = input.workers.length > 0 ? input.workers.map((w) => `\`${w}\``).join(", ") : "the Worker you chose";
  const idle = input.idleMinutes > 0 ? `stops after ${input.idleMinutes} minutes with no event` : "has no idle stop (`bynk.production.idleMinutes` is 0)";
  return {
    message: `Watch production errors on ${input.environment}?`,
    detail: [
      `Reads exceptions and sampled request traces from ${workers} through \`bynk tail\`. It is kept in memory only, never saved, is cleared when you stop, and ${idle}.`,
      "Wrangler uses the Cloudflare account it is logged in to (or CLOUDFLARE_ACCOUNT_ID); the extension never stores, reads or asks for a credential.",
      "Cost and limits: tailing is not stored by Cloudflare and is not documented as billed. It takes one of a Worker's 10 live-log slots, counted with dashboard sessions and other tails, so two windows are two slots. Under heavy traffic Cloudflare may drop messages without saying so, so counts are lower bounds. A sampled request adds one log line to the Worker (it counts toward Workers Logs if that is enabled). Starting rebuilds the project once.",
      ...(input.samplingLine ? [input.samplingLine] : []),
      "Lines are mapped through the code in your working copy, which may differ from what is deployed.",
      "Redaction of exception text is best effort.",
    ].join("\n\n"),
  };
}

/** The status bar's text and tooltip (4.3): present exactly while a session exists, so its presence
 *  answers "is this streaming?". */
export function describeStatus(s: HubSummary): { text: string; tooltip: string; warn: boolean } {
  const live = s.sessions.filter((x) => x.state !== "stopped");
  const envs = [...new Set(live.map((x) => x.environment))];
  const worst = (state: SessionInfo["state"]) => live.filter((x) => x.state === state);
  let detail = "";
  const failed = worst("failed");
  const reconnecting = worst("reconnecting");
  const starting = worst("starting");
  if (failed.length > 0) detail = "stopped (it failed)";
  else if (reconnecting.length > 0) detail = `reconnecting (${reconnecting[0].attempt ?? 1} of ${MAX_ATTEMPTS})`;
  else if (starting.length > 0) detail = "starting…";
  else detail = `${s.errors} error${s.errors === 1 ? "" : "s"}`;
  const workers = live.length;
  const dropped = s.oversized + s.overQueue > 0;
  const where = envs.length === 1 ? envs[0] : `${envs.length} environments`;
  const text = `$(broadcast) Production: ${where} · ${workers} Worker${workers === 1 ? "" : "s"} · ${detail}`;
  const idle = s.idleMinutes > 0 ? `stops after ${s.idleMinutes} minutes idle` : "no idle stop";
  const lines = [
    `Reading exceptions and sampled request traces from ${envs.join(", ")} through \`bynk tail\`; kept in memory only; ${idle}.`,
    "Counts are observed: Cloudflare may drop messages under load.",
  ];
  if (dropped) lines.push(`Dropped here: ${s.oversized} oversized, ${s.overQueue} over the queue.`);
  return { text, tooltip: lines.join("\n"), warn: failed.length + reconnecting.length > 0 || dropped };
}

/** A notice as the one sentence an information message says. */
export function noticeText(n: Notice): string {
  switch (n.kind) {
    case "started":
      return `Watching production on ${n.environment}. Stop it from the status bar; it stops by itself when idle.`;
    case "stopped":
      return n.idle ? `Stopped watching production on ${n.environment}: no events for a while. Its data was cleared.` : `Stopped watching production on ${n.environment}. Its data was cleared.`;
    case "reconnecting":
      return `Lost the production stream on ${n.environment}; reconnecting (${n.attempt} of ${MAX_ATTEMPTS}). Counts may be incomplete.`;
    case "failed":
      return `The production watch on ${n.environment} stopped: ${n.reason}.`;
    case "dropped":
      return `Production events on ${n.environment} are being dropped here (${n.oversized} oversized, ${n.overQueue} over the queue). Counts are lower bounds.`;
  }
}
