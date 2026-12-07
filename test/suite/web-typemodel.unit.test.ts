// Unit coverage for the web worker's `bynk/typeModel` (#327, question 9): what it answers from the
// module, and what the client makes of a worker whose module cannot.

import * as assert from "assert";

import { parseLocation, parseTypeModel, WEB_NEEDS_NEWER_BYNK } from "../../src/domainModelCore";
import { askTypeModel, isMethodNotFound, isNoProject, METHOD_NOT_FOUND, NO_PROJECT, WEB_NEEDS_PROJECT, webTypeModelPayload, withUris } from "../../src/web/typeModelCore";

const uris = new Map([["src/a.bynk", "vscode-vfs://github/o/r/src/a.bynk"]]);
const range = { start: { line: 1, character: 0 }, end: { line: 1, character: 3 } };
const model = { types: [{ id: "a.B", unit: "a", name: "B", kind: "record", loc: { uri: "src/a.bynk", range }, extent: { uri: "src/gone.bynk", range } }] };

describe("web type model: the worker's answer", () => {
  it("puts the editor's URI on each location", () => {
    const out = withUris(model, uris) as typeof model;
    assert.strictEqual(out.types[0].loc.uri, "vscode-vfs://github/o/r/src/a.bynk");
  });

  it("drops a location whose path the client does not have, rather than guessing", () => {
    const out = withUris(model, uris) as { types: { extent?: unknown }[] };
    assert.strictEqual("extent" in out.types[0], false);
  });

  it("answers `unsupported` without calling the module when it has no export", async () => {
    let called = false;
    const outcome = await askTypeModel({ available: false, uris, call: async () => ((called = true), { ok: true, value: model }) });
    assert.deepStrictEqual(outcome, { kind: "unsupported" });
    assert.strictEqual(called, false, "an absent export is never called");
  });

  it("answers `failed` when the call fails, never an empty model", async () => {
    assert.deepStrictEqual(await askTypeModel({ available: true, uris, call: async () => ({ ok: false }) }), { kind: "failed" });
  });

  it("answers the model with URIs when the call works", async () => {
    const outcome = await askTypeModel({ available: true, uris, call: async () => ({ ok: true, value: model }) });
    assert.strictEqual(outcome.kind, "model");
  });
});

describe("web type model: the client's reading", () => {
  const notFound = Object.assign(new Error("no such request"), { code: METHOD_NOT_FOUND });

  it("recognises MethodNotFound, and only that", () => {
    assert.ok(isMethodNotFound(notFound));
    assert.ok(!isMethodNotFound(new Error("boom")));
    assert.ok(!isMethodNotFound(Object.assign(new Error("x"), { code: -32603 })));
    assert.ok(!isMethodNotFound(undefined));
  });

  it("says `needs a newer bynk` for a wasm module without the export, for a live refresh too", async () => {
    for (const fresh of [true, false]) {
      const payload = await webTypeModelPayload({ fresh, schemes: [], load: () => Promise.reject(notFound) });
      assert.deepStrictEqual(payload, { kind: "notice", message: WEB_NEEDS_NEWER_BYNK });
    }
    assert.match(WEB_NEEDS_NEWER_BYNK, /needs a newer `bynk`/);
  });

  it("carries the workspace's schemes with an answer, and says there is no Show Impact", async () => {
    const payload = await webTypeModelPayload({ fresh: true, schemes: ["vscode-vfs"], load: async () => model });
    assert.deepStrictEqual(payload, { kind: "answer", answer: model, schemes: ["vscode-vfs"], impact: false });
  });

  it("says a file outside every project needs a project, not that the analysis is pending", async () => {
    const none = Object.assign(new Error("no project"), { code: NO_PROJECT });
    assert.ok(isNoProject(none) && !isNoProject(notFound));
    for (const fresh of [true, false]) {
      assert.deepStrictEqual(await webTypeModelPayload({ fresh, schemes: [], load: () => Promise.reject(none) }), { kind: "notice", message: WEB_NEEDS_PROJECT });
    }
  });

  it("keeps the last drawing on a failed live refresh, and notices a failed explicit ask", async () => {
    const failing = (): Promise<unknown> => Promise.reject(new Error("trap"));
    await assert.rejects(webTypeModelPayload({ fresh: false, schemes: [], load: failing }));
    const payload = await webTypeModelPayload({ fresh: true, schemes: [], load: failing });
    assert.strictEqual(payload?.kind, "notice");
  });

  it("opens a workspace scheme only when the host named it", () => {
    const place = { uri: "vscode-vfs://github/o/r/a.bynk", range };
    assert.strictEqual(parseLocation(place), null, "not by default");
    assert.ok(parseLocation(place, ["vscode-vfs"]));
    assert.strictEqual(parseLocation({ uri: "command:evil", range }, ["vscode-vfs"]), null, "a scheme the host did not name is refused");
    assert.strictEqual(parseLocation({ uri: "https://x/y", range }, ["vscode-vfs"]), null);
  });

  it("reads the worker's answer into a type with a place to open", () => {
    const answer = withUris({ ...model, units: ["a"], unitKinds: { a: "context" } }, uris);
    const parsed = parseTypeModel(answer, ["vscode-vfs"]);
    assert.ok(parsed.ok);
    assert.strictEqual(parsed.model.types.get("a.B")?.loc?.uri, "vscode-vfs://github/o/r/src/a.bynk");
    const without = parseTypeModel(answer);
    assert.ok(without.ok);
    assert.strictEqual(without.model.types.get("a.B")?.loc, null, "no schemes named: drawn but not openable");
  });
});
