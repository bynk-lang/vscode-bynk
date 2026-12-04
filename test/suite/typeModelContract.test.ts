// #220, slice 1 of the domain model diagram: the answer of `bynk/typeModel` against the
// REAL pinned `bynk-lsp`, so the reading of it (src/domainModelCore.ts) is checked against
// what the server sends, not only against a fixture. Runs in the extension host's suite,
// where runTest.ts has put the pinned toolchain (`npm run fetch:toolchain` →
// .bynk-test-bin) on PATH; it fails, rather than skips, when `bynk-lsp` is not there, so CI
// cannot pass unchecked. The key set must equal test/fixtures/type-model.json's, which is
// what promotes the design's section 2.2 from "read in source" to "checked".
//
// To refresh the fixture after a pin bump, ask the pinned server for `bynk/typeModel` on
// test/fixtures/domain-model-project and write the answer with the project's path replaced
// by `file:///PROJECT` (the capture is described in the slice 1 pull request, #220).

import * as assert from "assert";
import { spawn } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { hasTypeModelCapability, parseTypeModel } from "../../src/domainModelCore";

const FIX = path.resolve(__dirname, "../../../test/fixtures");

function findOnPath(name: string): string | undefined {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(dir, exe);
    if (dir && fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** The key structure of a JSON value: object keys recursively, an array as the union of its
 *  elements' structures, a scalar as `null`. A value never shows. */
function shape(v: unknown): unknown {
  if (Array.isArray(v)) {
    const merged: Record<string, unknown> = {};
    for (const e of v) {
      const s = shape(e);
      if (s && typeof s === "object") Object.assign(merged, s);
    }
    return v.length === 0 ? [] : [merged];
  }
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, x]) => [k, shape(x)]),
    );
  }
  return null;
}

const fileUri = (p: string): string => `file://${process.platform === "win32" ? "/" : ""}${p.split(path.sep).join("/")}`;

/** One request/response session with `bynk-lsp` over stdio: just enough JSON-RPC to
 *  initialise, open a file and ask for the type model. */
async function askTypeModel(server: string, root: string, file: string): Promise<{ experimental: unknown; answer: unknown }> {
  const child = spawn(server, [], { stdio: ["pipe", "pipe", "ignore"] });
  let buf = Buffer.alloc(0);
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();
  let nextId = 0;
  const send = (m: unknown): void => {
    const s = JSON.stringify(m);
    child.stdin.write(`Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`);
  };
  child.stdout.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const m = /Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString());
      const len = m ? Number(m[1]) : 0;
      if (buf.length < end + 4 + len) return;
      const msg = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString()) as Record<string, unknown>;
      buf = buf.subarray(end + 4 + len);
      // A request from the server (registering a watcher, say) gets an empty answer.
      if (msg.id !== undefined && msg.method) send({ jsonrpc: "2.0", id: msg.id, result: null });
      else if (typeof msg.id === "number") waiting.get(msg.id)?.(msg), waiting.delete(msg.id);
    }
  });
  const request = (method: string, params: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      const id = ++nextId;
      waiting.set(id, resolve);
      send({ jsonrpc: "2.0", id, method, params });
    });
  try {
    const rootUri = fileUri(root);
    const init = await request("initialize", { processId: process.pid, rootUri, capabilities: { experimental: {} }, workspaceFolders: [{ uri: rootUri, name: "p" }] });
    const experimental = ((init.result as Record<string, unknown>).capabilities as Record<string, unknown>).experimental;
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    send({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: fileUri(file), languageId: "bynk", version: 1, text: fs.readFileSync(file, "utf8") } } });
    // The answer is the last committed round: null until the first analysis lands.
    for (let attempt = 0; attempt < 60; attempt++) {
      const res = await request("bynk/typeModel", { textDocument: { uri: fileUri(file) } });
      if (res.result) return { experimental, answer: JSON.parse(JSON.stringify(res.result).split(rootUri).join("file:///PROJECT")) };
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error("bynk/typeModel answered null for 30 s");
  } finally {
    child.kill();
  }
}

describe("bynk/typeModel against the real toolchain (#220)", () => {
  let dir: string;
  let live: { experimental: unknown; answer: unknown };
  const fixture: unknown = JSON.parse(fs.readFileSync(path.join(FIX, "type-model.json"), "utf8"));

  before(async function () {
    this.timeout(60_000);
    const server = findOnPath("bynk-lsp");
    assert.ok(server, "`bynk-lsp` is on PATH (run `npm run fetch:toolchain` and set BYNK_TEST_BIN_DIR)");
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bynk-typemodel-")));
    fs.cpSync(path.join(FIX, "domain-model-project"), dir, { recursive: true });
    live = await askTypeModel(server, dir, path.join(dir, "src", "shop", "orders.bynk"));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("advertises experimental.typeModel", () => {
    assert.ok(hasTypeModelCapability(live.experimental));
  });

  it("answers with the key set of the fixture", () => {
    assert.deepStrictEqual(shape(live.answer), shape(fixture));
  });

  it("answers the same types, kinds, references and boundary as the fixture", () => {
    const read = (raw: unknown) => {
      const r = parseTypeModel(raw);
      assert.ok(r.ok);
      return [...r.model.types.values()].map((t) => ({ id: t.id, kind: t.kind, references: t.references, boundary: t.boundary, refines: t.refines }));
    };
    assert.deepStrictEqual(read(live.answer), read(fixture));
  });

  it("is read by the core without leaving anything out", () => {
    const r = parseTypeModel(live.answer);
    assert.ok(r.ok);
    assert.deepStrictEqual(r.notes, { skipped: 0, duplicates: 0, truncated: 0 });
    for (const t of r.model.types.values()) assert.deepStrictEqual(t.external, [], t.id);
  });
});
