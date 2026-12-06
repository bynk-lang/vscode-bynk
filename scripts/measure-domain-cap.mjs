// Measure what the domain model's soft cap (`TYPE_CAP`, src/diagram/structure/domain.ts) costs:
// generate a synthetic project of N types, ask the pinned `bynk-lsp` for `bynk/typeModel`
// (request time), then read the answer and lay the whole thing out with ELK, every unit open
// (layout time: the part of the render that grows with the drawing; the browser's SVG paint is
// extra). Nothing is committed: the project is written to a temp directory.
//
//   npm run compile-tests && node scripts/fetch-toolchain.mjs
//   node scripts/measure-domain-cap.mjs [100 150 300 600]
//
// Each type is a record with `fields` fields; every field references a type from earlier in the
// same unit or the previous unit (type names are unique across the project, since `uses` imports unqualified), so the graph is dense and cross-unit like a real project's.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { performance } from "node:perf_hooks";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = (p) => import(pathToFileURL(path.join(root, "out/src", p)).href);
const { parseTypeModel } = await out("domainModelCore.js");
const { toDomainDiagram } = await out("diagram/structure/domain.js");
const { layoutStructure } = await out("diagram/structure/layout.js");
const { fixedMeasurer } = await out("diagram/measure.js");

const PER_UNIT = 12;
const FIELDS = 4;

/** Write a project of `n` types, `PER_UNIT` to a context, into `dir`. */
export function generate(dir, n) {
  fs.writeFileSync(path.join(dir, "bynk.toml"), `[project]\nname = "scale"\nversion = "0.1.0"\n\n[paths]\ninclude = ["src"]\n`);
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  const units = Math.ceil(n / PER_UNIT);
  let first;
  for (let u = 0; u < units; u++) {
    const lines = [`commons m${u}`, ""];
    if (u > 0) lines.push(`uses m${u - 1}`, "");
    for (let t = 0; t < PER_UNIT && u * PER_UNIT + t < n; t++) {
      const fields = [`n: Int`];
      for (let f = 1; f < FIELDS; f++) {
        const back = (t + f) % (t + 1); // an earlier type of this unit (or itself, wrapped in Option)
        fields.push(back === t ? `f${f}: Option[T${u}x${t}]` : `f${f}: T${u}x${back}`);
      }
      if (u > 0 && t < 3) fields.push(`x: T${u - 1}x${t}`);
      lines.push(`type T${u}x${t} = { ${fields.join(", ")} }`);
    }
    const file = path.join(dir, "src", `m${u}.bynk`);
    fs.writeFileSync(file, lines.join("\n") + "\n");
    first ??= file;
  }
  return first;
}

const uri = (p) => `file://${p}`;

async function request(server, dir, file, timeoutMs = 120_000) {
  const child = spawn(server, [], { stdio: ["pipe", "pipe", "ignore"] });
  let buf = Buffer.alloc(0);
  const waiting = new Map();
  let id = 0;
  const send = (m) => {
    const s = JSON.stringify(m);
    child.stdin.write(`Content-Length: ${Buffer.byteLength(s)}\r\n\r\n${s}`);
  };
  child.stdout.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      const len = Number(/Content-Length: (\d+)/i.exec(buf.subarray(0, end).toString())?.[1] ?? 0);
      if (buf.length < end + 4 + len) return;
      const msg = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString());
      buf = buf.subarray(end + 4 + len);
      if (msg.id !== undefined && msg.method) send({ jsonrpc: "2.0", id: msg.id, result: null });
      else waiting.get(msg.id)?.(msg);
    }
  });
  const ask = (method, params) => new Promise((res) => (waiting.set(++id, res), send({ jsonrpc: "2.0", id, method, params })));
  try {
    const rootUri = uri(dir);
    await ask("initialize", { processId: process.pid, rootUri, capabilities: { experimental: {} }, workspaceFolders: [{ uri: rootUri, name: "p" }] });
    send({ jsonrpc: "2.0", method: "initialized", params: {} });
    send({ jsonrpc: "2.0", method: "textDocument/didOpen", params: { textDocument: { uri: uri(file), languageId: "bynk", version: 1, text: fs.readFileSync(file, "utf8") } } });
    const start = performance.now();
    let first = 0; // the first answer's time, null until analysis lands: includes analysis
    let last = 0;
    for (;;) {
      const t0 = performance.now();
      const res = await ask("bynk/typeModel", { textDocument: { uri: uri(file) } });
      last = performance.now() - t0;
      if (res.result) {
        first = performance.now() - start;
        // Ask once more: the answer of a committed round, without the analysis wait.
        const t1 = performance.now();
        const again = await ask("bynk/typeModel", { textDocument: { uri: uri(file) } });
        return { answer: again.result, untilFirstAnswerMs: first, warmRequestMs: performance.now() - t1, bytes: JSON.stringify(again.result).length };
      }
      if (performance.now() - start > timeoutMs) throw new Error(`no answer in ${timeoutMs} ms (last request ${last.toFixed(0)} ms)`);
      await new Promise((r) => setTimeout(r, 200));
    }
  } finally {
    child.kill();
  }
}

const server = path.join(root, ".bynk-test-bin", "bynk-lsp");
const sizes = process.argv.slice(2).map(Number).filter(Boolean);
const rows = [];
for (const n of sizes.length ? sizes : [100, 150, 300, 600]) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bynk-scale-")));
  try {
    const file = generate(dir, n);
    const r = await request(server, dir, file);
    const parsed = parseTypeModel(r.answer);
    if (!parsed.ok) throw new Error(`n=${n}: the answer is not readable`);
    const model = parsed.model;
    const t0 = performance.now();
    const diagram = toDomainDiagram(model, { expanded: new Set(model.units) });
    const buildMs = performance.now() - t0;
    const t1 = performance.now();
    await layoutStructure(diagram, fixedMeasurer(), { direction: "DOWN" });
    const layoutMs = performance.now() - t1;
    rows.push({ types: model.types.size, edges: model.edges.length, kB: Math.round(r.bytes / 1024), "first answer ms": Math.round(r.untilFirstAnswerMs), "warm request ms": Math.round(r.warmRequestMs), "build ms": Math.round(buildMs), "layout ms": Math.round(layoutMs) });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
console.table(rows);
