// #223 slice 0 (docs/design/production-observability.md, 4.1 and 3.2): production exceptions
// grouped by top `.bynk` frame and message, with counts in the last hour and a few recent
// occurrences. In memory only, bounded, and cleared per environment. No `vscode` import.

import { parseFrameLocation } from "./requestTraceCore";
import type { TailException } from "./tailEventsCore";

export const MAX_GROUPS = 200;
export const MAX_OCCURRENCES = 5;
export const BUCKETS = 60;
const MINUTE = 60_000;

export interface FrameRef {
  file: string;
  line: number;
  col: number;
}

export interface Occurrence {
  at: number;
  method: string | null;
  route: string | null;
  status: number | null;
  outcome: string | null;
  message: string;
  /** There is no message (bynk sent a stack frame in its place), as opposed to one hidden by setting. */
  noMessage?: true;
  nameDetail?: string;
  frames: string[];
}

export interface ErrorGroup {
  /** What groups are told apart by. It holds the normalised message, so it never leaves the map. */
  key: string;
  /** A short opaque id (`g1`, `g2`…) for anything that is shown, referenced or passed to a command: a
   *  lens command's arguments are readable by every extension, so no message text may be in them. */
  id: string;
  environment: string;
  worker: string;
  /** Identifier-shaped, else `Error` (P4). */
  name: string;
  /** The first of the frames that names a `.bynk` location, or undefined for none. */
  top: FrameRef | undefined;
  /** The message with values folded, as grouped on. */
  normalised: string;
  count: number;
  firstSeen: number;
  lastSeen: number;
  /** Occurrences in each of the last `BUCKETS` minutes, newest last. */
  buckets: number[];
  /** The minute (epoch ms / 60000, floored) the last bucket stands for. */
  bucketMinute: number;
  occurrences: Occurrence[];
}

/** The message with the parts that vary folded, so "order 4417 not found" and "order 9 not
 *  found" are one group: UUIDs, quoted strings and digit runs. */
export function normaliseMessage(message: string): string {
  return message
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "‹id›")
    .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "‹str›")
    .replace(/\d+/g, "#");
}

/** The first frame that names a `.bynk` location. */
export function topBynkFrame(frames: readonly string[]): FrameRef | undefined {
  for (const frame of frames) {
    const at = parseFrameLocation(frame);
    if (at) return at;
  }
  return undefined;
}

function groupKey(environment: string, e: TailException, top: FrameRef | undefined, normalised: string): string {
  // With no `.bynk` frame, the first frame still tells throws from different places apart.
  const where = top ? `${top.file}:${top.line}` : e.frames[0] !== undefined ? `~${e.frames[0]}` : "-";
  return [environment, e.worker, e.name, where, normalised].join("\u0000");
}

/** Advance `g.buckets` to `minute`, dropping what has left the hour. */
function roll(g: ErrorGroup, minute: number): void {
  const gap = minute - g.bucketMinute;
  if (gap <= 0) return;
  if (gap >= BUCKETS) g.buckets = new Array<number>(BUCKETS).fill(0);
  else g.buckets = [...g.buckets.slice(gap), ...new Array<number>(gap).fill(0)];
  g.bucketMinute = minute;
}

export class ErrorGroups {
  private readonly groups = new Map<string, ErrorGroup>();
  private nextId = 1;
  /** Groups dropped to stay within `MAX_GROUPS`. */
  evicted = 0;

  constructor(private readonly maxGroups = MAX_GROUPS) {}

  get size(): number {
    return this.groups.size;
  }

  /** Record one exception seen in `environment` that happened at `now`: its own time where bynk gave
   *  one (#5045), else when it was received. It may be older than ones already recorded (Workers of one
   *  run interleave), and is counted in the minute it happened. Returns its group. */
  add(environment: string, e: TailException, now: number): ErrorGroup {
    const top = topBynkFrame(e.frames);
    const normalised = normaliseMessage(e.message);
    const key = groupKey(environment, e, top, normalised);
    const minute = Math.floor(now / MINUTE);
    let g = this.groups.get(key);
    if (g) {
      this.groups.delete(key); // re-inserted last: the map's order is least recently seen first
    } else {
      g = {
        key,
        id: `g${this.nextId++}`,
        environment,
        worker: e.worker,
        name: e.name,
        top,
        normalised,
        count: 0,
        firstSeen: now,
        lastSeen: now,
        buckets: new Array<number>(BUCKETS).fill(0),
        bucketMinute: minute,
        occurrences: [],
      };
    }
    roll(g, minute); // only ever forward: an older event does not move the hour back
    g.count += 1;
    g.firstSeen = Math.min(g.firstSeen, now);
    g.lastSeen = Math.max(g.lastSeen, now);
    // In the minute it happened; one from before the hour is counted and in no bucket.
    const slot = BUCKETS - 1 - (g.bucketMinute - minute);
    if (slot >= 0) g.buckets[slot] += 1;
    const occurrence: Occurrence = {
      at: now,
      method: e.method,
      route: e.route,
      status: e.status,
      outcome: e.outcome,
      message: e.message,
      ...(e.noMessage ? { noMessage: true as const } : {}),
      ...(e.nameDetail !== undefined ? { nameDetail: e.nameDetail } : {}),
      frames: e.frames,
    };
    g.occurrences = [...g.occurrences, occurrence].sort((a, b) => a.at - b.at).slice(-MAX_OCCURRENCES);
    this.groups.set(key, g);
    while (this.groups.size > this.maxGroups) {
      const oldest = this.groups.keys().next().value;
      if (oldest === undefined) break;
      this.groups.delete(oldest);
      this.evicted += 1;
    }
    return g;
  }

  /** Occurrences of `g` in the last hour as of `now`. */
  lastHour(g: ErrorGroup, now: number): number {
    const gap = Math.floor(now / MINUTE) - g.bucketMinute;
    if (gap >= BUCKETS) return 0;
    return g.buckets.slice(Math.max(gap, 0)).reduce((a, b) => a + b, 0);
  }

  /** Every group, most recently seen first. */
  all(): ErrorGroup[] {
    return [...this.groups.values()].reverse();
  }

  /** Forget one environment's groups (Stop), or all of them. */
  clear(environment?: string): void {
    if (environment === undefined) {
      this.groups.clear();
      return;
    }
    for (const [key, g] of this.groups) if (g.environment === environment) this.groups.delete(key);
  }
}

/** "2 min ago", "just now": an age for a status line or a description. */
export function formatAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 10) return "just now";
  if (s < 60) return `${s} s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}
