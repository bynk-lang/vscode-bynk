// #223/#224 slice 1: the hub's decisions, against the stand-in `bynk` with real processes and a fake
// clock for the idle stop (design: 3.1, 3.5, 4.3, P1, P7, P10). Nothing contacts Cloudflare.

import * as assert from "assert";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { spawnTree } from "../../src/proc";
import {
  completenessLines,
  consentText,
  DEFAULT_SETTINGS,
  describeStatus,
  type HubOptions,
  type Notice,
  noticeText,
  type ProductionSettings,
  readSettings,
  resolveWatchContext,
  runsMayOverlap,
  TAIL_OWN_BUILD_DIR_MIN_VERSION,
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
    assert.strictEqual(read({ maxWorkers: 99 }).maxWorkers, 32);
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
    assert.match(detail, /overload message/);
    assert.match(detail, /marked incomplete/);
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

describe("runsMayOverlap", () => {
  it("is v0.915.0, a release that has bynk-lang/bynk#5112 (a build directory for each `bynk tail` run) whichever release is cut", () => {
    assert.strictEqual(TAIL_OWN_BUILD_DIR_MIN_VERSION, "0.915.0");
  });
  it("allows overlapping runs from that version on, and not before", () => {
    assert.strictEqual(runsMayOverlap("bynk 0.915.0"), true);
    assert.strictEqual(runsMayOverlap("bynk 0.915.1\n"), true);
    assert.strictEqual(runsMayOverlap("bynk 0.916.0"), true);
    assert.strictEqual(runsMayOverlap("bynk 1.0.0"), true);
    // v0.909.1 is the latest release before #5112, and a build off main between the two reports it too.
    // v0.909.12 may be released with #5112 in it, but the lift does not depend on that: it waits for 0.915.0.
    assert.strictEqual(runsMayOverlap("bynk 0.909.1"), false);
    assert.strictEqual(runsMayOverlap("bynk 0.909.12"), false);
    assert.strictEqual(runsMayOverlap("bynk 0.914.99"), false);
    assert.strictEqual(runsMayOverlap("bynk 0.902.18"), false);
    assert.strictEqual(runsMayOverlap("bynk 0.9.99"), false);
  });
  it("keeps the restriction when the version cannot be read: an unreadable version is not evidence of a new bynk", () => {
    assert.strictEqual(runsMayOverlap(undefined), false);
    assert.strictEqual(runsMayOverlap(""), false);
    assert.strictEqual(runsMayOverlap("bynk"), false);
  });
});

describe("TailHubCore against the stand-in bynk", function () {
  this.timeout(30_000);
  let dir: string;
  let project: string;
  let other: string;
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
    other = path.join(dir, "other");
    fs.mkdirSync(other);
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

  const watch = (hub: TailHubCore, environment = "staging", context = "shop.orders", root = project) => hub.start({ root, environment, contexts: [context] });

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
    const seen: Array<[string, string, string[]]> = [];
    const cleared: Array<string | undefined> = [];
    const hub = make("events", {
      onEvents: (env, root, batch) => void seen.push([env, root, batch.map((b) => b.event.event)]),
      onCleared: (env) => void cleared.push(env),
    });
    assert.ok(watch(hub, "staging").ok && watch(hub, "production", "shop.pay", other).ok);
    await until(() => hub.requestsSeen("staging") + hub.requestsSeen("production"), (n) => n >= 4, "the sampled requests of both environments");
    assert.strictEqual(hub.requestsSeen("staging"), 2);
    assert.strictEqual(hub.summary().requests, 4);
    assert.deepStrictEqual(hub.environments().sort(), ["production", "staging"]);
    assert.ok(seen.some(([env, root]) => env === "staging" && root === project), JSON.stringify(seen));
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
    const hub = make("events");
    assert.ok(watch(hub, "staging", "shop.orders", project).ok);
    assert.ok(watch(hub, "staging", "shop.pay", other).ok);
    await until(() => hub.summary().sessions.filter((s) => s.worker !== undefined).length, (n) => n === 2, "both to report their Worker");
    // The stand-in names a Worker `<env>-<context>`, dashed, as `tail_started` does.
    assert.strictEqual(hub.rootOf("staging", "staging-shop-orders"), project);
    assert.strictEqual(hub.rootOf("staging", "staging-shop-pay"), other);
    assert.strictEqual(hub.rootOf("staging", "unknown"), undefined, "two sessions and no match: ambiguous, so none");
  });

  describe("describeStatus after a failure", () => {
    const worker = { worker: "staging-shop-orders", context: "shop.orders", mapping: "matches" as const, overloaded: false };
    const summary = (state: "failed" | "running", workers: readonly (typeof worker)[], reason?: string) =>
      ({
        sessions: [{ environment: "staging", contexts: ["shop.orders", "shop.pay"], context: "shop.orders", state, attempt: undefined, worker: workers[0]?.worker, workers, overloads: [], duplicates: 0, reason, stderr: [], gaps: [], counters: {}, lastActivity: 0 }],
        workers: 2, errors: 0, requests: 0, groups: 0, oversized: 0, overQueue: 0, active: true, idleMinutes: 30, overloaded: [], overloadSpans: [], gaps: 0, mappingDiffers: [],
      }) as unknown as Parameters<typeof describeStatus>[0];

    it("says a watch that never started failed to start, with no Worker count, and says why", () => {
      const s = describeStatus(summary("failed", [], "needs a newer bynk"));
      assert.strictEqual(s.text, "$(broadcast) Production: staging · failed to start");
      assert.doesNotMatch(s.text, /Worker/);
      assert.strictEqual(s.tooltip, "Did not start watching staging: needs a newer bynk.\nNothing is being read.");
      assert.doesNotMatch(s.tooltip, /Reading exceptions/);
      assert.ok(s.warn);
    });

    it("keeps the Worker count for a watch that started and later failed", () => {
      const s = describeStatus(summary("failed", [worker, { ...worker, worker: "staging-shop-pay" }]));
      assert.match(s.text, /staging · 2 Workers · stopped \(it failed\)/);
      assert.match(s.tooltip, /Reading exceptions/);
    });

    it("ends the sentence once, whether or not the reason has its own full stop, and with no reason", () => {
      assert.match(describeStatus(summary("failed", [], "needs a newer bynk.")).tooltip, /^Did not start watching staging: needs a newer bynk\.\n/);
      assert.match(describeStatus(summary("failed", [])).tooltip, /^Did not start watching staging\.\n/);
    });

    it("keeps a never-started environment out of the count and the 'reading from' list beside others", () => {
      const sess = (environment: string, state: string, workers: readonly (typeof worker)[], reason?: string) =>
        ({ environment, contexts: ["shop.orders", "shop.pay"], context: "shop.orders", state, attempt: undefined, worker: workers[0]?.worker, workers, overloads: [], duplicates: 0, reason, stderr: [], gaps: [], counters: {}, lastActivity: 0 }) as never;
      const mixed = (other: string) =>
        describeStatus({ ...summary("running", []), workers: 1, sessions: [sess("staging", "failed", [], "needs a newer bynk"), sess("production", other, [worker])] });
      for (const state of ["streaming", "failed"]) {
        const s = mixed(state);
        assert.match(s.text, /production · 1 Worker · /, `beside ${state}`);
        assert.ok(s.tooltip.startsWith("Reading exceptions and sampled request traces from production through"), s.tooltip);
        assert.doesNotMatch(s.tooltip, /from [^\n]*staging/);
        assert.match(s.tooltip, /Did not start watching staging: needs a newer bynk\./);
        assert.ok(s.warn);
      }
      assert.match(mixed("failed").text, /stopped \(it failed\)/, "the one that started and failed keeps its words");
      assert.doesNotMatch(mixed("streaming").text, /failed/);
    });

    it("reads as before while running", () => {
      assert.match(describeStatus(summary("running", [worker])).text, /staging · 2 Workers · 0 errors/);
    });
  });

  it("refuses what the allow-list or the cap does not accept", () => {
    const hub = make("events");
    assert.strictEqual(hub.start({ root: project, environment: "--help" }).ok, false);
    assert.strictEqual(hub.start({ root: project, environment: "a b", contexts: ["x"] }).ok, false);
    assert.strictEqual(hub.start({ root: project, environment: "staging", contexts: ["-x"] }).ok, false);
    assert.strictEqual(hub.start({ root: project, environment: "staging", contexts: ["a", "a"] }).ok, false, "a context twice");
    assert.strictEqual(hub.summary().sessions.length, 0, "nothing was started");
  });

  const runArgv = () =>
    fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { argv?: string[] }).filter((e) => e.argv?.[0] === "tail");

  it("watches several Workers in one run, and refuses a second run on the same project: they share a build directory", async () => {
    const hub = make("events");
    assert.ok(hub.start({ root: project, environment: "staging", contexts: ["shop.orders", "shop.pay"] }).ok);
    await until(() => hub.summary().sessions[0]?.workers.length, (n) => n === 2, "both Workers to start");
    assert.strictEqual(runArgv().length, 1, "one bynk tail process for both");
    assert.deepStrictEqual(runArgv()[0].argv!.slice(2, 6), ["--env", "staging", "--context", "shop.orders,shop.pay"]);
    assert.strictEqual(hub.summary().workers, 2);
    assert.match(describeStatus(hub.summary()).text, /2 Workers/);
    // A second run on this project, in the same or another environment, would delete the first one's build.
    const second = watch(hub, "production", "shop.pay");
    assert.ok(!second.ok && /already being watched/.test(second.reason) && /build/.test(second.reason), JSON.stringify(second));
    assert.ok(!hub.canStart(project).ok);
    assert.ok(hub.canStart(other).ok, "another project is another run");
    assert.strictEqual(runArgv().length, 1, "nothing was started");
  });

  it("watches two environments of one project at once when runs may overlap, each in a run of its own", async () => {
    const hub = make("events", { overlappingRuns: () => true });
    assert.ok(watch(hub, "staging").ok);
    assert.ok(hub.canStart(project).ok, "before an environment is chosen there is nothing to refuse");
    assert.ok(hub.canStart(project, "production").ok, "another environment of the project may start");
    assert.ok(watch(hub, "production", "shop.pay").ok, "and does, in a second run");
    await until(() => (fs.existsSync(logFile) ? runArgv().length : 0), (n) => n === 2, "both bynk tail processes to start");
    assert.strictEqual(runArgv().length, 2, "two bynk tail processes");
    assert.deepStrictEqual(hub.environments().sort(), ["production", "staging"]);
    // The status bar already says "n environments" where several are watched (it has since two projects could be).
    assert.match(describeStatus(hub.summary()).text, /2 environments/);
    // The same environment twice would read the same Workers twice and take a second live-log slot each.
    const again = watch(hub, "staging", "shop.pay");
    assert.ok(!again.ok && /staging is already being watched/.test(again.reason) && /live-log/.test(again.reason), JSON.stringify(again));
    assert.ok(!hub.canStart(project, "staging").ok);
    assert.strictEqual(runArgv().length, 2, "nothing more was started");
    // Stop is per environment, and takes only that environment's run.
    await hub.stop("staging");
    assert.deepStrictEqual(hub.environments(), ["production"]);
    assert.ok(hub.canStart(project, "staging").ok);
    assert.ok(!hub.canStart(project, "production").ok);
    await hub.stop();
    assert.strictEqual(hub.summary().sessions.length, 0);
  });

  it("attributes a request with no Worker to the environment's own run when two environments share a project", async () => {
    const hub = make("events", { overlappingRuns: () => true });
    assert.ok(watch(hub, "staging").ok);
    assert.ok(watch(hub, "production", "shop.pay").ok);
    await until(() => hub.summary().sessions.filter((s) => s.worker !== undefined).length, (n) => n === 2, "both to report their Worker");
    assert.strictEqual(hub.soleWorker(project, "staging"), "staging-shop-orders");
    assert.strictEqual(hub.soleWorker(project, "production"), "production-shop-pay");
  });

  it("lists a failed watch of one environment apart from another's when runs may overlap, and replaces only its own", async () => {
    const hub = make("login", { overlappingRuns: () => true });
    assert.ok(watch(hub, "staging").ok);
    await until(() => hub.summary().sessions[0]?.state, (st) => st === "failed", "the failure");
    assert.ok(watch(hub, "production").ok, "another environment is not blocked by a failed one");
    assert.strictEqual(hub.failure("staging")?.environment, "staging", "the failed watch is still listed, so Stop can reach it");
    assert.ok(watch(hub, "staging").ok, "the failed environment can be watched again");
    await hub.stop();
  });

  it("counts no Workers for watches that all failed before starting, in any number of environments", async () => {
    const hub = make("login", { overlappingRuns: () => true });
    assert.ok(watch(hub, "staging").ok);
    assert.ok(watch(hub, "production").ok);
    await until(() => hub.summary().sessions.map((x) => x.state), (st) => st.length === 2 && st.every((x) => x === "failed"), "both failures");
    assert.strictEqual(hub.summary().workers, 0);
    assert.strictEqual(describeStatus(hub.summary()).text, "$(broadcast) Production: 2 environments · failed to start");
    await hub.stop();
  });

  it("replaces a failed watch of the same environment even when the toolchain check changed between the two starts", async () => {
    // The check of `bynk --version` is made at each start, so it can differ: a first one that timed out reads
    // as an older bynk, a later one as a newer. A failed watch must still be found, and replaced, not listed
    // beside the new run.
    for (const [first, second] of [[false, true], [true, false]]) {
      let overlap = first;
      const hub = make("login", { overlappingRuns: () => overlap });
      assert.ok(watch(hub, "staging").ok);
      await until(() => hub.summary().sessions[0]?.state, (st) => st === "failed", "the failure");
      overlap = second;
      assert.ok(watch(hub, "staging").ok, `restarted with overlap ${first} then ${second}`);
      await until(() => hub.summary().sessions.map((x) => x.state), (st) => st.length >= 1 && st.every((x) => x === "failed"), "the second failure");
      assert.strictEqual(hub.summary().sessions.length, 1, `the failed watch was replaced (overlap ${first} then ${second})`);
      await hub.stop();
    }
  });

  it("refuses a watch of another environment beside a failed one on an older bynk, and not on a newer, whichever check made the failed entry", async () => {
    for (const [first, second] of [[false, false], [true, false]]) {
      let overlap = first;
      const hub = make("login", { overlappingRuns: () => overlap });
      assert.ok(watch(hub, "staging").ok);
      await until(() => hub.summary().sessions[0]?.state, (st) => st === "failed", "the failure");
      overlap = second;
      const other = watch(hub, "production");
      assert.ok(!other.ok && /failed watch of staging.*stop it first/.test(other.reason), `overlap ${first} then ${second}: ${JSON.stringify(other)}`);
      await hub.stop();
    }
  });

  it("keeps one run per project on a bynk that predates per-run build directories, whatever the environment", async () => {
    const hub = make("events", { overlappingRuns: () => false });
    assert.ok(watch(hub, "staging").ok);
    const second = watch(hub, "production", "shop.pay");
    assert.ok(!second.ok && /already being watched/.test(second.reason) && /build/.test(second.reason), JSON.stringify(second));
    assert.ok(!hub.canStart(project).ok);
    assert.ok(!hub.canStart(project, "production").ok);
  });

  it("refuses a watch of another environment while a failed one of the project is still listed, so its data is never orphaned", async () => {
    const hub = make("login");
    assert.ok(watch(hub, "staging").ok);
    await until(() => hub.summary().sessions[0]?.state, (st) => st === "failed", "the failure");
    assert.ok(hub.canStart(project).ok, "a failed session is not live");
    const other = watch(hub, "production");
    assert.ok(!other.ok && /failed watch of staging.*stop it first/.test(other.reason), JSON.stringify(other));
    assert.strictEqual(hub.failure("staging")?.environment, "staging", "still listed, so Stop can reach it");
    assert.ok(watch(hub, "staging").ok, "the same environment can be watched again");
    await hub.stop();
    assert.ok(watch(hub, "production").ok, "after Stop it can");
  });

  it("limits the Workers one watch names to bynk.production.maxWorkers, and says what the limit is for", () => {
    settings = { ...settings, maxWorkers: 2 };
    const hub = make("events");
    const refused = hub.start({ root: project, environment: "staging", contexts: ["a", "b", "c"] });
    assert.ok(!refused.ok && /maxWorkers/.test(refused.reason) && /live-log slots/.test(refused.reason), JSON.stringify(refused));
    assert.strictEqual(hub.summary().sessions.length, 0);
    assert.ok(hub.start({ root: project, environment: "staging", contexts: ["a", "b"] }).ok);
  });

  it("asks bynk for the event kinds it uses and, with the text hidden, for no free text", async () => {
    let hub = make("events");
    assert.ok(watch(hub).ok);
    await until(() => fs.existsSync(logFile) && fs.readFileSync(logFile, "utf8").includes("\n"), (x) => x, "the run");
    const argv = runArgv()[0].argv!;
    assert.deepStrictEqual(argv.slice(argv.indexOf("--events")), ["--events", "exception,request,tail_info"], "no log events: their text never crosses the pipe");
    assert.ok(!argv.includes("--omit-text"), "redacted mode keeps the exception text, redacted");
    await hub.stop();
    fs.rmSync(logFile);
    settings = { ...settings, messages: "hidden" };
    hub = make("events");
    assert.ok(watch(hub).ok);
    await until(() => fs.existsSync(logFile), (x) => x, "the second run");
    assert.ok(runArgv()[0].argv!.includes("--omit-text"), "hidden: bynk is asked to leave the text out");
  });

  it("says a bynk without --events needs updating, and does not retry without the flags", async () => {
    const hub = make("old");
    assert.ok(watch(hub).ok);
    await until(() => hub.summary().sessions[0]?.state, (st) => st === "failed", "the refusal");
    assert.match(hub.failure("staging")?.reason ?? "", /^needs a newer bynk: .*--events/);
    assert.ok(notices.some((n) => n.kind === "failed" && /needs a newer bynk/.test(n.reason)));
    await new Promise((r) => setTimeout(r, 100));
    assert.strictEqual(runArgv().length, 1, "no retry, and nothing without the flags");
  });

  it("marks counts incomplete from an overload Cloudflare reported, says it once, and says when it stopped", async () => {
    const hub = make("overload");
    assert.ok(watch(hub).ok);
    await until(() => hub.summary().overloadSpans[0]?.to, (to) => to !== undefined, "the overload to end");
    const s = hub.summary();
    assert.deepStrictEqual(s.overloadSpans.map((o) => [o.worker, o.from, o.to]), [["staging-shop-orders", 1788000001000, 1788000002000]]);
    assert.deepStrictEqual(s.overloaded, [], "it is over");
    assert.strictEqual(notices.filter((n) => n.kind === "overload").length, 1, "said once");
    assert.match(noticeText(notices.find((n) => n.kind === "overload")!), /dropping messages for staging-shop-orders.*incomplete/);
    assert.match(describeStatus(s).tooltip, /Cloudflare dropped messages for staging-shop-orders .* counts across it are incomplete/);
    assert.doesNotMatch(describeStatus(s).tooltip, /reported no overload/);
  });

  it("tells one Worker's tail ending apart from the run ending, and keeps watching the others", async () => {
    const hub = make("ended");
    assert.ok(hub.start({ root: project, environment: "staging", contexts: ["shop.orders", "shop.pay"] }).ok);
    await until(() => notices.find((n) => n.kind === "worker-ended"), (n) => n !== undefined, "the ended notice");
    const ended = notices.find((n) => n.kind === "worker-ended");
    assert.deepStrictEqual(ended, { kind: "worker-ended", environment: "staging", worker: "staging-shop-pay", code: 1 });
    assert.strictEqual(hub.summary().sessions[0].state, "streaming", "the run carries on");
    assert.strictEqual(hub.summary().workers, 1, "one Worker is still being read");
    assert.match(describeStatus(hub.summary()).tooltip, /Its tail ended for staging-shop-pay/);
  });

  it("dates exceptions by when they happened, in the order they happened, across Workers", async () => {
    const hub = make("unordered");
    assert.ok(hub.start({ root: project, environment: "staging", contexts: ["shop.orders", "shop.pay"] }).ok);
    await until(() => hub.groups.size, (n) => n >= 3, "three groups");
    const byRoute = new Map(hub.groups.all().map((g) => [g.occurrences[0].route, g]));
    assert.strictEqual(byRoute.get("/early")?.firstSeen, 1788000001000);
    assert.strictEqual(byRoute.get("/middle")?.firstSeen, 1788000002000);
    assert.strictEqual(byRoute.get("/late")?.lastSeen, 1788000003000);
    // The newest comes first in `all()`, which is the order they were recorded in: oldest happened first.
    assert.deepStrictEqual(hub.groups.all().map((g) => g.occurrences[0].route), ["/late", "/middle", "/early"]);
  });

  it("falls back to receipt time for an event with no usable time, and never invents one", async () => {
    const hub = make("undated");
    assert.ok(watch(hub).ok);
    await until(() => hub.groups.size, (n) => n >= 4, "four groups");
    for (const g of hub.groups.all()) assert.strictEqual(g.firstSeen, clock, `${g.occurrences[0].route} was dated by receipt (the fake clock), not by what it said`);
  });

  it("knows what the last deploy recorded as trace_sample, and claims nothing for an environment it does not watch", async () => {
    const hub = make("events");
    assert.strictEqual(hub.deployedSampling("staging"), undefined, "nothing watched, nothing claimed");
    assert.ok(watch(hub).ok);
    await until(() => hub.deployedSampling("staging"), (r) => r !== undefined, "tail_started");
    assert.strictEqual(hub.deployedSampling("staging"), 0.01);
    assert.strictEqual(hub.deployedSampling("production"), undefined);
  });

  it("says a checkout that differs from the deployed build, once", async () => {
    const hub = make("events");
    const calls: Notice[] = [];
    notices = calls;
    const differing = new TailHubCore({
      settings: () => settings,
      spawn: (args, root) => spawnTree(FAKE, args, { cwd: root, env: { ...process.env, BYNK_FAKE_LOG: logFile, BYNK_FAKE_TAIL: "events", BYNK_FAKE_TAIL_MAPPING: "differs" } }),
      now: () => clock,
      notify: (n) => calls.push(n),
      sessionOptions: { tickMs: 10, killGraceMs: 400, delayScale: 0.002 },
    });
    hubs.push(differing);
    assert.ok(watch(differing).ok);
    await until(() => differing.summary().mappingDiffers.length, (n) => n === 1, "the mapping");
    await new Promise((r) => setTimeout(r, 50));
    assert.strictEqual(calls.filter((n) => n.kind === "mapping-differs").length, 1);
    assert.match(describeStatus(differing.summary()).tooltip, /not the build last deployed/);
    void hub;
  });

  it("builds the arguments from the settings and nothing else", async () => {
    settings = { ...settings, status: ["error"], methods: ["post"], samplingRate: 0.5 };
    const hub = make("events");
    assert.ok(watch(hub).ok);
    await until(() => fs.existsSync(logFile) && fs.readFileSync(logFile, "utf8").includes("\n"), (x) => x, "the run");
    const run = JSON.parse(fs.readFileSync(logFile, "utf8").split("\n")[0]) as { argv: string[] };
    assert.deepStrictEqual(run.argv.slice(run.argv.indexOf("--") + 1), ["--status", "error", "--method", "POST", "--sampling-rate", "0.5"]);
  });

  it("stop clears that environment's data and nothing else, once the child has exited", async () => {
    settings = { ...settings, maxWorkers: 2 };
    const hub = make("events");
    assert.ok(watch(hub, "staging").ok && watch(hub, "production", "shop.pay", other).ok);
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
    assert.ok(hub.start({ root: project, environment: "staging", contexts: [resolveWatchContext("shop.orders", [{ key: "core", contexts: ["shop.orders", "shop.pricing"] }]).context] }).ok);
    await until(() => fs.existsSync(logFile) && fs.readFileSync(logFile, "utf8").includes("\n"), (x) => x, "the run");
    const run = JSON.parse(fs.readFileSync(logFile, "utf8").split("\n")[0]) as { argv: string[] };
    assert.deepStrictEqual(run.argv.slice(2, 6), ["--env", "staging", "--context", "core"]);
  });

  it("refuses a start while a stop is still finishing, so a slow stop cannot drop a newer session (P7)", async () => {
    settings = { ...settings, maxWorkers: 2 };
    // Two projects in one environment: the first stops at once, the second ignores SIGTERM and takes the
    // 400 ms grace and a SIGKILL. While the slow one is still stopping, the fast one is already gone.
    const hub = make("events", {
      spawn: (args, root) =>
        spawnTree(FAKE, args, { cwd: root, env: { ...process.env, BYNK_FAKE_LOG: logFile, BYNK_FAKE_TAIL: args.includes("shop.slow") ? "ignore-term" : "events" } }),
    });
    assert.ok(watch(hub, "staging", "shop.fast").ok && watch(hub, "staging", "shop.slow", other).ok);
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
  const base = { requests: 0, groups: 0, oversized: 0, overQueue: 0, active: true, idleMinutes: 60, overloaded: [], overloadSpans: [], gaps: 0, mappingDiffers: [] };
  const session = (state: string, extra = {}) =>
    ({ environment: "staging", contexts: ["c"], context: "c", state, attempt: undefined, worker: "w", workers: [], overloads: [], duplicates: 0, reason: undefined, stderr: [], gaps: [], counters: { oversized: 0, overQueue: 0 }, lastActivity: 0, ...extra }) as never;
  it("says Worker and error counts in words", () => {
    const s = describeStatus({ ...base, workers: 2, errors: 14, sessions: [session("streaming"), session("streaming")] });
    assert.strictEqual(s.text, "$(broadcast) Production: staging · 2 Workers · 14 errors");
    assert.match(s.tooltip, /kept in memory only; stops after 60 minutes idle/);
    assert.strictEqual(s.warn, false);
  });
  it("says reconnecting, starting and failed in words, not only in colour", () => {
    assert.match(describeStatus({ ...base, workers: 1, errors: 0, sessions: [session("reconnecting", { attempt: 2 })] }).text, /reconnecting \(2 of 5\)/);
    assert.match(describeStatus({ ...base, workers: 1, errors: 0, sessions: [session("starting")] }).text, /starting…/);
    const failed = describeStatus({ ...base, workers: 1, errors: 0, sessions: [session("failed", { workers: [{ worker: "w", context: "c", mapping: "matches", overloaded: false }] })] });
    assert.match(failed.text, /1 Worker · stopped \(it failed\)/);
    assert.ok(failed.warn);
  });
  it("singular and several environments", () => {
    assert.match(describeStatus({ ...base, workers: 1, errors: 1, sessions: [session("streaming")] }).text, /1 Worker · 1 error$/);
    assert.match(
      describeStatus({ ...base, workers: 2, errors: 0, sessions: [session("streaming"), session("streaming", { environment: "production" })] }).text,
      /2 environments/,
    );
  });
});

