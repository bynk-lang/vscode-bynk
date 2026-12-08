// #333 slice 6: the entry of the `queryImpact` lazy feature (`out/features/queryImpact.js`): the Query view's
// tree and the Impact view's, with their commands. `queryImpactShell.ts` holds the two views and loads this on
// the first `getChildren` of either, or on the first of its commands.

import type * as vscode from "vscode";

import { type ImpactTreeProvider, registerImpactView } from "./impactView";
import { type QueryTreeProvider, registerQueryView } from "./queryView";
import type { TestApi } from "./testing";
import type { ResultNode } from "./treeNodes";
import type { ViewRefresh } from "./viewRefresh";

export function registerQueryImpactBody(
  context: vscode.ExtensionContext,
  hub: ViewRefresh,
  tests: TestApi,
  impactView: vscode.TreeView<ResultNode>,
): { query: QueryTreeProvider; impact: ImpactTreeProvider } {
  return { query: registerQueryView(context, hub), impact: registerImpactView(context, hub, tests, impactView) };
}
