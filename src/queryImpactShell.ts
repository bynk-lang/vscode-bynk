// #333 slice 6: the Query and Impact views' shell. What VS Code asks for at activation, and nothing that
// answers a question: the `bynk.query` and `bynk.impact` views (restored visible or hidden), a provider
// for each that loads the body (`queryImpactBody.ts`, `out/features/queryImpact.js`) on its first
// `getChildren`, and `bynk.showQuery`, which only focuses the view. A view in a closed container never
// asks; one restored visible loads the body at start-up, as before.
//
// One body for both views: Impact's rows open their source through `bynk.query.open` and both draw
// their rows with the same `treeNodes.ts`, so two bodies would bundle those twice, and a window that
// uses one of the views is likely to use the other. The body's registration hands each provider to
// `bind`; its commands are proxies from `lazyFeatures.ts` (`lazyQueryImpact`). Only types come from the body.

import * as vscode from "vscode";

import { DeferredTreeProvider } from "./deferredTreeProvider";
import type { Node as QueryNode } from "./queryView";
import type { ResultNode } from "./treeNodes";
import { registerLocalCommand } from "./virtualWorkspace";

export class QueryShell extends DeferredTreeProvider<QueryNode> {}

export class ImpactShell extends DeferredTreeProvider<ResultNode> {
  /** Set once the view exists; the body sets its title to follow the symbol shown. */
  view!: vscode.TreeView<ResultNode>;
}

/** Register both views. `ensure` loads the body (`lazyQueryImpact`). */
export function registerQueryImpactShell(
  context: vscode.ExtensionContext,
  ensure: () => Promise<boolean>,
): { query: QueryShell; impact: ImpactShell } {
  const query = new QueryShell(ensure);
  const impact = new ImpactShell(ensure);
  const queryView = vscode.window.createTreeView<QueryNode>("bynk.query", { treeDataProvider: query, showCollapseAll: true });
  const impactView = vscode.window.createTreeView<ResultNode>("bynk.impact", { treeDataProvider: impact, showCollapseAll: true });
  impact.view = impactView;
  context.subscriptions.push(
    query,
    impact,
    queryView,
    impactView,
    registerLocalCommand("bynk.showQuery", () => vscode.commands.executeCommand("bynk.query.focus")),
  );
  return { query, impact };
}
