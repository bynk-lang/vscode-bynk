// #223/#224 slice 1 (docs/design/production-observability.md, 3.1, 3.5, 4.3 and 6): the hub that owns
// the watch sessions, the data they feed and the one idle timer, with the text the consent modal
// and the status bar show. No `vscode` import: timers and the clock are injected, so a unit test
// runs an hour in no time, and `tailHub.ts` wires it to the editor.
//
// Privacy (binding, P1 to P12): a watch starts only when asked; its data is in memory and goes with
// Stop (per environment) and with the window; the status line says what is being read.

import { compareVersions } from "./dependenciesDepsCore";
import { buildTailArgs, MAX_CONTEXTS, type TailEventKind } from "./tailArgsCore";
import { type MessageMode } from "./tailRedactCore";
import { ErrorGroups } from "./tailGroupsCore";
import { MAX_ATTEMPTS } from "./tailStreamCore";
import { whenHappened } from "./tailOrderCore";
import { type Received, type SessionInfo, TailSession, type TailSessionOptions } from "./tailSession";
import type { ChildProcess } from "node:child_process";
import { resolveScope, type WorkerGroup } from "./workerGroups";

// -- Overlapping runs (bynk-lang/bynk#5112) --

/** The `bynk` from which `bynk tail` builds each run into a directory of its own
 *  (`.bynk/tail/run-<pid>-<n>/`, bynk-lang/bynk#5112). Before #5112 every run rebuilt `.bynk/tail` under
 *  another, so a second run on a project degraded the first one's frame mapping and the hub allowed one
 *  run per project. This is the version `main` had reached when the lift was made, not the first release
 *  with #5112 (v0.909.12 may be released with it): a threshold above both is safe whichever release is cut,
 *  at the cost that a user on an earlier release that has #5112 keeps the restriction. A `bynk` built from
 *  `main` between the change and a release reports an older version too, and also keeps it. */
export const TAIL_OWN_BUILD_DIR_MIN_VERSION = "0.915.0";

/** Whether two `bynk tail` runs on one project may overlap, from what `bynk --version` printed
 *  (`undefined` when it could not be run). An older or unreadable version keeps the restriction: an
 *  unreadable version is not evidence of a new `bynk`. */
export function runsMayOverlap(versionOutput: string | undefined): boolean {
  const found = versionOutput === undefined ? undefined : /(\d+)\.(\d+)\.(\d+)/.exec(versionOutput)?.[0];
  return found !== undefined && compareVersions(found, TAIL_OWN_BUILD_DIR_MIN_VERSION) >= 0;
}

// -- Settings (P3, P6, P7, P12) --

export interface ProductionSettings {
  confirmStart: boolean;
  /** Workers one watch may name. A run is one `bynk tail` process for all of a project's Workers
   *  (bynk-lang/bynk#5048), so this bounds the `wrangler tail` children one project's watch starts, each
   *  of which is also one of a Worker's 10 live-log slots. It is a resource guard, not a bynk limit. */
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
  maxWorkers: 8,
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
    maxWorkers: int(get("maxWorkers"), DEFAULT_SETTINGS.maxWorkers, 1, MAX_CONTEXTS),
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
  /** The contexts (or Worker groups' keys) to tail, in one run; absent when the project has one Worker. */
  contexts?: string[];
}

/** The event kinds the extension asks bynk for (#5050), and so the only ones that reach it. `log` is
 *  not among them: its text is never read, and what it would give (a count, a sign of life) is not
 *  worth a line of a Worker's own output crossing the pipe (P3, P5). */
export const WATCH_EVENTS: readonly TailEventKind[] = ["exception", "request", "tail_info"];

export type Notice =
  | { kind: "started"; environment: string }
  | { kind: "stopped"; environment: string; idle: boolean }
  | { kind: "reconnecting"; environment: string; attempt: number }
  | { kind: "failed"; environment: string; reason: string; context?: string }
  | { kind: "dropped"; environment: string; oversized: number; overQueue: number }
  /** Cloudflare said it is dropping messages for a Worker (#5046): its counts are incomplete. */
  | { kind: "overload"; environment: string; worker: string }
  /** One Worker's `wrangler tail` ended while the others carry on (#5048). */
  | { kind: "worker-ended"; environment: string; worker: string; code: number }
  /** The checkout is not the build of the last deploy (#5049): frames may point at the wrong lines. */
  | { kind: "mapping-differs"; environment: string; worker: string };

