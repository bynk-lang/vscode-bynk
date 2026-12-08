// #223/#224 slice 1: the production watch inside a real VS Code, against the stand-in `bynk`
// (test/fixtures/fake-bynk). Nothing contacts Cloudflare. Checks the status bar item exists exactly
// while a session does, that Stop leaves no process and no data, that the consent modal says what the
// design requires, and that nothing about the stream is written where the extension could write it
// (P5), including whether VS Code writes OutputChannel content to its log folder.

import * as assert from "assert";
import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";

import { alive, useFakeBynk } from "./fakeBynk";
import { waitFor } from "./util";

interface Summary {
  sessions: Array<{ environment: string; state: string }>;
  errors: number;
  requests: number;
  active: boolean;
  hasStatusItem: boolean;
}

const summary = () => vscode.commands.executeCommand<Summary>("bynk._productionSummary");
const WATCH = { environment: "staging", context: "shop.orders" };

/** Every file under `dir`, read as text (capped), for a search of where text could have landed. */
function scan(dir: string, needle: string): string[] {
  const hits: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 6) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile()) {
        try {
          if (fs.statSync(p).size <= 8 * 1024 * 1024 && fs.readFileSync(p, "utf8").includes(needle)) hits.push(p);
        } catch {
          /* unreadable */
        }
      }
    }
  };
  walk(dir, 0);
  return hits;
}

