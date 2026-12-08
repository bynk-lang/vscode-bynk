// #333, slice 0: how long `activate()` took, so a slice that moves code between the core and a
// lazy feature is judged on activation time as well as on bytes. No `vscode` import, so a unit
// test can read it. The line goes to the Bynk LSP output channel; `bynk._activationTiming`
// (not contributed) hands the number to the integration suite.

let lastActivationMs: number | undefined;

/** The line logged once `activate()` has returned. */
export function activationLine(ms: number): string {
  return `activated in ${Math.round(ms)} ms`;
}

/** Remember how long `activate()` took (milliseconds, from `performance.now()`). */
export function recordActivation(ms: number): void {
  lastActivationMs = ms;
}

/** The recorded time, or `undefined` before `activate()` has finished. */
export function activationMs(): number | undefined {
  return lastActivationMs;
}
