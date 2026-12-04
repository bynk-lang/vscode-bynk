// #224 slice 4 (docs/design/production-observability.md, 5.1 and 5.4): the editor's request traces,
// in two stores: the local dev server's, and the deployed Workers' (watched through `bynk tail`). Two
// instances, behind one query, so that:
//   - a flood of production traffic cannot evict the local traces a developer is debugging;
//   - Stop clears exactly the production instance (3.5);
//   - the production instance has the tighter bounds of 3.2: 10 per route per Worker, 50 routes, and an
//     estimated 8 MiB in all (the dev store keeps 20 per route and 100 routes).
// Everything is in memory; nothing is written or logged (a route can carry an id or a token).
//
// No `vscode` import, so the unit tests compile against it directly.

import {
  type RequestTrace,
  type TraceSource,
  TraceStore,
  type TraceView,
  parseTraceKey,
  sameSource,
  toTraceView,
} from "./requestTraceCore";

export const PRODUCTION_LIMITS = { perHandler: 10, handlers: 50, maxBytes: 8 * 1024 * 1024 } as const;

export class TraceStores {
  readonly dev = new TraceStore();
  readonly production = new TraceStore(PRODUCTION_LIMITS);

  /** Add a trace to the store its source names. */
  add(trace: RequestTrace): RequestTrace {
    return trace.source && trace.source.kind === "production" ? this.production.add(trace) : this.dev.add(trace);
  }

  /** A trace by its source-qualified key; `undefined` for a key that names nothing held. */
  byKey(key: string): RequestTrace | undefined {
    const parsed = parseTraceKey(key);
    if (!parsed) return undefined;
    return parsed.source.kind === "dev" ? this.dev.byKey(key) : this.production.byKey(key);
  }

  /** Every trace of both stores, newest first. */
  all(): RequestTrace[] {
    return [...this.dev.all(), ...this.production.all()].sort((a, b) => b.receivedAt - a.receivedAt);
  }

  /** Newest first, local ones before production when there are any: what a command that names no
   *  trace should show, so a developer with the dev server running is not shown a production request
   *  they did not ask for. */
  newestFirst(): RequestTrace[] {
    const local = this.dev.all();
    return local.length > 0 ? local : this.production.all();
  }

  /** The callee a `call` step's request id names. It is looked up **within the caller's own source**:
   *  a production call finds a production callee in the same environment (served by any Worker, since
   *  a call crosses Workers), and never a local trace or another environment's; a local call finds a
   *  local one. */
  joined(from: RequestTrace, id: string): RequestTrace | undefined {
    return from.source && from.source.kind === "production" ? this.production.inEnvironment(from.source.environment, id, from) : this.dev.byId(id);
  }

  /** `trace` as the page is given it, its callees joined by `joined`. `resolveIn(root, file)` places a
   *  `.bynk` path inside **the trace's own root** (`trace.root`): never another project's. */
  view(trace: RequestTrace, resolveIn: (root: string | undefined, file: string) => string | undefined): TraceView {
    return toTraceView(trace, (file) => resolveIn(trace.root, file), (id) => this.joined(trace, id));
  }

  /** Forget the production traces of one environment (Stop), or all of them. The dev store is untouched. */
  clearProduction(environment?: string): void {
    this.production.clearEnvironment(environment);
  }

  clearDev(): void {
    this.dev.clear();
  }
}

// -- The source filter both pages offer (5.3) --

/** What a page shows: `auto` is Local when there are any local traces and everything otherwise, so
 *  a developer's existing view does not change and a production-only watch is still seen. */
export type SourceFilter = "auto" | "all" | TraceSource;

/** The distinct sources among `items`, local first, then environments by name. */
export function sourcesOf(items: ReadonlyArray<{ source?: TraceSource }>): TraceSource[] {
  const out: TraceSource[] = [];
  const hasDev = items.some((i) => !i.source || i.source.kind === "dev");
  if (hasDev) out.push({ kind: "dev" });
  const envs = [...new Set(items.flatMap((i) => (i.source && i.source.kind === "production" ? [i.source.environment] : [])))].sort();
  for (const environment of envs) out.push({ kind: "production", environment, worker: "" });
  return out;
}

/** `items` kept by `filter`. */
export function filterBySource<T extends { source?: TraceSource }>(items: readonly T[], filter: SourceFilter): T[] {
  if (filter === "all") return [...items];
  if (filter === "auto") {
    const local = items.filter((i) => !i.source || i.source.kind === "dev");
    return local.length > 0 ? local : [...items];
  }
  return items.filter((i) => sameSource(i.source, filter));
}

/** A source as a `<select>` value and back (`dev`, `prod:<environment>`). */
export function sourceValue(source: TraceSource): string {
  return source.kind === "dev" ? "dev" : `prod:${source.environment}`;
}

export function sourceFromValue(value: string): SourceFilter {
  if (value === "auto" || value === "all") return value;
  if (value === "dev") return { kind: "dev" };
  return value.startsWith("prod:") && value.length > 5 ? { kind: "production", environment: value.slice(5), worker: "" } : "auto";
}

/** The filter a page applies: `filter`, unless it names a source that is no longer among `sources` (its
 *  watch was stopped and its traces cleared). The Source picker is hidden when only one source is left,
 *  so a stale choice would hide the local traces with no way back: it falls back to `auto`. */
export function activeFilter(filter: SourceFilter, sources: readonly TraceSource[]): SourceFilter {
  if (typeof filter === "string") return filter;
  return sources.some((s) => sourceValue(s) === sourceValue(filter)) ? filter : "auto";
}

/** `realpath` remembered for the life of a watch, so rebuilding every trace's view on each change makes
 *  no filesystem calls it has made before. Cleared on Stop (and a dev restart); bounded. */
export class RealpathCache {
  private readonly seen = new Map<string, string | undefined>();
  /** Lookups answered from the cache (a test seam). */
  hits = 0;
  constructor(private readonly real: (p: string) => string | undefined, private readonly max = 4096) {}

  resolve = (p: string): string | undefined => {
    if (this.seen.has(p)) {
      this.hits++;
      return this.seen.get(p);
    }
    const value = this.real(p);
    if (this.seen.size >= this.max) this.seen.clear();
    this.seen.set(p, value);
    return value;
  };

  clear(): void {
    this.seen.clear();
  }
}