describe("Bynk production watch (#223/#224, slice 1)", function () {
  this.timeout(120_000);
  let fake: Awaited<ReturnType<typeof useFakeBynk>>;
  const config = () => vscode.workspace.getConfiguration("bynk.production");
  const window = vscode.window as unknown as { showWarningMessage: unknown; showInformationMessage: unknown };
  const realWarning = window.showWarningMessage;
  const realInfo = window.showInformationMessage;
  let seen = 0;
  const tails = () => fake.read().slice(seen).filter((e) => e.argv?.[0] === "tail" && e.argv.includes("json"));
  const pids = () => [...new Set(tails().map((e) => e.pid!))];
  const grandchildren = () => fake.read().slice(seen).flatMap((e) => (e.grandchild ? [e.grandchild] : []));
  const running = () => [...pids(), ...grandchildren()].filter(alive);
  const stop = () => vscode.commands.executeCommand("bynk.production.stop");

  before(async function () {
    if (process.platform === "win32") this.skip();
    fake = await useFakeBynk();
  });

  beforeEach(async () => {
    seen = fake.read().length;
    // The modal is exercised on its own below; the other tests start without it.
    await config().update("confirmStart", false, vscode.ConfigurationTarget.Global);
    process.env.BYNK_FAKE_TAIL = "events";
    // The announcements are information messages; the test must not wait on a toast.
    window.showInformationMessage = () => Promise.resolve(undefined);
  });

  afterEach(async () => {
    window.showWarningMessage = realWarning;
    window.showInformationMessage = realInfo;
    await stop();
    await config().update("confirmStart", undefined, vscode.ConfigurationTarget.Global);
    delete process.env.BYNK_FAKE_TAIL;
    delete process.env.BYNK_FAKE_TAIL_MARK;
  });

  after(async () => {
    await stop();
    await fake?.restore();
  });

  it("shows the status item exactly while a session exists, and Stop leaves nothing behind", async () => {
    assert.strictEqual((await summary()).hasStatusItem, false, "nothing is streaming at the start");
    await vscode.commands.executeCommand("bynk.production.watch", WATCH);
    await waitFor(summary, (s) => s.hasStatusItem && s.errors >= 1, "the watch to stream and show its item", 30_000);
    const s = await summary();
    assert.strictEqual(s.sessions[0].environment, "staging");
    assert.ok(s.requests >= 2, "the sampled requests were counted");
    const [run] = tails();
    assert.deepStrictEqual(run.argv!.slice(0, 2).map((a, i) => (i === 0 ? a : "<root>")), ["tail", "<root>"]);
    assert.deepStrictEqual(run.argv!.slice(2), ["--env", "staging", "--context", "shop.orders", "--format", "json", "--events", "exception,request,tail_info"]);

    await stop();
    await waitFor(running, (l) => l.length === 0, "the child and its process tree to exit", 20_000);
    const after = await summary();
    assert.strictEqual(after.hasStatusItem, false, "the status item goes with the last session");
    assert.strictEqual(after.sessions.length, 0);
    assert.strictEqual(after.errors, 0, "the data goes with the session");
  });

  it("shows a production error on the Problems panel through the hub the lazily loaded watch attached (#326)", async () => {
    process.env.BYNK_FAKE_TAIL_MARK = "PROBLEMS_MARK";
    process.env.BYNK_FAKE_TAIL_FRAME = "src/quantity.bynk:1:1";
    const file = vscode.Uri.file(path.resolve(__dirname, "../../../test/fixtures/workspace/src/quantity.bynk"));
    try {
      await vscode.commands.executeCommand("bynk.production.watch", WATCH);
      const entries = await waitFor(
        () => vscode.languages.getDiagnostics(file).filter((d) => d.source === "bynk production"),
        (d) => d.length > 0,
        "the production error on the Problems panel",
        30_000,
      );
      assert.strictEqual(entries[0].code, "bynk.production.exception");
      await stop();
      await waitFor(
        () => vscode.languages.getDiagnostics(file).filter((d) => d.source === "bynk production"),
        (d) => d.length === 0,
        "the entries to go with the watch",
        30_000,
      );
    } finally {
      delete process.env.BYNK_FAKE_TAIL_FRAME;
    }
  });

  it("watch asks first: the modal says what it reads, where it is kept, whose account and the cost; cancel starts nothing", async () => {
    await config().update("confirmStart", true, vscode.ConfigurationTarget.Global);
    let shown: { message: string; options: { modal?: boolean; detail?: string } } | undefined;
    window.showWarningMessage = (message: string, options: { modal?: boolean; detail?: string }) => {
      shown = { message, options };
      return Promise.resolve(undefined); // Cancel
    };
    await vscode.commands.executeCommand("bynk.production.watch", WATCH);
    assert.ok(shown, "the extension asked");
    assert.match(shown!.message, /staging/);
    assert.strictEqual(shown!.options.modal, true);
    const detail = shown!.options.detail ?? "";
    for (const sentence of [/memory only/, /never saved/, /60 minutes/, /Cloudflare account it is logged in to/, /never stores, reads or asks for a credential/, /10 live-log slots/, /marked incomplete/]) {
      assert.match(detail, sentence);
    }
    await new Promise((r) => setTimeout(r, 500));
    assert.strictEqual(tails().length, 0, "Cancel starts no process");
    assert.strictEqual((await summary()).hasStatusItem, false);
  });

  it("Watch in the modal starts the watch", async () => {
    await config().update("confirmStart", true, vscode.ConfigurationTarget.Global);
    window.showWarningMessage = () => Promise.resolve("Watch");
    await vscode.commands.executeCommand("bynk.production.watch", WATCH);
    await waitFor(summary, (s) => s.hasStatusItem, "the watch to start", 30_000);
  });

  it("watches a project once: a second watch of it is refused and says why, whichever Worker", async () => {
    await vscode.commands.executeCommand("bynk.production.watch", WATCH);
    await waitFor(summary, (s) => s.sessions.length === 1, "the first watch", 30_000);
    // The stand-in logs its own start a moment after the spawn: wait for it, so the count below
    // is of a settled run and not a race.
    await waitFor(pids, (l) => l.length === 1, "the first `bynk tail` to log its start", 30_000);
    const said: string[] = [];
    window.showInformationMessage = (m: string) => (said.push(m), Promise.resolve(undefined));
    await vscode.commands.executeCommand("bynk.production.watch", { environment: "staging", context: "shop.pay" });
    assert.ok(said.some((m) => /already being watched/.test(m) && /build/.test(m)), `said: ${said.join(" | ")}`);
    assert.strictEqual((await summary()).sessions.length, 1);
    await new Promise((r) => setTimeout(r, 1000)); // time enough for a second process to have logged
    assert.strictEqual(pids().length, 1, "no second process");
  });

  it("watches two environments of one project at once on a bynk that gives each run its own build directory (bynk-lang/bynk#5112)", async () => {
    process.env.BYNK_FAKE_VERSION = "0.909.12";
    try {
      await vscode.commands.executeCommand("bynk.production.watch", WATCH);
      await waitFor(summary, (s) => s.sessions.length === 1, "the first watch", 30_000);
      await waitFor(pids, (l) => l.length === 1, "the first `bynk tail` to log its start", 30_000);
      const said: string[] = [];
      window.showInformationMessage = (m: string) => (said.push(m), Promise.resolve(undefined));
      await vscode.commands.executeCommand("bynk.production.watch", { environment: "production", context: "shop.pay" });
      await waitFor(summary, (s) => s.sessions.length === 2, "the second watch", 30_000);
      await waitFor(pids, (l) => l.length === 2, "the second `bynk tail` to log its start", 30_000);
      assert.deepStrictEqual(
        (await summary()).sessions.map((s) => s.environment).sort(),
        ["production", "staging"],
      );
      assert.ok(!said.some((m) => /already being watched/.test(m)), `said: ${said.join(" | ")}`);
      // The same environment again is still one run: it would read the same Workers twice.
      await vscode.commands.executeCommand("bynk.production.watch", { environment: "staging", context: "shop.pay" });
      assert.ok(said.some((m) => /staging is already being watched/.test(m)), `said: ${said.join(" | ")}`);
      await new Promise((r) => setTimeout(r, 1000)); // time enough for a third process to have logged
      assert.strictEqual(pids().length, 2, "no third process");
    } finally {
      delete process.env.BYNK_FAKE_VERSION;
    }
  });

  it("a start that fails before it begins shows the failure and the status item, and Stop clears it", async () => {
    process.env.BYNK_FAKE_TAIL = "login";
    const errors: string[] = [];
    const realError = (vscode.window as unknown as { showErrorMessage: unknown }).showErrorMessage;
    (vscode.window as unknown as { showErrorMessage: unknown }).showErrorMessage = (m: string) => (errors.push(m), Promise.resolve(undefined));
    try {
      await vscode.commands.executeCommand("bynk.production.watch", WATCH);
      await waitFor(summary, (s) => s.sessions[0]?.state === "failed", "the failure", 30_000);
      assert.ok(errors.some((m) => /watch on staging stopped/.test(m)), errors.join(" | "));
      assert.strictEqual((await summary()).hasStatusItem, true, "the failure stays visible until Stop");
      await stop();
      assert.strictEqual((await summary()).hasStatusItem, false);
      assert.strictEqual(tails().length, 1, "it was not retried");
    } finally {
      (vscode.window as unknown as { showErrorMessage: unknown }).showErrorMessage = realError;
    }
  });

  it("puts the error on a Problems entry and a code lens at its .bynk line, saying only name, count and age (P4), and clears both on Stop", async () => {
    const folder = vscode.workspace.workspaceFolders![0].uri;
    const uri = vscode.Uri.joinPath(folder, "src", "text.bynk"); // a file the fixture workspace has; line 6 is inside `shout`
    const mark = `PMARK${Date.now()}x${process.pid}`;
    process.env.BYNK_FAKE_TAIL_MARK = mark;
    process.env.BYNK_FAKE_TAIL_FRAME = "src/text.bynk:6:3";
    process.env.BYNK_FAKE_TAIL_NAME = "<img src=x onerror=alert(1)> for ada@example.com"; // a hostile name: shown as Error
    const ours = () => vscode.languages.getDiagnostics(uri).filter((d) => d.source === "bynk production");
    try {
      await vscode.commands.executeCommand("bynk.production.watch", WATCH);
      const [problem] = await waitFor(ours, (l) => l.length === 1, "the production Problems entry", 30_000);
      assert.strictEqual(problem.code, "bynk.production.exception");
      assert.strictEqual(problem.severity, vscode.DiagnosticSeverity.Warning);
      assert.strictEqual(problem.range.start.line, 5, "the frame's line");
      assert.match(problem.message, /^Error × \d+ in the last hour, last seen .+ \(staging\)$/);
      for (const leak of [mark, "ada@example.com", "<img", "onerror", "text.bynk"]) {
        assert.ok(!problem.message.includes(leak), `${leak} is in the Problems message: ${problem.message}`);
      }
      assert.match(problem.relatedInformation?.[0]?.message ?? "", /working copy when the watch started/);

      const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uri);
      const lens = lenses.find((l) => l.command?.command === "bynk.production.revealGroup");
      assert.ok(lens, "the production lens is offered");
      assert.match(lens!.command!.title, /^⚠ \d+ production errors? in the last hour \(staging\)$/);
      assert.ok(!JSON.stringify(lens!.command).includes(mark), "nothing of the message is in the lens command");

      await stop();
      await waitFor(ours, (l) => l.length === 0, "the Problems entry to go with the watch", 20_000);
      const after = await vscode.commands.executeCommand<vscode.CodeLens[]>("vscode.executeCodeLensProvider", uri);
      assert.ok(!after.some((l) => l.command?.command === "bynk.production.revealGroup"), "and the lens");
    } finally {
      delete process.env.BYNK_FAKE_TAIL_FRAME;
      delete process.env.BYNK_FAKE_TAIL_NAME;
    }
  });

  describe("production traces (#224, slice 4)", () => {
    interface TraceViewLike { id: string; source?: { kind: string; environment?: string }; route: string; callees: Record<string, { id: string }> }
    const traces = () => vscode.commands.executeCommand<TraceViewLike[]>("bynk._requestTraces");
    const production = async () => (await traces()).filter((t) => t.source?.kind === "production");
    const answers = (buttons: Record<string, string | undefined>) => {
      // showInformationMessage(message, ...buttons): answer by what the message says.
      window.showInformationMessage = (message: string) => Promise.resolve(Object.entries(buttons).find(([needle]) => message.includes(needle))?.[1]);
    };

    it("watches traces: a sampled request is a production trace with a source-qualified id, joined to its callee, and Stop clears it", async () => {
      answers({ "No `trace_sample` was found": "Watch anyway" }); // the fixture's bynk.toml sets no trace_sample
      await vscode.commands.executeCommand("bynk.production.watchTraces", WATCH);
      const held = await waitFor(production, (l) => l.length >= 2, "the sampled requests as production traces", 30_000);
      const root = held.find((t) => t.id.endsWith(":5d5e"))!;
      // A request is attributed to the Worker its own event names (`worker`, #5051), as the recorded fixture says.
      assert.strictEqual(root.id, "prod:staging:shop-orders:5d5e", "qualified by source, environment and Worker");
      assert.strictEqual(root.source?.environment, "staging");
      assert.strictEqual(root.route, "POST /orders/:id", "the declared pattern, as bynk reports it");
      assert.strictEqual(root.callees["0"]?.id, "prod:staging:shop-payment:9a41", "joined to its callee, which names its own Worker, within the same environment");
      assert.ok(held.every((t) => t.id.startsWith("prod:")), "nothing here is a local id");

      await stop();
      await waitFor(production, (l) => l.length === 0, "the production traces to go with the watch", 20_000);
    });

    it("says nothing will arrive without sampling, and does not start unless asked to watch anyway", async () => {
      const said: string[] = [];
      window.showInformationMessage = (message: string) => (said.push(message), Promise.resolve(undefined)); // dismissed
      await vscode.commands.executeCommand("bynk.production.watchTraces", WATCH);
      assert.ok(said.some((m) => /No `trace_sample` was found for staging/.test(m) && /Exceptions still will/.test(m) && /trace_sample/.test(m)), said.join(" | "));
      await new Promise((r) => setTimeout(r, 500));
      assert.strictEqual(tails().length, 0, "dismissing starts nothing");
      assert.strictEqual((await summary()).hasStatusItem, false);
    });

    it("refuses to watch traces while bynk.production.status hides them", async () => {
      await config().update("status", "error", vscode.ConfigurationTarget.Global);
      try {
        const said: string[] = [];
        window.showInformationMessage = (message: string) => (said.push(message), Promise.resolve(undefined));
        await vscode.commands.executeCommand("bynk.production.watchTraces", WATCH);
        assert.ok(said.some((m) => /hides them/.test(m) && /`all`/.test(m)), said.join(" | "));
        assert.strictEqual(tails().length, 0);
      } finally {
        await config().update("status", undefined, vscode.ConfigurationTarget.Global);
      }
    });

    it("opens bynk.toml from the note's link, inside the workspace", async () => {
      answers({});
      await vscode.commands.executeCommand("bynk.production.openSampling", "staging");
      const file = vscode.window.activeTextEditor?.document.uri.fsPath ?? "";
      const folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
      assert.ok(file.startsWith(folder) && file.endsWith("bynk.toml"), file);
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    });
  });

  it("writes nothing under the workspace, and no event text anywhere under VS Code's log folder (P5)", async () => {
    const folder = vscode.workspace.workspaceFolders![0].uri.fsPath;
    const listing = () => fs.readdirSync(folder, { recursive: true }).map(String).filter((f) => !f.startsWith(".bynk/") && f !== ".bynk").sort();
    const before = listing();
    const mark = `MARK${Date.now()}x${process.pid}`;
    process.env.BYNK_FAKE_TAIL_MARK = mark;
    await vscode.commands.executeCommand("bynk.production.watch", WATCH);
    await waitFor(summary, (s) => s.errors >= 2, "the marked exception", 30_000);
    await new Promise((r) => setTimeout(r, 1500)); // let any buffered log writes land
    await stop();
    assert.deepStrictEqual(listing(), before, "the workspace is untouched");

    const logDir = await vscode.commands.executeCommand<string>("bynk._productionLogDir");
    const window1 = path.resolve(logDir, "..", "..");
    // The probe: does VS Code write an OutputChannel's content to its log folder? The design
    // assumes it does, which is why no channel receives event content.
    const probe = `PROBE${Date.now()}y${process.pid}`;
    const channel = vscode.window.createOutputChannel("bynk-tail-probe");
    channel.appendLine(probe);
    await new Promise((r) => setTimeout(r, 2000));
    const probeHits = scan(window1, probe);
    channel.dispose();
    // eslint-disable-next-line no-console
    console.log(`[production watch] output-channel probe under ${window1}: ${probeHits.length > 0 ? `CONFIRMED, written to ${probeHits[0]}` : "NOT FOUND (the scan could not see an output channel's content)"}`);

    for (const needle of [mark, "ada@example.com"]) {
      assert.deepStrictEqual(scan(window1, needle), [], `${needle} reached a file under ${window1}`);
    }
  });
});
