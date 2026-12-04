// #220: "Bynk: Show Domain Model" — a UML class diagram of the project's declared types
// (docs/design/domain-model-diagram.md), the third project-scoped diagram after the
// architecture map and the deployment diagram. A `LivePanel` over `bynk/typeModel`: the
// request goes through the hub's cache, the panel refreshes as the project changes, and the
// page draws with the diagram engine. Click-to-source, the highlight, Copy as Mermaid and Save as SVG
// or PNG are the shared `diagramMessages`; Show Impact is this page's own message (`showImpactMessage`).
//
// The host sends the server's answer as it came and the page reads it (`domainModelCore.ts`).
// When there is nothing to draw, the explicit command gets a notice on the page instead of a toast:
// a server without the request, a project the server has not analysed yet, a request that failed.
// A live refresh that hits trouble keeps the last good drawing (`typeModelPayload`).

import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

import { hasTypeModelCapability, showImpactMessage, typeModelPayload, withCursor } from "./domainModelCore";
import { diagramMessages } from "./diagramHost";
import { commandTarget, LivePanel, type ViewTarget } from "./livePanel";
import { projectRootFor } from "./projectRoots";
import { registerLocalCommand } from "./virtualWorkspace";
import type { ViewRefresh } from "./viewRefresh";
import type { CursorHint, DomainPayload } from "./webview/domainTypes";
import { allowedPageUri } from "./webviewHost";

export function requestTypeModel(client: LanguageClient, hub: ViewRefresh, uri: string, fresh: boolean): Promise<DomainPayload | null> {
  return typeModelPayload({
    capable: hasTypeModelCapability(client.initializeResult?.capabilities.experimental),
    fresh,
    load: async () => {
      const root = await projectRootFor(vscode.Uri.parse(uri));
      const key = `bynk/typeModel:${root?.toString() ?? uri}`;
      const load = () => client.sendRequest<unknown>("bynk/typeModel", { textDocument: { uri } });
      const answer = await hub.cache.get(key, load, { fresh });
      // The cache keeps a `null` ("no committed round yet"), so a Refresh would get it back for as
      // long as nothing invalidates the cache (never, under `bynk.views.refresh: "manual"`). Ask the
      // server again instead: a `null` must not stick. (A fresh ask has just asked: not twice.)
      return (answer === null || answer === undefined) && !fresh ? hub.cache.get(key, load, { fresh: true }) : answer;
    },
  });
}

export function registerDomainModel(context: vscode.ExtensionContext, hub: ViewRefresh): LivePanel<DomainPayload> {
  const shared = diagramMessages(context, "domain model");
  // Where the cursor was at the last explicit command, for the page to open on the type there.
  let at: CursorHint | undefined;
  let seq = 0;
  const view = new LivePanel<DomainPayload>(context, {
    viewType: "bynkDomainModel",
    commandLabel: "Show Domain Model",
    script: "domain.js",
    vendorScripts: ["elk.js"],
    globalName: "__BYNK_DOMAIN_MODEL__",
    followsCursor: false,
    title: () => "Bynk Domain Model",
    request: async (client: LanguageClient, target: ViewTarget, h: ViewRefresh, fresh: boolean) => {
      // An explicit command names a cursor (or none); a live refresh keeps the last one, which the
      // page has applied already.
      if (fresh) at = target.position ? { uri: target.uri, line: target.position.line, character: target.position.character, seq: ++seq } : undefined;
      return withCursor(await requestTypeModel(client, h, target.uri, fresh), at);
    },
    missMessage: "Bynk: no domain model for this project (not a project file, or no committed analysis yet).",
    onMessage: (message) => {
      if (shared.handle(message)) return;
      // Show Impact for a type (#146): the page names a place; the host checks it is a local file or a
      // workspace folder's scheme, and runs the one command, never one the page names.
      const impact = showImpactMessage(message);
      if (impact && allowedPageUri(impact.uri)) void vscode.commands.executeCommand("bynk.showImpact", impact.uri, impact.position);
    },
    onDispose: () => shared.dispose(),
  }, hub);
  context.subscriptions.push(
    view,
    registerLocalCommand("bynk.showDomainModel", (uriArg?: unknown) => {
      // With the cursor, so the diagram opens on the type under it (palette and editor menu alike).
      const target = commandTarget(uriArg, undefined, true) ?? commandTarget(uriArg, undefined, false);
      if (!target) {
        void vscode.window.showErrorMessage("Bynk: Show Domain Model needs a .bynk file open (to resolve the project).");
        return;
      }
      return view.show(target);
    }),
  );
  return view;
}
