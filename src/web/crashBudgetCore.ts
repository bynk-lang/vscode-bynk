// #369: how often a crashed worker is brought back. Pure, so the bound is unit-tested.

/** Restarts allowed within `windowMs`, the limit before the server is left stopped. */
export const CRASH_LIMIT = 3;
export const CRASH_WINDOW_MS = 5 * 60_000;

/** Said once (output channel and one notification) when the limit is reached. */
export const CRASH_LOOP_MESSAGE =
  "The Bynk language server for this virtual folder keeps crashing; reload the window to try again.";

export interface CrashBudget {
  /** Record a crash at `now` (ms). True when a restart is allowed, false once the crashes in
   *  the window pass the limit; after that it stays false (fail closed, no restart loop). */
  allowRestart(now: number): boolean;
}

export function crashBudget(limit = CRASH_LIMIT, windowMs = CRASH_WINDOW_MS): CrashBudget {
  let crashes: number[] = [];
  let spent = false;
  return {
    allowRestart(now) {
      crashes = crashes.filter((t) => now - t < windowMs);
      spent = spent || crashes.push(now) > limit;
      return !spent;
    },
  };
}
