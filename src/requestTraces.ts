// #143: the editor's store of request traces from the running `bynk dev
// --trace-events` session. `devServer.ts` records each `request` event here;
// the sequence diagram asks for the traces that belong on its handler.
//
// Traces live in memory, newest first per handler, and go with the window:
// they are never logged or written out (a route can carry an id or a token).

import * as vscode from "vscode";

import { isInside } from "./pathInside";
import { collectNested, sameRouteShape, traceChoiceLabel, type TimingSource } from "./requestTimingCore";
import {
  newestTraceTarget,
  type RequestTrace,
  sourceLabel,
  type TraceView,
  traceRelevant,
} from "./requestTraceCore";
import { productionNote, type ProductionInfo } from "./tailSamplingCore";
import { TraceStores } from "./traceStoresCore";
import type { SequenceModel } from "./webview/types";
import type { TimingChoice } from "./webview/timingTypes";

/** The local dev server's traces and the deployed Workers' (#224), two stores behind one query. */
const stores = new TraceStores();
const changed = new vscode.EventEmitter<void>();

/** Fires when a trace arrives or the store is cleared. */
export const onDidChangeRequestTraces = changed.event;

/** A request the local dev server served. */
export function recordRequestTrace(trace: RequestTrace, root: vscode.Uri): void {
  stores.add({ ...trace, source: { kind: "dev" } });
  sessionRoot = root;
  changed.fire();
}

/** The dev server started again: its traces no longer line up. The production traces are untouched. */
export function clearRequestTraces(): void {
  stores.clearDev();
  changed.fire();
}

/** A sampled request a deployed Worker recorded, read through `bynk tail` (its `source` names the
 *  environment and Worker). In memory only, bounded tighter than the dev store (3.2). */
export function recordProductionTrace(trace: RequestTrace, root: vscode.Uri): void {
  stores.add(trace);
  sessionRoot = root;
  changed.fire();
}

/** Stop: forget one environment's production traces, or all of them. */
export function clearProductionTraces(environment?: string): void {
  stores.clearProduction(environment);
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

/** The project the traces' paths are relative to. */
let sessionRoot: vscode.Uri | undefined;

/** A path as the driver writes it (project-relative, or absolute for a frame)
 *  as a document URI, or `undefined` for one that leaves the project. */
function resolve(file: string): string | undefined {
  if (!sessionRoot) return undefined;
  const root = sessionRoot.fsPath;
  const full = vscode.Uri.joinPath(sessionRoot, ...file.split(/[\\/]/).filter((p) => p !== "")).fsPath;
  const target = /^([/\\]|[A-Za-z]:)/.test(file) ? file : full;
  return isInside(root, target) ? vscode.Uri.file(target).toString() : undefined;
}

function view(trace: RequestTrace): TraceView {
  return stores.view(trace, resolve);
}

/** The traces that belong on the diagram of `model` in `uri`, newest first. */
export function tracesFor(model: SequenceModel, uri: string): TraceView[] {
  return stores
    .all()
    .map(view)
    .filter((t) => traceRelevant(model, uri, t));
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
  const mine = view(trace);
  return stores
    .all()
    .map(view)
    .filter((t) => sameRouteShape(mine, t))
    .map((t) => {
      const label = traceChoiceLabel(t, new Date(t.receivedAt).toLocaleTimeString());
      return { id: t.id, label: t.source?.kind === "production" ? `${sourceLabel(t.source)} · ${label}` : label, ...(t.source ? { source: t.source } : {}) };
    });
}
