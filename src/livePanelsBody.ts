// #333 slice 4: the entry of `out/features/livePanels.js`: the Send Request panel and the agent state
// view. Their restore hooks and the Send Request lens are eager (`livePanelsShell.ts`); the shell takes
// the two panels from here once the body has loaded.

import type * as vscode from "vscode";

import type { LazyPanels } from "./livePanelsShell";
import { registerAgentStateView } from "./agentStateView";
import { registerSendRequest } from "./sendRequest";
import type { ViewRefresh } from "./viewRefresh";

export function registerLivePanels(context: vscode.ExtensionContext, hub: ViewRefresh): LazyPanels {
  return {
    // #67: the request runner, on the wire contract's model.
    bynkSendRequest: registerSendRequest(context, hub) as LazyPanels["bynkSendRequest"],
    // #2196: the agent state view — agent-scoped, so it follows the cursor from agent to agent and
    // highlights the handler under it.
    bynkAgentState: registerAgentStateView(context, hub) as LazyPanels["bynkAgentState"],
  };
}
