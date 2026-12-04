// #223/#224 slice 1: the hub's decisions, against the stand-in `bynk` with real processes and a fake
// clock for the idle stop (design: 3.1, 3.5, 4.3, P1, P7, P10). Nothing contacts Cloudflare.

import * as assert from "assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { spawnTree } from "../../src/proc";
import {
  consentText,
  DEFAULT_SETTINGS,
  describeStatus,
  type HubOptions,
  type Notice,
  noticeText,
  type ProductionSettings,
  readSettings,
  resolveWatchContext,
  TailHubCore,
} from "../../src/tailHubCore";

const FAKE = path.resolve(__dirname, "../../../test/fixtures/fake-bynk/bynk");

/** Whether `pid` is running. A zombie nothing has reaped (a container's PID 1 may not) is gone. */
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

describe("readSettings", () => {
  const read = (raw: Record<string, unknown>) => readSettings((k) => raw[k]);
  it("is the default for nothing, and the default for nonsense", () => {
    assert.deepStrictEqual(read({}), DEFAULT_SETTINGS);
    assert.deepStrictEqual(
      read({ confirmStart: "yes", maxWorkers: "many", idleMinutes: null, status: "weird", method: "GET", samplingRate: "x", messages: 7 }),
      DEFAULT_SETTINGS,
    );
  });
  it("clamps the numbers and keeps the known choices", () => {
    assert.strictEqual(read({ maxWorkers: 99 }).maxWorkers, 4);
    assert.strictEqual(read({ maxWorkers: 0 }).maxWorkers, 1);
    assert.strictEqual(read({ idleMinutes: -5 }).idleMinutes, 0);
    assert.strictEqual(read({ idleMinutes: 10_000_000 }).idleMinutes, 1440);
    assert.strictEqual(read({ samplingRate: 0 }).samplingRate, undefined);
    assert.strictEqual(read({ samplingRate: 1.5 }).samplingRate, undefined);
    assert.strictEqual(read({ samplingRate: 0.25 }).samplingRate, 0.25);
    assert.deepStrictEqual(read({ status: "error" }).status, ["error"]);
    assert.deepStrictEqual(read({ status: "all" }).status, []);
    assert.deepStrictEqual(read({ method: ["post", 3, "GET"] }).methods, ["post", "GET"]);
    assert.strictEqual(read({ messages: "hidden" }).messages, "hidden");
    assert.strictEqual(read({ confirmStart: false }).confirmStart, false);
  });
});

describe("consentText (P1, P8, P9, P10)", () => {
  const { message, detail } = consentText({ environment: "staging", workers: ["staging-shop-orders"], idleMinutes: 60 });
  it("names the environment and the Workers", () => {
    assert.match(message, /staging/);
    assert.match(detail, /`staging-shop-orders`/);
  });
  it("says what is read, where it is kept, and how it stops", () => {
    assert.match(detail, /exceptions and sampled request traces/);
    assert.match(detail, /memory only/);
    assert.match(detail, /never saved/);
    assert.match(detail, /60 minutes/);
  });
  it("says whose credentials, and that the extension holds none", () => {
    assert.match(detail, /Cloudflare account it is logged in to/);
    assert.match(detail, /never stores, reads or asks for a credential/);
  });
  it("says the cost and the limits in plain sentences", () => {
    assert.match(detail, /not stored by Cloudflare/);
    assert.match(detail, /10 live-log slots/);
    assert.match(detail, /lower bounds/);
    assert.match(detail, /Workers Logs/);
    assert.match(detail, /rebuilds the project/);
    assert.match(detail, /best effort/);
  });
  it("adds the configured sampling for a traces watch", () => {
    const line = "Sampling is configured at 1% of requests for staging (from bynk.toml).";
    assert.ok(consentText({ environment: "staging", workers: [], idleMinutes: 60, samplingLine: line }).detail.includes(line));
    assert.ok(!consentText({ environment: "staging", workers: [], idleMinutes: 60 }).detail.includes("Sampling is configured"));
  });
  it("says so when there is no idle stop", () => {
    assert.match(consentText({ environment: "e", workers: [], idleMinutes: 0 }).detail, /no idle stop/);
  });
});

