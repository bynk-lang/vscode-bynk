// #208: the short and full sequence-diagram labels against the real
// language server. The unit tests (sequence-labels.unit.test.ts) feed
// `messageLabel` hand-written messages; this one proves the pinned server
// really sends `head` and `args` on `bynk/sequenceModel`, and that
// `messageLabel` turns what it sent into the parameter name for a complex
// argument. The model is read from the open view through `bynk._liveViewState`.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";

import { messageLabel } from "../../src/sequenceLabelCore";
import type { Message, SequencePayload } from "../../src/webview/types";
import { waitFor } from "./util";

const EXT_ID = "bynk-lang.bynk-vscode";
const SEQ = "bynkSequenceDiagram";

const SRC = `context shop

type Note = { text: String, n: Int }

capability Store {
  fn put(key: String, note: Note) -> Effect[Bool]
  fn tag(label: String) -> Effect[Bool]
}

service api from http {
  on POST("/n/:who") (who: String, body: Note) -> Effect[HttpResult[String]] by v: Visitor given Store {
    let a <- Store.put(who, Note { text: body.text, n: body.n + 1 })
    let b <- Store.tag(body.text)
    let c <- Store.tag(body.text.trim())
    if a { Ok(who) } else { Conflict("busy") }
  }
}
`;

interface Snapshot {
  hasPayload: boolean;
  payload?: SequencePayload;
}

const state = () => vscode.commands.executeCommand<Snapshot>("bynk._liveViewState", SEQ);

describe("sequence labels from the real server (#208)", () => {
  let dir: string;
  let messages: Message[];

  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();

    const workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
    dir = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".sl-")));
    fs.mkdirSync(path.join(dir, "src"));
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "sl"\n\n[paths]\ninclude = ["src"]\n');
    fs.writeFileSync(path.join(dir, "src", "shop.bynk"), SRC);
    const uri = vscode.Uri.file(path.join(dir, "src", "shop.bynk"));
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));

    const at = new vscode.Position(SRC.split("\n").findIndex((l) => l.includes("let a <-")), 4);
    const s = await waitFor(
      async () => {
        await vscode.commands.executeCommand("bynk.showSequenceDiagram", uri.toString(), at);
        return state();
      },
      (v) => v?.hasPayload === true && v.payload?.uri === uri.toString() && (v.payload?.model.messages.length ?? 0) > 0,
      "the sequence model",
      60_000,
    );
    messages = s.payload!.model.messages;
  });

  after(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  });

  const byLabel = (label: string): Message => {
    const m = messages.find((x) => x.label === label);
    assert.ok(m, `a message labelled ${label}; got ${JSON.stringify(messages.map((x) => x.label))}`);
    return m;
  };

  it("sends head and args, with a record literal as one complex argument", () => {
    const m = byLabel("put(who, Note { text: body.text, n: body.n + 1 })");
    assert.strictEqual(m.head, "put");
    assert.deepStrictEqual(m.args, [
      { text: "who", param: "key", simple: true },
      { text: "Note { text: body.text, n: body.n + 1 }", param: "note", simple: false },
    ]);
  });

  it("keeps a simple argument and shows a complex one by its parameter name", () => {
    assert.strictEqual(messageLabel(byLabel("put(who, Note { text: body.text, n: body.n + 1 })"), false), "put(who, note)");
    // A field path is simple: kept as written.
    assert.deepStrictEqual(byLabel("tag(body.text)").args, [{ text: "body.text", param: "label", simple: true }]);
    assert.strictEqual(messageLabel(byLabel("tag(body.text)"), false), "tag(body.text)");
    // A call expression is complex: shown as its parameter.
    assert.deepStrictEqual(byLabel("tag(body.text.trim())").args, [
      { text: "body.text.trim()", param: "label", simple: false },
    ]);
    assert.strictEqual(messageLabel(byLabel("tag(body.text.trim())"), false), "tag(label)");
  });

  it("shows the source text in full-labels mode", () => {
    for (const label of [
      "put(who, Note { text: body.text, n: body.n + 1 })",
      "tag(body.text)",
      "tag(body.text.trim())",
    ]) {
      assert.strictEqual(messageLabel(byLabel(label), true), label);
    }
  });
});