export interface HubOptions {
  settings: () => ProductionSettings;
  /** Start the `bynk tail` child for already-built arguments. */
  spawn: (args: string[], root: string) => ChildProcess;
  /** Whether the installed `bynk` gives each `bynk tail` run a build directory of its own
   *  ([`runsMayOverlap`]). When it does, one project's environments are watched at once, a run each;
   *  when it does not, or this is absent, a project has one run, whatever the environment. */
  overlappingRuns?: () => boolean;
  now?: () => number;
  random?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** A one-off announcement: a watch started, stopped, reconnecting, or dropping events. */
  notify?: (notice: Notice) => void;
  /** The summary changed (the status bar). */
  onChange?: () => void;
  /** Applied events, in the order they happened, for the consumers: the production traces (#224) take the
   *  `request` events. Exceptions are also kept in `groups`. `root` is the project the watch is of. */
  onEvents?: (environment: string, root: string, events: Received[]) => void;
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
  /** Overloads and ended Workers already announced, so each is said once. */
  announced: Set<string>;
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
  /** Workers being read: those that have started, else those the watches named. */
  workers: number;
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
  /** Workers Cloudflare is dropping messages for now, as `environment/worker`. */
  overloaded: string[];
  /** Overloads reported in this watch, over and still going, as evidence that counts are incomplete. */
  overloadSpans: Array<{ environment: string; worker: string; from: number; to?: number }>;
  /** Streams that dropped and were read again: counts across each gap are incomplete. */
  gaps: number;
  /** Workers whose checkout is not the build of their last deploy (#5049). */
  mappingDiffers: string[];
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

  /** A watch is keyed by its project **and** its environment, whatever the `bynk` installed: whether two
   *  environments of a project may run at once is decided by [`canStart`] and the failed-watch rule in
   *  [`start`], which scan the entries. The key itself must not depend on that decision, because it is
   *  made again at every start (`bynk --version` can time out once and answer next time): an entry made
   *  under one answer has to be found under the other.
   *
   *  A project's Workers are one `bynk tail` run. On a `bynk` that rebuilds `.bynk/tail` for every run, a
   *  second run on the project would delete the first one's build directory (`.bynk/tail/workers/`) while it
   *  reads its source maps from it, so staging and production of one project are not watched at once. Where
   *  each run has a directory of its own (bynk-lang/bynk#5112, [`runsMayOverlap`]) that no longer holds:
   *  one run per environment, because a second run of the same environment would read the same Workers
   *  twice and take a second one of each Worker's 10 live-log slots. */
  private key(r: WatchRequest): string {
    return `${r.root}\u0000${r.environment}`;
  }

  private overlaps(): boolean {
    return this.opts.overlappingRuns?.() ?? false;
  }

  /** Sessions with a process or a retry pending. A failed one has neither, so it does not block starting
   *  again (it stays listed until Stop). */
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

  /** Whether a watch of the project at `root` (in `environment`, once one is chosen) may be started now,
   *  and if not, why (the picker says so). Without an environment, only what no environment would change
   *  is answered: on a `bynk` that rebuilds `.bynk/tail` per run, a watched project is refused; where runs
   *  may overlap, the question is left to the environment. */
  canStart(root?: string, environment?: string): StartResult {
    if (this.stops > 0) return { ok: false, reason: "a stop is still finishing; try again in a moment." };
    if (root === undefined) return { ok: true };
    const live = this.live().filter((e) => e.request.root === root);
    if (!this.overlaps()) {
      const taken = live[0];
      if (taken) {
        return { ok: false, reason: `this project is already being watched (${taken.request.environment}). All of a project's Workers are watched in one run, because each run rebuilds the directory the other reads its source maps from. Stop it first.` };
      }
      return { ok: true };
    }
    if (environment !== undefined && live.some((e) => e.request.environment === environment)) {
      return { ok: false, reason: `${environment} is already being watched. All of a project's Workers are watched in one run per environment; a second run of the same environment would read the same Workers twice and take another of each one's 10 live-log slots. Stop it first.` };
    }
    return { ok: true };
  }

