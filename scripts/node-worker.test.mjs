// node --test scripts/node-worker.test.mjs   (after `npm run fetch:wasm && npm run build:web`)
//
// #272: the desktop host of the wasm language server. Starts `out/web/node-worker.js` as a
// worker thread, as `src/virtualServerHost.ts` does, and speaks LSP to it over the thread's port:
// the shim must give the web-worker server its `self`, its messages and the compiler, and
// refuse to read anything else. A VS Code host cannot open a virtual workspace folder (a
// test host cannot swap its own folders), so this is the end-to-end check of that path.
import assert from "node:assert/strict";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import test from "node:test";
import { Worker } from "node:worker_threads";

const web = new URL("../out/web/", import.meta.url);
const serverMain = new URL("server.js", web).pathname;
const shim = new URL("node-worker.js", web).pathname;
const wasmPath = new URL("bynk_wasm_bg.wasm", web).pathname;
const broken = fs.readFileSync(new URL("../test/fixtures/web/src/app/broken.bynk", import.meta.url), "utf8");

/** A minimal LSP client over a worker thread. */
function client(wasmUrl) {
  const worker = new Worker(shim, { workerData: { serverMain, wasmUrl } });
  const waiting = new Map();
  const seen = [];
  let id = 0;
  worker.on("message", (m) => {
    seen.push(m);
    if (m.id !== undefined && waiting.has(m.id) && m.method === undefined) waiting.get(m.id)(m);
  });
  const request = (method, params) =>
    new Promise((resolve) => {
      const n = ++id;
      waiting.set(n, resolve);
      worker.postMessage({ jsonrpc: "2.0", id: n, method, params });
    });
  const notify = (method, params) => worker.postMessage({ jsonrpc: "2.0", method, params });
  const until = async (pred, ms = 30_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = seen.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 50));
    }
    return undefined;
  };
  return { worker, request, notify, until, seen };
}

const uri = "vscode-vfs://github/o/r/src/app/broken.bynk";

async function open(c, wasmUrl) {
  const init = await c.request("initialize", { processId: null, rootUri: null, capabilities: {}, initializationOptions: { wasmUrl } });
  assert.ok(init.result.capabilities.hoverProvider, "the server answers initialize");
  c.notify("initialized", {});
  c.notify("textDocument/didOpen", { textDocument: { uri, languageId: "bynk", version: 1, text: broken } });
}

test("the worker thread serves diagnostics for a virtual document, with the compiler read from disk", async () => {
  const url = pathToFileURL(wasmPath).toString();
  const c = client(url);
  try {
    await open(c, url);
    const published = await c.until((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === uri && m.params.diagnostics.length > 0);
    assert.ok(published, "an error is published for the broken unit");
  } finally {
    await c.worker.terminate();
  }
});

test("a worker given a compiler it may not read serves no diagnostics (fails closed)", async () => {
  // The server asks to fetch a file other than the compiler the shim was handed: refused.
  const c = client(pathToFileURL(wasmPath).toString());
  try {
    await open(c, "file:///etc/passwd");
    const published = await c.until((m) => m.method === "textDocument/publishDiagnostics" && m.params.diagnostics.length > 0, 3000);
    assert.equal(published, undefined);
    const logged = await c.until((m) => m.method === "window/logMessage" && /may not fetch file:\/\/\/etc\/passwd/.test(JSON.stringify(m.params)), 3000);
    assert.ok(logged, "the refusal is logged");
  } finally {
    await c.worker.terminate();
  }
});

test("the shim refuses to run outside a worker thread started with its data", async () => {
  const w = new Worker(shim, { workerData: {} });
  const err = await new Promise((resolve) => w.on("error", resolve));
  assert.match(err.message, /runs only as a worker thread/);
});
