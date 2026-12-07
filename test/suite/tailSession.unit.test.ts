// #223/#224 slice 1: a TailSession against the stand-in `bynk` (test/fixtures/fake-bynk), with real
// processes and no Cloudflare: start, read, stop, reconnect, and that nothing is left behind or
// written (design: 3.1 to 3.3, P5). The stand-in logs every run's pid and grandchild to
// `BYNK_FAKE_LOG`, so cleanup is checked by pid.

import * as assert from "assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { spawnTree } from "../../src/proc";
import { buildTailArgs } from "../../src/tailArgsCore";
import { type Received, type SessionInfo, TailSession, type TailSessionOptions } from "../../src/tailSession";

const FAKE = path.resolve(__dirname, "../../../test/fixtures/fake-bynk/bynk");
const posix = process.platform !== "win32";

interface Entry {
  argv?: string[];
  pid?: number;
  grandchild?: number;
  signal?: string;
  exit?: number;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return true;
  }
}

async function until<T>(read: () => T, ok: (v: T) => boolean, what: string, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (ok(v)) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("TailSession against the stand-in bynk", function () {
  this.timeout(30_000);
  let dir: string;
  let project: string;
  let logFile: string;
  let sessions: TailSession[];
  const env = (mode: string, extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    ...process.env,
    BYNK_FAKE_LOG: logFile,
    BYNK_FAKE_TAIL: mode,
    ...extra,
  });
  const log = (): Entry[] => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Entry) : []);
  const runs = () => log().filter((e) => e.argv?.[0] === "tail");
  const grandchildren = () => log().flatMap((e) => (e.grandchild ? [e.grandchild] : []));

  function make(mode: string, over: Partial<TailSessionOptions> = {}, extra: NodeJS.ProcessEnv = {}, contexts: string[] = ["shop.orders"]) {
    const events: Received[] = [];
    const changes: SessionInfo[] = [];
    const built = buildTailArgs({ root: project, environment: "staging", contexts, events: ["exception", "request", "tail_info"] });
    assert.ok(built.ok);
    const session = new TailSession({
      environment: "staging",
      contexts,
      spawn: () => spawnTree(FAKE, built.ok ? built.args : [], { cwd: project, env: env(mode, extra) }),
      tickMs: 10,
      killGraceMs: 400,
      delayScale: 0.002,
      onEvents: (batch) => events.push(...batch),
      onChange: (info) => changes.push(info),
      ...over,
    });
    sessions.push(session);
    return { session, events, changes };
  }

  before(function () {
    if (!posix) this.skip(); // the stand-in is a POSIX script; the tree-kill path is covered in procCore's tests
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "bynk-tail-"));
    project = path.join(dir, "project");
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, "bynk.toml"), "[project]\nname = \"shop\"\n");
    logFile = path.join(dir, "log.jsonl");
    sessions = [];
  });

  afterEach(async () => {
    await Promise.all(sessions.map((s) => s.stop()));
    for (const pid of grandchildren()) {
      try {
        process.kill(pid);
      } catch {
        /* gone */
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("starts with the allow-listed arguments, reads the stream, and stops with nothing left behind", async () => {
    const { session, events, changes } = make("events");
    session.start();
    await until(() => events.length, (n) => n >= 3, "the recorded events");
    const info = session.info();
    assert.strictEqual(info.state, "streaming");
    assert.strictEqual(info.worker, "staging-shop-orders");
    // Log lines the stand-in writes anyway are dropped by the parser, never counted or kept (P5).
    assert.ok(!("logs" in info));
    assert.deepStrictEqual(
      events.map((e) => e.event.event),
      ["exception", "request", "request"],
    );
    assert.ok(events.every((e) => typeof e.at === "number" && e.at > 0), "stamped with the extension's own clock");
    assert.ok(!JSON.stringify(events).includes('"text"'), "no log text anywhere in what was kept");
    assert.deepStrictEqual(runs()[0].argv, ["tail", project, "--env", "staging", "--context", "shop.orders", "--format", "json", "--events", "exception,request,tail_info"]);
    assert.ok(changes.some((c) => c.state === "starting") && changes.some((c) => c.state === "streaming"));

    const pid = runs()[0].pid!;
    const [child] = await until(grandchildren, (l) => l.length === 1, "its child");
    await session.stop();
    assert.strictEqual(session.info().state, "stopped");
    assert.ok(!alive(pid), "the bynk process is gone");
    assert.ok(!alive(child), "and so is the process it started");
    assert.ok(log().some((e) => e.signal === "SIGTERM"), "it was asked to stop, not killed");
  });

  it("does not retry a first start that ends before tail_started, and keeps the stderr in memory", async () => {
    const { session } = make("fail");
    session.start();
    await until(() => session.info().state, (s) => s === "failed", "the failure");
    const info = session.info();
    assert.match(info.reason ?? "", /ended before it started/);
    assert.ok(info.stderr.some((l) => l.includes("fake failure")));
    await new Promise((r) => setTimeout(r, 150));
    assert.strictEqual(runs().length, 1, "no automatic retry");
  });

  it("reconnects after a drop, records the gap, and resumes", async () => {
    const { session, events } = make("drop-once");
    session.start();
    await until(() => session.info().state, (s) => s === "reconnecting", "the reconnect", 8000);
    assert.strictEqual(session.info().attempt, 1);
    await until(() => events.length, (n) => n >= 3, "events after the reconnect");
    const info = session.info();
    assert.strictEqual(info.state, "streaming");
    assert.strictEqual(runs().length, 2);
    assert.strictEqual(info.gaps.length, 1);
    assert.ok(info.gaps[0].to !== undefined && info.gaps[0].to >= info.gaps[0].from, "the gap is closed and ordered");
  });

  it("uses up an attempt for a retry that cannot start, and gives up after five", async () => {
    const { session } = make("fail-retry");
    session.start();
    await until(() => session.info().state, (s) => s === "failed", "the give-up", 20_000);
    assert.match(session.info().reason ?? "", /5 reconnect attempts/);
    assert.strictEqual(runs().length, 6, "one start and five retries");
  });

  it("stop during backoff cancels the retry and runs nothing more", async () => {
    const { session } = make("drop", { delayScale: 1 }); // a real 2 s backoff
    session.start();
    await until(() => session.info().state, (s) => s === "reconnecting", "the backoff");
    await session.stop();
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(runs().length, 1);
    assert.strictEqual(session.info().state, "stopped");
  });

  it("ends a bynk that ignores SIGTERM with SIGKILL after the grace period", async () => {
    const { session } = make("ignore-term");
    session.start();
    await until(() => session.info().state, (s) => s === "streaming", "the stream");
    const pid = runs()[0].pid!;
    const started = Date.now();
    await session.stop();
    assert.ok(!alive(pid), "killed");
    assert.ok(Date.now() - started >= 350, "it waited out the grace period first");
    assert.ok(log().some((e) => e.signal === "SIGTERM (ignored)"));
  });

  it("a second stop while one is under way is the same stop: one signal, one transition, nothing late", async () => {
    const { session, changes } = make("ignore-term");
    session.start();
    await until(() => session.info().state, (st) => st === "streaming", "the stream");
    const first = session.stop();
    const second = session.stop(); // twice in a row, as the idle stop, a removed folder or dispose can
    assert.strictEqual(second, first, "the pending stop is returned, not a new one");
    await Promise.all([first, second]);
    await new Promise((r) => setTimeout(r, 2500)); // longer than the 2 s a stray timer would add
    assert.strictEqual(changes.filter((c) => c.state === "stopped").length, 1, "stopped once");
    assert.strictEqual(log().filter((e) => e.signal === "SIGTERM (ignored)").length, 1, "one SIGTERM, not two");
    assert.strictEqual(await session.stop(), undefined, "and a stop after it is over is a no-op");
  });

  it("bounds memory under a flood: the queue drops the oldest, an oversized line is dropped, the newest is kept", async () => {
    const { session, events } = make("flood", { tickMs: 1000 }, { BYNK_FAKE_TAIL_COUNT: "5000" });
    session.start();
    // Everything arrives within one slow tick, so the 1,000-event queue overflows.
    await until(() => session.info().counters.overQueue, (n) => n > 0, "the queue to overflow", 15_000);
    await until(() => events.length, (n) => n > 0, "a batch to be applied", 15_000);
    const info = session.info();
    assert.ok(info.counters.oversized >= 1, "the 600 KiB line was dropped and counted");
    assert.ok(info.counters.overQueue >= 3000, `dropped ${info.counters.overQueue} of 5001`);
    assert.ok(events.length <= 1000, "never more than the queue holds in one go");
    await session.stop();
  });

  it("skips lines that are not events and keeps the ones that are", async () => {
    const { session, events } = make("garbage");
    session.start();
    await until(() => events.length, (n) => n >= 3, "the events between the noise");
    assert.strictEqual(session.info().state, "streaming");
  });

  it("writes nothing under the project, and no event text anywhere it can reach", async () => {
    const snapshot = () => fs.readdirSync(project, { recursive: true }).map(String).sort();
    const before = snapshot();
    const { session, events } = make("events");
    session.start();
    await until(() => events.length, (n) => n >= 3, "the events");
    await session.stop();
    assert.deepStrictEqual(snapshot(), before, "the project directory is untouched");
    // Where text could land: what the session hands out. The recorded log texts are not in it.
    const handed = JSON.stringify([session.info(), events]);
    for (const text of ["saved", "failed {", "slow"]) assert.ok(!handed.includes(text), text);
  });

  it("drops what a reconnect delivers twice, by the events' own time, and keeps what is new", async () => {
    const { session, events } = make("replay");
    session.start();
    await until(() => events.length, (n) => n >= 4, "the events of both runs", 15_000);
    await new Promise((r) => setTimeout(r, 150));
    // Run 1: exception, request, exception. Run 2 sends the same three again, then a new exception.
    assert.deepStrictEqual(
      events.map((e) => (e.event.event === "exception" ? e.event.message : e.event.event)),
      ["one", "request", "three", "four"],
    );
    assert.strictEqual(session.info().duplicates, 3);
    assert.strictEqual(runs().length, 2);
  });

  it("reads every Worker of a run: a tail_started for each, and the one that ended is marked while the run goes on", async () => {
    const { session } = make("ended", {}, {}, ["shop.orders", "shop.pay"]);
    session.start();
    await until(() => session.info().workers.find((w) => w.endedCode !== undefined), (w) => w !== undefined, "the ended Worker");
    const info = session.info();
    assert.deepStrictEqual(info.workers.map((w) => [w.worker, w.endedCode]), [["staging-shop-orders", undefined], ["staging-shop-pay", 1]]);
    assert.strictEqual(info.worker, "staging-shop-orders", "`worker` is the first");
    assert.strictEqual(info.state, "streaming", "one Worker's tail ending is not the run ending");
    assert.deepStrictEqual(info.workers.map((w) => [w.environment, w.script, w.mapping]), [["staging", "staging-shop-orders", "same"], ["staging", "staging-shop-pay", "same"]]);
    assert.deepStrictEqual(runs().map((r) => r.argv![5]), ["shop.orders,shop.pay"], "one process for both");
  });

  it("records an overload and its end by the event's time, and clears it when the stream drops", async () => {
    const { session } = make("overload");
    session.start();
    await until(() => session.info().overloads[0]?.to, (to) => to !== undefined, "the overload to end");
    const info = session.info();
    assert.deepStrictEqual(info.overloads, [{ worker: "staging-shop-orders", from: 1788000001000, to: 1788000002000 }]);
    assert.strictEqual(info.workers[0].overloaded, false);
  });

  it("applies a batch in the order things happened across Workers", async () => {
    const { session, events } = make("unordered", {}, {}, ["shop.orders", "shop.pay"]);
    session.start();
    await until(() => events.length, (n) => n >= 3, "the three exceptions");
    assert.deepStrictEqual(events.map((e) => (e.event as { route: string }).route), ["/early", "/middle", "/late"]);
  });

  it("says a bynk that rejects --events needs updating, and runs nothing without it", async () => {
    const { session } = make("old");
    session.start();
    await until(() => session.info().state, (st) => st === "failed", "the refusal");
    assert.match(session.info().reason ?? "", /^needs a newer bynk: /);
    await new Promise((r) => setTimeout(r, 150));
    assert.strictEqual(runs().length, 1);
  });
});
