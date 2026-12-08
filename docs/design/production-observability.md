# Design: production errors and traces (#223, #224)

| | |
|---|---|
| **Status** | Settled (4 December 2026): the maintainer answered section 6.2 (P1 to P12) and section 11 (questions 1 to 13) as recommended. Slices follow in section 10, one PR each, slice 3 first. |
| **Issues** | #223 (Production errors as problems) and #224 (Production request traces in the sequence overlay and timing diagram). One document, because both read the same stream. Builds on the sequence overlay (#143, `src/requestTraces.ts`, `src/requestTraceCore.ts`), the timing diagram (#218, `src/requestTimingCore.ts`), the deployment diagram's overlay point (`docs/design/deployment-diagram.md` 3.3) and the Environments view (`src/environmentsView.ts`). |
| **Pinned toolchain** | bynk v0.902.18 (`package.json` `bynkServerVersion`). |
| **Verified against** | The compiler source at tag `v0.902.18` (`bynk-lang/bynk`, commit `0b6d78c`, read-only), the Cloudflare documentation as searched on 4 December 2026, and this repository at `8f0ad17`. |

> **Slice 6 (#328), bynk v0.909.1.** bynk has since shipped the asks of section 12: an event time (`at`, F1, bynk-lang/bynk#5045), `tail_info` events for overload (F2, #5046), several Workers in one run (F4, #5048), the environment and script on `tail_started` (F3, #5047), `--events` and `--omit-text` (F6, #5050), `worker` and `member_context` on `request` (F7, #5051), and the deployed build and `trace_sample` on `tail_started` (F5 in part, F8, #5049 and #5052). The sections below keep what was true of v0.902.18 where it explains a decision and say, where it changed, what the code does now; each fact, finding and slice marks it. Section 13 says what slice 6 did and did not do.

## 1. Context, goals and what the research changed

A deployed handler that throws, or is slow, is found today by running **Bynk: Tail Deployed Logs** (`bynk.tailLogs`, `src/deploy.ts:289`), which opens a terminal running `bynk tail` in human format, and then finding the line by hand. `bynk tail --format json` (v0.869.0) and sampled request traces (v0.880.0) now give the extension structured events. #223 puts the exceptions at their `.bynk` lines. #224 puts sampled production requests where the local ones already are.

**Goals**

- G1. Show production exceptions at the `.bynk` line the driver mapped, with counts, without the extension re-deriving the mapping.
- G2. Show sampled production requests in the existing sequence overlay and timing diagram, beside local ones, and say which is which.
- G3. One streaming layer under both: one process lifecycle, one parser, one bounded memory policy.
- G4. **Privacy and cost first.** Streaming is off until asked for, visibly on while it runs, easy to stop, writes nothing to disk, and the extension never holds a credential.
- G5. Dependency-free cores with unit tests over recorded or fake streams, as the rest of the extension (`…Core.ts`). **No test contacts Cloudflare.**

**Out of scope**: reading Workers Logs or Logpush (history); alerting or notifications on error rates; anything that writes to Cloudflare or to the deploy lock; the web build (the feature runs a child process, so it is desktop-only, like the other `bynk.environments.*` commands); acting on a trace (revert and rollouts stay in #222).

Eight facts from the source change what the two issues expect. Each is cited in section 2; the upstream asks they lead to are in section 12.

1. **One `bynk tail` follows one Worker.** `pick_worker` refuses a project with several contexts unless `--context` names one (`bynk/src/tail.rs:101-111`). "For the environment's Workers" (#223) is therefore N processes, not one stream.
2. **Every `bynk tail` compiles the project into `.bynk/tail/` first, and deletes `.bynk/tail/workers/` before it does** (`tail.rs:561-569`, `workers.rs:353-366`). Several started at once share that directory. The `Rewriter` loads each source map **lazily, on first use, and again when it changes** (`bynk/src/logs.rs:299-304`), so a process that is already streaming reads its maps from the directory a later process deletes and rebuilds: its frames pass through unmapped while the rebuild runs, and are then mapped through the newer build. Starting the processes one after another does not fix that, only the start-up race. **Since v0.908.17** one run can follow several Workers (`--context a,b`, `--all`: one build, one `wrangler tail` each), which removes the need for a second process for a second Worker; but **a second run still wipes the first one's build directory** (`prepare_build_dir` is unchanged), so section 3.1 allows **one run per project**. I have not run two at once; this is read from the source.
3. **No event carried a time (until v0.908.12).** Wrangler's `eventTimestamp` was dropped, so "last seen 2 min ago" could only be the extension's receipt time. **Now** `log`, `exception` and `request` carry `at` (epoch milliseconds: the entry's own `timestamp`, else the message's `eventTimestamp`, else `null`), and slice 6 uses it (3.3, 3.4).
4. **Overload was silent (until v0.908.15).** Wrangler's overload message is a **tail message whose `event` is `{type: "overload", message}`**, not a top-level `{"type":"overload"}`, and Wrangler 4.170 also sends `overload-stop` when it ends. It became no event at all, so a count of "14 errors" could be an undercount nobody could detect. **Now** bynk writes it as `{"event":"tail_info","type":"overload"|"overload-stop","worker":…,"message"?:…,"at":…}`, and any type a later Wrangler adds is passed through as given.
5. **Only the route is redacted.** The route is the declared pattern, never the raw path (`tail.rs:192-243`, `bynk-cli.md:688-693`). An exception's `message` and a log's `text` are Worker-authored free text, passed through unchanged (`tail.rs:509-538`).
6. **The mapping uses the current checkout, not the deployed version** (`bynk-cli.md:672-673`). An exception from last week's deploy maps through today's source maps. Since v0.908.22 `tail_started` says whether the checkout's build is the last deploy's (`mapping`: `same`, `differs` or `unknown`, from the build identity `bynk deploy` records in the lock, #5049), and `log`, `exception` and `request` carry the deployed `version` when Wrangler reports one. The comparison is with the **last recorded** deploy, not with whatever is live (a deploy from another checkout, or a rollback, is not in the lock).
7. **A sampled trace's `request` event was a different shape from `log` and `exception`:** it had no `worker`, no `outcome`, no environment, and its `context` is the Worker directory name (`shop-orders`), not the dotted context (`tail.rs:75-85`, `bynk-cli.md:499-501`). Since v0.908.16 it also has `worker` (the same directory name) and `member_context` (the dotted context of the member that served it, from the trace line, so a Worker group says which member). `context` is kept for existing readers; the extension reads `worker` and `member_context`.
8. **The extension's route bucket does not fit a production route.** `routeShape` folds a *value-looking* segment to `:` (`requestTraceCore.ts`, `looksLikeValue`); a production route is already a pattern (`/orders/:id`). `GET /orders/1` (local) becomes `GET /orders/:`, and `GET /orders/:id` (production) stays `GET /orders/:id`, so `sameRouteShape` is false for the same route; and a local slug (`/users/alice`) is not value-looking at all. The compare in #224 would find nothing. Section 5.3 matches segment by segment.

Also, two of this repository's own facts matter for privacy and are easy to miss. **The Bynk language-model tool and chat participant read every diagnostic on a `.bynk` file** (`src/lmToolsCore.ts:118-147` and `:96-99`, `src/chatParticipant.ts:55-65`), so whatever a production Problems entry says can reach a model. And VS Code's `vscode.languages.getDiagnostics()` is readable by every installed extension. Section 6 (P4) decides what a Problems entry may say because of it.

## 2. What bynk provides, verified against v0.902.18

"Verified" means read in the source at the tag, with a file and line. **I did not run `bynk tail` against Cloudflare**, and no live capture exists: the compiler's own fixture says "There is no live capture; the shapes come from (#3788)" the Cloudflare types and Wrangler's source (`tail.rs:773-784`). Every example event below is from that recorded fixture (`bynk/src/fixtures/wrangler_tail.jsonl`), run through the parser by the compiler's own test (`tail.rs:904-947`). The issue threads of bynk-lang/bynk#3788, #3790 and #3787 are not readable from this session; the release notes, reference docs and source below stand in for them.

### 2.1 The command and its process shape

`bynk tail [PATH] [--context NAME] [--env NAME] [--format human|json] [-- <wrangler args>]` (`bynk/src/cli.rs:261-280`, `site/.../bynk-cli.md:651-667`). In `--format json`, stdout is **only** line-delimited JSON events; warnings go to stderr (`bynk-cli.md:675`, `tail.rs:652-659`).

| Fact | Source |
|---|---|
| Finds Wrangler (`wrangler` on `PATH`, or `npx` where allowed); exits 1 with "wrangler not found (run `bynk doctor --only deploy`)" | `tail.rs:547-559` |
| Builds into `<project>/.bynk/tail` with `schema_registry` off: **tailing never touches `bynk.schema.lock`** | `tail.rs:561-569` |
| The deployed name is `deployed_worker_name(env, worker)` (environment-qualified) | `tail.rs:579` |
| Spawns `wrangler tail <deployed> <extra args> --format json`, cwd the Worker's build directory, stdout and stderr piped | `tail.rs:581-588`, `tail_args` `:118-135` |
| Prints `bynk tail: tailing \`<name>\`…` to stderr, then the `tail_started` event to stdout | `tail.rs:599-620` |
| Installs a stop handler; on SIGINT/SIGTERM it kills Wrangler, waits, and exits with the signal's byte; otherwise exits with Wrangler's code | `tail.rs:591`, `:678-692` |
| After exit, drains the pumps for at most two seconds | `tail.rs:693-698` |
| Refuses a workspace root (a folder holding several projects) | `bynk/src/main.rs:1124` |
| Credentials: **none read by bynk**. Wrangler uses its own login or `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` from the environment it inherits | no credential code in `tail.rs`; section 6, P8 |

The stream is **not newline-delimited on the Wrangler side**: Wrangler writes each message as `JSON.stringify(data, null, 4)` across many lines (#4781, "604 lines for 4 requests", `tail.rs:341-344`, `:796-800`). bynk's `TailStream` reassembles values from chunks of any size and resynchronises after garbage (`tail.rs:345-429`). **bynk's own output is one compact JSON object per line** (`tail_event_line`, `:137-139`), so the extension's parser is line-based, like its dev-event parser (`src/devEvents.ts`).

### 2.2 The event schema

Events carry `"event"` as their tag, in snake_case (`#[serde(tag = "event", rename_all = "snake_case")]`, `tail.rs:46-98`). "Consumers should ignore unknown events and fields" (`bynk-cli.md:682-683`).

| `event` | Fields (all present unless marked) | When |
|---|---|---|
| `tail_started` | `worker`, `context`; `sampling_rate` (number), `status` (list), `method` (list) only when passed through | Once, first |
| `log` | `worker`, `context`, `outcome` (string or null), `method` (or null), `route` (or null), `status` (number or null), `level` (`info`, `warn`, `error`), `text` | Each Worker `console.*` line |
| `exception` | `worker`, `context`, `outcome`, `method`, `route`, `status`, `name` (or null), `message`, `frames` (list of strings) | Each uncaught or reported exception |
| `request` | `context`, `id`, `parent` (or null), `route`, `status`, `duration_ms`, `steps`, `truncated`, `fault` (or null) | Each **sampled** request (only for a Worker built with `trace_sample`) |

`outcome` takes Wrangler's values (`ok`, `exception`, `exceededCpu`, `unknown`; `tail.rs:781-784`). A request with no HTTP request (a queue batch, a scheduled run) has `method` and `route` null; a response that never completed has `status` null (`bynk-cli.md:691-693`). Which fields are `Option` is `tail.rs:60-98`; absent optional fields are serialised as `null` for `log` and `exception` (the recorded line shows `"status":null`) and omitted only on `tail_started`.

Real events, from the recorded fixture and the compiler's own test (`tail.rs:912-946`), exactly as bynk prints them:

```json
{"event":"exception","worker":"shop-orders","context":"shop.orders","outcome":"exception","method":"POST","route":"/orders/:id","status":500,"name":"Error","message":"boom","frames":["at http_POST (/p/src/a.bynk:10:1)","at index.js:9:9"]}
{"event":"log","worker":"shop-orders","context":"shop.orders","outcome":"exceededCpu","method":"GET","route":"/orders/:id","status":null,"level":"warn","text":"slow"}
{"event":"request","context":"shop-orders","id":"5d5e","parent":null,"route":"POST /orders/:id","status":500,"duration_ms":12.5,"steps":[{"kind":"call","target":"shop.payment.authorise","span":{"file":"src/shop/orders.bynk","line":23,"col":14},"start_ms":1.0,"ms":3.1,"outcome":"fault","request":"9a41"}],"truncated":false,"fault":{"message":"Error: boom","frames":["at http_POST (/p/src/a.bynk:10:1)"]}}
```

Three things to read off these lines. The `exception` route is the bare pattern (`/orders/:id`) while the `request` route is `METHOD pattern` (`POST /orders/:id`). The `request` event's `context` is `shop-orders`, the Worker directory, where the `log` and `exception` events say `shop.orders`. And the same fixture's raw input, whose URL was `https://shop.example.com/orders/42?private=1`, produced none of `42` or `private` (`tail.rs:927-933`).

### 2.3 The frame-to-`.bynk` mapping

`frames` is every line of the exception's `stack` after the first, each passed through the `Rewriter` (`tail.rs:524-526`); the first line becomes `name: message` (`:509-523`). The rewriter reads the emitter's source maps in `.bynk/tail/workers/<worker>/` (`handlers.ts.map` in the test, `:894-897`) and turns `handlers.ts:2:1` into `/p/src/a.bynk:10:1`; a frame that names the deployed bundle (`index.js:9:9`) or a module with no map passes through unchanged (`tail.rs:1-11`, `:917`). Consequences for the extension:

- A frame is a **string**. The existing `parseFrameLocation` (`requestTraceCore.ts`) reads `at f (path.bynk:L:C)`; it already covers both forms, and the compiler's own test pins `at http_POST (/p/src/a.bynk:10:1)`.
- The path in the test is **absolute** (`/p/src/a.bynk`, the source map's recorded source), whereas a `request` step's `span.file` is project-relative (`src/shop/orders.bynk`). Because `bynk tail` compiles locally, an absolute path is normally this machine's own path inside the workspace, and most frames resolve; a path outside the workspace (an event from a different checkout, a hand-made stream, a hostile one) must still be refused, not opened (section 7).
- `frames` may contain lines that are not frames, because every line after the first is kept. A parser that finds no `.bynk` location in any line yields an exception that is shown but placed nowhere.
- The mapping is by the **current checkout** (fact 6). Section 4.4 says what the UI does about that.

### 2.4 The trace event shape

A `request` event is "exactly the shape of `bynk dev --trace-events`'s `request` event" (`tail.rs:71-74`): `TraceStep` has `kind` (`capability`, `call`, `agent`), `target`, `span` (`{file,line,col}` or null), `start_ms` (optional, absent from an older runtime), `ms`, `outcome` (`ok`, `fault`, `pending`), and `request` (a `call` step's callee id) (`bynk/src/trace.rs:17-50`). `fault` is `{message, frames}` with frames mapped, built from the Worker's raw stack (`trace.rs:85-92`, `tail.rs:462-465`). Steps carry no argument values; at most 200 are kept (`bynk-cli.md:509-511`).

What differs for a deployed Worker (`bynk-cli.md:495-507`):

- `route` is `<METHOD> <declared pattern>`, `(unmatched)` when no `from http` route matches, and `POST /_bynk/call/<service>` for a call from another Worker (`tail.rs:307-318`).
- **The Worker itself prints the raw path** in the trace line, "as the platform's own request log does" (`bynk-cli.md:504-505`). bynk rewrites it to the pattern on the way out, but the raw path is in the Cloudflare-side log line (P2).
- A request that crosses Workers produces one event per Worker, joined by `parent` and the step's `request` id (`trace.rs:46-50`). Joining needs both Workers watched (5.4).

### 2.5 How sampling is enabled, per environment

Sampling is a **deploy-time build option, not a runtime switch** (`bynk-project/src/trace_sample.rs:1-12`):

```toml
[deploy.environments.staging]
trace_sample = 0.01
```

`trace_sample` is a number from 0 to 1, off by default, and any other key in the table is an error (`manifest.md:783-800`, `trace_sample.rs:15-72`). `bynk deploy --env <env>` builds that environment's Workers with the recorder (`workers.rs:53`, `:103`, `:167-170`); another environment is unaffected. An unsampled request pays "a random draw and a branch: about 0.3 µs"; a sampled one about 4.5 µs plus one `console.log` line of a few hundred bytes, "which counts against Workers Logs" (`bynk-cli.md:513-519`; the compiler's own figures, measured in a Node harness, not on `workerd`).

What the extension can know about it:

| Question | Source | Verdict |
|---|---|---|
| What rate does the manifest ask for this environment? | `bynk.toml` `[deploy.environments.<env>] trace_sample` | Readable now |
| What rate would the next deploy use? | `bynk deploy --dry-run --format json`, top-level `trace_sample`, present only above zero (`model.rs:96-99`, `:1426-1428`, `run.rs:79-90`); parsed already as `traceSample` (`src/deployPlan.ts:155-156`, `:357-359`) | Readable, but costs a build and Wrangler bundling (deployment-diagram 2.1) |
| Is the **deployed** Worker built with it? | Not recorded in `bynk.deploy.lock` (as far as I can find); known only by a `request` event arriving | **Not knowable without traffic** |
| What fraction is actually sampled in production? | Not reported | Not available |

So the display says "configured: 1% (from `bynk.toml`)" and, separately, "seen: N sampled requests in this session", never "tracing is on".

### 2.6 What Wrangler and Cloudflare do (documentation, not bynk)

From the Cloudflare documentation, searched 4 December 2026:

- Real-time logs can enter **sampling mode** under high traffic: "some of your messages to be dropped and a warning to appear"; after adding a filter, "it may take up to 1 minute for a tail to exit sampling mode".
- **A maximum of 10 clients can view a Worker's logs at one time**, "a combination of either dashboard sessions or `wrangler tail` calls".
- Real-time logs "does not store Workers Logs". A log line per request is capped at 256 KB; beyond that "the system does not record additional context for that request in logs, tail logs, or Tail Workers".
- `wrangler tail` filters: `--status ok|error|canceled`, `--method`, `--header`, `--sampling-rate`, `--search`, `--ip`, `--version-id`.
- Workers Logs (a separate, stored product) lists 200,000 events a day, 3 days retention (Free) and 20 million a month included, 7 days (Paid), and says Observability pricing applies **from 1 December 2026**; the page I read still showed the earlier table, so the figures need rechecking before they are quoted to a user.

### 2.7 What bynk lacks

Each is a FINDING in section 12, not something this design guesses.

| Need | State at v0.902.18 | State at v0.909.1 | Section 12 |
|---|---|---|---|
| An event time | Absent from every event | `at` on `log`, `exception`, `request` and `tail_info` (#5045) | F1 |
| An overload / dropped-messages signal | Silent | `tail_info` `overload` and `overload-stop` (#5046) | F2 |
| The environment, and the account, on events | Absent; the extension tags by process | `environment`, `script` and, when `CLOUDFLARE_ACCOUNT_ID` is set, `account` on `tail_started` (#5047) | F3 |
| One stream for several Workers | One Worker per process; a shared build directory that a later run wipes under an earlier one | `--context a,b` and `--all`, a `tail_started` per Worker and a `tail_ended` when one ends (#5048); **a second run still wipes the first's build directory** | F4 |
| The Worker version that threw | Absent; mapping uses the checkout | `version` on events when Wrangler reports it, and `mapping` on `tail_started` (#5049) | F5 |
| Event-type filtering (so `log` text need not be emitted at all) | None | `--events` and `--omit-text` (#5050) | F6 |
| A consistent `context` on `request` | Directory name vs dotted name | `worker` and `member_context` (#5051) | F7 |
| Whether the deployed Worker has sampling built in | Not in the lock | `trace_sample` on `tail_started`, from the lock (#5052) | F8 |

## 3. The shared streaming layer

New modules, dependency-free where they can be (the names follow the repository's `…Core.ts` split):

| Module | Role | `vscode`? |
|---|---|---|
| `src/tailEventsCore.ts` | Parse one stdout line into a typed `TailEvent` (total: a field it does not know is dropped, a malformed line is `undefined`), `tail_started` handling, event normalisation (3.4) | No |
| `src/tailStreamCore.ts` | Line framing with a byte cap, the bounded ingest queue, back-pressure counters, the reconnect schedule, the session state machine | No |
| `src/tailSession.ts` | One `bynk tail` child per (environment, Worker): spawn, stop, stderr handling; uses `spawnTree` and `killTree` (`src/proc.ts`) | Yes |
| `src/tailHub.ts` | Owns the sessions, the process cap, the idle timer, the stores, the status bar item; the one place that starts and stops | Yes |

The dev-event pipeline is the model: `parseDevEvent` (`src/devEvents.ts`) is total and returns `undefined` for anything else, `recordRequestTrace` feeds the store (`src/requestTraces.ts`). The tail layer adds a source to that, never a second store implementation.

### 3.1 Process lifecycle

```
start(env, workers, mode)  ── consent (6, P1) ──▶ one run for all the chosen Workers, spawned at once:
    spawnTree(bynkPath, ["tail", root, "--env", env, "--context", "a,b", "--format", "json",
                         "--events", "exception,request,tail_info", ("--omit-text",) "--", ...allowlistedArgs])
    (no waiting for `tail_started`: there is one per Worker; a project already watched is refused)
stop(env | all)  ── killTree(child) ──▶ clear that environment's data (3.5)
```

- **One process per project.** A project's chosen Workers are one `bynk tail --context a,b` run (one build, one `wrangler tail` per Worker, each with its own `tail_started`, and a `tail_ended` when one ends while the others carry on). A Worker group is one Worker (`--context` takes the group's key, or its dasherised name, `cli.rs:272-274`), and a member is turned into its group; the extension uses `readWorkerGroups` and `workerScopes` exactly as `tail()` does today (`src/deploy.ts:298-311`). The picker takes any number of Workers.
- **One run per project, and why.** Every run deletes and rebuilds `.bynk/tail/workers/` before it streams, and a running one reads its source maps from there lazily (fact 2). A second run on the same project therefore degrades the first one's frame mapping (and a reconnect, 3.3, is a second run on its own: the old process has ended, so only its gap is affected). bynk-lang/bynk#5048 answered with **one run for several Workers**, not a build directory per run, so the extension starts one run per project and **refuses a second**, whatever its environment ("this project is already being watched"), instead of the first draft's start-one-after-another and "frames may be unmapped" message, which the code never had and no longer needs (the maintainer's decision on this note's earlier correction: keep the note in line with the code). Two projects are two runs and do not interact. Starting a project's watch while its first run is still compiling is refused for the same reason. A project is therefore watched in **one environment at a time**, on a `bynk` before v0.915.0.

  **From bynk-lang/bynk#5112** each run builds into its own `.bynk/tail/run-<pid>-<n>/`, which the run removes when it ends, so a second run no longer touches the first one's maps. The hub keys a watch by project **and** environment whatever the `bynk` (the check of `bynk --version` is made again at every start, and an entry made under one answer must be found under the other); with a new enough `bynk` it refuses only a second run of the **same** environment: it would read the same Workers twice (duplicate events) and take another of each one's 10 live-log slots (2.6). Whether to allow it is decided from `bynk --version`, against v0.915.0 (the version `main` had reached, not the first release with #5112: a threshold above every release that may carry it is safe whichever is cut) (`runsMayOverlap`, as `chooseTraceEvents` decides `--trace-events`): an older or unreadable version keeps the one-run-per-project rule above, and `bynkServerMinVersion` is not raised for it. A `bynk` built from `main` between the change and the release reports an older version and keeps the rule, which is the safe side.
- **`maxWorkers` is a resource guard, not a bynk limit.** `bynk.production.maxWorkers` (default 8, 1 to 32) bounds the Workers one watch names: each is a `wrangler tail` child and one of that Worker's 10 live-log slots (2.6). bynk imposes no limit of its own; the number is the extension's, to keep one command from starting dozens of processes, and a user who needs more raises it.
- **Arguments are an allow-list.** The extension builds `--context` (a list of names, no comma, no leading `-`), `--events` (from `log`, `exception`, `request`, `tail_info`: it asks for `exception,request,tail_info`, never `log`), `--omit-text` (when `bynk.production.messages` is `hidden`), and `--status` (from `error`, `ok`, `canceled`), `--method` (from the HTTP verbs) and `--sampling-rate` (a number from 0 to 1) from settings, never free text, so a setting cannot carry a header filter, an IP, a search string or a secret into the command line, and the extension's own arguments are visible in one function. `--format`, `--events` and `--omit-text` are bynk's, never passed through. **Fail closed:** a `bynk` that does not know `--events` or `--omit-text` (older than v0.908.14) exits before `tail_started` with clap's "unexpected argument"; the session says "needs a newer bynk" and does not retry or run without the flags, because that would let log text and every event kind through.
- **One process per Worker, shared by both features, unfiltered by default.** Watching errors and traces for the same Worker is one process, filtered locally: errors are the `exception` events. It is unfiltered because a sampled request that succeeded has `status` 200 (`--status error` would hide it), and because Wrangler's `--status` filters by the request's **outcome**, so an exception a handler reported in a request that ended `ok` is hidden by it. **I have not verified that behaviour**; if it holds, an errors-only filter would make the error count depend on an unrelated setting. Why one process: the 10-viewer limit per Worker (2.6). **Changing the filter restarts the process** (a rebuild, fact 2, and a gap shown as in 3.3), so it is a setting applied at the next start, never a mid-watch switch; adding a traces watch to a running errors-only watch asks to restart it.
- **Stopping.** `killTree` sends SIGTERM to the process group (`src/proc.ts`), which `bynk tail` traps, killing Wrangler and waiting (`tail.rs:678-692`). **On Windows there is no SIGTERM:** `killTree` runs `taskkill /T /F` (`src/procCore.ts:30-38`), so bynk's stop handler never runs and nothing is drained; the data is in the extension's memory, so that costs nothing here, but it should not be assumed otherwise. The wait of up to 3 s and the escalation to `SIGKILL` are **not in `killTree` today**: they are new code in `tailSession.ts`. The status bar clears only when the child has exited. Stop on: the command, the status bar menu, the idle timer, window close or reload, `deactivate`, removal of the workspace folder, and `bynk` being replaced by the toolchain installer.
- **Where it runs.** Desktop, local folders, trusted workspace only (the extension does not run in Restricted Mode, `package.json` `untrustedWorkspaces.supported: false`); not offered in a virtual workspace.

### 3.2 Back-pressure and memory bounds

A pipe nobody reads fills and blocks the child; `spawnTree` always drains it (`src/proc.ts`). The bounds apply after that.

| What | Bound | On breach |
|---|---|---|
| One stdout line | 512 KiB (Cloudflare caps a request's log data at 256 KB, 2.6) | Line dropped; a counter says "1 oversized event dropped" |
| Ingest queue per process | 1,000 events | Oldest `log` events first, then oldest others; counter |
| Work per tick | Parse and apply in batches at most every 250 ms, at most 200 events | The rest waits in the queue |
| `log` events | **Not requested** (`--events` leaves them out, so their text never crosses the pipe); one that arrives anyway is **parsed for a level, then discarded**: never queued past the parser, never stored (P5) | n/a |
| stderr | A ring of the last 20 lines of at most 300 characters each, in memory | Oldest dropped |
| Error groups (4.1) | 200 groups; 5 recent occurrences each; message at most 300 characters, 30 frames of at most 300 characters | Least recently seen group evicted; counter |
| Count history | 60 one-minute buckets per group | Rolls |
| Production traces (5.1) | 10 per route, 50 routes, **and a total of 8 MiB estimated** (the dev store keeps 20 per route and 100 routes, `MAX_TRACES_PER_HANDLER`, `MAX_TRACED_HANDLERS`) | Oldest evicted first |
| Processes | One `bynk tail` per project; at most `bynk.production.maxWorkers` Workers (default 8, up to 32) in it (see 3.1) | A second run on a project, or more Workers than the setting, is refused; the message says why |

The counters are one line in the status bar tooltip ("dropped: 12 oversized, 340 over the queue"). They are **dropped locally**, distinct from messages Cloudflare dropped upstream, which Cloudflare reports with an overload message (`tail_info`, 3.3) and the status bar's tooltip says so.

### 3.3 Reconnection

A `bynk tail` can end because the user stopped it, Wrangler's session ended, the network dropped, or credentials are missing. The extension cannot tell them apart from the exit code alone (it passes through Wrangler's, `tail.rs:684-686`), and I did not find a documented list of Wrangler's tail exit codes.

- **Before `tail_started`:** it did not start. Show the last stderr lines (in memory, 3.2) and do **not** retry automatically. If the text mentions `CLOUDFLARE_API_TOKEN` or `CLOUDFLARE_ACCOUNT_ID`, use the existing credential message (`src/revertCore.ts:156`, `:184`) rather than a second wording. **Login:** today's `tail()` runs `bynk tail` in a terminal because Wrangler may ask the user to log in (`src/deploy.ts:285-287`), and a `spawnTree` child has stdin ignored and no terminal, so it cannot complete one. A start that fails before `tail_started`, whatever the stderr says (its wording for "not logged in" is not something I could read, so slice 1 records it from a real run and treats it as a hint only), offers **Open in a terminal**, which runs `bynk.tailLogs` for the same environment and Worker (the human-readable terminal tail, where `wrangler login` can run), and says that the watch can be started again afterwards. The extension does not run `wrangler login` itself and never handles the login.
- **After `tail_started`, unexpected exit:** retry with backoff 2, 4, 8, 16, 30 s (with jitter), at most 5 attempts (one per delay; the first draft also listed 60 s, which no attempt could reach), resetting after 10 minutes of stream. A retry that ends before `tail_started` uses up an attempt and backs off like any other drop; only the very first start that fails before `tail_started` is never retried. The status bar says "reconnecting (2 of 5)". Each retry rebuilds (fact 2) and starts the whole run again, so every Worker of it gets a new `tail_started`; the old process has ended, so nothing reads the maps being rebuilt.
- **The gap is shown, never filled.** A reconnect records "disconnected from 14:02:11 to 14:02:58" on that run; the tooltip says the counts are incomplete across the gap (a gap is evidence, not a caveat). There is no replay of what was missed. **What a reconnect sends twice is dropped, by event time (F1):** after a drop, an event whose `at` is no later than the latest seen before it, and whose key (a request's id; an exception's time, Worker, name, route, method, status and top frame) was seen, is a replay and is not counted. Anything later, anything not seen before, anything before the first drop, and anything with no usable `at` is kept: two exceptions that share a millisecond, route and frame are both counted unless a drop lies between them. Whether `wrangler tail` ever replays is not documented, so this is a guard, not an observed need.
- **Overload is evidence, not a standing caveat.** A `tail_info` `overload` opens a span for that Worker (from its `at`) and `overload-stop` closes it; the tooltip says "Cloudflare dropped messages for orders (14:02 to 14:05): counts across it are incomplete" and, with none and no gap, "Cloudflare has reported no overload; counts are what the stream delivered". A notice says so once per episode. Only `overload` and `overload-stop` are acted on; a type the extension does not know is ignored, and the message text is never read (P5). The first draft's "Counts may be incomplete" in the consent text and tooltip is gone.
- **Stop wins.** A stop during backoff cancels the timer.

### 3.4 Normalising events

`tailEventsCore.ts` turns an `exception` into the record the stores hold, in one place:

- **Time.** `at` is the event's own time (epoch milliseconds) when it is an integer from 2020 to ten minutes after the extension's clock (allowing for skew), else `null`; the extension's clock when the line was read is the fallback. Batches are applied **in the order things happened** (`at`, else receipt), so Workers of one run that interleave still age and bucket correctly: an exception counts in the minute it happened, and a group's first and last seen are the earliest and latest `at`. `RequestTrace.receivedAt` keeps its name but holds when it happened.
- `environment` is the process's; since #5047 `tail_started` also says it, with the deployed `script`, and the tooltip names both. The Cloudflare `account` it carries (only when `CLOUDFLARE_ACCOUNT_ID` is set) is **not read**: nothing here needs it, and P8 says the extension shows no credential-adjacent value.
- `worker` is read from the event (a `request` has it since #5051) and is what a trace is attributed to; a request that does not say is attributed to the run's only Worker, and **dropped** when the run has several (never guessed). `member_context` is the dotted context of the member that served it; `context` keeps the directory name the trace keys are built from.
- `route` for `request` is split into method and pattern; for `exception` the method is a separate field and `route` is the pattern.
- The message is **redacted and truncated before anything else sees it** (P4, P6). Raw text lives only inside the parser function's local variables.

### 3.5 Several environments, and clearing

Sessions and data are keyed by environment name. Two environments can be watched at once **in two projects** (each a run, 3.1), or in one project with bynk v0.915.0 or later (3.1); every record carries its environment and every view says which. **Stop** is per environment or all, and **clears that environment's data**: error groups, Problems entries, code lenses and production traces, in the same turn the child exits, so "stopped" and "gone" are not two states. A reconnect does not clear. The data is also cleared at window close, which is free because it is in memory (P5).

## 4. #223: production errors as problems

### 4.1 Grouping and the record

An exception's **group key** is `(environment, worker, name, top .bynk frame (file:line), normalised message)`. The top frame is the first of `frames` that `parseFrameLocation` places in a `.bynk` file; an exception with none is a group of its own, keyed by name and normalised message, with **no Problems entry and no lens** (nothing to put it on), shown only in the tree under "No `.bynk` frame". The normalised message replaces digit runs, UUIDs and quoted strings with placeholders, so "order 4417 not found" and "order 9 not found" are one group.

Each group holds: the count, the 60-bucket history, the first and last seen (receipt time), up to five recent occurrences (redacted message, frames, route and method, status, outcome), and the environment and Worker. Nothing else. A request body, header or query string is not in the event and cannot be held (P2). A `log` event is not held at all (P5).

### 4.2 Where it shows

- **Problems.** One diagnostic per group at the top `.bynk` frame's line, `source` "bynk production", severity **Warning**, `code` `bynk.production.exception` as a plain string (not a link). The message is "`Error` × 14 in the last hour, last seen 2 min ago (staging)". Whether it may carry the exception's message is P4; the recommendation is that it does not. The range is the whole line (the frame has a column, but a diagnostic on one character is hard to find). It lives in its own `DiagnosticCollection` (`bynk-production`), so it never mixes with the compiler's or the dev server's (`bynk-dev`, `src/devServer.ts:151`), and `clear()` is exact.
- **Code lens.** Over the handler containing the line: "⚠ 14 production errors (staging)". Shown only while a watch is live, and gone on Stop. Click opens the group in the tree. The handler range comes from document symbols the extension already asks for; when it cannot find one, it uses the line.
- **Sidebar tree.** A **Production Errors** node under the existing Bynk view container (the Environments view is where the entry is, `package.json` view `bynk.environments`), with environment → Worker → group → occurrence. An occurrence shows the redacted message and the frames; a frame in the workspace opens its file at the line, others are plain text (section 7). A node's `description` reads "14 · 2 min ago".
- **Status bar.** One item (3.1, 4.3) for the whole feature, not one per feature.
- **Notifications.** None on arrival. A new group appearing does not pop up (an error storm would be a notification storm); the status bar's count changes and the tree updates.

### 4.3 Status bar, start and stop

`$(broadcast) Production: staging · 2 Workers · 14 errors`, with a `warning` background only for "reconnecting" or "dropped events". It is created when the first session starts and disposed when the last stops, so **its presence is the answer to "is this streaming?"**. Click opens a quick pick: Stop all, Stop one environment, Show Production Errors, Show Streaming Status (the counters of 3.2, the gaps of 3.3). The tooltip says in a sentence what is being read and that nothing is saved ("Reading exceptions and sampled request traces from staging through `bynk tail`; kept in memory only; stops after 60 minutes idle").

Commands: **Bynk: Watch Production Errors…** (pick environment, then Workers; the environment picker is `pickEnvironment` with `recordedOnly`, as `tail()` uses), **Bynk: Stop Watching Production**. **Bynk: Watch Production Traces…** is #224's entry (5.2) and goes through the same hub.

### 4.4 Stale mapping, and the editor's own edits

The mapping is the checkout's at the moment the process **built** (fact 6, 2.3). Two consequences, both stated in the UI rather than hidden:

- A Problems entry says "line as of the build at 14:02" in its tooltip (the diagnostic's `message` stays short). Diagnostics do not move when the file is edited; the extension does not try to track them. When a document with a production diagnostic is edited, its entries are re-set to severity **Information** (not Hint: VS Code does not list Hint diagnostics in the Problems panel, so they would vanish from it) with the message "… (this file has changed since the watch started)", so they stay listed and stop reading as a current claim.
- The deployed Worker may be older than the checkout (F5). `bynk tail` now compares the build it maps through with the identity `bynk deploy` recorded for the last deploy of that Worker and environment, and says `mapping`: `same`, `differs` or `unknown`. The extension claims only what it is told: `differs` gets a notice and a tooltip line ("not the build last deployed"), `same` and `unknown` say nothing new, and the watch's first message keeps "Lines are mapped through the code in your working copy, which may differ from what is deployed", because `same` is only "the last deploy recorded in the lock", not "what is live".

### 4.5 Filters as settings

`bynk.production.status` (`all` by default; `error` is an opt-in that reduces what leaves Cloudflare but counts only requests whose outcome Wrangler calls an error, so it can miss a reported exception in a request that ended `ok`, and traces need `all`; changing it restarts the watch, 3.1), `bynk.production.method` (list of verbs, empty by default), `bynk.production.samplingRate` (number, empty by default; a note says it drops messages and makes counts undercounts). Nothing else is passed.

## 5. #224: production request traces

### 5.1 One store, two sources

The in-memory `TraceStore` stays the one implementation. Two instances exist, `dev` and `production`, behind one query function, so:

- a flood of production traffic cannot evict the local traces a developer is debugging (the dev store is bounded separately);
- **Stop clears exactly the production instance** (3.5);
- `RequestTrace` gains `source: { kind: "dev" } | { kind: "production"; environment: string; worker: string }`, set by the parser, never read from the event;
- **ids are source-qualified.** A request id is four hex characters in the recorded fixture (`5d5e`), so a dev id and a production id, or ids from two Workers, can collide. Today `timingSource`, `timingChoices`, `byId` and the page's picker look up by the bare id (`src/requestTraces.ts:90-114`). Every page message and lookup carries a `traceKey` (`dev:<id>`, or `prod:<environment>:<worker>:<id>`), the page treats it as opaque, and the stores are queried by it; a bare id is only ever the `parent` or `request` field read from an event, resolved **within the same source, environment and Worker's call graph**;
- the production instance has the tighter bounds of 3.2.

`recordRequestTrace` (`src/requestTraces.ts:29`) becomes `recordRequestTrace(trace, root, source)`; the dev path passes `{kind:"dev"}`. The page-facing `TraceView` carries `source` so a row can say it.

### 5.2 Watching, and the entry point

**Watch Production Traces…** runs the 3.1 start for an environment. Before it starts, it shows the configured rate (2.5, from `bynk.toml`) and says, if it is zero or absent, "No sampling is configured for staging, so no request traces will arrive. Exceptions still will." with a **Open bynk.toml** button that reveals the `[deploy.environments.<env>]` table (a lexical scan of the workspace's own `bynk.toml`, like `workerGroups.ts`; never a path outside the workspace). The extension does **not** edit the manifest and does **not** deploy: sampling takes effect at the next `bynk deploy --env`, and the message says so.

### 5.3 The picker, the source filter and Compare

- **Picker.** `timingChoices` (`src/requestTraces.ts:105`) lists the traces of one route and Worker; it gains a leading source: "production (staging) · POST /orders/:id · 500 · 12 ms · 14:02:11", with the time being the receipt time. The sequence diagram's picker adds the same. Both gain a **Source** filter with **Local**, one entry per watched environment, and **All**, defaulting to what is selected today so existing behaviour does not change.
- **Compare** (`buildComparison`, `src/requestTimingCore.ts`). Comparing a production request with a local one of the same route needs `sameRouteShape` to say they match. Fact 8 makes it false today; `routeShape` alone cannot fix it: a local `GET /users/alice` or `GET /orders/abc` does not look like a value, keeps its literal segment, and would still not match the production `GET /users/:name`. So the comparison of a production trace with a local one matches **segment by segment**: a production `:name` segment matches any one local segment, a `*rest` segment matches the rest, other segments match literally and method must be equal (the same rule `bynk`'s own `match_rank` uses, `tail.rs:247-265`). A local trace is matched against the production pattern, never the reverse, and two production traces match by their identical pattern. The existing `routeShape` bucket (used for the store key and local-to-local) keeps its behaviour, plus folding a `:`/`*` segment to `:` so a production route's bucket is stable. The production route `(unmatched)` is its own shape and never compares with a local route. The `context` match uses the Worker directory name on both sides (2.4). Tests pin `GET /orders/1`, `GET /users/alice` and `GET /files/a/b/c` against `GET /orders/:id`, `GET /users/:name` and `GET /files/*key`, and a non-match (`GET /orders/1/extra`).
- **A caveat on the page.** A production duration includes things a local one does not (cold starts, the network, a different CPU), so a comparison says "production measured on Cloudflare, local on your machine; the difference is not only your code". The page already carries a truthful-timing note (`TIMING_NOTE`, `requestTimingCore.ts:28`); this adds a line to it for a cross-source compare, and to every export of a production trace (an export header, "production sample, staging").
- **`start_ms`.** The extension does not read `start_ms` yet (`grep` finds none in `src/`), so the timing diagram lays steps one after another; a production trace's overlapping steps would draw as sequential. That is the existing timing diagram's gap (#218's note, bynk-lang/bynk#3787), not this feature's, but production traces make it more visible; it is listed in section 10 as an independent slice.

### 5.4 Joining across Workers

A request that calls another Worker is two events from two processes, joined by `parent` and the step's `request` id (`trace.rs:46-50`). The join works when both Workers are watched, **and never crosses sources or environments** (a production `request` id is never looked up in the dev store, nor in another environment's); otherwise the step shows "callee not watched". The picker's **Watch…** offers the callee's Worker. The store joins by id as `TraceStore.byId` does (`requestTraceCore.ts`), with the id's lifetime bounded by the eviction policy.

### 5.5 Sample rate

The page shows "sampling configured: 1% (staging, from `bynk.toml`)" and "seen this session: 31 sampled requests", never a percentage the extension computed from arrivals (it does not know the request count). A link opens the manifest table (5.2). Where `tail_started` reports `trace_sample` (the lock's record of the last deploy, #5052), the line says "sampling deployed at 1% (recorded at the last deploy)" and, if `bynk.toml` now differs, what the next deploy will use. A lock that records none looks like one that does not say, so **no `trace_sample` is never shown as "off"**: the line falls back to the configured-and-seen wording. If the plan's `trace_sample` is already loaded for the deployment diagram (`ContextPlan`'s plan-level `traceSample`), the display uses it too ("next deploy: 1%") but never runs a plan for it.

## 6. Privacy and cost

This section holds the decisions that need an answer first. Each has a recommendation; the document's other sections are written as if the recommendation holds, and say where they would change.

### 6.1 What leaves Cloudflare, what is read, what is kept

| Stage | Contents | Where |
|---|---|---|
| Cloudflare to Wrangler | The tail message: request URL **with its query string**, headers and the `cf` object (the recorded fixture shows `cf.colo`), `logs` (every `console.*` line), `exceptions` (name, message, stack) | Wrangler's process memory on the developer's machine, over Cloudflare's tail connection |
| Wrangler to `bynk tail` | The same, as JSON on a pipe | `bynk`'s memory |
| `bynk tail` to the extension | One of four events (2.2). **Headers, body and query are read by nothing** ("Nothing from the request's headers or body is read", `bynk-cli.md:688`); the route is the declared pattern. **Not redacted:** `log.text`, `exception.message`, `frames` text, `fault.message` | The extension host's memory |
| In the extension | The records of 3.4 only, held per 3.2 | Memory; nothing on disk by default (P5) |
| To other extensions and tools | Problems entries, code lens text and tree text | Readable by any extension (`getDiagnostics`) and by the Bynk language-model tool and chat participant (section 1); P4 |

The tail messages exist on the developer's machine only because the developer ran a tail. The extension adds no network destination: it talks to a local child process, and the extension has no telemetry (a search of `src/` for it finds none). The one external party is Cloudflare, through Wrangler, as with the terminal tail today.

### 6.2 Decisions for the maintainer

**Decided 4 December 2026: all as recommended (P1 to P12). The privacy rules are binding on every slice.**

**P1. Streaming is explicit, and each start says what it will do.** Recommend: every start shows a modal naming the environment, the Workers, "reads exceptions and sampled request traces through `bynk tail`; keeps them in memory only; stops after 60 minutes", with **Watch** and **Cancel**. A setting `bynk.production.confirmStart` (default true) lets a user skip it. Never started by opening a project, by a setting, or by another command.

**P2. Request data is never shown or kept beyond what the events carry.** The extension reads the four event types and nothing from headers, bodies or queries (bynk reads none either, 6.1). The route is the pattern. Recommend adding a **parser test that a recorded line with a header, a query string and a body-like field produces a record without them**, to hold the line if bynk ever adds a field. Accept that the *raw path* is in the Cloudflare-side trace line of a sampled request (2.4); the extension never sees it.

**P3. Volume.** Recommend: the stream is unfiltered by default (traces need it, and Wrangler's `--status` may hide an exception reported in a request that ended `ok`; 3.1); `bynk.production.status = error` is an opt-in for an errors-only watch, documented as possibly undercounting; no `--sampling-rate` by default (it makes counts undercount). The extension does not read `log` events beyond the level.

**P4. What a Problems entry and a code lens may say.** Because the entry is readable by every extension and by the Bynk LM tool (section 1), recommend: **the diagnostic message and the lens carry only the exception name, the count and the age**, where the name is **the exception's `name` only if it is identifier-shaped (`/^[A-Za-z_$][\w$]{0,63}$/`) and otherwise `Error`**, because `err.name` is Worker-authored text exactly as `message` is and can echo request input (fact 5) ("`Error` × 14, last 2 min ago (staging)"), **never the message text or any frame text beyond the location**. The redacted message appears only in the sidebar tree and a detail view, inside the extension's own UI. Alternative: include the redacted message, accepting that a model and other extensions can read it. The recommendation costs a click.

**P5. Nothing is written to disk by default.**
- Events, groups and traces live in memory (3.2) and are cleared on Stop and at window close.
- `log` events are never stored (P3, 3.2).
- No `OutputChannel` receives event content. **Verified (slice 1, #319's CI run, 4 December 2026): VS Code writes an output channel's content to the session's log folder.** The host test wrote a probe line to a channel and found it in `<logs>/window1/exthost/output_logging_*/<n>-<name>.log`, so this rule is required, not cautious: anything appended to a channel is on disk. Lifecycle messages (started, stopped, reconnecting, counters) go to the status bar and a notification; stderr's last lines are kept in memory and shown, only on a failed start and only on request, in a modal message (not an untitled document, which hot exit can back up to disk). The same test asserts that a marker in an exception's message and in a log's text never reaches any file under that folder or the workspace.
- **Not covered by this guarantee:** `bynk tail` writes its build to `<project>/.bynk/tail/` (`tail.rs:561`, gitignored by `prepare_build_dir`, `workers.rs:356-359`). That is compiled project code, not event data.
- No export of error groups. Exporting a production trace from the timing page carries a "production sample" header (5.3) and contains only what a dev export does.
Optional later (not designed): "Save this occurrence…" as an explicit user action. Recommend not building it.

**P6. Redaction of messages and names.** The `name` is treated as the message is: stored only after the identifier test of P4 (otherwise redacted and truncated like a message, and shown in the tree only). The route is redacted by bynk; message text is not (fact 5). Recommend, in the extension and applied before anything is stored: strip control characters; truncate to 300 characters; replace email-shaped strings, runs of 6 or more digits, UUIDs, JWT-shaped tokens (three dot-separated base64url parts) and hex or base64 runs of 24 or more characters with a placeholder; **and a setting `bynk.production.messages` of `redacted` (default) or `hidden`** (group by name and frame only; the message is not kept). State plainly in the UI and README that redaction is best effort: a message can carry anything the Worker's author wrote into it. Ask bynk for a way to keep message text out entirely (F6).

**P7. Streaming is visibly on, and easy to stop.** Recommend the status bar item of 4.3 (present exactly while a session exists), an **auto-stop after 60 minutes idle** (no event for 60 minutes; `bynk.production.idleMinutes`, 0 disables) with a notification when it stops, Stop reachable from the status bar, the Command Palette and the Production Errors view title, and stop on window close. The lens and Problems entries exist only while watching.

**P8. Cloudflare credentials.** The extension **never stores, reads, prompts for, logs or forwards a credential**; `bynk` does not read one either, and Wrangler does (its own login, or `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the environment). The child inherits the extension host's environment unchanged, as `bynk revert` and the migrations sweep do (`src/revertCore.ts:27`, `src/migrationsCore.ts:219`). The extension does not pass `--env-file`, a token flag or any argument outside the allow-list (3.1), shows no environment variable's value anywhere, and never writes the process environment to a log or a diagnostic. A missing credential shows the existing message (`revertCore.ts:184`). The consent modal says "the account Wrangler is logged in to". It cannot name the account: the modal comes before `bynk tail` starts, so nothing bynk prints (F3) can reach it.

**P9. Which account and which Worker.** Recommend the first start per (workspace, environment) lists the exact deployed Worker names (from `deployed_worker_name`, in the dry-run plan or the deploy lock) in the modal, so a user with several Cloudflare accounts can see which Worker is meant. Where an account cannot be shown, say so.

**P10. Cost and limits.** Recommend the first-start modal and the README say, in plain sentences:
- Tailing itself is not documented as billed; I found no per-event charge on the real-time-logs page (2.6). It is **not stored** by Cloudflare.
- It **occupies one of a Worker's 10 live-log slots** for as long as it runs, counted with dashboard sessions and other tails (2.6). The extension runs one per Worker per window; two VS Code windows are two slots.
- High-traffic Workers may enter sampling mode and drop messages (2.6); the stream does not report it (F2), so counts are lower bounds and the UI says "observed".
- **Sampling costs the Worker, not the editor:** a sampled request adds one log line that counts toward Workers Logs if that is enabled (`bynk-cli.md:513-519`); retention and prices are Cloudflare's and changed on 1 December 2026 (2.6), so the extension links to their page and does not quote a price.
- A watch rebuilds the project once per Worker (fact 2): it spends local CPU and time, not money.

**P11. Multiple windows and people.** A shared Cloudflare account and a 10-slot limit means a team can crowd each other out. Recommend: no cross-window coordination now; the modal's cost sentence names the limit; a failed start whose stderr mentions the limit is reported as such.

**P12. Defaults of the bounds in 3.2 and the timers in 3.3 and P7.** Recommend as tabulated. They are settings only where marked (`maxWorkers`, `idleMinutes`); the memory caps are constants so a setting cannot unbound them.

## 7. Security

The event text is **untrusted**: the Worker's author wrote it, but so did anyone who can influence an exception message (for example by sending a request that makes the Worker echo input into an error).

- **No HTML from event text, ever, in a webview or a tooltip.** The sequence and timing pages already build their DOM from model data and escape with `escapeHtml` (`src/escapeHtml.ts`); production text enters through the same view models (`TraceView`) and is rendered as text nodes. A tooltip that is a `MarkdownString` is not used for event text; where a `TreeItem.tooltip` takes text it is a plain string. Test: a message of `<img src=x onerror=alert(1)>` and `[x](command:bynk.deploy)` appears literally everywhere it is shown.
- **No command links from event text.** No `MarkdownString` with `isTrusted` is built from an event, so a message cannot invoke a command.
- **Problems.** `Diagnostic.message` is plain text; control characters and newlines are stripped (the Problems panel is single-line); the `code` is a fixed string, not event text.
- **Paths.** A frame's `.bynk` path is resolved with the existing `resolve` (`src/requestTraces.ts:45-52`, which joins onto the session root and refuses a path that leaves it, via `isInside`, `src/pathInside.ts`). A path outside the workspace (an absolute path from another machine, `..`) is shown as text and has no link, no Problems entry and no lens. Only `.bynk` files are opened; a symlink that resolves outside the root is refused (resolve with `realpath` before the test). Windows drive and UNC paths are rejected by the same check. A test pins an absolute path outside the root, a `..` traversal and a path with an embedded NUL.
- **Numbers.** `status`, `duration_ms`, `line` and `col` are range-checked as the existing parsers do (`parseSpan` requires positive integers); a huge or non-finite number is dropped.
- **Resource safety.** The caps of 3.2 apply to a hostile stream: a 512 KiB line cap, a 200-step cap, a bounded group count, a bounded queue; a group-key cannot grow unbounded because the message is truncated first.
- **Arguments.** Built from the allow-list (3.1); no setting can add an argument; `bynkPath` is the toolchain's. The environment name goes through `bynk`'s own argument parsing as a single argument.
- **The child.** Spawned with `spawnTree`, no shell, a process group, killed as a tree (`src/proc.ts`).

## 8. Accessibility

- **Status is text.** The status bar item and every tree row say their state in words ("2 Workers", "reconnecting (2 of 5)", "stopped"); the icon is decoration. No meaning rests on colour; the `warning` background accompanies words.
- **Problems and the lens** are ordinary, screen-reader-navigable VS Code surfaces (F8 to the next problem, the Problems view). The lens text says what it is ("production errors: 14, staging").
- **Tree.** `TreeItem.accessibilityInformation` gives one sentence per row ("Error, 14 times, last seen 2 minutes ago, Worker shop-orders, staging"), as the migrations view does for its rows (`docs/design/migration-step.md` 4.7).
- **Keyboard.** Every action is a command with a title, in the Command Palette, the status bar menu (a quick pick, fully keyboard-driven) and the view title; Stop never needs the mouse. Enter on a tree row opens its source; the row's inline Stop is also a context command.
- **No silent live region.** A count rising on a row is not announced on its own (it would be unusable under load). The four events a user waits on are announced as notifications: a watch has started, has stopped (including the idle stop), is reconnecting, and has dropped events, each once, never per event.
- **The pages.** The picker's new Source filter is a native `<select>` with a visible label, like the picker beside it; it keeps the page's existing focus handling, and the "production" marker is in the row's text, not only a colour. The compare note (5.3) is text in the page, not a tooltip.
- **Reduced motion and contrast** are inherited from the existing pages; the design adds no animation.

## 9. Testing

No test contacts Cloudflare, Wrangler, or any network. The sources are recorded or fake streams.

**Unit (dependency-free, `test/suite/*.unit.test.ts`, no `vscode`):**

1. **Event parser** (`tailEventsCore`): every event of 2.2 from the compiler's fixture, copied into `test/fixtures/tail/` with a note on where it came from (and the SHA of `wrangler_tail.jsonl` at v0.902.18); unknown event, unknown field, malformed JSON, a non-object, a missing field, a wrong type; a `status` of 99999; a 600 KiB line.
2. **Normalising and redaction** (3.4, P6): the table of patterns, truncation at the character not the byte, a message of control characters, an emoji at the cut, `hidden` mode keeps no text, grouping across "order 4417" and "order 9".
3. **Grouping** (4.1): top-frame selection (a first frame at `index.js:9:9`, the second at `.bynk`), no `.bynk` frame, an absolute path, two exceptions one group, eviction at 200 groups, bucket rollover across an hour, counts under a fake clock.
4. **Diagnostics model** (4.2, P4): a Problems model that, given groups, produces entries with only the name, count, age and location; a test that no group's message text reaches any diagnostic or lens string, **and a hostile `name`** (a sentence, a URL, `x`.repeat(1000), a name with `<script>` and one with an email) that becomes `Error` in the diagnostic and lens.
5. **Stores** (5.1): production eviction by count and by estimated bytes; a flood of production traces leaves the dev store untouched; `clear()` on one instance.
6. **Route shape** (5.3): the pairs `GET /orders/1` and `GET /orders/:id` match, **and the slug pairs `GET /users/alice` and `GET /users/:name`, `GET /orders/abc` and `GET /orders/:id`**; a `*rest` pair; `(unmatched)` does not match a route; the existing `routeShape` tests are unchanged.
7. **Stream core** (3.2, 3.3): line framing across chunk splits (the compiler's own chunk sizes 1, 2, 3, 7, 64, 1000), the oversized-line drop, the queue drop order, the reconnect schedule under a fake clock (including "reset after 10 minutes", "stop cancels backoff", "no retry before `tail_started`").
8. **Allow-listed arguments** (3.1): the exact argv for each setting combination; a setting that tries a `--header` or a path is refused.
9. **Escaping and paths** (7): the hostile strings above in every renderer; the three path cases.

**Integration (`test/suite/`, against a fake `bynk`):** the repository's fake (`test/fixtures/fake-bynk/bynk`) is extended with a `tail` mode that prints a recorded event file with a configurable delay and exit; a recorded stream is replayed for: start and stop (the process is gone, the data is gone, the Problems collection is empty, the status bar item is disposed); a start that fails before `tail_started`, **and one whose stderr says Wrangler is not logged in** (the fake prints a recorded-style login prompt and exits, and the test asserts the **Open in a terminal** offer and no retry); an unexpected exit and one reconnect; two environments; the process cap; the idle stop (with a fake timer, no real hour); an oversized and an overloaded-looking stream; window-close cleanup; and **the status bar item exists exactly while a session does**. A host test asserts **nothing was written under the workspace, the logs folder or the global storage** during a session (a before-and-after listing, apart from `.bynk/tail` which the fake does not create).

**Not tested here, deliberately:** the real Wrangler and Cloudflare. A manual checklist (not in CI) names a staging environment, one thrown handler and one sampled request, run by the maintainer before the first release of each slice.

**A contract test**, run in CI against the staged `bynk`: `bynk tail --help` lists `--format` with `json` (so a renamed flag fails the build, not a user), and the compiler's own fixture line, fed through our parser, produces the records the compiler's test pins. It makes no network call (a help text and a file).

The web build: nothing under `src/web` imports these modules, and `check-bundle.mjs --web` is unchanged.

## 10. Slices

Each slice is one pull request. Shared layer first, and no slice starts a stream a user did not ask for.

- **Slice 0 (M): the pure core.** `tailEventsCore.ts`, `tailStreamCore.ts`, the redaction and normalising, the allow-listed argv builder, the group and count model, the reconnect schedule; the unit tests 1, 2, 3, 7, 8, the fixtures under `test/fixtures/tail/`. No UI, no process.
- **Slice 1 (M): the session and the hub.** `tailSession.ts`, `tailHub.ts`, the one-Worker default and the cap, stop, the status bar item, consent (P1, P7), the idle stop, the fake `bynk` `tail` mode, integration tests for lifecycle, reconnection, cleanup and "nothing written". Verifies the output-channel assumption (P5). **Commands:** Watch and Stop, with no consumer yet beyond the status bar counts.
- **Slice 2 (M): #223, errors as problems.** The Problems collection, the code lens, the Production Errors tree, the stale-mapping handling (4.4), the filter settings, tests 4 and 9 and the integration tests of 4.2. Depends on slices 0 and 1.
- **Slice 3 (S): route shape for a production route.** The segment-wise production-pattern match of 5.3 and the `:`/`*` fold in `routeShape`, with their tests, **independent of everything else** and safe to land first. It changes nothing for local-to-local comparison, since a local concrete path has no `:` or `*` segment.
- **Slice 4 (L): #224, traces in the overlay and the timing diagram.** The two stores and `source` (5.1), Watch Production Traces…, the picker's source filter on both pages, Compare, the page caveats and the export header, the join across Workers, the sample-rate display. Depends on slices 0, 1 and 3. Largest because it touches the stores, two webviews and their tests.
- **Slice 5 (S, independent): read `start_ms`.** The existing parsers and the timing layout read the optional `start_ms` (5.3). It has no streaming dependency and improves the local diagram too. Listed so it is not forgotten, not required for #224.
- **Slice 6 (S, conditional on the compiler): fewer workarounds. Done in #328, see section 13.** When bynk ships event times, an overload event, or one stream for several Workers (F1, F2, F4), the extension drops the matching workaround (receipt time, the "may be incomplete" note, the one-Worker default and the cap).

## 11. Open questions

**Decided 4 December 2026: all as recommended (questions 1 to 13).** The upstream findings in section 12 are the maintainer's to file; no slice waits on them.

1. **The privacy decisions.** P1 to P12 are decisions in 6.2. Reply to each (or "as recommended"). **Recommend** all as written; P4 and P6 are the ones I would not move without a reason.
2. **Problems entry wording (P4).** (a) Name, count, age only; the message in the tree (recommended). (b) Include the redacted message. **Recommend (a)** because of what reads diagnostics (section 1).
3. **Should an errors watch pass `--status error`?** (a) Yes for an errors-only watch, unfiltered when traces are on. (b) Unfiltered by default, `error` as an opt-in setting applied at the next start (3.1, recommended). **Recommend (b)**: a filter that depends on which feature is open makes error counts depend on an unrelated setting, may hide a reported exception in an `ok` request (unverified), and switching it mid-watch costs a rebuild and a gap. (a) saves volume leaving Cloudflare.
4. **Start behaviour for production-named environments.** (a) The same modal for every environment (recommended). (b) A stricter second confirmation for `production` and `default`, as Revert has. **Recommend (a)**: a tail is read-only; the second confirmation is for writes.
5. **Auto-stop.** (a) 60 minutes idle, configurable (recommended). (b) A fixed maximum duration regardless of traffic. (c) Never. **Recommend (a)**; (b) would stop a watch in the middle of an incident.
6. **The process cap.** (a) 1 Worker per watch by default, up to 4 by setting, until bynk builds per process (3.1, recommended). (b) 4 by default. (c) Unlimited. **Recommend (a)**: a second process degrades the first one's frame mapping (fact 2), and each is a build and a live-log slot.
7. **Where the sampling rate comes from (5.5).** (a) `bynk.toml` read directly, labelled "configured" (recommended). (b) The deploy plan's `trace_sample`, which costs a build. (c) Both, whichever is already loaded. **Recommend (a)** with (c) only when the deployment diagram already holds a plan.
8. **Should the extension offer to enable sampling?** (a) No: tell the user to set `trace_sample` and redeploy (recommended). (b) Edit `bynk.toml` for them. **Recommend (a)**: it is a one-line setting with a deploy consequence the user should own.
9. **Stale mapping (4.4).** (a) State it and re-set entries to Information, with the message saying the file changed, on edit (recommended; not Hint, which Problems does not list). (b) Refuse to place entries when the working copy has uncommitted changes to the file. **Recommend (a)**; (b) hides real errors for a one-character edit.
10. **Cross-window coordination (P11).** (a) None now (recommended). (b) A lock file in the workspace's `.bynk/`, which would be disk state. **Recommend (a)**.
11. **Upstream asks (section 12).** (a) File F1 to F8 as compiler issues now, as the rename and migration notes did. (b) Wait for the first slice and file what hurts. **Recommend (a)** for F1, F2 and F6, which change what the privacy section can promise; (b) for the rest.
12. **Is "production" the name?** The tree and commands use "Production" while the environments are named by the user (`staging`, `default`). (a) "Deployed" instead: **Watch Deployed Errors…**. (b) Keep "Production", as the issues do. **Recommend (b)**, with the environment name always shown beside it.
13. **A Problems severity.** (a) Warning, as #223 says (recommended). (b) Information, so a production count does not mark a project as failing. **Recommend (a)**; it is as visible as the issue asks, and gone on Stop.

## 12. Findings for upstream (bynk-lang/bynk is read-only here)

None is a guess about bynk's behaviour: each is a gap the source shows.

- **F1. No event time.** `eventTimestamp` is in Wrangler's message but not in `TailEvent` (`tail.rs:48-98`). Ask: an `at` (epoch ms) on `log`, `exception` and `request`. Lets the extension order and dedupe across a reconnect, and say when a thing happened rather than when it arrived.
- **F2. Overload is dropped.** A tail message whose `event` is `{type: "overload", message}` yields no event (`tail.rs:937-938`); Wrangler 4.170 also sends `overload-stop`. (The first draft called it a top-level `{"type":"overload"}`; it is a tail message whose `event` is `{type, message}`.) Ask: a tail-info event passing both through, with Wrangler's message (bynk-lang/bynk#5046). Lets the extension say "counts are incomplete" from evidence.
- **F3. No environment or account on events.** `tail_started` has `worker` and `context`, not the environment or the account id. Ask: `environment` on `tail_started`, and the account id Wrangler resolved if it can be known without a credential read. Lets the status bar name what is being read. It does not help the consent modal: the modal is shown before `bynk tail` starts, so nothing the process prints can reach it, and the extension already passes `--env` and so already knows the environment. (This corrects the first draft, which listed the modal as a benefit.)
- **F4. One Worker per process, and a shared build directory.** Ask: `bynk tail --context a,b` or `--all`, streaming several Workers in one process and one build; or a build directory per process, so that a running `bynk tail`'s lazily loaded source maps (`logs.rs:299-304`) are not deleted by another run's `prepare_build_dir` (`tail.rs:561-569`, `workers.rs:353-366`). **I have not run two at once; the lazy load is read from the source.** Answered by bynk-lang/bynk#5112 (lifted for v0.915.0 and later): a build directory per run, so two runs on a project no longer share one (3.1).
- **F5. The deployed version, and mapping a stale checkout.** Events carry no Worker version, and the mapping is by the current checkout (`bynk-cli.md:672-673`). Ask: the version id when Wrangler's message carries one (I believe the Cloudflare `TraceItem` has a script-version field; **unverified here**), and a way for the driver to say "no map for this version". Lets the extension mark a mapped line as possibly wrong.
- **F6. No event-type or text filter.** Ask: `--events exception,request` (and perhaps `--no-text`), so that `log.text` and, if the user chooses, `exception.message` never reach the extension process at all. Lets P3, P5 and P6 be enforced upstream rather than by the extension's discard.
- **F7. `request`'s `context` is the Worker directory name,** the other events' is the dotted context (`bynk-cli.md:499-501`, `tail.rs:466-467`). Ask: `worker` on `request` and the dotted `context`, as `log` and `exception` have. Lets the extension tag a request by Worker without relying on the process.
- **F8. Whether a deployed Worker has sampling built in.** Not in `bynk.deploy.lock` as far as I found. Ask: record the deployed `trace_sample` in the lock. (`bynk deploy --plan` against the ledger is not an alternative: the plan reads `trace_sample` from `bynk.toml`, and the ledger does not record it, so it can say only what is configured, not what is deployed. This corrects the first draft, which offered it.) Lets the extension say "tracing is on for the deployed staging Worker" without waiting for traffic.

Also in this repository (not upstream): the `routeShape` mismatch (fact 8, slice 3) and the unread `start_ms` (slice 5) are the extension's own to fix.

## Appendix: sources read

All `bynk-lang/bynk` paths are at tag [`v0.902.18`](https://github.com/bynk-lang/bynk/tree/v0.902.18) (`0b6d78c`); line numbers are at that tag. Read-only.

**Compiler**
- [`bynk/src/tail.rs`](https://github.com/bynk-lang/bynk/blob/v0.902.18/bynk/src/tail.rs): `TailEvent` (48-98), `pick_worker` (101-111), `tail_args` (118-135), `RouteShapes` and `trace_route` (192-318), `TailStream` (345-429), `parse_tail_json` (440-542), `run` (546-699), the fixture comments and tests (773-1012).
- [`bynk/src/fixtures/wrangler_tail.jsonl`](https://github.com/bynk-lang/bynk/blob/v0.902.18/bynk/src/fixtures/wrangler_tail.jsonl), `wrangler_tail_pretty.json`: the recorded input (there is no live capture).
- [`bynk/src/trace.rs`](https://github.com/bynk-lang/bynk/blob/v0.902.18/bynk/src/trace.rs) 10-92: `TraceStep`, `TraceFault`, `RawTrace`, `parse`, `fault`.
- [`bynk/src/cli.rs` 261-280, 1248-1256](https://github.com/bynk-lang/bynk/blob/v0.902.18/bynk/src/cli.rs), [`bynk/src/main.rs` 1105-1130](https://github.com/bynk-lang/bynk/blob/v0.902.18/bynk/src/main.rs): the command and `run_tail`.
- [`bynk/src/workers.rs` 53, 103, 167-170, 353-366](https://github.com/bynk-lang/bynk/blob/v0.902.18/bynk/src/workers.rs): the build option and `prepare_build_dir`.
- [`bynk-project/src/trace_sample.rs` 1-80](https://github.com/bynk-lang/bynk/blob/v0.902.18/bynk-project/src/trace_sample.rs), [`bynk/src/deploy/plan/model.rs` 96-99, 1033, 1418-1428](https://github.com/bynk-lang/bynk/blob/v0.902.18/bynk/src/deploy/plan/model.rs), [`run.rs` 79-90](https://github.com/bynk-lang/bynk/blob/v0.902.18/bynk/src/deploy/plan/run.rs): `trace_sample`.

**Docs and releases (in the compiler repository)**
- `site/src/content/docs/reference/tooling/bynk-cli.md` 495-519 (request traces on a deployed Worker, privacy, cost) and 651-700 (`bynk tail`); `.../manifest.md` 783-800 (`trace_sample`).
- `site/src/content/docs/reference/releases/v0-884-5.md` lines 27, 28, 41: v0.880.0 (sampled traces, #3790), v0.879.1 (stream reading, #4781), v0.869.0 (`tail --format json`, #3788).

**Cloudflare** (searched 4 December 2026): the real-time logs page (limits, 10 viewers, sampling mode), the `wrangler tail` command reference (filters), Workers Logs (limits, pricing, the 1 December 2026 note), Workers platform limits (log size).

**This repository**
- `src/deploy.ts` (`tail`, `openBynkTerminal`), `src/proc.ts`, `src/procCore.ts` (`spawnTree`, `killTree`), `src/devEvents.ts`, `src/devServer.ts` (status bar and diagnostic collection patterns), `src/requestTraces.ts`, `src/requestTraceCore.ts` (`routeShape`, `TraceStore`, `parseFrameLocation`), `src/requestTimingCore.ts` (`sameRouteShape`, `TIMING_NOTE`), `src/deployPlan.ts` (`traceSample`), `src/lmToolsCore.ts`, `src/chatParticipant.ts` (what reads diagnostics), `src/escapeHtml.ts`, `src/pathInside.ts`, `src/revertCore.ts` and `src/migrationsCore.ts` (credential wording), `package.json` (settings, `untrustedWorkspaces`), `test/fixtures/fake-bynk/`.
- `docs/design/migration-step.md` and `docs/design/deployment-diagram.md` (the form and the overlay point, 3.3).
- Issues [#223](https://github.com/bynk-lang/vscode-bynk/issues/223) and [#224](https://github.com/bynk-lang/vscode-bynk/issues/224).

## 13. Slice 6 (#328): what changed, and what did not

Against bynk v0.909.1 (the extension's pin and minimum), each new field is read only when present and well formed, and the absence of one never makes the extension claim more.

**Done.** Event time for ordering, de-duplicating across a reconnect and "when it happened" (F1, 3.3, 3.4); overload from `tail_info`, replacing the standing caveat (F2, 3.3); several Workers in one run, with the one-Worker default and the four-Worker cap gone and replaced by one run per project and a resource guard (F4, 3.1); the environment and script in the status bar's tooltip (F3); `--events exception,request,tail_info` and, with `messages` `hidden`, `--omit-text` (F6, 3.1); `worker` for attributing a request and `member_context` kept on it (F7, 3.4); the checkout-versus-deployed `mapping` as a notice and tooltip line (F5, 4.4); the deployed `trace_sample` in the pages' note (F8, 5.5). The four corrections of #328 are in facts 4 and 3.1, F3 and F8, and are marked there.

**One behaviour changes for users.** With no `log` events requested, nothing counts as activity but exceptions, requests and overload messages, so the idle stop (P7) now fires after `idleMinutes` with none of those, where a Worker that only logged used to keep the watch alive. This is the price of log text never crossing the pipe.

**Not done.**
- The Cloudflare `account` on `tail_started` is not read or shown (3.4).
- `version` on events (the deployed version that threw) is not read: nothing in the UI would use it yet.
- `member_context` is kept on a trace but no picker or page shows it; the trace's key and the join still use the Worker directory name.
- The Worker group's `--all` is not used: the picker passes the chosen names.
- A build directory per run (the other half of #5048) was not what bynk shipped, so two runs on one project are still refused.
- No Cloudflare test exists in CI; the manual staging checklist (one handler that throws, one sampled request) is the maintainer's.
