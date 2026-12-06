// #220, slice 1 of the domain model diagram: the answer of `bynk/typeModel` against the
// REAL pinned `bynk-lsp`, so the reading of it (src/domainModelCore.ts) is checked against
// what the server sends, not only against a fixture. Runs in the extension host's suite,
// where runTest.ts has put the pinned toolchain (`npm run fetch:toolchain` →
// .bynk-test-bin) on PATH; it fails, rather than skips, when `bynk-lsp` is not there, so CI
// cannot pass unchecked. The answer must equal a fixture exactly, which is what promotes the
// design's section 2.2 from "read in source" to "checked".
//
// There are two fixtures, one per shape of the answer, and the live answer is compared with the
// one of its own shape (`fixtureFor`): test/fixtures/type-model.json is the pinned server's;
// type-model.boundary-why.json is the newer one, which says why a type is at the boundary
// (`boundary.lockedBy` / `boundary.wireRoots`, bynk-lang/bynk#5041), and is detected by those
// fields. A server that stops sending them would be compared with the older fixture, and the
// failure names that file.
//
// To refresh the older fixture after a pin bump, ask the pinned server for `bynk/typeModel` on
// test/fixtures/domain-model-project and write the answer with the project's path replaced
// by `file:///PROJECT` (the capture is described in the slice 1 pull request, #220).
//
// The newer fixture was captured from an unreleased bynk main build (72229c64), the same way.
// Capture it again from the release that ships #5041, so it matches what that release sends.
// Once the pin is that release, the older fixture is never selected: delete it, `isNewerShape`
// and the test that checks the fixtures' shapes, and compare with the one fixture again.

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

const fileUri = (p: string): string => `file://${process.platform === "win32" ? "/" : ""}${p.split(path.sep).join("/")}`;

/** One request/response session with `bynk-lsp` over stdio: just enough JSON-RPC to
 *  initialise, open a file and ask for the type model. A server that exits, errors or
 *  prints something that is not a message fails the session at once, saying why (the exit
 *  code and the tail of its stderr), instead of leaving a request to the test timeout. */
async function askTypeModel(server: string, root: string, file: string): Promise<{ experimental: unknown; answer: unknown }> {
  const child = spawn(server, [], { stdio: ["pipe", "pipe", "pipe"] });
  let buf = Buffer.alloc(0);
  let stderrTail = "";
  let failure: Error | undefined;
  const waiting = new Map<number, { resolve: (m: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  let nextId = 0;

  const fail = (error: Error): void => {
    if (failure) return;
    failure = error;
    for (const w of waiting.values()) w.reject(error);
    waiting.clear();
  };
  const send = (m: unknown): void => {
    if (failure || !child.stdin.writable) return;
    const s = JSON.stringify(m);
    child.stdin.write(`Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`);
  };
  child.stderr.on("data", (d: Buffer) => {
    stderrTail = (stderrTail + d.toString()).slice(-4096);
  });
  // A write to a server that has gone is an EPIPE on stdin. It is not thrown, and not the
  // reason given: the exit that follows says why, with the code and the stderr tail.
  child.stdin.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code !== "EPIPE") fail(new Error(`bynk-lsp: stdin failed: ${e.message}\n${stderrTail}`));
  });
  child.on("error", (e) => fail(new Error(`bynk-lsp did not start: ${e.message}`)));
  child.on("exit", (code, signal) => fail(new Error(`bynk-lsp exited (${signal ?? `code ${code}`}) before it answered:\n${stderrTail}`)));
  child.stdout.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const m = /Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString());
      const len = m ? Number(m[1]) : 0;
      if (buf.length < end + 4 + len) return;
      const body = buf.subarray(end + 4, end + 4 + len).toString();
      buf = buf.subarray(end + 4 + len);
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(body) as Record<string, unknown>;
      } catch (e) {
        fail(new Error(`bynk-lsp sent a message that is not JSON (${String(e)}): ${body.slice(0, 200)}`));
        return;
      }
      // A request from the server (registering a watcher, say) gets an empty answer.
      if (msg.id !== undefined && msg.method) send({ jsonrpc: "2.0", id: msg.id, result: null });
      else if (typeof msg.id === "number") {
        waiting.get(msg.id)?.resolve(msg);
        waiting.delete(msg.id);
      }
    }
  });
  const request = (method: string, params: unknown): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const id = ++nextId;
      waiting.set(id, { resolve, reject });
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

/** Whether an answer is the newer shape, which says why a type is at the boundary
 *  (`boundary.lockedBy` / `boundary.wireRoots`, bynk-lang/bynk#5041). Such an answer is
 *  compared with its own fixture, exactly; the older one with the older fixture. */
function isNewerShape(answer: unknown): boolean {
  const types = (answer as { types?: unknown } | null)?.types;
  return (
    Array.isArray(types) &&
    types.some((t) => {
      const b = (t as { boundary?: Record<string, unknown> } | null)?.boundary;
      return !!b && ("lockedBy" in b || "wireRoots" in b);
    })
  );
}
const fixtureFor = (answer: unknown): string => (isNewerShape(answer) ? "type-model.boundary-why.json" : "type-model.json");

describe("bynk/typeModel against the real toolchain (#220)", () => {
  let dir: string;
  let live: { experimental: unknown; answer: unknown };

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

  it("answers exactly what the fixture holds", () => {
    // The whole answer, not its key set: field and variant text, defaults, docs, units and the
    // ranges too. The project's path is already `file:///PROJECT` and the server sorts by id,
    // so nothing here depends on the machine; if something ever does, name it in this test
    // and compare everything else.
    const fixture: unknown = JSON.parse(fs.readFileSync(path.join(FIX, fixtureFor(live.answer)), "utf8"));
    assert.deepStrictEqual(live.answer, fixture, `the answer differs from test/fixtures/${fixtureFor(live.answer)}`);
  });

  it("each fixture is of the shape it is kept for", () => {
    assert.strictEqual(isNewerShape(JSON.parse(fs.readFileSync(path.join(FIX, "type-model.json"), "utf8"))), false);
    assert.strictEqual(isNewerShape(JSON.parse(fs.readFileSync(path.join(FIX, "type-model.boundary-why.json"), "utf8"))), true);
    assert.strictEqual(isNewerShape(null), false);
  });

  it("is read by the core without leaving anything out", () => {
    const r = parseTypeModel(live.answer);
    assert.ok(r.ok);
    assert.deepStrictEqual(r.notes, { skipped: 0, duplicates: 0, truncated: 0, droppedReferences: 0 });
    for (const t of r.model.types.values()) assert.deepStrictEqual(t.external, [], t.id);
  });
});
