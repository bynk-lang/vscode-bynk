// #272: the wasm language server on desktop VS Code, for virtual folders. Built as the
// lazy bundle `out/features/virtualServer.js` and loaded by `src/virtualServer.ts` only
// when a workspace folder is virtual, so nothing here (the browser language client, the
// project reader) is in `out/extension.js`.

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import * as vscode from "vscode";
import { BrowserMessageReader, BrowserMessageWriter, type MessageTransports } from "vscode-languageclient/browser";

import { desktopStatus, missingAssetsMessage, type ServerPlan, virtualDocumentSelector } from "../virtualServerCore";
import { startWasmServer, type WasmServer } from "./wasmClient";

/** A worker thread as the client's reader and writer expect a port. */
function portOf(worker: Worker): ConstructorParameters<typeof BrowserMessageReader>[0] {
  return {
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      if (type === "error") worker.on("error", listener);
    },
    set onmessage(fn: ((event: { data: unknown }) => void) | null) {
      worker.removeAllListeners("message");
      if (fn) worker.on("message", (data) => fn({ data }));
    },
    postMessage: (message: unknown) => worker.postMessage(message),
  } as unknown as ConstructorParameters<typeof BrowserMessageReader>[0];
}

/** Start the server for the plan's virtual folders. Throws, with a message fit to show,
 *  when the web bundles are not in this install. */
export async function startNodeServer(
  context: vscode.ExtensionContext,
  output: vscode.LogOutputChannel,
  plan: ServerPlan,
): Promise<WasmServer> {
  const web = path.join(context.extensionUri.fsPath, "out", "web");
  const files = { server: path.join(web, "server.js"), shim: path.join(web, "node-worker.js"), wasm: path.join(web, "bynk_wasm_bg.wasm") };
  const missing = missingAssetsMessage({
    server: fs.existsSync(files.server),
    shim: fs.existsSync(files.shim),
    wasm: fs.existsSync(files.wasm),
  });
  if (missing) throw new Error(missing);

  const wasmUrl = pathToFileURL(files.wasm).toString();
  const schemes = new Set(plan.virtualSchemes);
  let worker: Worker | undefined;
  const server = await startWasmServer(context, output, {
    clientName: "Bynk (virtual)",
    statusName: "Bynk (virtual)",
    status: desktopStatus(plan.mode),
    selector: virtualDocumentSelector(plan),
    // Only the virtual folders: a local folder in a mixed workspace is `bynk-lsp`'s.
    folders: () => (vscode.workspace.workspaceFolders ?? []).filter((f) => schemes.has(f.uri.scheme)),
    initializationOptions: { wasmUrl },
    connect: (): Promise<MessageTransports> => {
      void worker?.terminate();
      const w = new Worker(files.shim, { workerData: { serverMain: files.server, wasmUrl } });
      w.on("error", (e) => output.error(`[virtual] worker: ${e instanceof Error ? e.message : String(e)}`));
      worker = w;
      const port = portOf(w);
      return Promise.resolve({ reader: new BrowserMessageReader(port), writer: new BrowserMessageWriter(port) });
    },
  });
  return {
    stop: async () => {
      await server.stop();
      await worker?.terminate();
      worker = undefined;
    },
  };
}