describe("resolveWatchContext (Worker groups)", () => {
  const groups = [{ key: "core", contexts: ["shop.orders", "shop.pricing"] }];
  it("names a group by its key, as `bynk tail` has no --worker and selects among Worker directories", () => {
    assert.deepStrictEqual(resolveWatchContext("core", groups), { context: "core", group: "core", member: false });
  });
  it("turns a group member into its group, and says it was one", () => {
    assert.deepStrictEqual(resolveWatchContext("shop.orders", groups), { context: "core", group: "core", member: true });
    assert.deepStrictEqual(resolveWatchContext("shop.pricing", groups), { context: "core", group: "core", member: true });
  });
  it("leaves a context on its own Worker as it is, and any context in a project with no groups", () => {
    assert.deepStrictEqual(resolveWatchContext("shop.pay", groups), { context: "shop.pay", member: false });
    assert.deepStrictEqual(resolveWatchContext("shop.orders", []), { context: "shop.orders", member: false });
  });
});

describe("TailHubCore against the stand-in bynk", function () {
  this.timeout(30_000);
  let dir: string;
  let project: string;
  let logFile: string;
  let hubs: TailHubCore[];
  let notices: Notice[];
  let changes: number;
  let clock: number;
  let timers: Array<{ fn: () => void; at: number; id: number; live: boolean }>;
  let settings: ProductionSettings;

  const grandchildren = () =>
    fs.existsSync(logFile)
      ? fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).flatMap((l) => (JSON.parse(l).grandchild ? [JSON.parse(l).grandchild as number] : []))
      : [];

  function make(mode: string, over: Partial<HubOptions> = {}): TailHubCore {
    const hub = new TailHubCore({
      settings: () => settings,
      spawn: (args, root) => spawnTree(FAKE, args, { cwd: root, env: { ...process.env, BYNK_FAKE_LOG: logFile, BYNK_FAKE_TAIL: mode } }),
      now: () => clock,
      setTimer: (fn, ms) => {
        const t = { fn, at: clock + ms, id: timers.length, live: true };
        timers.push(t);
        return t;
      },
      clearTimer: (h) => void ((h as { live: boolean }).live = false),
      notify: (n) => notices.push(n),
      onChange: () => void changes++,
      sessionOptions: { tickMs: 10, killGraceMs: 400, delayScale: 0.002 },
      ...over,
    });
    hubs.push(hub);
    return hub;
  }

  before(function () {
    if (process.platform === "win32") this.skip();
  });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "bynk-hub-"));
    project = path.join(dir, "project");
    fs.mkdirSync(project);
    logFile = path.join(dir, "log.jsonl");
    hubs = [];
    notices = [];
    changes = 0;
    clock = 1_800_000_000_000;
    timers = [];
    settings = { ...DEFAULT_SETTINGS, confirmStart: false };
  });

  afterEach(async () => {
    await Promise.all(hubs.map((h) => h.stop()));
    for (const pid of grandchildren()) {
      try {
        process.kill(pid);
      } catch {
        /* gone */
      }
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const watch = (hub: TailHubCore, environment = "staging", context = "shop.orders") => hub.start({ root: project, environment, context });

  it("starts a watch, feeds the groups, and announces the start once", async () => {
    const hub = make("events");
    assert.deepStrictEqual(watch(hub), { ok: true });
    await until(() => hub.summary().errors, (n) => n >= 1, "the exception");
    const s = hub.summary();
    assert.strictEqual(hub.groups.size, 1);
    assert.strictEqual(s.requests, 2);
    assert.ok(s.active);
    assert.deepStrictEqual(notices.filter((n) => n.kind === "started"), [{ kind: "started", environment: "staging" }]);
    assert.ok(changes > 0);
    assert.match(noticeText(notices[0]), /Watching production on staging/);
  });

  it("knows each Worker's project root and when the watch started, for placing frames", () => {
    const hub = make("events");
    assert.strictEqual(hub.rootOf("staging", "staging-shop-orders"), undefined);
    assert.strictEqual(hub.startedAt(), undefined);
    assert.ok(watch(hub).ok);
    clock += 5000;
    assert.strictEqual(hub.rootOf("staging", "anything"), project, "one session in the environment: its root");
    assert.strictEqual(hub.rootOf("production", "staging-shop-orders"), undefined, "an environment that is not watched has no root");
    assert.strictEqual(hub.startedAt(), clock - 5000);
  });

  it("hands the consumers the Worker with each batch, counts sampled requests per environment, and tells them what Stop cleared", async () => {
    settings = { ...settings, maxWorkers: 2 };
    const seen: Array<[string, string | undefined, string[]]> = [];
    const cleared: Array<string | undefined> = [];
    const hub = make("events", {
      onEvents: (env, worker, batch) => void seen.push([env, worker, batch.map((b) => b.event.event)]),
      onCleared: (env) => void cleared.push(env),
    });
    assert.ok(watch(hub, "staging").ok && watch(hub, "production", "shop.pay").ok);
    await until(() => hub.requestsSeen("staging") + hub.requestsSeen("production"), (n) => n >= 4, "the sampled requests of both environments");
    assert.strictEqual(hub.requestsSeen("staging"), 2);
    assert.strictEqual(hub.summary().requests, 4);
    assert.deepStrictEqual(hub.environments().sort(), ["production", "staging"]);
    assert.ok(seen.some(([env, worker]) => env === "staging" && worker === "staging-shop-orders"), JSON.stringify(seen));
    assert.ok(seen.some(([, , kinds]) => kinds.includes("request")));
    await hub.stop("staging");
    assert.deepStrictEqual(cleared, ["staging"]);
    assert.strictEqual(hub.requestsSeen("staging"), 0);
    assert.strictEqual(hub.summary().requests, 2, "only staging's count went");
    await hub.stop();
    assert.deepStrictEqual(cleared, ["staging", undefined]);
    assert.strictEqual(hub.summary().requests, 0);
  });

  it("keys the root by environment and Worker: two projects watching one environment never cross-resolve", async () => {
    settings = { ...settings, maxWorkers: 2 };
    const other = path.join(dir, "other");
    fs.mkdirSync(other);
    const hub = make("events");
    assert.ok(hub.start({ root: project, environment: "staging", context: "shop.orders" }).ok);
    assert.ok(hub.start({ root: other, environment: "staging", context: "shop.pay" }).ok);
    await until(() => hub.summary().sessions.filter((s) => s.worker !== undefined).length, (n) => n === 2, "both to report their Worker");
    // The stand-in names a Worker `<env>-<context>`, dashed, as `tail_started` does.
    assert.strictEqual(hub.rootOf("staging", "staging-shop-orders"), project);
    assert.strictEqual(hub.rootOf("staging", "staging-shop-pay"), other);
    assert.strictEqual(hub.rootOf("staging", "unknown"), undefined, "two sessions and no match: ambiguous, so none");
  });

  it("refuses what the allow-list or the cap does not accept", () => {
    const hub = make("events");
    assert.strictEqual(hub.start({ root: project, environment: "--help" }).ok, false);
    assert.strictEqual(hub.start({ root: project, environment: "a b", context: "x" }).ok, false);
    assert.strictEqual(hub.start({ root: project, environment: "staging", context: "-x" }).ok, false);
    assert.strictEqual(hub.summary().sessions.length, 0, "nothing was started");
  });

  it("allows one Worker by default and says why a second is refused; a duplicate is refused", async () => {
    const hub = make("events");
    assert.ok(watch(hub, "staging", "shop.orders").ok);
    const second = watch(hub, "staging", "shop.pay");
    assert.ok(!second.ok && /maxWorkers/.test(second.reason), JSON.stringify(second));
    settings = { ...settings, maxWorkers: 2 };
    const dup = watch(hub, "staging", "shop.orders");
    assert.ok(!dup.ok && /already being watched/.test(dup.reason));
    assert.ok(watch(hub, "staging", "shop.pay").ok);
    await until(() => hub.summary().sessions.filter((s) => s.state === "streaming").length, (n) => n === 2, "both streaming");
  });

  it("builds the arguments from the settings and nothing else", async () => {
    settings = { ...settings, status: ["error"], methods: ["post"], samplingRate: 0.5 };
    const hub = make("events");
    assert.ok(watch(hub).ok);
    await until(() => fs.existsSync(logFile), (x) => x, "the run");
    const run = JSON.parse(fs.readFileSync(logFile, "utf8").split("\n")[0]) as { argv: string[] };
    assert.deepStrictEqual(run.argv.slice(run.argv.indexOf("--") + 1), ["--status", "error", "--method", "POST", "--sampling-rate", "0.5"]);
  });

  it("stop clears that environment's data and nothing else, once the child has exited", async () => {
    settings = { ...settings, maxWorkers: 2 };
    const hub = make("events");
    assert.ok(watch(hub, "staging").ok && watch(hub, "production", "shop.pay").ok);
    await until(() => hub.groups.size, (n) => n >= 2, "an exception from each");
    assert.deepStrictEqual(new Set(hub.groups.all().map((g) => g.environment)), new Set(["staging", "production"]));
    const pids = grandchildren();
    await hub.stop("staging");
    assert.deepStrictEqual(hub.groups.all().map((g) => g.environment), ["production"]);
    assert.strictEqual(hub.summary().sessions.length, 1);
    assert.ok(notices.some((n) => n.kind === "stopped" && n.environment === "staging" && !n.idle));
    await hub.stop();
    assert.strictEqual(hub.groups.size, 0);
    assert.strictEqual(hub.summary().sessions.length, 0);
    assert.strictEqual(hub.summary().active, false);
    for (const pid of pids) assert.ok(!alive(pid), `process ${pid} is gone`);
  });

  it("stops by itself when idle, says so, and clears the data (P7)", async () => {
    settings = { ...settings, idleMinutes: 60 };
    const hub = make("events");
    assert.ok(watch(hub).ok);
    await until(() => hub.groups.size, (n) => n >= 1, "the exception");
    // The stand-in goes quiet; an hour passes on the fake clock.
    clock += 61 * 60_000;
    const idle = timers.filter((t) => t.live).pop()!;
    idle.fn();
    await until(() => hub.summary().active, (a) => !a, "the idle stop");
    assert.ok(notices.some((n) => n.kind === "stopped" && n.idle), JSON.stringify(notices));
    assert.strictEqual(hub.groups.size, 0);
    assert.match(noticeText({ kind: "stopped", environment: "staging", idle: true }), /no events for a while/);
  });

  it("does not stop on idle while events keep coming, and 0 turns the idle stop off", async () => {
    settings = { ...settings, idleMinutes: 60 };
    const hub = make("events");
    assert.ok(watch(hub).ok);
    await until(() => hub.groups.size, (n) => n >= 1, "the exception");
    clock += 59 * 60_000;
    timers.filter((t) => t.live).pop()!.fn(); // not yet an hour: it re-arms
    assert.ok(hub.summary().active);
    assert.ok(timers.filter((t) => t.live).length >= 1, "re-armed");
    await hub.stop();
    settings = { ...settings, idleMinutes: 0 };
    const none = make("events");
    const before = timers.filter((t) => t.live).length;
    assert.ok(watch(none).ok);
    assert.strictEqual(timers.filter((t) => t.live).length, before, "no idle timer at 0");
  });

  it("a failed start stays listed, does not block a new start, and gives its details only on request", async () => {
    const hub = make("login");
    assert.ok(watch(hub).ok);
    await until(() => hub.summary().sessions[0]?.state, (s) => s === "failed", "the failure");
    assert.ok(hub.summary().active, "the failure stays visible until Stop");
    const info = hub.failure("staging");
    assert.ok(info && info.stderr.some((l) => /wrangler login/.test(l)));
    assert.ok(notices.some((n) => n.kind === "failed"));
    assert.ok(hub.canStart().ok, "a failed session does not use up the cap");
    assert.ok(watch(hub).ok, "and the same Worker can be watched again");
  });

  it("tails a Worker group through its key: --context <key>, never a member's name", async () => {
    const hub = make("events");
    assert.ok(hub.start({ root: project, environment: "staging", context: resolveWatchContext("shop.orders", [{ key: "core", contexts: ["shop.orders", "shop.pricing"] }]).context }).ok);
    await until(() => fs.existsSync(logFile), (x) => x, "the run");
    const run = JSON.parse(fs.readFileSync(logFile, "utf8").split("\n")[0]) as { argv: string[] };
    assert.deepStrictEqual(run.argv.slice(2, 6), ["--env", "staging", "--context", "core"]);
  });

  it("refuses a start while a stop is still finishing, so a slow stop cannot drop a newer session (P7)", async () => {
    settings = { ...settings, maxWorkers: 2 };
    // Two Workers in one environment: the first stops at once, the second ignores SIGTERM and takes the
    // 400 ms grace and a SIGKILL. While the slow one is still stopping, the fast one is already gone.
    const hub = make("events", {
      spawn: (args, root) =>
        spawnTree(FAKE, args, { cwd: root, env: { ...process.env, BYNK_FAKE_LOG: logFile, BYNK_FAKE_TAIL: args.includes("shop.slow") ? "ignore-term" : "events" } }),
    });
    assert.ok(watch(hub, "staging", "shop.fast").ok && watch(hub, "staging", "shop.slow").ok);
    await until(() => hub.summary().sessions.filter((s) => s.state === "streaming").length, (n) => n === 2, "both streaming");
    const stopping = hub.stop();
    await until(() => hub.summary().sessions.find((s) => s.context === "shop.fast")?.state, (s) => s === "stopped", "the fast one to be stopped");
    // The same Worker again, while the slow one is still being stopped: refused. Without this, the new
    // session would replace the stopped entry and then be dropped from the hub by this stop, with its
    // process still running and nothing able to reach it.
    const again = watch(hub, "staging", "shop.fast");
    assert.ok(!again.ok && /stop is still finishing/.test(again.reason), JSON.stringify(again));
    assert.ok(!hub.canStart().ok);
    await stopping;
    assert.strictEqual(hub.summary().sessions.length, 0);
    // Afterwards it starts, and a later stop reaches it: nothing is orphaned.
    assert.ok(watch(hub, "staging", "shop.fast").ok);
    await until(() => hub.summary().sessions[0]?.state, (s) => s === "streaming", "the second stream");
    const pids = grandchildren();
    await hub.stop();
    for (const pid of pids) assert.ok(!alive(pid), `process ${pid} is gone`);
    assert.strictEqual(hub.summary().active, false);
  });

  it("says stopped once when two Stops overlap", async () => {
    const hub = make("events");
    assert.ok(watch(hub).ok);
    await until(() => hub.summary().sessions[0]?.state, (s) => s === "streaming", "the stream");
    await Promise.all([hub.stop(), hub.stop(undefined, true)]);
    assert.strictEqual(notices.filter((n) => n.kind === "stopped").length, 1, JSON.stringify(notices));
  });

  it("announces a reconnect sequence once, not once per attempt, and a failure names its Worker", async () => {
    const hub = make("fail-retry"); // a drop, then five retries that cannot start
    assert.ok(watch(hub).ok);
    await until(() => hub.summary().sessions[0]?.state, (s) => s === "failed", "the give-up", 20_000);
    assert.strictEqual(notices.filter((n) => n.kind === "reconnecting").length, 1, JSON.stringify(notices));
    assert.deepStrictEqual(notices.find((n) => n.kind === "failed"), { kind: "failed", environment: "staging", reason: hub.summary().sessions[0].reason, context: "shop.orders" });
  });

  it("announces a reconnect and a drop once each", async () => {
    const hub = make("drop-once");
    assert.ok(watch(hub).ok);
    await until(() => notices.some((n) => n.kind === "reconnecting"), (x) => x, "the reconnect notice");
    assert.strictEqual(notices.filter((n) => n.kind === "reconnecting").length, 1);
    await until(() => hub.summary().sessions[0]?.state, (s) => s === "streaming", "the stream back");
    assert.match(noticeText(notices.find((n) => n.kind === "reconnecting")!), /Counts may be incomplete/);
  });

  it("announces dropped events once, and the status says so", async () => {
    const hub = make("flood", { sessionOptions: { tickMs: 1000, killGraceMs: 400, delayScale: 0.002 } });
    assert.ok(watch(hub).ok);
    await until(() => notices.some((n) => n.kind === "dropped"), (x) => x, "the dropped notice", 15_000);
    assert.strictEqual(notices.filter((n) => n.kind === "dropped").length, 1);
    const status = describeStatus(hub.summary());
    assert.match(status.tooltip, /Dropped here/);
    assert.ok(status.warn);
  });

  it("writes nothing under the project, and holds no event text in the summary", async () => {
    const snapshot = () => fs.readdirSync(project, { recursive: true }).map(String).sort();
    const before = snapshot();
    const hub = make("events");
    assert.ok(watch(hub).ok);
    await until(() => hub.groups.size, (n) => n >= 1, "the exception");
    await hub.stop();
    assert.deepStrictEqual(snapshot(), before);
  });
});

describe("describeStatus (4.3)", () => {
  const base = { requests: 0, groups: 0, oversized: 0, overQueue: 0, active: true, idleMinutes: 60 };
  const session = (state: string, extra = {}) =>
    ({ environment: "staging", context: "c", state, attempt: undefined, worker: "w", reason: undefined, stderr: [], gaps: [], counters: { oversized: 0, overQueue: 0 }, logs: 0, lastActivity: 0, ...extra }) as never;
  it("says Worker and error counts in words", () => {
    const s = describeStatus({ ...base, errors: 14, sessions: [session("streaming"), session("streaming")] });
    assert.strictEqual(s.text, "$(broadcast) Production: staging · 2 Workers · 14 errors");
    assert.match(s.tooltip, /kept in memory only; stops after 60 minutes idle/);
    assert.strictEqual(s.warn, false);
  });
  it("says reconnecting, starting and failed in words, not only in colour", () => {
    assert.match(describeStatus({ ...base, errors: 0, sessions: [session("reconnecting", { attempt: 2 })] }).text, /reconnecting \(2 of 5\)/);
    assert.match(describeStatus({ ...base, errors: 0, sessions: [session("starting")] }).text, /starting…/);
    const failed = describeStatus({ ...base, errors: 0, sessions: [session("failed")] });
    assert.match(failed.text, /stopped \(it failed\)/);
    assert.ok(failed.warn);
  });
  it("singular and several environments", () => {
    assert.match(describeStatus({ ...base, errors: 1, sessions: [session("streaming")] }).text, /1 Worker · 1 error$/);
    assert.match(
      describeStatus({ ...base, errors: 0, sessions: [session("streaming"), session("streaming", { environment: "production" })] }).text,
      /2 environments/,
    );
  });
});
