// #333 slice 4: what stays eager of the Send Request panel (#67) and the agent state view (#2196). Both are
// `LivePanel`s whose bodies (`sendRequest.ts`, `agentStateView.ts`, `agentInspect.ts`; `out/features/livePanels.js`)
// load when a command runs. What VS Code asks for without a command is here:
//  - the restore hook (`registerWebviewPanelSerializer`) for a panel it kept across a reload
//    (`onWebviewPanel:bynkSendRequest`, `onWebviewPanel:bynkAgentState`): it loads the body, then restores the panel;
//  - the "Send request" code lens above each HTTP handler, which is on by default.
// `isHttpHandler` is here for the lens, and the Project tree, the edge cases and the scenario runner use it too.
//
// A restored panel whose body cannot load says so in the panel, and the failure is reported by `lazyFeature`.
// This module imports the bodies for their types only.

import * as vscode from "vscode";

import { escapeHtml } from "./cliCore";
import type { LivePanel } from "./livePanel";
import { isHttpHandlerHeader } from "./sendRequestCore";
import type { ViewRefresh } from "./viewRefresh";
import { registerHandlerLens } from "./viewsCodeLens";

/** The panels whose bodies are lazy, by view type. */
export const LAZY_PANEL_TYPES = ["bynkSendRequest", "bynkAgentState"] as const;
export type LazyPanelType = (typeof LAZY_PANEL_TYPES)[number];

/** What the shell takes from the loaded body. */
export type LazyPanels = Record<LazyPanelType, LivePanel<unknown>>;

/** Whether the handler whose symbol spans `range` is an HTTP one: its header
 *  (`on GET("/x")`), past any annotations and comments, says so. */
export function isHttpHandler(
  document: vscode.TextDocument,
  range: { start: { line: number }; end: { line: number } },
): boolean {
  const last = Math.min(range.end.line, document.lineCount - 1);
  const lines: string[] = [];
  for (let l = range.start.line; l <= last; l++) lines.push(document.lineAt(l).text);
  return isHttpHandlerHeader(lines);
}

export function isLazyPanel(viewType: string): viewType is LazyPanelType {
  return (LAZY_PANEL_TYPES as readonly string[]).includes(viewType);
}

export class LivePanelsShell {
  private panels: LazyPanels | undefined;

  /** `ensure` loads the body and resolves to whether it is loaded now. */
  constructor(private readonly ensure: () => Promise<boolean>) {}

  /** The body's registration hands its panels over. */
  bind(panels: LazyPanels): void {
    this.panels = panels;
  }

  /** The panel of `viewType`, loading the body first; `undefined` when it cannot load. */
  async view(viewType: LazyPanelType): Promise<LivePanel<unknown> | undefined> {
    return (await this.ensure()) ? this.panels?.[viewType] : undefined;
  }

  /** Restore a panel VS Code kept across a reload: load the body, then hand it the panel. */
  async restore(viewType: LazyPanelType, panel: vscode.WebviewPanel, state: unknown): Promise<void> {
    const view = await this.view(viewType);
    if (view) {
      await view.restore(panel, state);
      return;
    }
    panel.webview.html = `<!doctype html><html><body><p>${escapeHtml("Bynk: this view could not load; see the error message. Close it and open it again once that is fixed.")}</p></body></html>`;
  }
}

export function registerLivePanelsShell(context: vscode.ExtensionContext, hub: ViewRefresh, ensure: () => Promise<boolean>): LivePanelsShell {
  const shell = new LivePanelsShell(ensure);
  for (const viewType of LAZY_PANEL_TYPES) {
    context.subscriptions.push(
      vscode.window.registerWebviewPanelSerializer(viewType, {
        deserializeWebviewPanel: (panel, state) => shell.restore(viewType, panel, state),
      }),
    );
  }
  // On by default, unlike the `Wire contract` lens: it is only on `from http`
  // handlers, and it is the way in.
  registerHandlerLens(context, hub, {
    setting: "sendRequest.codeLens",
    enabledByDefault: true,
    title: "Send request",
    tooltip: "Send this handler a request on the dev server",
    command: "bynk.sendRequest",
    filter: (document, h) => isHttpHandler(document, h.symbol.range),
  });
  return shell;
}
