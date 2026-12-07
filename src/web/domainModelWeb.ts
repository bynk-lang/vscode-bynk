// #327 (question 9): "Bynk: Show Domain Model" where `bynk-lsp` is not running: the web build,
// and a desktop window on a virtual folder. The same page as the desktop view
// (src/domainModelView.ts), asked of the wasm server (`bynk/typeModel`, src/web/server.ts). A
// plain panel rather than a `LivePanel`: that one is built on the desktop hub (a node
// `LanguageClient`, file watchers, a document-symbol cache), none of which is here. It draws
// where the command ran (the type under the cursor), and again on a save or on the page's Refresh.
// There is no Show Impact here (the Impact view is desktop-only): the payload says `impact: false`,
// so the page offers none, and its message for it is not handled. What the server cannot say is a notice on the page, not a toast.

import * as vscode from "vscode";

import { diagramMessages } from "../diagramHost";
import { withCursor } from "../domainModelCore";
import type { CursorHint, DomainPayload } from "../webview/domainTypes";
import { getNonce, openExternalHref, renderWebviewHtml, revealLocation } from "../webviewHost";
import { TYPE_MODEL } from "./protocol";
import { webTypeModelPayload } from "./typeModelCore";

/** Ask the wasm server for a request; `undefined` while it is not running. */
export type WasmRequest = (method: string, params: unknown) => Promise<unknown>;

/** How long after a save to refresh the open diagram, so a burst of saves draws once. */
const REFRESH_DEBOUNCE_MS = 500;

export const VIEW_TYPE = "bynkDomainModel";

export function registerWebDomainModel(
  context: vscode.ExtensionContext,
  request: () => WasmRequest | undefined,
  log: (message: string) => void = () => {},
): vscode.Disposable {
  const shared = diagramMessages(context, "domain model");
  let panel: vscode.WebviewPanel | undefined;
  let target: string | undefined;
  let cursor: CursorHint | undefined;
  let seq = 0;
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const subscriptions: vscode.Disposable[] = [];

  const schemes = (): string[] => [...new Set((vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.scheme))];

  /** The payload for `uri`, or `null` when a live refresh found nothing to change. */
  const load = async (uri: string, fresh: boolean): Promise<DomainPayload | null> => {
    const send = request();
    if (!send) return { kind: "notice", message: "The Bynk language server is not running yet." };
    return withCursor(
      await webTypeModelPayload({ fresh, schemes: schemes(), load: () => send(TYPE_MODEL, { textDocument: { uri } }) }),
      cursor,
    );
  };

  const html = (webview: vscode.Webview, payload: DomainPayload | null): string =>
    renderWebviewHtml({
      webview,
      scriptUri: webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "out", "domain.js")),
      vendorScriptUris: [webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, "out", "elk.js"))],
      nonce: getNonce(),
      title: "Bynk Domain Model",
      globalName: "__BYNK_DOMAIN_MODEL__",
      payload,
      view: { target: { uri: target ?? "" }, followsCursor: false },
    });

  /** Draw `uri`'s project in the panel: write the page the first time, update it after. */
  const refresh = async (uri: string, fresh: boolean): Promise<void> => {
    const mine = ++asked;
    let payload: DomainPayload | null;
    try {
      payload = await load(uri, fresh);
    } catch (error) {
      // A live refresh that failed keeps the last good drawing; the reason goes to the log.
      log(`[domain model] the type model could not be refreshed: ${String(error)}`);
      return;
    }
    // Superseded by a later ask, or the panel closed meanwhile.
    if (mine !== asked || !panel || payload === null) return;
    const view = { target: { uri }, followsCursor: false };
    // Whichever ask arrives first writes the page: a save can land before the first answer.
    if (!loaded) {
      panel.webview.html = html(panel.webview, payload);
      loaded = true;
    } else {
      void panel.webview.postMessage({ type: "update", payload, view });
    }
  };
  let loaded = false;

  const open = (): vscode.WebviewPanel => {
    if (panel) return panel;
    const created = vscode.window.createWebviewPanel(VIEW_TYPE, "Bynk Domain Model", vscode.ViewColumn.Beside, {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "out")],
    });
    panel = created;
    loaded = false;
    created.onDidDispose(() => {
      if (panel !== created) return;
      panel = undefined;
      loaded = false;
      asked++;
      shared.dispose();
    });
    created.webview.onDidReceiveMessage((message: { type?: unknown; uri?: unknown; range?: unknown; href?: unknown }) => {
      if (shared.handle(message)) return;
      switch (message?.type) {
        case "reveal":
          if (typeof message.uri === "string") void revealLocation(message.uri, message.range as never);
          break;
        case "openExternal":
          if (typeof message.href === "string") void openExternalHref(message.href);
          break;
        case "refresh":
          if (target) void refresh(target, true);
          break;
        default:
          break; // `showImpact` and anything else: not on this build
      }
    });
    return created;
  };

  subscriptions.push(
    // A test seam (not contributed, so never in the palette): what the panel would be handed for
    // `uri`, asked of the real worker.
    vscode.commands.registerCommand("bynk._domainModelPayload", (uri: string) => load(uri, true)),
    vscode.commands.registerCommand("bynk.showDomainModel", (uriArg?: unknown) => {
      const editor = vscode.window.activeTextEditor;
      const uri = typeof uriArg === "string" ? uriArg : uriArg instanceof vscode.Uri ? uriArg.toString() : editor?.document.languageId === "bynk" ? editor.document.uri.toString() : undefined;
      if (!uri) {
        void vscode.window.showErrorMessage("Bynk: Show Domain Model needs a .bynk file open (to resolve the project).");
        return;
      }
      // The type under the cursor, when the file is the one open in the editor.
      const shown = editor && editor.document.uri.toString() === uri ? editor.selection.active : undefined;
      cursor = shown ? { uri, line: shown.line, character: shown.character, seq: ++seq } : undefined;
      target = uri;
      const p = open();
      p.reveal(vscode.ViewColumn.Beside, true);
      return refresh(uri, true);
    }),
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (!panel || !target || (doc.languageId !== "bynk" && !doc.uri.path.endsWith("/bynk.toml"))) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (target) void refresh(target, false);
      }, REFRESH_DEBOUNCE_MS);
    }),
    { dispose: () => (timer !== undefined ? clearTimeout(timer) : undefined) },
    { dispose: () => panel?.dispose() },
  );
  return vscode.Disposable.from(...subscriptions);
}
