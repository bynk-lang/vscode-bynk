// Reads `bynk test --format ndjson` (#2267, Slice D stage 1): the line-buffered
// event reader and the assembler that folds the events back into the run
// document the Testing view already applies, handing over each case as it arrives.
//
// Dependency-free (no `vscode`), so the unit tests can drive it directly. The reader and the assembler
// are in `testStreamReader.ts` (#333, slice 8: only the testing body uses them); this module keeps the
// driver-support state the core creates and the type of an event.
//
// The stream is one JSON event per line: `run-begin`, `suite-begin`, `case`
// (the document's case object behind `type` and `suite`, then `durationMs`),
// `suite-end`, then exactly one of `run-end` or `error`. A case a remote run skipped arrives as a
// `case` event with outcome `skipped` after the last `suite-end`. Unknown event
// types and fields are ignored, so the stream can grow additively.

/** One event of the stream. Only `type` is relied on; the rest is read by name. */
export interface StreamEvent {
  type: string;
  [key: string]: unknown;
}

/** What the `bynk` in use is known to understand, learned from its refusals and
 *  kept until the extension is pointed at a different binary: the `ndjson` format
 *  (Slice D), and a repeatable `--case` with `--suite` (#2273). A driver that
 *  predates either rejects it on stderr, and the extension runs as it did before. */
export interface DriverSupport {
  ndjson: boolean;
  sets: boolean;
}

/** A fresh record: everything assumed supported. One is owned by `activate()` and
 *  handed to the Test Explorer and the debugger, which learn from the same driver. */
export function newDriverSupport(): DriverSupport {
  return { ndjson: true, sets: true };
}

/** Whether `stderr` is a driver refusing a repeated `--case` or `--suite` (one that
 *  predates the set filter): clap says the argument cannot be used twice, or does
 *  not know it. */
export function rejectsSets(stderr: string): boolean {
  return /cannot be used multiple times|unexpected argument '--suite'/.test(stderr);
}