  /** Start a watch. Refuses an argument the allow-list does not accept, a project already watched, and
   *  more Workers than `maxWorkers`. */
  start(request: WatchRequest): StartResult {
    const settings = this.opts.settings();
    const max = settings.maxWorkers;
    if ((request.contexts?.length ?? 0) > max) {
      return { ok: false, reason: `${request.contexts?.length} Workers were asked for and \`bynk.production.maxWorkers\` is ${max}. Each is a \`wrangler tail\` process and one of the Worker's 10 live-log slots; choose fewer, or raise the setting.` };
    }
    const built = buildTailArgs({
      root: request.root,
      environment: request.environment,
      ...(request.contexts !== undefined ? { contexts: request.contexts } : {}),
      status: settings.status,
      methods: settings.methods,
      samplingRate: settings.samplingRate,
      events: WATCH_EVENTS,
      omitText: settings.messages === "hidden",
    });
    if (!built.ok) return built;
    const key = this.key(request);
    const room = this.canStart(request.root, request.environment);
    if (!room.ok) return room;
    // A failed watch of this project stays listed, with its data, until Stop. Where a project has one run,
    // a watch of another environment is refused beside it, so what it held is never orphaned; the same
    // environment carries on, and replaces it (its data is the same environment's). Where runs may
    // overlap, another environment's failed watch is no obstacle.
    if (!this.overlaps()) {
      const failed = [...this.entries.values()].find((e) => e.request.root === request.root && e.request.environment !== request.environment);
      if (failed) {
        return { ok: false, reason: `the failed watch of ${failed.request.environment} on this project is still listed; stop it first (Stop Watching Production).` };
      }
    }

    const entry: Entry = {
      key,
      request,
      droppedAnnounced: false,
      startedAt: this.now(),
      reconnectAnnounced: false,
      announced: new Set(),
      session: new TailSession({
        environment: request.environment,
        ...(request.contexts !== undefined ? { contexts: request.contexts } : {}),
        spawn: () => this.opts.spawn(built.args, request.root),
        messages: settings.messages,
        now: this.now,
        random: this.opts.random,
        onEvents: (batch) => this.apply(request.environment, request.root, batch),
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
    const live = sessions.filter((s) => s.state !== "stopped");
    const named = (s: SessionInfo) => (neverStarted(s) ? 0 : s.workers.length > 0 ? s.workers.filter((w) => w.endedCode === undefined).length : (s.contexts?.length ?? 1));
    const key = (s: SessionInfo, worker: string) => `${s.environment}/${worker}`;
    return {
      sessions,
      workers: live.reduce((a, s) => a + named(s), 0),
      overloaded: live.flatMap((s) => s.workers.filter((w) => w.overloaded).map((w) => key(s, w.worker))),
      overloadSpans: sessions.flatMap((s) => s.overloads.map((o) => ({ environment: s.environment, worker: o.worker, from: o.from, ...(o.to !== undefined ? { to: o.to } : {}) }))),
      gaps: sessions.reduce((a, s) => a + s.gaps.length, 0),
      mappingDiffers: live.flatMap((s) => s.workers.filter((w) => w.mapping === "differs").map((w) => key(s, w.worker))),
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

  /** What the last deploy recorded as `trace_sample` for the Workers of `environment` that say so (#5052): a
   *  fraction when they agree, `"mixed"` when they do not, undefined when none does. Never "off": a lock
   *  that records none looks the same as one that does not say. */
  deployedSampling(environment: string): number | "mixed" | undefined {
    const rates = new Set<number>();
    for (const e of this.entries.values()) {
      if (e.request.environment !== environment || e.session.info().state === "stopped") continue;
      for (const w of e.session.info().workers) if (w.traceSample !== undefined) rates.add(w.traceSample);
    }
    return rates.size === 0 ? undefined : rates.size === 1 ? [...rates][0] : "mixed";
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
    const exact = inEnvironment.find((e) => e.session.info().workers.some((w) => w.worker === worker));
    if (exact) return exact.request.root;
    return inEnvironment.length === 1 ? inEnvironment[0].request.root : undefined;
  }

  /** The one Worker a project's watch (of `environment`, where a project has several) has read from, or
   *  undefined when it has none yet or several: what an event that does not name its Worker may be
   *  attributed to. */
  soleWorker(root: string, environment?: string): string | undefined {
    const entry = [...this.entries.values()].find((e) => e.request.root === root && (environment === undefined || e.request.environment === environment));
    const workers = entry?.session.info().workers ?? [];
    return workers.length === 1 ? workers[0].worker : undefined;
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

  private apply(environment: string, root: string, batch: Received[]): void {
    this.touch();
    for (const received of batch) {
      const { event } = received;
      // Dated by when it happened where bynk said so (#5045), else by when it arrived.
      if (event.event === "exception") this.groups.add(environment, event, whenHappened(received));
      else if (event.event === "request") {
        this.requests += 1;
        this.requestsByEnvironment.set(environment, (this.requestsByEnvironment.get(environment) ?? 0) + 1);
      }
    }
    this.opts.onEvents?.(environment, root, batch);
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

  /** Say once each: Cloudflare is overloaded for a Worker, a Worker's tail ended, a checkout is not what
   *  was deployed. A tail of the same Worker that starts again is a new episode. */
  private noteWorkers(entry: Entry, info: SessionInfo): void {
    for (const w of info.workers) {
      const overload = `overload\u0000${w.worker}`;
      if (w.overloaded && !entry.announced.has(overload)) {
        entry.announced.add(overload);
        this.opts.notify?.({ kind: "overload", environment: info.environment, worker: w.worker });
      } else if (!w.overloaded) entry.announced.delete(overload);
      const ended = `ended\u0000${w.worker}`;
      if (w.endedCode !== undefined && !entry.announced.has(ended)) {
        entry.announced.add(ended);
        this.opts.notify?.({ kind: "worker-ended", environment: info.environment, worker: w.worker, code: w.endedCode });
      } else if (w.endedCode === undefined) entry.announced.delete(ended);
      const mapping = `mapping\u0000${w.worker}`;
      if (w.mapping === "differs" && !entry.announced.has(mapping)) {
        entry.announced.add(mapping);
        this.opts.notify?.({ kind: "mapping-differs", environment: info.environment, worker: w.worker });
      }
    }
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
    this.noteWorkers(entry, info);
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

  /** Time since anything was last read from any session: an exception, a sampled request, an overload
   *  message or a Worker's start. Log lines are not requested (#5050), so a Worker that only logs is
   *  idle here; a stream with nothing at all is too. */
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
      "Cost and limits: tailing is not stored by Cloudflare and is not documented as billed. It takes one of a Worker's 10 live-log slots, counted with dashboard sessions and other tails, so two windows are two slots. Under heavy traffic Cloudflare may drop messages; it sends an overload message when it does, and the counts are then marked incomplete. A sampled request adds one log line to the Worker (it counts toward Workers Logs if that is enabled). Starting rebuilds the project once, and all of a project's Workers you choose are read by one run.",
      ...(input.samplingLine ? [input.samplingLine] : []),
      "Lines are mapped through the code in your working copy, which may differ from what is deployed.",
      "Redaction of exception text is best effort.",
    ].join("\n\n"),
  };
}

/** The status bar's text and tooltip (4.3): present exactly while a session exists, so its presence
 *  answers "is this streaming?". */
export function describeStatus(s: HubSummary, fmt: (ms: number) => string = defaultTime): { text: string; tooltip: string; warn: boolean } {
  const all = s.sessions.filter((x) => x.state !== "stopped");
  // A run that failed before any `tail_started` watched no Worker: it is not counted, and not "read from".
  const unstarted = all.filter(neverStarted);
  const live = all.filter((x) => !neverStarted(x));
  const envs = [...new Set(live.map((x) => x.environment))];
  const failedToStart = unstarted.map((x) => `Did not start watching ${x.environment}${x.reason ? `: ${x.reason.replace(/\.$/, "")}` : ""}.`);
  const worst = (state: SessionInfo["state"]) => live.filter((x) => x.state === state);
  let detail = "";
  const failed = worst("failed");
  const reconnecting = worst("reconnecting");
  const starting = worst("starting");
  if (failed.length > 0) detail = "stopped (it failed)";
  else if (reconnecting.length > 0) detail = `reconnecting (${reconnecting[0].attempt ?? 1} of ${MAX_ATTEMPTS})`;
  else if (starting.length > 0) detail = "starting…";
  else detail = `${s.errors} error${s.errors === 1 ? "" : "s"}`;
  const dropped = s.oversized + s.overQueue > 0;
  const where = envs.length === 1 ? envs[0] : `${envs.length} environments`;
  const overloaded = s.overloaded.length > 0;
  if (live.length === 0) {
    const where = [...new Set(unstarted.map((x) => x.environment))];
    return { text: `$(broadcast) Production: ${where.length === 1 ? where[0] : `${where.length} environments`} · failed to start`, tooltip: [...failedToStart, "Nothing is being read."].join("\n"), warn: true };
  }
  const text = `$(broadcast) Production: ${where} · ${s.workers} Worker${s.workers === 1 ? "" : "s"} · ${detail}`;
  const idle = s.idleMinutes > 0 ? `stops after ${s.idleMinutes} minutes idle` : "no idle stop";
  const lines = [`Reading exceptions and sampled request traces from ${envs.join(", ")} through \`bynk tail\`; kept in memory only; ${idle}.`, ...workerLines(live)];
  // What is said about the counts is evidence: an overload Cloudflare reported (#5046), or a gap where the
  // stream was down. With neither, the counts are what the stream delivered.
  lines.push(...completenessLines(s, fmt));
  if (s.mappingDiffers.length > 0) {
    lines.push(`The checkout is not the build last deployed for ${s.mappingDiffers.join(", ")}: lines may not match the deployed code.`);
  }
  if (dropped) lines.push(`Dropped here: ${s.oversized} oversized, ${s.overQueue} over the queue.`);
  lines.push(...failedToStart);
  const ended = live.flatMap((x) => x.workers.filter((w) => w.endedCode !== undefined).map((w) => w.worker));
  if (ended.length > 0) lines.push(`Its tail ended for ${ended.join(", ")}.`);
  return { text, tooltip: lines.join("\n"), warn: failed.length + reconnecting.length + unstarted.length > 0 || dropped || overloaded || ended.length > 0 };
}

/** A run that failed before `tail_started`: it watched no Worker. */
function neverStarted(x: SessionInfo): boolean {
  return x.state === "failed" && x.workers.length === 0;
}

/** The Workers a watch reads, as bynk named them on `tail_started`: environment and deployed script (#5047). */
function workerLines(live: readonly SessionInfo[]): string[] {
  const all = live.flatMap((x) => x.workers.map((w) => ({ environment: w.environment ?? x.environment, w })));
  const shown = all.slice(0, MAX_WORKER_LINES).map(({ environment, w }) => `${environment}: ${w.script ?? w.worker}${w.context && w.context !== w.script ? ` (${w.context})` : ""}`);
  if (all.length > MAX_WORKER_LINES) shown.push(`and ${all.length - MAX_WORKER_LINES} more`);
  return shown;
}

/** Closed overloads listed in the tooltip before "and n earlier". */
const MAX_CLOSED_SPANS = 2;

/** Workers listed in the tooltip before "and n more". */
const MAX_WORKER_LINES = 6;

const defaultTime = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The sentences about whether the counts are complete: from an overload Cloudflare reported, from a gap
 *  in the stream, or neither. */
export function completenessLines(s: Pick<HubSummary, "overloaded" | "overloadSpans" | "gaps">, fmt: (ms: number) => string = defaultTime): string[] {
  const lines: string[] = [];
  const now = s.overloaded;
  // A flapping Worker has many spans: the ones still going, the latest two that are over, and a count.
  const open = s.overloadSpans.filter((o) => o.to === undefined && now.includes(`${o.environment}/${o.worker}`));
  const closed = s.overloadSpans.filter((o) => !open.includes(o));
  const earlier = Math.max(0, closed.length - MAX_CLOSED_SPANS);
  for (const span of [...closed.slice(earlier), ...open]) {
    const key = `${span.environment}/${span.worker}`;
    const ongoing = span.to === undefined && now.includes(key);
    lines.push(
      ongoing
        ? `Cloudflare is dropping messages for ${span.worker} (since ${fmt(span.from)}): counts for it are incomplete.`
        : `Cloudflare dropped messages for ${span.worker} (${fmt(span.from)}${span.to !== undefined ? ` to ${fmt(span.to)}` : ""}): counts across it are incomplete.`,
    );
  }
  if (earlier > 0) lines.push(`and ${earlier} earlier overload${earlier === 1 ? "" : "s"}`);
  if (s.gaps > 0) lines.push(`The stream dropped ${s.gaps === 1 ? "once" : `${s.gaps} times`} and was read again: events in the gap were not seen, so counts are incomplete.`);
  if (lines.length === 0) lines.push("Cloudflare has reported no overload; counts are what the stream delivered.");
  return lines;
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
    case "overload":
      return `Cloudflare is dropping messages for ${n.worker} on ${n.environment}: its counts are incomplete until it says it has stopped.`;
    case "worker-ended":
      return `The tail of ${n.worker} on ${n.environment} ended (exit code ${n.code}); the other Workers are still being watched.`;
    case "mapping-differs":
      return `The code in your working copy is not the build last deployed for ${n.worker} on ${n.environment}, so lines may not match what is running.`;
  }
}