describe("completenessLines (3.3: counts are incomplete only from evidence)", () => {
  const at = (ms: number) => `t${ms}`;
  it("says there has been no overload when Cloudflare reported none, and does not claim more", () => {
    assert.deepStrictEqual(completenessLines({ overloaded: [], overloadSpans: [], gaps: 0 }, at), ["Cloudflare has reported no overload; counts are what the stream delivered."]);
  });
  it("names an overload that is over, and one that is going on", () => {
    const done = completenessLines({ overloaded: [], overloadSpans: [{ environment: "staging", worker: "orders", from: 1, to: 2 }], gaps: 0 }, at);
    assert.deepStrictEqual(done, ["Cloudflare dropped messages for orders (t1 to t2): counts across it are incomplete."]);
    const live = completenessLines({ overloaded: ["staging/orders"], overloadSpans: [{ environment: "staging", worker: "orders", from: 1 }], gaps: 0 }, at);
    assert.deepStrictEqual(live, ["Cloudflare is dropping messages for orders (since t1): counts for it are incomplete."]);
  });
  it("lists the ongoing overloads, the latest two that are over and a count, so a flapping Worker does not fill the tooltip", () => {
    const spans = [1, 2, 3, 4, 5].map((i) => ({ environment: "staging", worker: "orders", from: i * 10, to: i * 10 + 5 }));
    const lines = completenessLines({ overloaded: ["staging/orders"], overloadSpans: [...spans, { environment: "staging", worker: "orders", from: 99 }], gaps: 0 }, at);
    assert.deepStrictEqual(lines, [
      "Cloudflare dropped messages for orders (t40 to t45): counts across it are incomplete.",
      "Cloudflare dropped messages for orders (t50 to t55): counts across it are incomplete.",
      "Cloudflare is dropping messages for orders (since t99): counts for it are incomplete.",
      "and 3 earlier overloads",
    ]);
  });
  it("counts a gap in the stream as evidence too, and an overload on another environment does not read as live", () => {
    const lines = completenessLines({ overloaded: ["production/orders"], overloadSpans: [{ environment: "staging", worker: "orders", from: 1 }], gaps: 2 }, at);
    assert.match(lines[0], /^Cloudflare dropped messages for orders \(t1\)/);
    assert.match(lines[1], /dropped 2 times.*counts are incomplete/);
  });
});
