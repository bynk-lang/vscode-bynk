// #218: the request timing page's payload and messages, shared by the host
// (`requestTiming.ts`) and the page (`timing.ts`).

import type { CpuNote } from "../cpuNoteCore";
import type { TraceSource } from "../requestTraceCore";
import type { TimingSource } from "../requestTimingCore";

export interface TimingChoice {
  /** The trace's source-qualified key (opaque to the page). */
  id: string;
  label: string;
  /** Where it came from; absent is the local dev server. */
  source?: TraceSource;
}

export interface TimingPayload {
  source: TimingSource;
  /** A second trace of the same route, stacked under the first. */
  compare?: TimingSource;
  /** The traces of this route (newest first), for the picker and the comparison. */
  choices: TimingChoice[];
  /** #225: the request's wall-clock time is near the plan's CPU limit; absent when it is not. */
  cpuNote?: CpuNote;
  /** #224: one sentence about the production watch (sampling configured, requests seen); plain text. */
  productionNote?: string;
  /** #224: the environment a production request on show came from, for "Open the sampling setting". */
  productionEnvironment?: string;
}

/** The host's update into the live page. */
export interface TimingUpdate {
  type: "timing";
  payload: TimingPayload;
}
