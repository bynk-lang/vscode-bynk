// #272: the Node worker thread that runs the web build's language server
// (`out/web/server.js`, a classic web-worker script) in desktop VS Code. The server
// speaks LSP over `self.postMessage` / `self.onmessage`; this gives it those over the
// worker thread's port, and a `fetch` that can read only the compiler it was handed.
// Built as `out/web/node-worker.js` by `scripts/build-web.mjs`.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

import { mayFetch } from "../virtualServerCore";

interface Data {
  /** The path of `out/web/server.js`. */
  serverMain: string;
  /** The `file:` URL of `out/web/bynk_wasm_bg.wasm`. */
  wasmUrl: string;
}

const port = parentPort;
const data = workerData as Data;
if (!port || typeof data?.serverMain !== "string" || typeof data?.wasmUrl !== "string") {
  throw new Error("node-worker.js runs only as a worker thread started by the Bynk extension");
}

type Handler = (event: { data: unknown }) => void;
let handler: Handler | undefined;
const scope = globalThis as unknown as Record<string, unknown>;
scope.self = globalThis;
scope.postMessage = (message: unknown): void => port.postMessage(message);
scope.addEventListener = (): void => {};
Object.defineProperty(globalThis, "onmessage", {
  configurable: true,
  get: () => handler,
  set: (fn: Handler | undefined) => {
    handler = fn;
  },
});
// The server's one `fetch` is for the compiler. A `file:` URL, which Node's fetch refuses.
scope.fetch = async (input: unknown): Promise<Response> => {
  const url = String(input);
  if (!mayFetch(url, data.wasmUrl)) throw new Error(`the Bynk worker may not fetch ${url}`);
  return new Response(await readFile(fileURLToPath(url)));
};

// The server sets `onmessage` as it loads; messages already queued on the port are
// delivered only once a listener is attached, so attach after.
// eslint-disable-next-line @typescript-eslint/no-require-imports
require(data.serverMain);
port.on("message", (message: unknown) => handler?.({ data: message }));
