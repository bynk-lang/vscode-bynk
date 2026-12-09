// #272: the wasm language server on desktop VS Code, for virtual folders. Built as the
// lazy bundle `out/features/virtualServer.js` and loaded by `src/virtualServer.ts` only
// when a workspace folder is virtual, so nothing here (the browser language client, the
// project reader) is in `out/extension.js`.

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";

import * as vscode from "vscode";
import { AbstractMessageReader, AbstractMessageWriter, Emitter, type DataCallback, type Disposable, type Message, type MessageTransports } from "vscode-languageclient/node";

import { desktopStatus, missingAssetsMessage, type ServerPlan, virtualDocumentSelector } from "./virtualServerCore";
import { crashBudget } from "./web/crashBudgetCore";
import { startWasmServer, type WasmServer } from "./web/wasmClient";

/** The client side of a worker thread's port, as a message reader. The client in this bundle is
 *  the core's Node `LanguageClient` (`vscode-languageclient/node`, shared by the build, #333), whose
 *  package has no reader for a worker thread, so these two are the thread's `postMessage` and
 *  `message` as `MessageTransports`. */
export class WorkerMessageReader extends AbstractMessageReader {
  private readonly data = new Emitter<Message>();

  constructor(worker: Pick<Worker, "on">) {
    super();
    worker.on("message", (message: Message) => this.data.fire(message));
    worker.on("error", (error: unknown) => this.fireError(error));
  }

  listen(callback: DataCallback): Disposable {
    return this.data.event(callback);
  }

  /** The worker is gone: tell the client, so its pending requests fail and it restarts (#369). */
  close(): void {
    this.fireClose();
  }
}

/** The client side of a worker thread's port, as a message writer. */
export class WorkerMessageWriter extends AbstractMessageWriter {
  private errors = 0;

  constructor(private readonly worker: Pick<Worker, "postMessage">) {
    super();
  }

  async write(message: Message): Promise<void> {
    try {
      this.worker.postMessage(message);
    } catch (error) {
      this.fireError(error, message, ++this.errors);
    }
  }

  end(): void {}
}

/** The server, with a way to kill its worker as an out-of-memory crash would (tests only). */
export interface NodeServer extends WasmServer {
  crashWorker(): Promise<number>;
}

/** Start the server for the plan's virtual folders. Throws, with a message fit to show,
 *  when the web bundles are not in this install. */
export async function startNodeServer(
  context: vscode.ExtensionContext,
  output: vscode.LogOutputChannel,
  plan: ServerPlan,
): Promise<NodeServer> {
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
  let stopping = false;
  // What the client registers (status item, watchers), kept apart so a failed start can drop it.
  const scope: vscode.Disposable[] = [];
  const dropScope = (): void => scope.splice(0).forEach((d) => d.dispose());
  // A worker that exits before the client is running (the server threw while loading, out of
  // memory) would leave `start()` pending for ever: this rejects the start instead.
  let starting = true;
  let failStart: (error: Error) => void = () => {};
  const died = new Promise<never>((_, reject) => (failStart = reject));
  died.catch(() => {});

  const start = startWasmServer(scope, output, {
    clientName: "Bynk (virtual)",
    statusName: "Bynk (virtual)",
    status: desktopStatus(plan.mode),
    selector: virtualDocumentSelector(plan),
    servesDocument: (uri) => schemes.has(uri.scheme),
    // Only the virtual folders: a local folder in a mixed workspace is `bynk-lsp`'s.
    folders: () => (vscode.workspace.workspaceFolders ?? []).filter((f) => schemes.has(f.uri.scheme)),
    initializationOptions: { wasmUrl },
    crashBudget: crashBudget(),
    connect: (): Promise<MessageTransports> => {
      void worker?.terminate();
      const w = new Worker(files.shim, { workerData: { serverMain: files.server, wasmUrl } });
      w.on("error", (e) => output.error(`[virtual] worker: ${e instanceof Error ? e.message : String(e)}`));
      const reader = new WorkerMessageReader(w);
      w.on("exit", (code) => {
        // A replaced or stopped worker exits on purpose.
        if (w !== worker || stopping) return;
        if (starting) return failStart(new Error(`Bynk's language server for virtual folders stopped (exit code ${code}) before it started. See the Bynk LSP output.`));
        // Died on its own after starting (out of memory, say): the client restarts it (#369).
        output.warn(`[virtual] worker exited (code ${code})`);
        reader.close();
      });
      worker = w;
      return Promise.resolve({ reader, writer: new WorkerMessageWriter(w) });
    },
  });
  start.catch(() => {}); // when the worker's death wins the race below, this one is not awaited
  let server: WasmServer;
  try {
    server = await Promise.race([start, died]);
  } catch (error) {
    stopping = true;
    dropScope();
    await worker?.terminate();
    worker = undefined;
    throw error;
  } finally {
    starting = false;
  }
  return {
    crashWorker: () => (worker ? worker.terminate() : Promise.resolve(0)),
    request: (method, params) => server.request(method, params),
    stop: async () => {
      stopping = true;
      try {
        await server.stop();
      } finally {
        dropScope();
        await worker?.terminate();
        worker = undefined;
      }
    },
  };
}
