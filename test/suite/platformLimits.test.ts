// #225: the payload-size hint against the real language server. A queue
// handler whose message holds `Bytes` gets an Information diagnostic from
// source "bynk limits" naming the queue limit, and the setting turns it off;
// a handler with nothing unbounded gets none. Runs in the extension host with
// the pinned toolchain's server: `bynk/wireContract`, and the facts the subrequest, agent-store
// and producer hints are built on (`bynk/sequenceModel`, `bynk/agentStateModel` and
// `bynk/architectureModel`).

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import * as vscode from "vscode";
import { waitFor } from "./util";

const EXT_ID = "bynk-lang.bynk-vscode";

const SRC = `context uploads

type Upload = { name: String, data: Bytes }
type Ping = { note: String }

service intake from queue("uploads") {
  on message(message: Upload) -> Effect[QueueResult] {
    Ack
  }
}

service pings from queue("pings") {
  on message(message: Ping) -> Effect[QueueResult] {
    Ack
  }
}
`;

const limitsOf = (uri: vscode.Uri): vscode.Diagnostic[] => vscode.languages.getDiagnostics(uri).filter((d) => d.source === "bynk limits");

describe("platform limit hints (#225)", () => {
  let dir: string;

  before(async function () {
    this.timeout(120_000);
    const ext = vscode.extensions.getExtension(EXT_ID);
    assert.ok(ext, `extension ${EXT_ID} is installed`);
    await ext.activate();
    const workspace = path.resolve(__dirname, "../../../test/fixtures/workspace");
    dir = fs.realpathSync(fs.mkdtempSync(path.join(workspace, ".pl-")));
    fs.mkdirSync(path.join(dir, "src"), { recursive: true });
    fs.writeFileSync(path.join(dir, "bynk.toml"), '[project]\nname = "pl"\n\n[paths]\ninclude = ["src"]\n');
    fs.writeFileSync(path.join(dir, "src", "uploads.bynk"), SRC);
  });

  after(async () => {
    await vscode.workspace.getConfiguration("bynk").update("platform.limitHints", undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  });

  it("contributes the plan and the hints settings", () => {
    const props = vscode.extensions.getExtension(EXT_ID)?.packageJSON.contributes.configuration.properties;
    assert.strictEqual(props["bynk.platform.plan"].default, "free");
    assert.deepStrictEqual(props["bynk.platform.plan"].enum, ["free", "paid"]);
    assert.strictEqual(props["bynk.platform.limitHints"].default, true);
  });

  it("marks the queue handler that takes Bytes, only, and the setting turns it off", async function () {
    this.timeout(120_000);
    const uri = vscode.Uri.file(path.join(dir, "src", "uploads.bynk"));
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    const found = await waitFor(() => limitsOf(uri), (d) => d.length > 0, "the bynk limits diagnostic", 90_000);
    assert.strictEqual(found.length, 1, "only the handler with Bytes is marked");
    const [d] = found;
    assert.strictEqual(d.severity, vscode.DiagnosticSeverity.Information);
    assert.match(d.message, /may be larger than a queue allows/);
    assert.match(d.message, /128 KB/);
    const code = d.code as { value: string; target: vscode.Uri };
    assert.strictEqual(code.value, "limits.queueMessage");
    assert.match(code.target.toString(), /developers\.cloudflare\.com\/queues/);
    assert.ok(doc.lineAt(d.range.start.line).text.includes("on message") || doc.lineAt(d.range.start.line).text.includes("message"), "on the handler");
    assert.ok(d.range.start.line < doc.positionAt(doc.getText().indexOf("service pings")).line, "on the first service's handler");

    await vscode.workspace.getConfiguration("bynk").update("platform.limitHints", false, vscode.ConfigurationTarget.Global);
    await waitFor(() => limitsOf(uri), (d2) => d2.length === 0, "the diagnostic to clear", 30_000);
  });

  describe("the hints built on the model facts", () => {
    const FILES: Record<string, string> = {
      "checks.bynk": `context checks

consumes bynk { Logger }

type Target = { name: String, url: String }

agent Visits {
  key name: String

  store count: Cell[Int]

  on call hit() -> Effect[()] {
    count := 1
    ()
  }
}

service sweep {
  on call(targets: List[Target]) -> Effect[()] by Caller given Logger {
    do Logger.info("start")
    do targets.forEach((t: Target) => {
      do Logger.info(t.name)
      Visits(t.name).hit()
    })
    Effect.pure(())
  }

}

service logged {
  on call(names: List[String]) -> Effect[()] by Caller given Logger {
    do names.forEach((n: String) => Logger.info(n))
    Effect.pure(())
  }
}

service single {
  on call(one: Target) -> Effect[()] by Caller given Logger {
    do Logger.info(one.name)
    Effect.pure(())
  }
}
`,
      "ev.bynk": `context ev

consumes bynk.cloudflare { Kv, KvPut, KvExpiration, Queue }

type Job = { id: String }

capability Cache = Kv
capability Jobs = Queue @name("jobs")

service api from http by Visitor given Cache, Jobs {
  on POST("/ping") () -> Effect[HttpResult[String]] {
    let batch = [Job { id: "a" }]
    let _ <- Cache.putValue("small", Job { id: "s" }, KvPut { expiration: Never, metadata: Map.empty() })
    let _ <- Cache.putValue("many", batch, KvPut { expiration: Never, metadata: Map.empty() })
    let _ <- Jobs.sendValue(batch)
    Created("sent")
  }
}
`,
      "orders.bynk": `context orders

type Line = { sku: String, qty: Int }

agent Cart {
  key id: String

  store latest: Cell[Line]
  store blob: Cell[Bytes]

  on call add(line: Line, data: Bytes) -> Effect[()] {
    latest := line
    blob := data
    ()
  }
}
`,
    };

    before(async () => {
      // The test above leaves the hints off.
      await vscode.workspace.getConfiguration("bynk").update("platform.limitHints", true, vscode.ConfigurationTarget.Global);
      // The KV and queue calls are unstable library surface: the project allows them.
      fs.writeFileSync(
        path.join(dir, "bynk.toml"),
        '[project]\nname = "pl"\n\n[paths]\ninclude = ["src"]\n\n[unstable]\nallow = ["bynk.cloudflare.Kv.putValue", "bynk.cloudflare.Queue", "bynk.cloudflare.Queue.sendValue"]\n',
      );
      for (const [name, text] of Object.entries(FILES)) fs.writeFileSync(path.join(dir, "src", name), text);
    });

    const open = async (name: string): Promise<{ uri: vscode.Uri; doc: vscode.TextDocument }> => {
      const uri = vscode.Uri.file(path.join(dir, "src", name));
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc);
      return { uri, doc };
    };

    it("marks the handler that calls an agent in a forEach, with a lens, and leaves alone one that only logs there", async function () {
      this.timeout(120_000);
      const { uri, doc } = await open("checks.bynk");
      const found = await waitFor(() => limitsOf(uri), (d) => d.some((x) => x.message.includes("subrequest")), "the subrequest hint", 90_000);
      const hint = found.filter((d) => d.message.includes("subrequest"));
      assert.strictEqual(hint.length, 1, "only the loop with a call that makes a request is marked");
      assert.strictEqual(hint[0].severity, vscode.DiagnosticSeverity.Information);
      assert.match(hint[0].message, /may make one subrequest per item of `targets`/);
      assert.match(hint[0].message, /: a call sits in a loop over it\. Workers allow 1,000 calls to agents \(Durable Objects\) per request on the free plan/);
      assert.strictEqual((hint[0].code as { value: string }).value, "limits.subrequests");
      assert.ok(doc.lineAt(hint[0].range.start.line).text.includes("call(targets"), "on the loop's handler");

      const lenses = await waitFor(
        async () => ((await vscode.commands.executeCommand("vscode.executeCodeLensProvider", uri)) as vscode.CodeLens[]).filter((l) => l.command?.title.includes("subrequest")),
        (l) => l.length > 0,
        "the subrequest lens",
        60_000,
      );
      assert.strictEqual(lenses.length, 1);
      assert.match(lenses[0].command?.title ?? "", /may make one subrequest per item of targets \(limit 1,000\)/);
      assert.strictEqual(lenses[0].command?.command, "bynk.showSequenceDiagram");
    });

    it("marks an agent store write of Bytes, naming both Durable Object limits, and not the record", async function () {
      this.timeout(120_000);
      const { uri, doc } = await open("orders.bynk");
      const found = await waitFor(() => limitsOf(uri), (d) => d.some((x) => x.message.includes("Durable Object")), "the store write hint", 90_000);
      const hints = found.filter((d) => d.message.includes("Durable Object"));
      assert.strictEqual(hints.length, 1, "only the Bytes write is marked");
      assert.match(hints[0].message, /write to `blob`/);
      assert.match(hints[0].message, /8 MB on a SQLite-backed class and 128 KB on a legacy key-value-backed one/);
      assert.ok(doc.lineAt(hints[0].range.start.line).text.includes("blob := data"), "on the write");
    });

    it("marks a KV put and a queue send of a list, at the write, and not a put of a plain record", async function () {
      this.timeout(120_000);
      const { uri, doc } = await open("ev.bynk");
      const found = await waitFor(() => limitsOf(uri), (d) => d.length >= 2, "the producer hints", 90_000);
      assert.strictEqual(found.length, 2, "the record put is not marked");
      const kv = found.find((d) => (d.code as { value: string }).value === "limits.kvValue");
      const queue = found.find((d) => (d.code as { value: string }).value === "limits.queueMessage");
      assert.ok(kv && queue);
      assert.match(kv.message, /may be larger than a KV value \(`Cache`\) allows/);
      assert.match(kv.message, /25 MB on the free plan/);
      assert.match(queue.message, /may be larger than a queue message \(`jobs`\) allows/);
      assert.match(queue.message, /128 KB on the free plan/);
      assert.ok(doc.lineAt(kv.range.start.line).text.includes('"many"'), "on the KV write");
      assert.ok(doc.lineAt(queue.range.start.line).text.includes("sendValue"), "on the queue send");
    });

    it("turns every hint, and the lens, off with the setting", async function () {
      this.timeout(120_000);
      const checks = vscode.Uri.file(path.join(dir, "src", "checks.bynk"));
      await vscode.workspace.getConfiguration("bynk").update("platform.limitHints", false, vscode.ConfigurationTarget.Global);
      await waitFor(() => limitsOf(checks), (d) => d.length === 0, "the hints to clear", 30_000);
      const lenses = (await vscode.commands.executeCommand("vscode.executeCodeLensProvider", checks)) as vscode.CodeLens[];
      assert.ok(!lenses.some((l) => l.command?.title.includes("subrequest")), "no lens while the hints are off");
    });
  });
});
