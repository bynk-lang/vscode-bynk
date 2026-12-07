// #328 slice 6 (docs/design/production-observability.md, 3.3 and 3.4): what an event's own time
// (`at`, bynk-lang/bynk#5045) is used for: ordering a batch, de-duplicating across a reconnect, and
// "when it happened". Pure: no `vscode`, no clock of its own.
//
// Fail closed: an event with no usable time is ordered and dated by when it was received, and is
// never dropped as a duplicate, because nothing says it is one.

import type { TailEvent } from "./tailEventsCore";

/** An event as the session hands it on: with the extension's clock when it was read. */
export interface Stamped {
  event: TailEvent;
  /** The extension's clock when the line was read. */
  at: number;
}

/** When it happened: the event's own time where bynk gave a usable one, else when it was received. */
export function whenHappened(r: Stamped): number {
  const e = r.event;
  if ((e.event === "exception" || e.event === "request" || e.event === "tail_info") && e.at !== null) return e.at;
  return r.at;
}

/** A batch in the order things happened. Stable, so events at the same time keep the order they arrived. */
export function inHappenedOrder<T extends Stamped>(batch: readonly T[]): T[] {
  return [...batch].sort((a, b) => whenHappened(a) - whenHappened(b));
}

/** What tells one event from another when it comes twice, or undefined for one that is not compared
 *  (an event with no time of its own, and state events such as `tail_info`). A request has an id of its
 *  own; an exception is told apart by when it happened, where, and what it was. */
export function eventKey(event: TailEvent): string | undefined {
  if (event.event === "request") {
    return event.at === null ? undefined : `r\u0000${event.trace.worker ?? event.trace.context}\u0000${event.trace.id}`;
  }
  if (event.event === "exception") {
    if (event.at === null) return undefined;
    return ["e", event.worker, event.at, event.name, event.method ?? "", event.route ?? "", event.status ?? "", event.frames[0] ?? ""].join("\u0000");
  }
  return undefined;
}

/** How many keys are remembered: enough for several minutes of a busy Worker, bounded (P12). */
export const MAX_KEYS = 2000;

/** Drops what a reconnect delivers twice. A replay can only be of something that happened before the
 *  stream dropped, so only an event at or before the latest time seen when it dropped, and whose key was
 *  seen, is a duplicate. Everything newer is new, and so is everything before the first drop: two
 *  distinct exceptions that share a millisecond, a Worker, a route and a frame are both kept. */
export class ReconnectDedupe {
  private readonly keys = new Set<string>();
  private latest = -Infinity;
  private overlapUntil = -Infinity;
  /** Events dropped as duplicates, for the status. */
  duplicates = 0;

  constructor(private readonly max = MAX_KEYS) {}

  /** The stream dropped: from here, an event no later than the latest seen may be a replay. */
  dropped(): void {
    this.overlapUntil = this.latest;
  }

  /** Whether `event` is a replay of one already seen; records it otherwise. */
  isDuplicate(event: TailEvent): boolean {
    const key = eventKey(event);
    if (key === undefined) return false;
    const at = event.event === "request" || event.event === "exception" ? event.at : null;
    if (at === null) return false;
    if (this.keys.has(key) && at <= this.overlapUntil) {
      this.duplicates += 1;
      return true;
    }
    this.keys.delete(key);
    this.keys.add(key);
    if (this.keys.size > this.max) {
      const oldest = this.keys.values().next().value;
      if (oldest !== undefined) this.keys.delete(oldest);
    }
    if (at > this.latest) this.latest = at;
    return false;
  }

  /** Forget everything (the session ended). */
  clear(): void {
    this.keys.clear();
    this.latest = -Infinity;
    this.overlapUntil = -Infinity;
  }
}
