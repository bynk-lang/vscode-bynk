// The eager part of Generate Edge Cases (#229; #333, slice 5): the opt-in code lens above an HTTP handler. It draws
// from the handler symbols and a setting and runs `bynk.generateEdgeCases`, which is a command proxy until the
// `edgeCases` body (`edgeCases.ts`) loads on its first use, so showing the lens loads nothing.

import type * as vscode from "vscode";

import { isHttpHandler } from "./livePanelsShell";
import type { ViewRefresh } from "./viewRefresh";
import { registerHandlerLens } from "./viewsCodeLens";

export function registerEdgeCasesLens(context: vscode.ExtensionContext, hub: ViewRefresh): void {
  // Off by default: every HTTP handler already carries `Send request` and the
  // server's own lenses. The command is in the palette.
  registerHandlerLens(context, hub, {
    setting: "edgeCases.codeLens",
    enabledByDefault: false,
    title: "Edge cases",
    tooltip: "Generate a notebook of boundary values for this route's refined inputs",
    command: "bynk.generateEdgeCases",
    filter: (document, h) => isHttpHandler(document, h.symbol.range),
  });
}
