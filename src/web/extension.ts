// Bynk VS Code extension — the web entry point (#2102), loaded by
// `package.json`'s `"browser"` field in vscode.dev / github.dev.
//
// The desktop entry (src/extension.ts) provisions a native `bynk-lsp`, which a
// browser can't run. Here the language server is a web worker
// (src/web/server.ts) over `bynk-wasm`, the compiler the playground already
// runs: diagnostics, hover and completion. Each workspace folder with a
// `bynk.toml` is read through `vscode.workspace.fs` and analysed as a project
// (src/web/workspace.ts); a file outside every project is analysed on its own.
// Grammar, snippets and language configuration are declarative and work
// unchanged, and inline doc rendering is client-only, so it is registered here
// too. Everything that needs a process or a local filesystem (tests, debugging,
// tasks, server download, the webview views that ask `bynk-lsp` custom
// requests, but for the domain model, which the wasm server answers) is hidden by the manifest's `!isWeb` clauses.

import * as vscode from "vscode";
import {
  BrowserMessageReader,
  BrowserMessageWriter,
  type MessageTransports,
} from "vscode-languageclient/browser";

import { registerInlineDocRendering } from "../inlineDocRendering";
import { registerNotebookSerializer } from "../notebookSerializer";
import { registerPlaygroundCommands } from "../playgroundCommands";
import { registerCoreLmTools } from "../lmToolsCore";
import { registerWebBookTool } from "./lmBookWeb";
import { registerWebDomainModel } from "./domainModelWeb";
import { startWasmServer, type WasmServer } from "./wasmClient";

let server: WasmServer | undefined;
let worker: Worker | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel("Bynk LSP", { log: true });
  context.subscriptions.push(
    output,
    vscode.commands.registerCommand("bynk.showServerOutput", () => output.show()),
  );

  registerInlineDocRendering(context);
  // #151: a `.bynknb` opens and edits here; running a cell needs the desktop `bynk` CLI.
  context.subscriptions.push(registerNotebookSerializer());
  // #2480: playground links need only the VS Code API.
  registerPlaygroundCommands(context);
  // #2463 (DECISION D): the language-model tools that need only the VS Code
  // API; the rest ask `bynk-lsp` custom requests and are desktop-only.
  registerCoreLmTools(context);
  // #10: `bynk_search_book` from the hosted Book (the site allows a cross-origin read).
  registerWebBookTool(context);

  // #327 (question 9): the domain model diagram, from the wasm server's `bynk/typeModel`.
  context.subscriptions.push(registerWebDomainModel(context, () => server?.request.bind(server), (m) => output.warn(m)));

  const serverMain = vscode.Uri.joinPath(context.extensionUri, "out/web/server.js");
  server = await startWasmServer(context.subscriptions, output, {
    clientName: "Bynk (web)",
    statusName: "Bynk (web)",
    status: {
      project: {
        text: "Bynk (web)",
        tooltip:
          "Bynk in the browser: diagnostics, hover and completion across this project, " +
          "from the WebAssembly compiler. Open the folder in desktop VS Code for navigation, " +
          "rename, tests and debugging.",
      },
      single: {
        text: "Bynk (web, single-file)",
        tooltip:
          "This file isn't in a folder with a bynk.toml, so it is analysed on its own: names " +
          "from other units aren't resolved, and their errors are hidden.",
      },
    },
    // Any scheme: vscode.dev serves files as `vscode-vfs:`, github.dev and the
    // test host as others. The worker reads only the synced text.
    selector: [{ language: "bynk" }],
    servesDocument: () => true,
    folders: () => vscode.workspace.workspaceFolders ?? [],
    initializationOptions: {
      // DECISION C: the worker fetches this lazily, on its first request.
      wasmUrl: vscode.Uri.joinPath(context.extensionUri, "out/web/bynk_wasm_bg.wasm").toString(true),
    },
    // A function, not a Worker, so a stop/start gets a fresh worker (and with it a
    // fresh wasm instance). The previous one is terminated first. It returns the
    // transports rather than the Worker: the client's `instanceof Worker` check
    // fails against the web extension host's own `Worker`, and the client then
    // reads the Worker as if it were the transports.
    connect: (): Promise<MessageTransports> => {
      worker?.terminate();
      worker = new Worker(serverMain.toString(true));
      return Promise.resolve({
        reader: new BrowserMessageReader(worker),
        writer: new BrowserMessageWriter(worker),
      });
    },
  });
}

export async function deactivate(): Promise<void> {
  await server?.stop();
  server = undefined;
  worker?.terminate();
  worker = undefined;
}
