// #143: the editor's store of request traces from the running `bynk dev
// --trace-events` session. `devServer.ts` records each `request` event here;
// the sequence diagram asks for the traces that belong on its handler.
//
// Traces live in memory, newest first per handler, and go with the window:
// they are never logged or written out (a route can carry an id or a token).

import * as vscode from "vscode";

import * as fs from "node:fs";
import { collectNested, sameRouteShape, traceChoiceLabel, type TimingSource } from "./requestTimingCore";
import {
  newestTraceTarget,
  type RequestTrace,
  sourceLabel,
  type TraceView,
  traceRelevant,
} from "./requestTraceCore";
import { resolveFrameFile } from "./tailProblemsCore";
import { productionNote, type ProductionInfo } from "./tailSamplingCore";
import { RealpathCache, TraceStores } from "./traceStoresCore";
import type { SequenceModel } from "./webview/types";
import type { TimingChoice } from "./webview/timingTypes";

/** The local dev server's traces and the deployed Workers' (#224), two stores behind one query. */
const stores = new TraceStores();
const changed = new vscode.EventEmitter<void>();

/** Fires when a trace arrives or the store is cleared. */
export const onDidChangeRequestTraces = changed.event;

/** A request the local dev server served. */
export function recordRequestTrace(trace: RequestTrace, root: vscode.Uri): void {
  stores.add({ ...trace, source: { kind: "dev" }, root: root.fsPath });
  changed.fire();
}

/** The dev server started again: its traces no longer line up. The production traces are untouched. */
export function clearRequestTraces(): void {
  stores.clearDev();
  paths.clear();
  changed.fire();
}

/** Sampled requests a deployed Worker recorded, read through `bynk tail` (each `source` names the
 *  environment and Worker). In memory only, bounded tighter than the dev store (3.2). One change event
 *  for the batch, so a burst redraws the pages once. */
export function recordProductionTraces(traces: readonly RequestTrace[], root: vscode.Uri): void {
  if (traces.length === 0) return;
  for (const trace of traces) stores.add({ ...trace, root: root.fsPath });
  changed.fire();
}


/** Stop: forget one environment's production traces, or all of them. */
export function clearProductionTraces(environment?: string): void {
  stores.clearProduction(environment);
  paths.clear();
  changed.fire();
}

let productionInfo: (() => ProductionInfo | undefined) | undefined;

/** The production watch tells the pages what it is watching (sampling configured, requests seen). */
export function setProductionInfoProvider(provider: (() => ProductionInfo | undefined) | undefined): void {
  productionInfo = provider;
}

/** The note a page shows under its picker (5.5), or `undefined` when nothing is watched. */
export function productionNoteText(): string | undefined {
  return productionNote(productionInfo?.());
}

/** A path as the driver writes it (project-relative, or absolute for a frame) as a document URI, placed
 *  inside the **trace's own project root**; `undefined` for one that leaves it (a `..`, a path elsewhere,
 *  a symlink out) or for a trace with no root. */
function resolveIn(root: string | undefined, file: string): string | undefined {
  if (!root) return undefined;
  const target = resolveFrameFile(root, file, realpath);
  return target ? vscode.Uri.file(target).toString() : undefined;
}

/** `realpath`, remembered until a watch stops or the dev server restarts: every view of every trace
 *  places its paths, and a `realpathSync` for each would block the extension host. */
const paths = new RealpathCache((p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return undefined;
  }
});
const realpath = paths.resolve;

function view(trace: RequestTrace): TraceView {
  return stores.view(trace, resolveIn);
}

/** A view with no locations (no file is touched): enough to decide relevance, a route or a label. */
function light(trace: RequestTrace): TraceView {
  return stores.view(trace, () => undefined);
}

/** The traces that belong on the diagram of `model` in `uri`, newest first. */
export function tracesFor(model: SequenceModel, uri: string): TraceView[] {
  // Decide on views without locations, then place only the traces that belong.
  return stores
    .all()
    .filter((t) => traceRelevant(model, uri, light(t)))
    .map(view);
}

/** Where **Bynk: Show Last Request Trace** goes for the newest trace: a local one when there is any. */
export function latestTraceTarget(): ReturnType<typeof newestTraceTarget> {
  return newestTraceTarget(stores.newestFirst().slice(0, 1).map(view));
}

let intent = 0;
/** #143: the user asked to see a trace (Show trace, Show Last Request Trace):
 *  the page follows the latest request again, whatever it had picked. */
export function bumpTraceIntent(): number {
  return ++intent;
}

export function traceIntent(): number {
  return intent;
}

/** Every stored trace, newest first (a test seam). */
export function allTraceViews(): TraceView[] {
  return stores.all().map(view);
}

// -- #218: what the request timing diagram is given. --

/** A stored trace and the callees it joins, as the timing page draws them; `undefined` for a key the
 *  stores no longer hold. `key` is a `TraceView.id`: source-qualified, so a join never crosses a source. */
export function timingSource(key: string): TimingSource | undefined {
  const trace = stores.byKey(key);
  return trace ? collectNested(view(trace), (callee) => {
    const t = stores.byKey(callee);
    return t ? view(t) : undefined;
  }) : undefined;
}

/** The key of the newest stored trace (a local one when there is any), for **Show Request Timing**
 *  with none chosen. */
export function newestTraceId(): string | undefined {
  const [newest] = stores.newestFirst();
  return newest ? view(newest).id : undefined;
}

/** The traces of `key`'s route (and Worker), newest first, from either source: what it can be
 *  compared with, and what the page's picker lists. A production pattern route and a local concrete
 *  path of the same route are the same route (`sameRouteShape`). Includes `key` itself. */
export function timingChoices(key: string): TimingChoice[] {
  const trace = stores.byKey(key);
  if (!trace) return [];
  const mine = light(trace);
  return stores
    .all()
    .map(light)
    .filter((t) => sameRouteShape(mine, t))
    .map((t) => {
      const label = traceChoiceLabel(t, new Date(t.receivedAt).toLocaleTimeString());
      return { id: t.id, label: t.source?.kind === "production" ? `${sourceLabel(t.source)} · ${label}` : label, ...(t.source ? { source: t.source } : {}) };
    });
}
