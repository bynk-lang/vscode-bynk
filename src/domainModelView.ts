// #220: "Bynk: Show Domain Model" — a UML class diagram of the project's declared types
// (docs/design/domain-model-diagram.md), the third project-scoped diagram after the
// architecture map and the deployment diagram. A `LivePanel` over `bynk/typeModel`: the
// request goes through the hub's cache, the panel refreshes as the project changes, and the
// page draws with the diagram engine. Click-to-source, the highlight and Save as SVG or PNG
// are the shared `diagramMessages`.
//
// The host sends the server's answer as it came and the page reads it (`domainModelCore.ts`).
// When there is nothing to draw, the page gets a notice instead of the panel showing a toast:
// a server without the request, a project the server has not analysed yet, a request that
// failed.

import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

import { hasTypeModelCapability } from "./domainModelCore";
import { diagramMessages } from "./diagramHost";
import { commandTarget, LivePanel, type ViewTarget } from "./livePanel";
import { projectRootFor } from "./projectRoots";
import { registerLocalCommand } from "./virtualWorkspace";
import type { ViewRefresh } from "./viewRefresh";
import type { DomainPayload } from "./webview/domainTypes";

/** What the page says when the server cannot answer. */
export const NEEDS_NEWER_SERVER =
  "Show Domain Model needs a newer `bynk`: this language server does not answer `bynk/typeModel` (it arrived in v0.875.0). Point `bynk.executablePath` at a newer binary, or update the one on your `PATH`.";
export const NOT_ANALYSED = "The server has not analysed this project yet. Save a Bynk file, or use Refresh, in a moment.";

export async function requestTypeModel(client: LanguageClient, hub: ViewRefresh, uri: string, fresh: boolean): Promise<DomainPayload> {
  const experimental = client.initializeResult?.capabilities.experimental;
  if (!hasTypeModelCapability(experimental)) return { kind: "notice", message: NEEDS_NEWER_SERVER };
  try {
    const root = await projectRootFor(vscode.Uri.parse(uri));
    const answer = await hub.cache.get(
      `bynk/typeModel:${root?.toString() ?? uri}`,
      () => client.sendRequest<unknown>("bynk/typeModel", { textDocument: { uri } }),
      { fresh },
    );
    return answer === null || answer === undefined ? { kind: "notice", message: NOT_ANALYSED } : { kind: "answer", answer };
  } catch (e) {
    return { kind: "notice", message: `The type model could not be read: ${String(e)}` };
  }
}

export function registerDomainModel(context: vscode.ExtensionContext, hub: ViewRefresh): LivePanel<DomainPayload> {
  const shared = diagramMessages(context, "domain model");
  const view = new LivePanel<DomainPayload>(context, {
    viewType: "bynkDomainModel",
    commandLabel: "Show Domain Model",
    script: "domain.js",
    vendorScripts: ["elk.js"],
    globalName: "__BYNK_DOMAIN_MODEL__",
    followsCursor: false,
    title: () => "Bynk Domain Model",
    request: (client: LanguageClient, target: ViewTarget, h: ViewRefresh, fresh: boolean) => requestTypeModel(client, h, target.uri, fresh),
    missMessage: "Bynk: no domain model for this project (not a project file, or no committed analysis yet).",
    onMessage: (message) => void shared.handle(message),
    onDispose: () => shared.dispose(),
  }, hub);
  context.subscriptions.push(
    view,
    registerLocalCommand("bynk.showDomainModel", (uriArg?: unknown) => {
      const target = commandTarget(uriArg, undefined, false);
      if (!target) {
        void vscode.window.showErrorMessage("Bynk: Show Domain Model needs a .bynk file open (to resolve the project).");
        return;
      }
      return view.show(target);
    }),
  );
  return view;
}
