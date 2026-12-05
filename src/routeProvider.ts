// The routes of a project, for what is not the scenario feature: a notebook's
// handler cell (#191) and the edge-case actions pick their call from them.
//
// The scenario feature builds the index (`scenario.ts`) and is loaded on first
// use (#326), so asking for the routes loads it first. This module stays in the
// core bundle and holds the one provider the scenario feature installs.

import type * as vscode from "vscode";

import type { HandlerInfo, RouteInfo } from "./scenarioCore";

/** Every HTTP route a project's handlers serve, as the language server
 *  describes them; `complete` is false when the server could not answer (not
 *  started, a request failed), so "no such route" would be a guess. */
export interface RouteSet {
  routes: RouteInfo[];
  /** The handlers that are not HTTP routes (#213): on call, cron, queue, event, websocket. */
  handlers: HandlerInfo[];
  complete: boolean;
}

type Provider = (root: vscode.Uri) => Promise<RouteSet>;

let routeProvider: Provider | undefined;
let ensureScenario: (() => Promise<boolean>) | undefined;

/** The scenario feature installs its index here as it registers, and removes it when disposed. */
export function setRouteProvider(provider: Provider | undefined): void {
  routeProvider = provider;
}

/** The core's way to load the scenario feature, for a caller that needs its routes first. */
export function setScenarioLoader(load: (() => Promise<boolean>) | undefined): void {
  ensureScenario = load;
}

/** The routes of a project; loads the scenario feature if it is not loaded yet. */
export async function projectRoutes(root: vscode.Uri): Promise<RouteSet> {
  if (!routeProvider) await ensureScenario?.();
  return routeProvider ? routeProvider(root) : { routes: [], handlers: [], complete: false };
}
