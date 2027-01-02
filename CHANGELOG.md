# Changelog

The extension has version numbers of its own. They matched the Bynk toolchain's up
to 1.7.0, but a release that changes only the extension also takes a new number,
so the two can differ. Each section names the `bynk` it was built against, which
is `bynkServerVersion` in
`package.json`. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

A change goes under **Unreleased** in the pull request that makes it. When a
version is tagged, rename that heading to the version and date, and add a fresh
**Unreleased** above it (`release.yml` refuses a tag with no section for its
version).

## [Unreleased]

### Changed

- **The language server and the `bynk` driver download compressed**, at about a third of the size, from a `bynk` release that publishes them that way. The checksum is verified on the download and on the binary inside it. An older release's files download as before.

## [1.8.0] - 2027-01-02

Built against `bynk` v1.7.0, as 1.7.0 was: this release changes only the extension. The minimum `bynk` the extension needs is unchanged (v0.909.1), apart from the Faults view, which needs v1.6.0.

### Added

- **Compare Model shows what handlers do differently.** **Bynk: Compare Model with…** lists each handler whose sequence diagram differs between the two revisions, with the calls it gained and lost. Opening one draws its diagram before and after, with added, removed and changed steps marked. Until now, a handler whose body changed but whose wire contract did not was missing from the page.
- **Compare Model shows changed stored fields**: each agent's `store` fields added, removed, or stored in another shape.

## [1.7.0] - 2027-01-02

Built against `bynk` v1.7.0. The minimum `bynk` the extension needs is unchanged (v0.909.1), apart from the Faults view, which needs v1.6.0. There was no 1.6.0 of the extension, so this release brings the changes of `bynk` v1.5.1 and v1.6.0 too.

### Added

- **Faults, a view of what has gone wrong in your deployed Workers** (experimental). When `bynk.toml` has a `[faults] url`, the Bynk sidebar lists the open faults in your copy of [Bynk Faults](https://github.com/bynk-lang/faults). A fault opens its `.bynk` line, and a note above that line says how often it happened and when. Set the read key with **Bynk: Set Faults Read Key…**. It needs `bynk` v1.6.0 or later and Bynk Faults 0.2.0 or later.

### Changed

- **The pinned server is `bynk` v1.7.0.** With it:
  - A regex pattern with a flag group inside it, such as `(?i:…)`, or with a group name used twice is now an error, `bynk.types.regex_needs_newer_node`. It was a warning. A history property that repeats a declared `transition` or `invariant` written with alternatives or a payload pattern is an error too. See [Upgrading](https://bynk-lang.org/reference/upgrading/) for both.
  - A word or sign from TypeScript that Bynk writes another way, such as `return`, `const` or `===`, gets a note saying what to write instead. An `Ok(…)` around a value that should be plain is told to drop the `Ok`.
  - The SQL of a commons function that takes its database as a parameter (`given Store: D1`, experimental) is checked against your migrations.
  - `Events.emit` in a provider, which never built, is now an error.
  - Find References and Rename cover a `store` cell read by a record shorthand.

## [1.5.0] - 2026-12-31

Built against `bynk` v1.5.0. The minimum `bynk` the extension needs is unchanged (v0.909.1). There was no 1.4.0 of the extension, so this release brings the changes of `bynk` v1.4.0 too.

### Fixed

- **The subrequest hint gives the right limit for calls to agents.** On the free plan it said Workers allow 50 per request, whatever was called. Agents are Durable Objects, which have the higher limit of 1,000. A call to another context's service still has the limit of 50, and a capability's hint gives both numbers, since it may reach either. The paid plan's figure, 10,000, is the same for all of them. The hint also reads "a call sits" where it said "a call sit".
- **The subrequest hint no longer counts calls that make no request.** A loop that only logs was marked. Calls to the toolchain's `Clock`, `Crypto`, `Locale`, `Logger`, `Random`, `Secrets` and `Version` stay inside the Worker and are left out. A project's own capability of the same name still counts.

### Changed

- **The pinned server is `bynk` v1.5.0.** With it:
  - The editor understands agent timers, a new experimental feature: `on timer` handlers, scheduled with `self.timers`. They need `"bynk.agent.timers"` in `[unstable] allow` in `bynk.toml`.
  - A new warning, `bynk.types.regex_needs_newer_node`, marks a regex pattern that Node 22 refuses, such as `(?i:…)`.
  - `bynk.transition.may_violate` no longer warns about a move that a `let … else` rules out.
  - In an agent handler, a parameter named like a `store` `Cell` now hides the cell, where the parameter was ignored. `bynk` v1.4.0 also refuses some cross-site sign-in requests that v1.3.0 let through. See [Upgrading](https://bynk-lang.org/reference/upgrading/) for both.

## [1.3.0] - 2026-12-29

Built against `bynk` v1.3.0. The minimum `bynk` the extension needs is unchanged (v0.909.1).

### Changed

- **The pinned server is `bynk` v1.3.0.** None of its changes is breaking. With it:
  - **Show Sequence Diagram draws calls it used to leave out**: an agent called through a variable (`let limiter = Limiter(client)`, then `limiter.hit(1)`), an `.outcome(…)` call, a call that is a handler's last expression or a branch's value, and a consumed context called by its full dotted name.
  - The editor understands the two new experimental features: a webhook actor that names its request headers (`envelope event: String = Header("X-GitHub-Event")`), behind `"bynk.actor.envelope"`, and a function that calls an agent named in its `given`, behind `"bynk.given.agents"`. Each needs its entry in `[unstable] allow` in `bynk.toml`.

## [1.2.0] - 2026-12-26

Built against `bynk` v1.2.0. The minimum `bynk` the extension needs is unchanged (v0.909.1). There was no 1.1.0 of the extension, so this release brings the changes of `bynk` v1.1.0 too. State migrations can be swept for contexts in a Worker group, and Show Impact lists everything at the boundary that reaches a type.

### Added

- **Show Impact lists every event, agent class and `on call` service that reaches a type, changed or not.** Each row says where in it the type sits, and how it stands against `bynk.schema.lock` and each environment of `bynk.deploy.lock`. The view listed only the ones that had changed.
- **A notebook handler cell shows raw, streamed and page answers.** `Raw`, `RawError`, `Page` and the like show their fields, where the cell said it couldn't show them and counted as failed. Promoting a cell offers `is RetryAfter(_, _)` for a queue handler that answered it.

### Fixed

- **Sweep State Migrations… works for contexts in a Worker group (`[deploy.workers.<key>]`).** The extension refused, because an older `bynk` planned the sweep against the wrong Worker (bynk-lang/bynk#3686). Every `bynk` the extension supports plans it correctly. Where a group's key is also a context's name, `bynk` sweeps the whole group, and the plan now says so.
- **Compare Model and Show Impact read an `on call` handler's return type from the language server** (bynk-lang/bynk#3687) instead of inferring it, so a type a handler both takes and returns is checked in both directions. It is still inferred in a project of one context, where no other context can call the handler.

### Changed

- **The pinned server is `bynk` v1.2.0.** Two things a project may notice: a `from email` service now needs `"bynk.email"` in `[unstable] allow` in `bynk.toml`, and a type that belongs to an experimental feature needs that feature's entry (`R2Object` needs `"bynk.cloudflare.R2"`). The error names the entry to add. A package's experimental features are reported once each, at the package's entry in your own `bynk.toml`.

## [1.0.0] - 2026-12-24

Built against `bynk` v1.0.0. The minimum `bynk` the extension needs is unchanged (v0.909.1).

### Changed

- **The pinned server is `bynk` v1.0.0.** Show Sequence Diagram now draws `par { … }` and `.race(…)` as parallel calls with the pinned server; 0.940.1 added the drawing, and the server it pinned didn't send them yet.
- **markdown-it, which renders Markdown in the extension, moves to 15.1.1.**

## [0.940.1] - 2026-12-21

Built against `bynk` v0.940.0, and tested against the v1.0.0 release candidates (up to v1.0.0-rc.26). The minimum `bynk` the extension needs is unchanged (v0.909.1). Sequence diagrams draw each nested call once, show helper functions as calls, and draw concurrent calls in parallel.

### Added

- **`sql"…"` and `sql"""…"""` are highlighted as a Bynk string whose body is SQL, with `\(…)` holes coloured as Bynk (bynk-lang/bynk#5500).** The rules are shaped as the `html"…"` ones are: the prefix must be glued to the quote, so `sql "x"` stays an identifier and a string, and `"""sql` (a language tag on a plain string) highlights as before.
- **Show Sequence Diagram draws a `par { … }` and a `.race(…)` as a UML `par` fragment (bynk-lang/bynk#5540).** One operand per binding or raced call, labelled with its source, and **Copy as Mermaid** writes the same as `par … and …`. It needs a language server that sends the two block kinds (a bynk later than v1.0.0-rc.26); an earlier one leaves these calls as it did.

### Fixed

- **Show Sequence Diagram no longer draws a call inside a nested block twice.** A call in an `if` within a `match`, say, was drawn once in each fragment around it, and **Copy as Mermaid** copied it as often. It is drawn once, in the innermost.
- **A helper function's body is drawn as a `call` fragment, not as `opt` (bynk-lang/bynk#4768).** The server walks into the helper functions a handler calls, and the diagram showed each as an optional branch. **Copy as Mermaid** writes a shaded box headed by the call.
- **A click on a call inside a helper function opens the helper's file.** It opened the handler's file at the helper's line numbers. Following the cursor, test coverage and request traces no longer mistake one file's lines for the other's either; a helper in another file has no coverage marks.

### Changed

- **The language-model tools and the `@bynk` chat participant no longer call Bynk a "pre-1.0" language.** They still say it is a young one, whose syntax should be looked up and not remembered.

## [0.940.0] - 2026-12-12

Built against `bynk` v0.940.0. The minimum `bynk` the extension needs is unchanged (v0.909.1). A `.bynk` frame from `bynk tail` now opens at its line when you run `bynk` v0.940.0 or later, and the model views no longer keep a "No architecture model" answer given before the language server's first analysis.

### Fixed

- **With `bynk` v0.940.0 or later, a `.bynk` frame from `bynk tail` opens at its line (#390, bynk-lang/bynk#5287).** `bynk tail` now names the frame relative to the project root (`src/faultprobe.bynk:15:3`), in an exception and in a request's fault, and the Production Errors view places it there. No change was needed in the extension: a path that leaves the project is still refused. With an earlier `bynk` the frame is still relative to the deployed Worker's build directory (`../../../../src/…`), so it still lands under "No `.bynk` frame".
- **A view that asked before the language server had analysed a project no longer says "No architecture model" until the next save (#394).** The server answers "nothing yet" until its first analysis round has landed, and the extension kept that answer, so the Bynk Query view, the project sidebar and the other model views could show it until something refreshed them (a save; a project outside the workspace, or `bynk.views.refresh: "manual"`, may never). An empty answer or a failed request is no longer kept: the next time a view asks, it asks the server again.

## [0.923.1] - 2026-12-10

Built against `bynk` v0.923.1, and now needs `bynk` v0.909.1 or newer. A domain model diagram of the project's types (also in the web editor), a deployment diagram of each environment's plan, production error and request-trace watching, contract-aware rename with `replaces`, and a start-up that loads less code.

### Added

- **The Bynk LSP output channel logs `activated in N ms` (#333).** One line, once, after the extension has activated: its own start-up time, so a slow start-up can be reported with a number. The language server starts in the background and is not part of it.
- **The web extension sends `bynk.schema.lock` to the analysis (bynk-lang/bynk#5202).** On vscode.dev and github.dev the workspace's `bynk.schema.lock` (at the project root, next to `bynk.toml`) is read with the project and sent to the WebAssembly compiler, and an edited, added or removed lock re-runs the analysis. A Bynk build whose wasm reads it (bynk#5202) then reports typed-seed and lock diagnostics in the browser. A build whose wasm does not read the lock ignores it, so nothing changes there.
- **`bynk_search_book` works on vscode.dev and github.dev (#10).** The tool a chat agent uses to search the Bynk Book is no longer desktop-only. With no `bynk` in a browser it reads the hosted `https://bynk-lang.org/llms-full.txt` (the site now allows the cross-origin read), once per session and kept in memory, with the same ranking and fields as the desktop's hosted fallback: Reference, Book and by-example tiers, section ids, `detail: "titles"`, `section` and `releases`. Every result names the Book version and says that the hosted Book follows the latest bynk, not the version you run. If the site cannot be reached the tool fails with "Could not reach the hosted Book" and never answers as if nothing matched. The other desktop-only tools stay hidden on the web.
- **Show Domain Model uses what bynk v0.908.10 added to `bynk/typeModel` (#327).** A click on a field or a variant opens that line, not only the type (bynk-lang/bynk#5042). An inline field refinement shows on its field's line (`lines: List[Line] where MaxLength(100)`, #5040), and a refined collection has an `elements: 0..*` edge to the types it holds (#5043). A generic type is named with its parameters and their bounds (`Box[T]`, #5044). A package type or a name the server could not resolve is listed as one the project does not declare, with its package, and the page says how many types the server left out because it could not place them (#5043). A box's tooltip and the list view say why a type is at the boundary: "wire via event shop.orders.CartChanged", "locked by event …, agent …" (bynk-lang/bynk#5041). Each is read only where the server sends it, so an answer without them draws as before.
- **Show Domain Model works in the web editor (#327).** vscode.dev and github.dev draw the class diagram of a project's types from the WebAssembly compiler, which exports the type model since bynk v0.909.1 (bynk-lang/bynk#5088). It redraws on a save or **Refresh**. There is no **Show Impact** link there, and the `locked` mark shows only when the compiler in the browser reads `bynk.schema.lock` (see the entry on the lock above). A build whose compiler lacks the export says it needs a newer bynk. It stays hidden on a desktop virtual folder.
- **`bynk_get_architecture` takes `context` and `event` (#344).** Pass `context` (a unit name) to list each of that context's handlers' capability uses and the suites that stub them, or `event` (`Pinged` or `owner.Pinged`) to list every emitter and subscriber with its delivery, as `bynk mcp` does (bynk-lang/bynk#3605). With either, the answer also summarises the project's events and each context's uses, as counts and names. An unknown name is refused with the names the project has, and a language server whose model carries no uses or events says it needs a newer bynk. A call with neither is unchanged. `npm run check:contract` now holds this tool's input schema to the contract too.
- **The production watch uses what bynk v0.909.1 now reports (#328, slice 6).**
  - **Event time.** A production error's "last seen", its place in the hour's history and a trace's time are the time it happened (`at`), not when it reached the editor; events from several Workers are applied in the order they happened, and a reconnect that delivers the same event twice is counted once. An event with no usable time is dated by when it arrived, as before.
  - **Overload.** The status bar's tooltip and a notice say "counts are incomplete" from Cloudflare's own overload message (and when it stopped), or from a gap where the stream dropped, in place of the standing "may be incomplete" caveat. With neither it says Cloudflare has reported no overload.
  - **Several Workers.** Tick any number of a project's Workers: they are read by one `bynk tail` run. `bynk.production.maxWorkers` is now 8 by default (1 to 32) and bounds the Workers one watch names, as a resource guard. A project is watched by one run per environment, and on a `bynk` before v0.915.0 by one run at a time in one environment, because every run there rebuilds `.bynk/tail` under another (see the entry below); a Worker whose own tail ends is said so while the others carry on.
  - **Less text from bynk.** The watch asks `bynk tail` for exceptions, requests and overload messages only (`--events`), so log lines never reach the extension, and with `bynk.production.messages` `hidden` for no free text (`--omit-text`). A `bynk` too old to know the flags is told to update. The log count the session kept (always read as 0 now) is gone. Because log lines are no longer read, the idle stop (`bynk.production.idleMinutes`) now counts exceptions, requests and overload messages: a Worker with only log output and no errors is stopped after the idle time.
  - **More in the status bar and the pages.** The tooltip names each Worker's environment and deployed script; a notice and the tooltip say when your working copy is not the build last deployed (`bynk.deploy.lock`); and the sequence and timing pages say what the last deploy recorded for `trace_sample` ("sampling deployed at 1%") apart from what `bynk.toml` says now. Requests are attributed to the Worker that served them by their own `worker` field.
- **The test `seed` statement's words are coloured as keywords (bynk-lang/bynk#5157).** `seed` is a keyword only as the first word of a line, before an instance (which may be qualified) and its `(`; `raw` and `at` only straight after the instance's closing `)`, `raw` before a string (plain or raw, `r"…"`) or the end of the line and `at` before an integer and `{` or the end of the line. Anywhere else they stay ordinary names: `let seed = 7`, `seed.next()`, `f(raw)`, `at + 1`. The three rules are the ones `@bynk-lang/site-theme` 0.4.6 added, so the Book and the editor colour the same words.
- **Two environments of one project can be watched at once, with `bynk` v0.915.0 or later.** Since bynk-lang/bynk#5112 each `bynk tail` run builds into a directory of its own (`.bynk/tail/run-<pid>-<n>/`, removed when the run ends), so a second run no longer rebuilds the maps the first one reads. **Watch Production Errors…** and **Watch Production Traces…** therefore start a watch of `production` while `staging` is watched, in the same project, each a run of its own; the status bar, Stop (per environment or all) and the views already name the environment. The same environment twice is still refused, because a second run would read the same Workers again and take another of each one's 10 live-log slots. The extension asks `bynk --version` when a watch starts: an older or unreadable `bynk` keeps one run per project, whatever the environment, as before, and the minimum `bynk` the extension needs is unchanged.
- **Rename with `replaces` for a field of a record type (#227).** Renaming a field of an ordinary `type T = { … }` that a locked event or agent class carries now offers **Rename with `replaces`** when the language server says the lock records the field at every place the record is carried (`bynk/lockedSymbol` answering `kind: "recordField"` with `carriers`, bynk-lang/bynk#4981), and writes `road: String replaces street`; the question lists the locked entries the record is carried by. When any carrier does not record it, the lock predates per-field paths, a record sits beneath a map key, or the server answers nothing for a record field, the field stays warn-only with **Rename anyway** and Cancel, and the reason is said. Never edits `bynk.schema.lock`.
- **`bynk_search_book` takes `detail`, `section` and `releases` (#299).** The language-model tool follows S1 of the agent-onboarding track (bynk-lang/bynk#5001): `query` is now optional, and exactly one of `query` and `section` is required. `detail: "titles"` lists up to ten matches as a heading, a section id and a first sentence; `section: "<page>#<slug>"` fetches that section and the headings under it; `releases: true` also searches release notes, which are left out otherwise. They pass through to `bynk book`; when the Book comes from the hosted site instead (the installed `bynk` has no Book bundle) the extension applies the same rules itself: recipes rank ×1.5, the specification and the diagnostic index ×0.7, release notes only on request, and the same section ids. A query alone works as before.
- **Language features on a virtual folder in desktop VS Code** (#272). A workspace folder on GitHub Repositories or another virtual file system now gets diagnostics, hover and completion, as on vscode.dev: the web build's WebAssembly language server runs in a worker thread of the extension host and reads the folder through VS Code. Local folders keep `bynk-lsp` exactly as before. In a workspace that mixes both, each kind uses its own server, and adding or removing a folder that changes this offers to reload the window. The code is its own bundle, loaded only when a folder is virtual, so `out/extension.js` does not grow. An install without the web bundles stays **Bynk: limited** and says what is missing.
- **A `bynk` that lists pending state changes** (`bynk migrate status` reports them instead of refusing) now shows them: the State Migrations view marks a class with a pending change and lists what was removed or retyped and the rename hint, the project's other errors follow the classes, and Deploy Readiness warns about both.
- **Request timing reads `start_ms`** (slice 5 of the production observability design). A step the runtime gives a start time (`start_ms`, the offset from its request's start; reported since bynk v0.799.0, bynk-lang/bynk#3787, so the pinned server's traces have it) is drawn where it began in the request timing diagram, so overlap and gaps between steps show, for local and for production requests. A step without one is still drawn after the step before it. The legend and every export say whether a diagram's steps are all timed, some are, or none are (the old "durations only" wording is kept for the last), and the longest chain's note no longer claims that every step runs in turn.
- **Bynk: Show Domain Model** (#220, slice 2 of the domain model diagram). A UML class diagram of the project's declared types, drawn from the language server's `bynk/typeModel`: a group per unit (folded to start, open it from its toggle), and in it a box per type with its stereotype (`record`, `sum`, `refined`, `alias`, `opaque`) and its fields, variants or base, a defaulted field marked `= …`. A `has` edge runs from a type to each declared type it mentions (between folded units the edges are counted, `×2`). A type at a boundary says so in words under its name, with a heavier outline: `wire` (reaches a service handler or an event, directly or through what it contains), `locked` (reached from an event or agent in `bynk.schema.lock`) and `stored` (held in an agent's `store` field). Click a type to open its declaration, and **Save as SVG** or **PNG** from the toolbar. Opening a unit that would draw more than 150 types asks first. A language server that does not answer `bynk/typeModel`, a project not yet analysed and a failed request are each said on the page. **Filters (slice 3):** by unit (a checkbox per unit), **Boundary types only**, by mark (`wire`, `locked` and `stored`; a type with any pressed mark stays), and the neighbourhood of a type: select a type and press **F** (or **Focus on selected type**), choose 1 to 3 hops and whether to follow what it mentions, what mentions it, or both; **Escape** or **Show all** leaves it. A filtered view shows what matched with every unit open, and asks before drawing more than 150 types. The filters are kept across live updates, and a focused type that is no longer declared is said so, not silently dropped. Run **Show Domain Model** with the cursor in a type (palette, or the editor's context menu) and the diagram opens on that type's neighbourhood. **Slice 4:** every box has a ↗ that runs **Show Impact** (#146) for its type (also **I** on the selected type, or **Show impact of selected type**); **Copy as Mermaid** writes the types the picture shows as a `classDiagram` (with an escaper of its own, checked against Mermaid's parser); **Show as list** swaps the drawing for the same types as headings and lists (filters apply; it costs no layout, and is offered beside the question when a project is too big to draw); and a box is named in a sentence for a screen reader ("Order, record in shop.orders, 4 fields, wire, locked by event, stored in Cart.order"). **Follow-ups:** the architecture map has a Domain model button, boundary marks have glyphs, and newer servers label field edges with multiplicity and mark events and unit kinds. Not available in the web editor.
- **Subrequest, agent `store` and KV/queue payload hints** (#225, the rest of the platform limits). Each is built on a fact the pinned server states, and is left out without it. A handler whose calls sit inside a fold, map, loop or recursion gets an Information diagnostic and a `may make one subrequest per item of …` CodeLens (from the sequence model's repeated-call marking, bynk-lang/bynk#3791), and **Show Sequence Diagram** draws a `loop` fragment around those calls, foldable from the keyboard like an `alt`. An agent `store` write whose value is a `Bytes`, `List` or `Map` the type does not bound is marked "may exceed a Durable Object value limit", naming both the SQLite-backed (8 MB) and the legacy key-value-backed (128 KB) limit, since the model does not say which a deployed class is (bynk-lang/bynk#3803). A KV put or queue send of such a value is marked at the write (bynk-lang/bynk#3804). The figures follow `bynk.platform.plan` and the one limits table; `bynk.platform.limitHints` turns the diagnostics and the lens off.
- **Production request traces in the sequence overlay and the timing diagram** (#224, slice 4). **Bynk: Watch Production Traces…** starts the production watch for sampled requests: it checks that `bynk.production.status` is `all` and what `bynk.toml` configures for `trace_sample` (saying plainly that no trace will arrive without sampling, and offering **Open bynk.toml**), and the sampled requests then appear in the sequence diagram's trace picker and in **Show Request Timing**, tagged `production (staging)`. A **Source** filter lists Local (the default when there are local traces, so an existing view does not change), each watched environment, or All; a production request can be compared with a local one of the same route, with a note that one was measured on Cloudflare; an export of a production request says so in its title. Production traces are held apart from the dev server's (so production traffic cannot evict local traces), keyed by source, environment and Worker (so ids cannot collide, and a call joins its callee only within one environment), bounded (10 per route per Worker, about 8 MiB) and cleared on Stop. The pages say what `bynk.toml` configures apart from what has been seen. Design: `docs/design/production-observability.md`.
- **Production errors as Problems, a code lens and a view** (#223, slice 2). While a production watch runs, each distinct exception (grouped by its top `.bynk` frame and message) is a Warning at that line in Problems, source `bynk production`, saying only the name, the count in the last hour, the age and the environment (`OrderNotFound × 14 in the last hour, last seen 2 min ago (staging)`); a code lens over the handler (`⚠ 14 production errors in the last hour (staging)`); and a **Production Errors** view in the Bynk sidebar with each recent occurrence, its redacted message and its frames, which open their source inside the workspace. The Problems entry and the lens never carry the message or a frame's text (Problems are readable by every extension and by Bynk's language-model tools); the message is only in the view. An exception's name is shown only when it is an identifier, else `Error`. Entries are as of your working copy when the watch started: editing a file turns its entries into Information that say so. A frame outside the workspace, a `..` path or a symlink that leaves it is shown as text and never opened. Everything goes when you Stop. Design: `docs/design/production-observability.md`.
- **Watch Production Errors…** (#223, slice 1: the session; slices 2 and 4 add the Problems entries and the trace overlay). Runs `bynk tail --format json` for one deployed Worker, reads its exceptions and sampled request traces, and counts the exceptions in a status bar item, `$(broadcast) Production: staging · 1 Worker · 14 errors`, which exists exactly while a watch does; **Stop Watching Production** (or the item's menu) ends it. Off until you ask: each start shows what it reads, where it is kept (memory only, nothing written to disk, cleared on Stop), which Workers and account, and the cost and limits (a Worker has 10 live-log slots; Cloudflare may drop messages under load). It stops by itself after `bynk.production.idleMinutes` (60) with no event, reconnects after a drop (five attempts, with a backoff) and says when counts may be incomplete. Up to `bynk.production.maxWorkers` Workers per watch (8 by default; a resource guard, since each is a `wrangler tail` process), all read by one `bynk tail` run. The extension never stores or reads a Cloudflare credential; `bynk` and Wrangler do. Settings: `bynk.production.confirmStart`, `maxWorkers`, `idleMinutes`, `status`, `method`, `samplingRate` and `messages` (`redacted` or `hidden`). Event text is redacted and truncated before anything keeps it, and log lines are counted, never kept. Design: `docs/design/production-observability.md`.
- **Deployment diagram: size trend** (#226, completes it). A Worker's size tooltip in **Show Deployment Diagram** now says "+120 KiB since last build" (or "no change since last build"), the same trend the Environments view and the status bar show, from the sizes recorded in workspace state. The diagram's own plan (for the whole environment) now records its sizes, as Check Deploy Readiness and Show Deploy Plan already did, so the trend and the status bar move after a plan from the diagram alone. It is left out when there is no earlier measurement of that Worker, and when the size drawn is not the latest recorded one (a plan for a single context or Worker is not recorded, so it would otherwise be compared with an older measurement). Nothing is measured or run for it.
- **Bynk: Compare Stored Shape…** (#228, slice 4; needs `bynk` v0.902.18 or later). Opens the shape `bynk.schema.lock` recorded for an agent class beside the shape its source declares, in the built-in diff editor, both headed by the compiler's list of what changed. Both shapes come from the language server (`bynk/agentShape`), so a record or sum type (recorded with its names erased) is compared like for like. Offered on the class's State Migrations row, in the Command Palette and as a choice of **Write Migration Step…** when it offers **Rename with replaces**. With a server that does not answer `bynk/agentShape`, or a diagnostic with no data, it says it needs a newer bynk and opens nothing.
- **Migration step: Rename with replaces** (#228, slice 4; needs `bynk` v0.902.18 or later). When a stored field was renamed by hand (a removed field and an added one of the same shape) and the compiler's `bynk.agent.non_additive_state_change` names that one rename in its data, **Write Migration Step…** first asks whether to **Rename with replaces** (add ` replaces old` to the renamed `store` field, which keeps the stored data and needs no step) or **Write migration step instead**. Escape does nothing. The clause is one insertion in the agent's file, placed by the same scan as the rename work, and the extension never edits `bynk.schema.lock`. With an ambiguous or missing hint, an older server, a clause already there or a declaration the scan cannot place for certain, the command writes the step as before.
- **Contract-aware rename: `replaces` on a `store` field** (#227, slice 4). F2 on an agent's `store` field that `bynk.schema.lock` records now offers **Rename with replaces** as well as **Rename anyway**: it writes `store ownerName: Cell[String] replaces owner` (after the type and any `@ttl`, `@retain` or `@indexed`), so stored records keep their value under the new name; the question says to keep the clause while a stored version still holds the old name and to delete it once the compiler calls it settled. It is offered only when the language server advertises `experimental.fieldReplaces` and itself says the lock records the field (`bynk/lockedSymbol`), not on a version alone; otherwise the question offers only Cancel and **Rename anyway**, with the reason. A record field is still not offered the clause.
- **Deployment diagram: each Worker's static assets** (#303; needs `bynk` v0.902.12 or later). A Worker whose plan reports `assets` now shows one line, `assets: 12 files, 40 KiB`, with `, new` for a Worker not yet deployed and the assets directory in its tooltip, in the diagram, its SVG and PNG exports and its Mermaid output. A plan with no `assets` draws nothing, because the plan cannot tell an older `bynk` from a Worker with no assets, so the diagram never says "no assets". The directory is the project's text and is drawn as text only.
- **Migration step: servers without the action** (#228, slice 3). With a `bynk-lsp` older than v0.872.0, which cannot write the step, **Write Migration Step…** now says so and opens a read-only document, `shop.Cart as version 1 stored it`, with the compiler's own list of what changed (from the contract diff) above the shape `bynk.schema.lock` recorded: each field as `name: Kind[Type]`, with `renamed_from` where there is one. It does not diff against your source (the lock records a record or sum type with its names erased, so a textual comparison would report differences that are not there), and it never writes a step itself: a step the extension made up would be a second copy of the compiler's rules. A class the lock does not record, or a lock that cannot be read, says that instead and opens nothing. Two quieter fixes: the extension no longer opens every unit file on each refresh to look for an agent (it reads the file, so the language server is not sent files you did not open), and two overlapping reads of the contract diff can no longer move a class back and announce a state twice.
- **Migration step: accepted and recorded** (#228, slice 2). Once the `_` holes are filled and the file is saved, the State Migrations row for the class changes to "step accepted: build to record version N+1" and a message says so once: the language server's check accepts the step, but the lock moves only when a build (`bynk compile`) records it, which the extension does not run. When the lock then moves to N+1, a second message says the step is recorded and the row goes. Both messages are shown whether or not the State Migrations node is open, are raised once per class (not on every refresh, and not for a class first seen already in that state), and a refresh that cannot tell (for example while the file does not parse) says nothing and keeps the previous state. **Write Migration Step…** on an accepted class writes nothing and says a build is what is left. A request for the server's step that fails or comes back empty, as the first request after the server starts can, is made once more after half a second before the command says the server did not answer. Nothing here edits `bynk.schema.lock`.
- **Bynk: Write Migration Step…** (#228, slice 1; needs `bynk` v0.872.0 or later). When a change to an agent's stored state needs a `migrate` step, the sidebar's **State Migrations** node now lists the class ("needs a migration step from version 2", or "migration step from 2 is incomplete", with "(the file does not parse)" while a `_` hole is unfilled), read from the language server's contract diff, so it shows while `bynk migrate status` refuses the project for its errors. The command on that row applies the server's own **Add migration from version N** action and selects the first hole: the step's text is the server's, the file will not parse until the holes are filled (the message says so), and nothing edits `bynk.schema.lock`. With an older server, a file that does not parse, a class the lock does not record or a step that already exists, it says which and changes nothing.
- **Contract-aware rename: multi-line fields and a quick fix for a settled clause** (#227, slice 3). **Rename with replaces** now also works on a field whose type or `where` refinement runs over several lines (`orderRef: Map[String,\n    Int] replaces orderId,`), where the clause's place is certain; anything the scan cannot place for certain (a refinement ending in an operator at the end of the file, a following line that starts with an operator, a `where` together with an `=` initialiser, a block comment inside the type) still offers only Cancel and **Rename anyway**, with the reason. A field or class that already has a `replaces` clause still gets only those two, and the reason now says a clause names one old name. When the compiler warns that a `store` field's `replaces old` is settled (`bynk.field.replaces_settled`: no retained stored version still holds the old name), a quick fix, **Delete the settled `replaces old` clause**, removes exactly that clause.
- **Contract-aware rename: `replaces` on a field** (#227, slice 2). F2 on a field of a locked event now offers **Rename with replaces** as well as **Rename anyway** when `bynk.schema.lock` records the field: it writes `orderRef: String replaces orderId` (after the type and its `where`, before an initialiser or a comma), so a locked event stays additive and old wire keys still decode. When the lock does not record the field, the declaration spans lines or its shape is not recognised, the modal says why and offers only Cancel and **Rename anyway**. A server that advertises `experimental.fieldReplaces` and `bynk/lockedSymbol` (not yet in a release) is asked instead of reading the lock and comparing versions; a record field is offered the clause only when that request says the lock records it. A `store` field is still not renameable by `bynk-lsp`.
- **Contract-aware rename** (#227, slice 1). F2 on an agent class that `bynk.schema.lock` records now asks first: **Rename with replaces** writes `agent New replaces Old`, so stored state and locked history carry over; **Rename anyway** is the server's plain rename; Cancel changes nothing and shows nothing. F2 on a field of a locked event or a field on the wire asks the same (**Rename anyway** or Cancel; writing the clause on a field comes later) and, after either rename, offers **Show Contract Diff**. A symbol the lock does not record, a fn or a type, a server older than v0.434.0, a lock that is missing or cannot be read, and a check that takes more than 1.5 s all give the server's rename unchanged, with no question. The rename never edits `bynk.schema.lock` or `bynk.deploy.lock`. A `store` field is not renameable by `bynk-lsp` v0.884.8, so F2 on one still says it can't be renamed.
- **Bynk: Show Deployment Diagram** (#219, slice 2; needs `bynk` v0.874.0 or later). A UML deployment view of one environment's deploy plan: Workers with their contexts, bindings, triggers and upload order, and the service and queue arrows between them. A plan with refusals is drawn with the refusals listed above it. It runs the plan (which builds the project) only in a trusted workspace and only when asked, one at a time, and leaves `bynk.schema.lock` as it found it. With an older `bynk` it draws nothing and says which version is needed.
- **Deployment diagram: plan and drift overlay** (#266, slice 3 of #219). **Bynk: Show Deployment Diagram** now paints, at once, a "not planned yet" drawing of your Worker groups and `bynk.deploy.lock`, and plans beside it; if the plan is cancelled or fails, the drawing stays with a **Plan…** button. Each Worker shows what the next deploy does (`+ deploy` or `redeploy`) and its drift against what is live, as words and a glyph as well as a tint: in sync, compatible change, breaking change, contract changed, new service, service removed, not deployed, or "drift unknown" when the language server cannot say (the diagram still draws). A Worker a refusal names is outlined and marked "refused". What the ledger holds and the manifest no longer declares appears as faded dashed ghosts, never connected. Changing `bynk.deploy.lock` or the language server catching up updates the drift without a plan; editing a source file, `bynk.toml` or `bynk.schema.lock` marks the plan stale with a banner, and runs no plan: **Refresh** does.
- **Deployment diagram: interaction and export** (#267, slice 4 of #219). Click a context, or press Enter on it, to open its source; a Durable Object or cron the language server can place does the same, and everything without a declaration is inert (not focusable). An **Environment** dropdown in the page switches environment (it plans, as **Refresh** does), with an **Other…** entry that opens the environment picker for one `bynk.deploy.lock` does not record yet. **Bynk: Show Deployment Diagram** reopens on the workspace's last environment, and asks again if that one is no longer in `bynk.deploy.lock`. **Show secrets** hides or shows secret names in the drawing (names only; a plan carries no values). **Copy as Mermaid** copies a flowchart with secret names left out, and **Save as SVG** and **Save as PNG** save what the page shows, in the current theme's colours.
- **Deployment diagram: size, versions and Revert** (#268, slice 5 of #219). Each Worker the plan gave a size shows it against Cloudflare's limit as `3.2 MiB / 64 MiB` (the uncompressed bundle; amber with ⚠ past 80%, red with ✗ past the limit, the compressed size and the five largest modules in the tooltip), and no badge at all when `bynk` reported no size. A plan's own `limit_bytes` is not used yet (bynk has not said what it means). **Show versions** is opt-in: it asks Cloudflare, through `bynk revert --dry-run`, for each Worker's live and rollback-target version, and says "Versions need Cloudflare credentials" when `bynk` finds none; the extension reads and prompts for nothing. A **Revert** list offers each Worker `bynk.deploy.lock` records as deployed and starts **Bynk: Revert…** for it, with the same dry run, confirmation and extra production confirmation as the Environments view (a Worker group goes back with `--worker`). Nothing runs in an untrusted or virtual workspace, and the diagram runs one plan, revert or version check at a time.
- **Deployment diagram: R2 and D1 chips** (#269, slice 6 of #219). An R2 bucket and a D1 database now have chips of their own, each with a glyph and a word (`▣ R2 bucket: R2_FILES · reuse`, `▤ D1 database: D1_ORDERS · create`), what the next deploy does (an R2 `recreate`, which a changed jurisdiction causes, reads "recreate (jurisdiction changed; old bucket kept)" and is outlined amber with ⚠, because the old bucket and its objects stay where they are; an action the plan adds later is shown as it is), and the jurisdiction and the D1 migration count and file names in the tooltip. Buckets and databases the ledger holds and the manifest no longer declares are drawn as ghosts, never connected. Both have legend entries. Any other binding kind is still a generic chip, and the Mermaid copy reads `R2 bucket: …` and `D1 database: …`.
- **Revert checks its preset** (#268). `bynk.revert` called with a Worker, context or value the project and its ledger do not have, or one of the wrong type, now refuses with a message and runs nothing, instead of passing it to `bynk revert --dry-run`.
- **Virtual workspaces** (#270). The extension now declares limited support for virtual workspaces, folders on a non-`file:` file system such as GitHub Repositories or vscode.dev. On vscode.dev and github.dev nothing changes: the web build already works. In desktop VS Code on a virtual folder, only syntax highlighting, snippets, inline doc rendering, notebook files and the playground commands work: the language server is no longer started for a folder it cannot read (the status bar says **Bynk: limited**), and every command, view, task, debug configuration, language-model tool and the `@bynk` chat participant that runs `bynk` is hidden or says it is unavailable, instead of failing with a missing-directory error. In a workspace that mixes a virtual folder with a local one, they work on the local folder and refuse the virtual one. Adding a local folder to an all-virtual workspace asks for a window reload.
- **Worker bundle size against Cloudflare's limit** (#226, part 1; needs `bynk` v0.884.8 or later, bynk-lang/bynk#3792). A status bar item shows the largest Worker's uncompressed size against the limit (amber past 80%, red past it), the Environments view shows each Worker's size with its five largest modules in the tooltip and "+120 KiB since last build" once there are two measurements, and **Check Deploy Readiness** fails when a Worker is over the limit. The limit is 64 MiB on every plan: since 4 September 2026 Cloudflare checks only the uncompressed bundle and the 3 MB (Free) and 10 MB (Paid) compressed limits are gone, so `bynk.platform.plan` plays no part (the Worker-size row of the limits table cites the changelog). A limit `bynk` reports as `limit_bytes` is preferred when present. Sizes are `bynk`'s: from the deploy plan the extension already runs, or from the new **Bynk: Measure Worker Sizes**, which runs `bynk build --target workers --format json`; opening a folder runs nothing. The extension never measures a bundle itself. With a `bynk` that reports no sizes, or a Worker `wrangler` could not bundle, nothing is shown and the readiness check says it was not checked, never passed. The deployment diagram shows the same sizes (see below).
- **Test coverage on the architecture map** (#217). After **Run with Coverage**, each service and agent says how many of its handlers were tested (`2 of 3 handlers tested`; an agent whose state model is known says its transitions), a collapsed unit carries the same summary for everything it holds, and an open unit marks its members. A member is marked by a dashed amber (not tested), dotted green (partly tested) or solid green (tested) outline and by a word in its tooltip and accessible name, never by colour alone; a handler with no executable line is left unmarked. It is whole-run line coverage, so it says a handler's lines ran, never which test reached it, and warns when the source has changed since. **Show test coverage** hides it and **Bynk: Clear Model Coverage** removes it. It needs the declaration ranges `bynk/architectureModel` sends from bynk v0.884.8; with an older server the map is unchanged and says coverage needs a newer `bynk`.
- The test explorer shows the value a failed `expect … is` tested, in full, from the case's `actual`: in the failure message and as its actual output (#243). A toolchain that predates the field behaves as before.

### Changed

- **The extension loads less at start-up, and most features load the first time they are used (#333).** The core `out/extension.js` goes from 968.7 to 663.5 KiB (30% smaller): the Test Explorer, dev server, debugger, Project, Query and Impact views, notebooks, deploy, the model diff, the rename middleware and the rest are now their own bundles under `out/features/`, loaded on first use, and a module that both the core and a feature use exports only the names the feature takes. The desktop total goes from 3836.3 to 3091.1 KiB: the virtual-folder language server runs the client the extension already holds (`virtualServer.js` is 9 KiB, not 410), and the diagram and Markdown views load their engine once, from `out/runtime-diagram.js` and `out/runtime-markdown.js`, as they already load ELK. Nothing changes in what the features offer; if a view's shared script cannot load, the view says which one and to reopen it, instead of staying blank. A shared module is still one instance in the core and every feature; a default import of a shared module now fails the build.
- **The extension now needs `bynk` v0.909.1 or newer.** `bynkServerMinVersion` moves from v0.902.18 to the current pin. An older language server gets the "needs a newer bynk" error with the ways to update it. The golden fixtures for `bynk/typeModel` and `bynk migrate status` are the v0.909.1 output, and the test code and the contract check that kept an older shape of each are gone.
- **Declaration keywords are coloured only where they are keywords.** Bynk now reserves `actor`, `adapter`, `agent`, `binding`, `capability`, `commons`, `consumes`, `context`, `cron`, `exports`, `http`, `invariant`, `property`, `provides`, `queue`, `service`, `transition`, `transparent` and `uses` only where they open a unit or an item, as it already did `asset`, `case`, `const`, `embed`, `event`, `messages`, `on` and `suite` (bynk-lang/bynk#5095). Elsewhere they are ordinary names, so `let service = route.service` and `Some(agent) => agent` no longer show them as keywords.
- **Show Domain Model asks first above 300 types** (was 150), from a measurement of the request and the layout on generated projects of 100 to 1000 types (#327, #336).
- **Four rarely used features load on first use** (#326, slice 1). Compare Model, the deployment diagram, notebooks (the kernel and the cell commands) and request scenarios (`.bynk-http`) now load their code the first time a command, a notebook or a scenario file needs it, so `extension.js` is about 8% smaller and parses less at activation. Nothing changes in use: the commands, menus, settings and views are the same and still declared up front, and a `.bynknb` still opens at once. If a feature's code cannot be loaded, an error says so and offers to show the output or reload the window.
- **Chat, Revert and Export OpenAPI load on first use** (#326, slice 2). The `@bynk` chat participant is still offered from the start; its code loads on the first request, or when its "Apply @bynk Fix" button runs. **Bynk: Revert…** and **Bynk: Export OpenAPI** load when run. Nothing changes in use; `extension.js` is about 2.5% smaller again.
- **The production watch loads on first use** (#326, slice 3). The watch's hub, its sessions, its status bar item and its commands (**Watch Production**, **Watch Production Traces**, **Stop Watching Production**) load when one of those commands first runs. The Production Errors view, its Problems entries and its code lens are registered from the start, and show nothing until a watch holds data, as before. With the earlier slices, `extension.js` is about 12% smaller than before the split.
- **Code for servers older than v0.902.18 removed** (#308, part 2). The extension no longer reads `bynk.schema.lock` itself to decide a rename, no longer falls back on the server's version for field `replaces`, and no longer opens a read-only locked-shape document for a server without the migration-step action. Each of these now rests on the server saying so (`bynk/lockedSymbol`, `experimental.fieldReplaces`); a server that does not leaves the rename as its own and says it needs a newer bynk. Nothing changes for a v0.902.18 or later server.
- **Minimum supported `bynk` is now v0.902.18** (#308, part 1). `bynkServerMinVersion` moves from v0.434.0 to the current pin. A language server older than that now gets an error saying that a newer bynk is needed and how to update it (point `bynk.executablePath` at a newer binary, update or remove the one on your `PATH`, or download the matching server). Plain rename, which applied below v0.434.0, now applies below v0.902.18.
- **Pinned server moved to `bynk` v0.902.18** (#302). F2 on a `store` field of an agent now renames the declaration and every use (bynk-lang/bynk#4980); because the field is locked you are asked first (see the Added entry for **Rename with replaces** on a `store` field), where `bynk-lsp` v0.884.8 refused with "can't be renamed". The contract-aware rename now asks the server whether `bynk.schema.lock` records a symbol (`bynk/lockedSymbol`) and whether it parses `replaces` (`experimental.fieldReplaces`) instead of reading the lock itself (bynk-lang/bynk#4967, #4968). `bynk deploy --dry-run --format json` reports a Worker's static assets (bynk-lang/bynk#4965, #4976), which the deployment diagram shows (see the entry below). `bynk/agentShape` and structured `data` on `bynk.agent.non_additive_state_change` (bynk-lang/bynk#4983, #4984) are read by the migration-step work (#228, slice 4; see the Added entries for **Compare Stored Shape…** and **Rename with replaces** in the migration step).
- The extension now declares `capabilities.untrustedWorkspaces.supported: false` in its manifest (#261). Behaviour is unchanged: VS Code already treated an undeclared extension this way and keeps it disabled in Restricted Mode until you trust the workspace; the declaration is now explicit and tested.
- The sequence diagram labels each call and reply by its arguments' parameter names where an argument is long: `Raw(body, contentType)` instead of the whole expression, with simple arguments (`order.id`, literals) kept as written and `…` where a name is unknown or already written (a record field). The source text is in the tooltip and the accessible name, and **Show full labels** in the toolbar switches the diagram, and **Copy as Mermaid**, back to it (needs `bynk-lsp` v0.884.8 or later; an older server's labels are drawn as before) (#208).

### Fixed

- **A crashed language server in a virtual folder restarts instead of leaving the folder without features (#369).** On desktop, if the WebAssembly language server's worker died after starting (out of memory, say), nothing noticed and every request waited for ever until the window was reloaded. Now pending requests fail, and the worker is started again with the projects resent. If it crashes again after three restarts within five minutes it is left stopped, with one message in the output channel and one notification asking you to reload the window. Closes #369.
- **A production error whose message was a stack line (#357, bynk-lang/bynk#5185).** bynk before v0.918.2 sends an exception's first stack frame as its `message`, so the watch showed `at fault (…)` as the error text and merged different errors thrown from one place. From bynk v0.918.2 (the pinned v0.923.1 included), which has the fix (bynk-lang/bynk#5194), `bynk tail` sends the exception's own name and message: each error shows its real text, and different errors thrown from one place are separate groups. Before bynk v0.918.2 (from the minimum, v0.909.1), the stop-gap still applies: a message that is a stack frame is treated as no message, so the error shows by its name, the frame goes back to the top of its frames (so the key, location and source mapping use it), and groups with no `.bynk` frame are told apart by their first frame. The error text itself is recovered only with bynk v0.918.2 or later.
- **Known limitation: a `.bynk` frame from `bynk tail` v0.923.1 cannot be opened (#390, bynk-lang/bynk#5287).** With bynk v0.923.1, `bynk tail` gives the frame relative to the Worker's build directory (`../../../../src/app.bynk:15:3`), and the extension refuses a path that leaves the project. The production watch therefore lists such errors under "No `.bynk` frame" until bynk fixes it.
- **A production watch that never started no longer counts Workers (#358).** After a failed start (for example a `bynk` that needs a newer version), the status bar read `staging · 2 Workers · stopped (it failed)` and the tooltip said it was reading from them. It now reads `staging · failed to start`, and the tooltip gives the reason. A watch that started and later failed keeps its Worker count and "stopped (it failed)".
- **One prompt for a contract-affecting rename (#298).** A newer `bynk-lsp` (bynk-lang/bynk#5003) warns, with a change annotation that asks for confirmation, when a rename would drop a stored value. Where the extension asks that question itself (**Rename with `replaces`**, **Rename anyway**, Cancel), it now drops the server's annotation, so you are asked once. Where it does not ask (the check ran out of time, the server could not say, or the lock does not record the field), the server's warning stays, so a rename is never left with no warning.
- **A schema change the compiler could not classify** (its agent's file does not parse; a newer `bynk` reports it as `unknown`) is now said so. The Contract Diff view counts it as "not classified", gives it its own colour and a sentence saying why, Deploy Readiness warns instead of passing, and State Migrations shows a written step as incomplete because the file does not parse, rather than waiting on the older "no longer declared" row. A live service that a file which does not parse may provide is likewise "not classified" (Contract Diff, Environments, Deploy Readiness), not shown as removed (#238, #228).
- **Write Migration Step… on an accepted class** no longer shows "the migration step is accepted" twice when the command is the first to see the class accepted. Another class's announcement is unaffected.
- **Compare Model with the diff panel focused.** Running **Bynk: Compare Model** while the diff panel (or another webview) has the focus now compares the project it last compared, if its `bynk.toml` still exists, instead of silently doing nothing; with no such project it uses the workspace's project, and says so when it cannot tell which one.
- **Diagram exports carry their own class** (#280). **Save as SVG** and **Save as PNG** from the architecture, component, state and timing diagrams gave the file's root the sequence diagram's `bynk-seq` class and `data-drawing="sequence"`; each now says what it is (`bynk-struct` or `bynk-timing`, and its own drawing type). No style rule depended on `bynk-seq`, so the saved pictures look as before.
- A deploy plan that `bynk` refuses (`refusals[]` in `bynk deploy --dry-run --format json`, which now exits non-zero) is no longer read as a generic failure: Deploy… and the deploy readiness check name each refusal's code and message verbatim, and the check fails (#260). An older `bynk` with no `refusals` field behaves as before.
- **A notebook cell no longer passes on an `expect` the toolchain's report leaves unexplained** (#251). With a newer `bynk eval`, a failed expectation that matches no `expect` in the cell is now shown as a failure of its own and fails the cell, and an `expect` the report does not name fails with a note, instead of reading as a pass.

## [0.884.8] - 2026-12-03

Built against `bynk` v0.884.8. Typed HTML highlighting, platform-limit hints, Revert for a deployment, and notebooks that follow the toolchain's newer `bynk eval`.

### Added

- **Notebook `expect` lines follow a newer `bynk eval`** (#251). Since the pinned `bynk` v0.884.8 every `expect` in a cell is checked in one run and reported with the values compared, so a failed `expect` no longer reads as a pass. An older toolchain still stops at the first failure and the cell is re-run as before. A queue handler's verdict (`{ variant: "Ack" }`) is shown, and promoting the cell offers `expect response is Ack`.

- **Typed HTML highlighting** (bynk-lang/bynk#4717, typed HTML #3927). `html"…"` and `html"""…"""` strings are highlighted as HTML with `\(…)` holes (the scopes of a `"""html` body plus `meta.embedded.html-fragment.bynk`), and `template` is a contextual keyword in `template name: Fields = "path"`. A new injection grammar, `text.html.bynk.template`, scopes `\(name)` placeholders in `.html` template files. It colours every `\(…)` in any HTML file; the language server's semantic tokens mark only the real placeholders.

- **Platform limits: CPU-time notes and payload-size hints** (#225, part 1). The Workers limits (subrequests, CPU time, KV value, queue message, Durable Object value, request and response body) are in one dependency-free table, `src/platformLimitsCore.ts`, each with its Cloudflare documentation URL, for the free and paid plans; the new **`bynk.platform.plan`** (`free` or `paid`, default `free`, the lower limits) chooses the column. **CPU time:** when the time a request spent outside its traced calls (its duration less its steps', or the whole duration if the steps overlapped) in **Show Request Timing** is at least half the plan's CPU limit, the legend gains a note that names the slowest calls and says plainly that a trace's time is wall-clock time in `bynk dev` (bynk v0.639.1 reports `duration_ms` and a `ms` per step, no CPU time), that Workers limit CPU time, which is lower, and that it is not measured here; a request that mostly waited on calls gets nothing, since waiting is not CPU time. The note follows `bynk.platform.plan` on an open page. **Payload sizes:** an Information diagnostic from source `bynk limits` on a queue (`on message`) handler whose message holds a `Bytes`, a `List` or a `Map` that its type does not bound, saying the message *may* pass the queue-message limit (the code links to the docs); an HTTP request body is not flagged, since the platform refuses an oversized one before the Worker runs; `bynk.platform.limitHints` turns them off. It reads `bynk/wireContract` only, so it flags less rather than more: a `Bytes` with a length predicate and a bare `String` are not flagged, and a value written to KV, stored in an agent or emitted as an event is not, because the models do not say which value goes there (`bynk/agentStateModel` names a write's field but not its type, and the architecture model a KV capability but not what is written to it). **Not done:** the subrequest warnings (a handler whose calls sit inside a fold, map, loop or recursion), which need bynk-lang/bynk#3791; nothing is guessed until then.

- **Revert… for a deployment** (#222, part 1). **Revert…** on an environment, a Worker group or a context in the Environments view (right-click), and **Bynk: Revert Deployment…** in the Command Palette, make a Worker's previous deployment live again with `bynk revert`. It runs `bynk revert --dry-run --format json` first and writes what it would do, or each refusal and why, as `bynk` reported it, to the **Bynk Revert** output channel; a refusal (D1 migrations the live version applied, newer agent state, contract skew, a replaced resource id, a secret change, or anything `bynk` cannot establish) ends there and changes nothing. Only a clean dry run leads to a modal naming the environment and the Worker(s); an environment that reads as production (`default`, `prod`, `production`, `live`) also asks for its name to be typed. The real `bynk revert --yes` (unlike Deploy and Sweep, which hand `bynk` a terminal: it runs as a child so its output can stream, after the dry run and this confirmation, and `--yes` never overrides a refusal) then streams to the same channel and the Environments view refreshes. A Worker group goes back by `--worker <key>` and the confirmation says every member goes back together; a context in a group is turned into its group. The extension never passes `--accept-schema-ahead`, `--accept-secret-changes` or `--to`, and never reads, stores, prompts for or logs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`: when `bynk` reports them missing, the extension says so and points to the docs. The dry run restores a rewritten `bynk.schema.lock`, as the deploy plan does. Gradual rollouts (part 2) are blocked on bynk-lang/bynk#3789.

### Fixed

- **A `hint` from `bynk eval` is no longer an error** (#251). A cell whose run reported a hint (for example `bynk.http.body_cap_defaulted`) was shown as failing. Hints are information.

## [0.639.5] - 2026-11-19

Built against `bynk` v0.639.1. A timing diagram for request traces, a deploy readiness check, and edge-case tests generated from refined types.

### Added

- **Generate Edge Cases… from Send Request and from a scenario step** (#233). The **Send Request** panel has a **Generate edge cases** button for the route it is showing, and a step of a `.bynk-http` scenario that resolves to a route (the one `Run step` would send to) has a **Generate edge cases for `METHOD /path`** code action (the lightbulb or `Ctrl+.` on the step; a step that resolves to no handler, or to several contexts' with none named, gets none, and no line is added to a scenario). Both run **Bynk: Generate Edge Cases…** itself with the route they resolved, so there is one generation path: the command now also takes a route reference (a file of the project, and the route's context, method, path and service) beside a file and a position, and looks the route up in the language server's listing of the project's handlers, so a reference that names nothing listed generates nothing. The panel's button posts only the shown route's key; the host rebuilds the reference from its own copy of the route, never from a route or file the page names.
- **Edge-case notebooks from refined types** (#229). **Bynk: Generate Edge Cases…**, with the cursor on an HTTP handler (or the opt-in `Edge cases` CodeLens, `bynk.edgeCases.codeLens`), writes a notebook of boundary values for the route's refined inputs and opens it. Each refined field of the request (a body's record fields, a path or query parameter; from `bynk/wireContract`) gets values from its type's predicates (`bynk/refinedTypeModel`): at and just past each `InRange` bound, `-1` and `0` for `NonNegative`, `0` and `1` for `Positive`, empty and one character for `NonEmpty`, at and just past a `MaxLength` (just short of and at a `MinLength`, around a `Length`), and the explorer's examples for a `Matches` pattern. **The compiler decides accept or refuse**: every value is run through the real constructor, `Type.of(…)`, in one `bynk eval`, and each cell is written from that answer. One field varies at a time and the others hold a value the compiler accepted, so a failure names one field. An accepted value becomes a handler cell (the typed call, with an `expect` for the route's one 2xx variant: the handler's own constructed variant is preferred to the declared `Ok`, which the contract lists beside it); the notebook then runs, and **Promote Notebook to Suite…** turns it into a suite, with no second path. **A refused value is asserted on the constructor** (`expect Percent.of(101) is Err(_)`), not through the route: at the unit tier a value that breaks a refined type does not compile as a call's argument (`bynk.refine.literal_violates`), and the raw `Wire(…)` input that reaches the route's own refusal is `system`-tier only (`bynk.test.wire_needs_system`), which `bynk eval` does not run (bynk v0.639.1). Left out, and listed in the notebook: a `Float` bound, a bound beyond 2^53 or a length over 256, an opaque type, a refined type inside a list, an option or a sum, and any predicate the extension does not read. So that the route's own refusal is covered, the refused values are also written to `edge-cases/<route>.bynk-http`: a scenario step each, the value sent raw in the JSON body (or path) with the other fields valid, expecting `400` (the Book: a refined violation is a `400` `RefinementViolation` before the handler runs; documented, not asserted by the extension's tests, and run with **Run scenario** against `bynk dev`). A credential is `{{env.AUTHORIZATION}}`.
- **Deploy readiness: one "Ready to deploy?" check per environment** (#221). **Bynk: Check Deploy Readiness…** (and a step before **Deploy…** and **Show Deploy Plan**) shows one panel of checks for a chosen environment, each passed, a warning or failed, and each linking to the view that fixes it: breaking service contracts against what is live, and event or agent schema changes against `bynk.schema.lock` (`bynk/contractDiff`); pending state migrations (`bynk migrate status`, read as the Environments view does, group Workers included); secrets still to be given and what the deploy would leave behind (the plan's `secrets`, `secrets_complete` and `orphans`); a context moving Worker script; and the Test Explorer's last whole-project run (stale once a source changes). A **failure** is only ever a refusal `bynk` itself makes (a breaking schema change, a plan it cannot make, a Worker-script move), and it blocks the extension's Deploy; a **warning** allows **Deploy anyway** after a confirmation that names it. Deploy… opens the plan straight away when everything passes and the panel first otherwise; Show Deploy Plan always opens the plan, with the verdict above it. Read-only, and secret values are never read, only names. Results are cached per environment and source state and the open panel refreshes on save. **Worker size** against the limit shows "not available with this bynk" and is never shown as passed; it needs bynk-lang/bynk#3792. **Bynk gaps found:** (1) v0.639.1 reports the "context moving Worker script" refusal (`bynk.deploy.agent_move_refused`, #3562) only as the dry run's failure, exit 1 with one line on stderr and no plan, so the check reads that line (the code, and the context, agent and scripts from its wording) and the plan-based checks are then *not checked*; it is not a field of the plan. (2) `bynk deploy --dry-run` writes `bynk.schema.lock` (and its disposable `.bynk/deploy` build output) even when it only plans or refuses, unlike `bynk check` and `bynk migrate status`; the extension puts a lock that existed back, byte for byte, after every plan it runs (a lock the run creates is left alone). **This changes Show Deploy Plan too:** its plan run no longer leaves `bynk.schema.lock` rewritten. Both are known limits until `bynk` changes. A breaking service contract against what is live is the most prominent warning: set apart in the panel and first in the "Deploy anyway" confirmation, with the compatibility reasons for each break.
- **Request traces: a timing diagram of one request** (#218). **Bynk: Show Request Timing**, from the trace picker on the sequence diagram (a **Show Request Timing** button), as a command (the newest request), and as a choice on the message **Show Last Request Trace** shows when the newest request has no handler to open, draws one request as a UML timing diagram with the diagram engine: a lifeline per participant (the handler, each capability, each called Worker or agent), a shared time axis in ms from the request's start, and a bar per step. A `call` step whose callee was traced too (the `request`/`parent` join, bynk v0.632.2) expands into the callee's own steps, nested under it. The **longest chain** is outlined: the longest step at each level, followed into the callee (with durations only every step runs in turn, so this is where most of the time went, not a critical path; a start time per step would allow a real one). A failing step is red and a pending one amber and dashed, as on the sequence overlay; hover shows the step and its duration, and click or Enter opens the call site. Pick another request of the route in the page, or compare with one: the two are stacked on one scale, with each step's change against the first (steps are aligned with the same `compareTraces` as the sequence view's comparison). **Copy as Mermaid** writes a `gantt` chart (times rounded to whole milliseconds), and the view has the engine's zoom, pan, minimap and SVG/PNG export. **Durations only:** a `request` event's step carries `ms` and no start offset (bynk v0.639.1, `bynk/src/trace.rs`), so overlap and gaps cannot be known; steps are laid end to end in the order they ran, and the legend, the exported SVG and the gantt text say so; a start time per step is proposed in bynk-lang/bynk#3787. Traces stay in memory and are never logged.

## [0.639.4] - 2026-11-19

Built against `bynk` v0.639.1. Bynk notebooks become a way to write tests: `expect` lines, promoting cells and notebooks to test suites, and calls for every handler kind. A matching `bynk-lsp` is no longer reported as older than the extension.

### Added

- **Insert Handler Call… for every handler kind** (#213). The picker lists every handler of the cell's unit, grouped by kind (HTTP routes, `on call`, cron, queue, events), not only HTTP routes, and writes the call at the address a unit-tier case uses: `svc.call(args)`, `svc.schedule("<expr>")` with the handler's exact schedule (and the scheduled time when it takes `at`), `svc.message(msg)` and `svc.event(e)` (the default envelope, so an `env` parameter needs nothing). Arguments are typed placeholders from the wire contract, with a `by` clause where the handler runs as an actor that carries an identity. A cell shows the value of the call as an expression cell does: a `call` its handler's type, a `schedule` `Ok(())` or `Err("…")`, an `event` `()`. The `HttpResult` `match` stays HTTP-only. A `QueueResult` has no wire shape in `bynk eval`, so a queue cell says the call ran and there is no value to show (bynk v0.639.1; bynk-lang/bynk#3700). Promoting a cell offers checks that follow the result type: `expect r is Ok(_)` or `Err(_)` for a schedule, a record's fields or a scalar's equality for an `on call`, and `r is Ack` or `r is Retry(_)` for a message, neither ticked since the verdict is not shown. A call that rebinds a name an earlier cell bound no longer drags that cell's call into the case. A unit payload now shows as `Ok(())`, not `Ok(null)`. WebSocket handlers (`open`, `message` and `close` on a test connection) are not offered yet: the picker lists their service and says so, and the call can be written in the cell by hand.
- **Promote a Bynk notebook cell to a test case, and a notebook to a suite** (#210). **Bynk: Promote Cell to Test Case…** writes a code cell as a `case` in the unit's unit-tier suite (`tests/<unit>.bynk`, creating it when there is none), and **Bynk: Promote Notebook to Suite…** writes every code cell of one unit as a case each. The cell's `stub`s go to the case and its `consumes` to the suite, the earlier cells' `let`s it uses are written ahead of it, its `expect` lines are kept, and a handler cell's call is bound. The cell's output is offered as checks to tick (a response's variant and payload fields, a value's equality, variant or fields, a refined-type cell's accepted or refused candidates), and only what is ticked is written. The Markdown cells above a cell become its doc comment, the nearest heading its name (which you confirm), and the notebook's first heading the new suite's doc comment. A case is added to an existing suite before its closing brace without touching what is there, the result is checked with `bynk check` in a scratch copy of the project with your unsaved buffers, nothing is written if it doesn't check, and a summary lists what was not carried. Built on `buildSnippet`, `notebookHandlerCore` and the typed-call writer of **Promote Scenario to Test Suite**. A notebook with cells of several units writes each unit's cells to that unit's own suite in one go, with one summary and one check over all of them before anything is written. Known Bynk limits: two literal `expect`s on one value fail to compile (bynk-lang/bynk#3775), so one equality is offered per value; `bynk eval` cannot return an `HttpResult` (bynk-lang/bynk#3700), so a response is asserted from the variant and payload the cell already decoded.
- **`expect` lines in Bynk notebook cells, with pass/fail shown inline** (#209). An expression or handler cell may contain `expect` lines, as a unit-tier `case` does (`expect r is Created(_)`, `expect trace(Mailer.send).length() == 1`). Running the cell shows each as passed or failed in an **Expectations** output (with JSON as an alternate), puts a ✓ or ✗ after the line, and reports a failure as an error on its own line with the values compared, as `bynk test` gives them. The value or response is still shown, and a cell with a failed `expect` fails its run. `bynk eval` (v0.639.1) stops at the first failed `expect` and returns no value, and reports its position in the synthetic file it spliced the snippet into, not in the cell; so the extension matches a failure to its `expect` by the text the message quotes, and runs the cell again with each failed `expect` blanked out until one completes (one more run per failure, within the cell's one time limit), which gives every outcome and the value. A handler cell's generated `match` over the response now follows the `expect` lines after the call. The output says when a cell took more than one run. Known limits: two `expect`s that contradict each other on the same value fail to compile (`bynk.codegen.tsc_failed`), and the same `expect` written twice may be marked on the wrong one. Earlier cells' `let`s carry forward; their `expect` lines don't.

### Changed

- **Playground links say that Run only calls `service playground`.** The playground's Run now calls only the `on call` handler of a service named `playground`. **Copy Playground Link** and **Open in Playground** still send your code as it is, but now note when it has a service with an `on call` and none named `playground`; the README says the same.

### Fixed

- **No more "older than the … this extension expects" warning for a matching `bynk-lsp`.** A language server from `PATH` or `bynk.executablePath` was checked against the extension's own version. Since the extension has had patch releases of its own (0.639.2, 0.639.3, built against `bynk` v0.639.1), every matching server was reported as older, and the warning added that "the downloadable server is older still". Every server is now checked against `bynkServerVersion`, the `bynk` release the extension is built against. One older than that still gets the warning, with **Download Matching Server**; a newer one gets only a note in the output channel.

## [0.639.3] - 2026-11-17

Built against `bynk` v0.639.1. Handler and refined-type cells in Bynk notebooks; coverage on the project sidebar.

### Added

- **Handler cells in Bynk notebooks** (#191). A code cell that starts with `// @handler` calls a handler of its unit the way a unit-tier test case does (`stub` lines, then `let r <- api.POST("/todos", Todo { … }) by User(UserId.unsafe("bob"))`) and shows the response as the `HttpResult` variant and its payload, in Bynk's terms (`Created({ done: false, title: "a" })`, with the status), with the JSON as an alternate output. It is ordinary Bynk source, not a request form. **Bynk: Insert Handler Call…** picks a route of the cell's unit from the language server's wire contract and writes the typed call with placeholder arguments of the right types and the `by` clause for an actor the route admits. A cell runs in the unit's own unit-tier suite (`bynk eval --suite`) when it has one, so the suite's `stub`s, `fn`s and fixtures apply (the output says so, and that the suite's stub answers where it and the cell both stub an operation), and without one otherwise. When the call is the cell's last statement the extension reads the response by appending a `match`; a cell that ends in something of its own is shown as an expression is. `trace(Cap.op)` records are not shown: a snippet can read them (`trace(Cap.op).length()`) but not return them, since `bynk eval` has no wire shape for `HttpResult` or for the record type of a call (bynk v0.639.1; bynk-lang/bynk#3699, #3700).
- **Refined-type cells in Bynk notebooks** (#192). A code cell that starts with `// @refined Percent` and lists candidate values, one per line, runs each through the real compiled constructor `Percent.of(…)` in a single `bynk eval` call and shows one table: the candidate, `accepted` or `refused`, and for a refusal the `ValidationError`'s message. A candidate that doesn't type-check as the constructor's argument is marked `does not check`, with its diagnostic on its own line, and the rest still run. Like every cell, it runs only when you run it, in a trusted workspace; on vscode.dev notebooks open but have no kernel.
- **Coverage on the project sidebar** (#188). After **Run with Coverage**, each handler node in the Bynk sidebar says whether its lines ran (`tested`, `partly tested`, `not tested`; a handler with no executable line is left unmarked), and each agent node says `3 of 5 transitions tested` from its state model, or the share of its handlers tested when the model has none. The marks are cleared by **Bynk: Clear Model Coverage**, refreshed when a coverage run lands, and the tooltip warns when the source has changed since the run. Line-level and whole-run, so it says its lines ran and never which test reached it.

## [0.639.2] - 2026-11-17

Built against `bynk` v0.639.1. Request traces, live agent instances and test coverage on the model views; the Query and Impact views; Bynk notebooks; Worker groups.

### Added

- **Request traces on the sequence diagram** (#143). The dev server now starts with `bynk dev --trace-events`, and each request it serves can be shown over the diagram of the handler it went through: the calls it made (capability, cross-context and agent), in order, coloured with the time each took; the branches and calls it did not take faded; a failing call in red; and the request's error with stack frames that open the `.bynk` source. Pick among the last 20 requests per route (ids in a path, such as `/orders/42`, count as one route; the latest is shown by default), or compare two to see which calls were slower. **Send Request** has a **Show trace** button, and **Bynk: Show Last Request Trace** opens the newest one. A call into another context shows the callee's own request when it was traced too (bynk v0.632.2). Traces stay in memory, are never written to a log, and carry no argument values. The new `bynk.dev.traceRequests` setting (on by default) turns it off; the flag is passed only to a `bynk` of v0.627.1 or later, and an older one starts as before, with a note in the Bynk Logs channel.
- **Bynk: Show Impact** (#146): for the type, event or service at the cursor, an **Impact** view in the Bynk sidebar (also on a `.bynk` file's context menu) lists everything that depends on it, each row opening its source. **Other units:** those that mention it, consume its unit or call it across contexts (bynk#3582, v0.626.1; handler `calls`, v0.634.4). **Events:** emitters and subscribers (bynk#3583, v0.625.3). **The boundary:** the handlers whose wire contract carries it in the request or the response, what the contract diff reports changed against `bynk.schema.lock`, and the deployed service contracts that changed, with their environments. **Generated client:** the carrying `from http` routes, when `bynk.toml` has `[build.client]`. **Tests:** the cases that mention it. It says what it could not tell, such as an unreadable contract diff or an older server's missing calls.
- **Bynk Query view** (#148): a **Query** view in the Bynk sidebar (also **Bynk: Show Query View**) with four ready-made questions about the open project, each a list that opens its source. **Events:** who emits each event and who subscribes, with how each is delivered (bynk#3583, v0.625.3). **Capabilities:** per context, what it declares, consumes and provides, the handlers that use each through `given` and the suites that `stub` it. **Reachability:** the handlers from which a capability can be reached, through `given` and the calls between handlers across contexts (each handler's `calls`, v0.634.4; call hierarchy across contexts, bynk#3582, v0.626.1). **Untested:** the routes, handlers and agent transitions no line of which ran in the last coverage run; it is line-level and whole-run, so it says "no line ran", never which test reached what. Each answer says what an older language server could not tell it.
- **Live agent instances on the agent state view** (#145). While `bynk dev` runs (started from the editor), the view gains a **Live instances** section: the instances of the agent that a handler has addressed in this session, by key. Choose one to see its stored state in Bynk's own terms (`Placed`, `Ok(42)`), its schema version beside the class's current one (with a link to State Migrations when it is behind), and its recent transitions, which you can step through with Back, Forward and Latest. The state diagram marks the state the instance, or the step you are on, is in. It reads the local dev server only, through `bynk dev inspect` (bynk#3581; needs `bynk` v0.633.2 or later for the history, v0.639.0 for Worker groups), and never writes, migrates or runs a handler. What an instance holds is shown in the view and is not logged anywhere. A transition a handler or `invariant` refuses is never committed, so it has no step to mark.
- **Test coverage on the model views** (#144). After **Run with Coverage**, the agent state view and the sequence diagram mark what no test ran, by projecting the run's line coverage onto each element's source range:
  - **Agent state view:** a transition is dashed amber when none of its lines ran, solid green when they did; a state no tested transition enters is marked too, and the handler × state table adds `✗ not tested`. The counts read "3 of 5 transitions tested". Clicking a transition still opens its source.
  - **Sequence diagram:** calls and sends, and each branch of an `if` or `match` (using the arm's own range, bynk v0.625.2 and later), are marked the same way, with "N of M calls tested" and "N of M branches tested".
  - **Honest about what it is:** coverage is line-level and whole-run, so an element counts as tested when its lines ran; the view says it cannot say which test reached it. It also says when the run started, and warns when the source has changed since (an unsaved edit, or a newer file). A path or branch whose lines hold no executable statement is left unmarked rather than claimed.
  - A **Show test coverage** checkbox hides the overlay, and **Bynk: Clear Model Coverage** removes it; the next coverage run replaces it. Marks never depend on colour alone: each carries a word on its tooltip and accessible name.
  - Each branch is judged by its own body lines, so an `else if` arm is not counted as tested when only a later arm, or only its condition, ran. **Run All with Coverage** over several projects keeps every project's coverage.
- **Bynk notebooks** (#151, expression cells): a `.bynknb` notebook of Markdown and Bynk cells, made with **Bynk: New Notebook**. Running a cell evaluates it with `bynk eval` (`bynk-lang/bynk#3585`, v0.629.3 and later) in a unit of the project, shows the value and its type in Bynk's terms, and puts a cell's compile errors on the cell. A cell runs only when run, never on open, hover or save, and stops after `bynk.notebook.timeoutSeconds` (60). A cell's unit is its first line's `// @unit name`, else the notebook's (**Bynk: Choose Notebook Unit…**). Earlier cells' `let`s carry forward: the extension sends them ahead of the cell, since `bynk eval` keeps no state between runs. Unsaved `.bynk` edits are evaluated, and outputs are never saved to the file. Desktop only; handler and refined-type cells are to follow.
- **Compare Model compares agent invariants** (#154). An agent's `invariant`s and `transition` rules, which `bynk/agentStateModel` now reports (bynk#3608, v0.633.5), appear under **Agent states** as added, removed, or changed (with the predicate before and after). A rule is identified by its kind and name, and a change to its documentation alone is not reported. Against an older server nothing is reported, as before.
- **Request scenarios check captures and expectations against the response type** (#160). With `bynk/wireContract`'s `success` and per-response `payload`/`body` (`bynk-lang/bynk#3609`, v0.633.4 and v0.633.9), `{{create.body.id}}` and `? body.id exists` are checked against what the earlier route answers: `T` for a status that carries a value (or the declared success when the step expects no status), and only `error` for an error message. Raw bodies, redirects and statuses the handler doesn't name are skipped. A captured value is also checked against where it lands, in a body field or a path parameter (a string into an `Int`), and `? body.x == <json>` against the field's type. Every one of these is a warning, never an error. A server that doesn't send the types checks as before.
- **Promote to test suite writes more of a scenario** (#160): with the response type known, `? body.name contains "x"` on a String field becomes `expect item.name.contains("x")`, and `? body.id exists` on a field the type requires is noted as holding by its type.

### Changed

- **Compare Model classifies an HTTP handler's response from the server's own shape,** not an inferred one (#154). `bynk/wireContract` now reports each handler's `success` type (bynk#3609, v0.633.4) and each response's `body` (v0.633.9: a value's type, a message, a redirect, raw bytes or a stream). Each response the two revisions share is compared by that body, so a type used in both the request and a response is now checked as a response too (a removed field is breaking there), and a response whose body changed kind is breaking. A response only the later revision declares is still breaking, and one only the earlier declared is compatible. The server does not yet report an `on call` handler's response type (bynk-lang/bynk#3687), so that is still inferred from the boundary types the request does not reach; a cron, event, message or websocket handler has no response, so only its request is classified. The page's note says both.
- The **wire contract view** names the `Rejected` handler kind that v0.639.1 sends.

### Fixed

- **Worker groups (`[deploy.workers.<key>]`) are understood** (#182). A context in a group runs as part of the group's one Worker, which Bynk names by the group's key, but the extension assumed one Worker per context. It now reads the groups from `bynk.toml` and routes every context → Worker lookup through them: the Environments view shows a group as one node holding its members (not as "not deployed" contexts beside an unrecognised Worker), Send Request and scenarios on the dev server go to the group's single port, scenarios against a `[test.targets]` target use the URL keyed by the group, and the Contract Diff filter on a group covers every member. Deploy and Show Deploy Plan offer a group as one choice and pass `--worker <key>` (`bynk deploy --context <member>` is refused); Tail Deployed Logs tails the group with `--context <key>`. Sweep Migrations declines to sweep a group member's classes, because `bynk migrate sweep` aims them at the wrong Worker (bynk-lang/bynk#3686). Projects with no groups behave as before.
- **Compare Model read no handler's wire contract from a revision's checkout** (#154): the language server numbers symbol kinds from 1 and VS Code from 0, and the checkout's handlers were looked up in the wrong numbering, so every handler read as added against the working tree and as removed between two revisions, whatever had changed. The checkout's symbols are now shifted to VS Code's numbering.

## [0.639.1] - 2026-11-17

### Changed

- **The agent state view's machine is redrawn** by the extension's own diagram engine, not Mermaid (model-diagrams track, slice 6). It is now UML state machine notation: a filled dot for the initial state, rounded states, a dashed `?` where a computed write lands, and unreachable states faded. Transitions a `transition` would refuse at commit are red (known) or amber (possible), with ⚠ and the refused `transition`'s name on the label. Clicking a state opens the field and clicking a transition opens its write. The handler under the cursor is marked in the table and on its transitions. The machine has the same zoom, **Copy as Mermaid**, **Save as SVG…** and **Save as PNG…** as the other diagrams, and needs no redraw when the theme changes.
- **Compare Model** draws its architecture map and the changed agents' state machines with the engine too. Added elements are green, changed ones amber and removed ones dashed ghosts, in the theme's source-control colours, each with a `+`, `~` or `−` sign. Clicking a working-tree element opens its source; a ghost opens nothing.
- **Mermaid is no longer part of the extension.** Every diagram draws with the engine; **Copy as Mermaid** still writes Mermaid text for Markdown. The desktop bundles shrink from about 9.1 MiB to 2.6 MiB: Mermaid (5.1 MiB) is gone, and the layout engine (ELK) now ships once, in `out/elk.js`, shared by the four pages that use it, instead of in two of them. Each page is under 110 KiB. `scripts/check-bundle.mjs` now holds every desktop bundle to a size budget.

### Added

- **Bynk: Show Component View** (model-diagrams track, slice 5): one context opened up as a UML component diagram. It is also on the editor title bar of a `.bynk` file.
  - **Inside:** the context's services, agents and providers as parts. Each service lists its handlers as operations, and each agent shows its key, its `store` fields and its handlers.
  - **On the border:** a provided port (UML ball) for each service, and a required port (socket) for each capability the context needs from outside and each consumed service it calls. Connectors show which part realises or needs each port.
  - **Outside, in grey:** the actors and contexts that call in, on the left; the platform, adapters and contexts that satisfy its requirements, on the right.
  - It follows the cursor's context (or pin it), and marks the service or agent the cursor is in.
  - Every element opens its source. An operation's **↗** opens its sequence diagram, and a neighbouring context's **↗** opens that context's component view.
  - Operations, calls, and agent keys and state need a `bynk` language server with bynk-lang/bynk#3657. With an older server the view draws the parts and the ports it can work out from capabilities and `consumes`.
- Moving between the views: each unit on the **architecture map** has a **↗** that opens its component view, and the **sequence diagram** has a **Components** button for the handler's context.

### Changed

- **The architecture map is redrawn** by the extension's own diagram engine, not Mermaid (model-diagrams track, slice 4). It is now a UML system view:
  - The project's contexts and adapters are **components inside a system boundary**. A collapsed one summarises what it holds (`http · 2 services · 1 agent`). Open it in place from the triangle on it (or Space on it) to see its services, agents, capabilities and providers. Which units are open is kept as the map refreshes.
  - **`consumes` cycles are marked** in the warning colour, on the units and the edges.
  - **Actors** (a service's `by` principals) stand outside the boundary, with a call into the service labelled by its protocol (`http`, `queue`, `cron`, …).
  - **Platform wiring:** a capability bound from a platform unit (`from bynk`) draws a dotted edge to that unit, from the service or agent that uses it when the unit is open.
  - **Events**, with who emits and who subscribes to them; **Events** in the toolbar hides them.
  - Clicking any element opens its source, and pointing at one marks its source in the editor, as on the sequence diagram. The map has the same zoom, pan, minimap, **Copy as Mermaid** and **Save as SVG/PNG**.
  - Actors, protocols and member-level wiring need a `bynk` language server with bynk-lang/bynk#3654; an older server's map draws without them.
- The layout comes from ELK (`elkjs`), bundled into the architecture page only.

### Added

- The sequence diagram draws what a `bynk` language server with model-diagrams slice 3 (bynk-lang/bynk#3651) now reports. With an older server the diagram is as before.
  - A `?` is a dashed **`break`** fragment, `[stored?]`, holding the early return.
  - A handler with no principal starts from a UML **found message** (a filled dot) labelled by its trigger: `call hit`, `cron "…"`, `event`, `message`.
  - An agent lifeline names the instance called: `«agent» Limiter[client]`.
  - A call into an agent or a consumed context has a **↗ link** after its label that opens the callee's own sequence diagram (a UML `ref`), moving the editor there too. Click it, or focus it and press Enter.
  - A branch's guard links to its own arm rather than the whole `if`/`match`.
  - **Copy as Mermaid** writes a `break` as a Mermaid `break` block.

### Added

- The sequence diagram has reading aids (model-diagrams track, slice 2):
  - **Pinned lifelines:** the lifeline heads stay at the top while you scroll a long diagram.
  - **Folding:** fold an `alt`/`opt` fragment from the triangle on its tab (or Space on the tab) to a one-line summary. Fragments nested three deep start folded, and your folds are kept as the diagram refreshes.
  - **Zoom and pan:** **−**, **+**, **Fit** and **100%** in the toolbar, Ctrl/Cmd + scroll (around the pointer) or the `+`, `-` and `0` keys; drag the background to pan. A minimap appears for diagrams much larger than the panel.
  - **Cursor sync:** the element under the editor's cursor is marked in the diagram and scrolled into view (a folded fragment stands in for what it hides). Pointing at or focusing an element marks its source in the editor.
  - **Save as SVG… / Save as PNG…** save the diagram in the current theme's colours.

### Changed

- The sequence diagram is drawn by the extension's own diagram engine instead of Mermaid, in UML notation: a call is a solid arrow with a filled head, a reply a dashed arrow with an open head, and a send a solid arrow with an open head. Lifelines show their stereotype (`«capability»`, `«context»`, `«agent»`), and activation bars show when each one is executing. Every element links to its source by identity, so clicks no longer depend on how Mermaid lays out its SVG. The diagram follows the colour theme as you switch, and you can move between its elements with the arrow keys and open one with Enter. **Copy as Mermaid** puts the diagram on the clipboard as Mermaid text, for Markdown (model-diagrams track, slice 1).
- The architecture map, the agent state view and Compare Model's diagrams share one copy of Mermaid instead of bundling one each. The architecture map and agent state view also redraw when you switch colour theme. With the sequence diagram's own engine, the packaged extension carries one copy of Mermaid rather than three, about 11 MB less (model-diagrams track, slice 0).

## [0.614.4] - 2026-11-16

Built against `bynk` v0.614.0. Fixes Run All Tests in a Bynk workspace.

### Fixed

- A request scenario opened while the language server was still analysing its project no longer stays stuck on "No handler serves …" (and **Promote Scenario to Test Suite** no longer keeps refusing with "No step resolves to a route") until a `.bynk` file is edited. The extension took the server's early, empty answer as the project's final list of routes and kept it. It now treats that answer as "not known yet" and asks again when the server finishes an analysis round. This was also the intermittent failure of the promote integration test.
- In a Bynk workspace (a root `bynk.toml` with `[workspace]`, such as
  bynk-lang/showcase), **Run All Tests** no longer also runs the tests at the
  workspace root itself. Every member's tests ran and passed, but the extra run at
  the root failed with "`--format ndjson` streams one project — run it inside a
  member of this workspace". A workspace root groups projects and is not one
  itself, so the extension no longer treats it as a project: Run All runs only the
  members, and a command that needs a project, with no `.bynk` file open, no longer
  falls back to the workspace root.

## [0.614.3] - 2026-11-16

Built against `bynk` v0.614.0. Compare Model draws its differences and compares
two revisions or a pull request; request scenarios run against test targets and
become `system` test suites; the Contract Diff panel can be filtered.

### Added

- **Bynk: Promote Scenario to Test Suite** (`bynk.scenario.promote`, and a `Promote to test suite` CodeLens on a scenario) writes a `.bynk-http` scenario as a `system`-tier suite under `tests/` (#158). Each step becomes a typed call (`api.PUT("/items/:id", "abc", Item { … }) by Visitor`) in one case; a `{{step.body.field}}` capture is the earlier answer's typed value, and `? status == N` is the `HttpResult` variant that carries it. Credentials are the case's `by <Actor>` (you pick the actor), never a header, and an environment value is never written into the suite. What a suite cannot express (response headers other than a redirect's `Location`, `exists`/`contains` and list-index paths, query strings, a step that reads one of those) is listed at the top of the suite and in a summary you confirm before anything is written; a step that cannot be a call is left out with the steps that read it. The suite is checked with `bynk check` before it is offered, in a scratch copy of the project that includes unsaved buffers (`bynk compile --sources-stdin` does not type-check a suite), and nothing is written if it does not check. It is a one-way copy.
- **Bynk: Compare Model with…** now draws the differences on the architecture map
  and the agent state diagrams, not only in the tables (#153). Added contexts,
  members, `consumes` edges, states and transitions are green, changed ones amber
  and removed ones dashed ghosts (struck through on a transition) that do not
  link anywhere, since their source is not in the working tree; every mark also
  carries a `+`, `~` or `−` so it does not rely on colour. The map keeps its
  expandable boxes; a state diagram is drawn for each agent, present in both
  revisions, whose state machine differs.
- **Contract Diff filter** (#157): **Show Contract Diff** on a context in the
  Environments view now opens the panel scoped to that context and environment,
  with a "Showing shop.payment in staging · Show all" chip that clears the
  filter. A filtered view hides the project-wide event and agent changes (they
  belong to no context or environment) and says how many it hid.
  `bynk.showContractDiff` takes an optional second argument,
  `{ context?, environment? }`; the existing `(uri)` form is unchanged.
- **Bynk: Run Scenario Against…** (`bynk.scenario.runAgainst`, and a `Run against…` CodeLens on a scenario) runs a `.bynk-http` scenario against a `[test.targets]` target from `bynk.toml`, using the same target picker as **Run System Tests Against…** (#159). Each step goes to the target's `url.<worker>` for its context; a context the target doesn't serve is reported on that step and nothing is sent for it. A run against a deployed target is confirmed first. A target marked `production = true` is refused (and not offered), as `bynk test --against` refuses it; against a target only *named* `prod`, `production` or `live`, a run that sends `POST`, `PUT`, `PATCH` or `DELETE` asks you to type the target's name instead. Credentials come from the environment only: a literal `Authorization`/token header in the file is refused against a target, a URL carrying credentials is refused, and the target's declared `secrets` are hidden from results along with every `{{env.…}}` value.
- **Bynk: Compare Model with…** classifies each handler's wire contract
  (`bynk/wireContract`) between the two revisions as compatible or breaking
  (#154), in a new Wire contracts section: a handler added is compatible, one
  removed or whose boundary changed breaking, and a changed contract is judged
  as a caller built against the earlier revision would meet the later one — the
  language server's rules for service contracts (a field added to a request must
  be optional or defaulted, a response variant added is breaking, a refinement
  tightened is breaking), applied by the extension to each revision's wire
  contract, with each reason named. Where unsure it says breaking. Agent
  invariants are not compared: `bynk/agentStateModel` does not expose them.
- **Bynk: Compare Model Between Revisions…** compares two revisions (or a
  revision and the working tree), not only a revision with the working tree
  (#155); `bynk.compareModel` also takes a second ref. A pull request in the
  GitHub Pull Requests view gets **Compare Bynk Model for Pull Request**: what
  the pull request changes (the merge base with its base branch) against its
  head, or against the working tree when it is checked out. That extension has
  no documented API or menu for this, so the entry reads its pull request item's
  `pullRequestModel.base` and `.head`; if that shape changes it falls back to
  asking for the revisions. A revision whose `bynk.lock` dependencies are not in
  the store (`bynk fetch` fills it; the compiler and the editor never fetch) is
  analysed without them, and the page now says so instead of leaving its model
  quietly incomplete.

## [0.614.2] - 2026-11-15

Built against `bynk` v0.614.0. New views of where a project is deployed, how it
has changed since a git revision, and saved request scenarios.

### Added

- **Environments view** (#150): a second view in the Bynk sidebar with one node
  per environment recorded in `bynk.deploy.lock`. Each lists its contexts with
  the contract hash of every deployed service, marks the contexts whose service
  contracts differ from the working tree (compatible or breaking, from the
  contract diff), and lists the agent classes whose floor or stored versions lag
  the current one (`bynk migrate status`). The environment's actions are Show
  Deploy Plan, Deploy…, Tail Logs and Sweep Migrations…, each the existing
  command with the environment preset, so their confirmations are unchanged;
  a context has Show Contract Diff. It reads local files and the offline report
  only. The ledger records no deploy time, so the view does not show one.
- **Bynk: Compare Model with…** (`bynk.compareModel`, also on the Source Control
  title bar) compares the project's model with a git revision (#147): pick a ref,
  defaulting to the merge base with the default branch, and a view lists the
  architecture (contexts, adapters, `consumes` edges, services, agents),
  contract, agent-state and capability differences against the working tree, each
  linking to its working-tree source. The other revision is read from a temporary
  `git worktree` analysed by the language server.
- Request scenarios: `.bynk-http` files, ordered HTTP requests you can rerun and share. **Save to scenario…** in **Bynk: Send Request** appends the form to one (under `<project>/scenarios/` by default; credential headers are saved as `{{env.NAME}}`). A step captures values from earlier responses (`{{create.body.id}}`), expects a status, body path or header (`? status == 201`), and is checked against the wire contract: an unknown or ambiguous route (name it with `@context`), a body that doesn't match the handler's type and a capture of a later step show as diagnostics, including after a contract change. `Run scenario` and `Run step` CodeLenses (and **Bynk: Run Scenario**) run it on the dev server with the results inline; a step that reads a failed or missing value is skipped and the run continues. Environment values never appear in results (#149).

## [0.614.1] - 2026-11-15

Built against `bynk` v0.614.0. Editor support for v0.607–v0.614's `bynk client`
and per-file `consumes`.

### Added

- **Bynk: Apply Fixes Across Project…** (`bynk.applyFixesAcrossProject`) runs
  `bynk check --fix=<codes>` for the codes you pick (those in the Problems
  panel, or typed), so a migration such as the per-file `consumes` warnings
  (`bynk.consumes.type_not_selected` and friends) is one command rather than a
  Fix All per file. Open Bynk files are saved first; it reports the files the
  CLI changed and the problems that remain, and shows the CLI's own message when
  it refuses or does not know a code (#130).
- `suite consumes` and `suite as consumes` snippets: a suite with its own `consumes` clause, placed after the header and before the first `case`, as Bynk v0.614 requires (#133).
- The Explorer marks the TypeScript client `bynk client` writes as generated: a `GN` badge and a tooltip on `[build.client] out` from each project's `bynk.toml` (the four modules of `layout = "dir"` too), including when `out` leaves the project. The first edit to one shows a one-time notice, with a Regenerate action when `bynk.generateClient` is registered. Switch it off with `bynk.fileDecorations.generatedClient` (#134).
- **Bynk: Generate TypeScript Client (experimental)** (`bynk.generateClient`), over `bynk client`. It takes an optional project root (a `Uri`) so other features can regenerate a given project. With `[build.client]` in `bynk.toml` it runs with no flags and the CLI writes where the table says; otherwise it asks for a layout, a location and (when there are several) the `from http` services. Unsaved `.bynk` buffers are saved first, routes the client cannot represent are listed in the "Bynk Client" output channel and counted in the result message, and the CLI's refusals (a project that does not check, no matching service, a file it did not write) are shown in full (#131).
- A project whose `bynk.toml` has `[build.client]` is checked with `bynk client --check` after a save that could change its generated TypeScript client. A stale or missing client shows a warning in the status bar, whose menu offers **Regenerate** (when `bynk.generateClient` is available) and **Show difference** (the first differing line from the CLI), and clears once the check passes. A project with errors is skipped. `bynk.client.check` turns it off, and **Bynk: Check Generated Client** checks on demand (#132).

### Fixed

- Web: the per-file `consumes` warnings (`bynk.consumes.type_not_selected`,
  `capability_not_selected`, `unit_not_consumed`) are no longer hidden in a
  fragment of a split unit, where the file's own `consumes bynk { … }` doesn't
  list a name it uses (#135).

## [0.614.0] - 2026-11-15

Built against `bynk` v0.614.0.

### Changed

- The server pin moves to v0.614.0 (from v0.606.0) (#128).

## [0.606.0] - 2026-11-15

Built against `bynk` v0.606.0.

### Changed

- The server pin moves to v0.606.0 (from v0.562.0, via v0.603.10). The `doctor` golden is refreshed for v0.603.10 (#123, #126).

### Fixed

- Grammar: the `~>` send arrow is no longer highlighted as an operator. Bynk v0.606.0 removed it (parse error `bynk.parse.removed_send_arrow`); `e.detach()` replaces it (#124).

## [0.562.0] - 2026-11-12

Built against `bynk` v0.562.0.

### Changed

- The server pin moves to v0.562.0 (from v0.525.22). The web build's wasm size budget
  rises to 20 MiB, as the v0.562.0 module is about 16 MiB.
- Requires VS Code 1.145.0 or later (was 1.144.0); the integration suite runs
  on 1.145.0. Supersedes #112.

### Fixed

- Grammar: the `by` label in `@indexed(by: …)` is coloured as a keyword again (#118); `by` stays an ordinary name elsewhere.
- Grammar: `by` is a contextual keyword (bynk#3240). It is coloured as a keyword only in its clause positions (`by Actor`, `by binder: Actor`, a call-site `f() by Actor(…)`, `advance Clock by …`) and is an ordinary name elsewhere, so `fn bump(by: Int)` and `let by = 2` are no longer mis-highlighted.
- Grammar and wire contract: `DecodeError` (the renamed `JsonError`, bynk#3223) is a built-in type and a valid unchecked reason; `JsonError` is kept as a deprecated alias.

## [0.525.22] - 2026-11-10

Built against `bynk` v0.525.22.

### Changed

- The server pin moves to v0.525.22 (from v0.512.10). No extension changes.

## [0.512.10] - 2026-11-08

Built against `bynk` v0.512.10.

### Changed

- The server pin moves to v0.512.10 (through v0.512.5 and v0.512.9, which were
  not released separately). No extension changes.

## [0.510.34] - 2026-11-07

Built against `bynk` v0.510.34.

### Changed

- The extension no longer downloads `bynkc` (#86). `bynk` compiles in-process
  since bynk v0.510.34 (bynk-lang/bynk#2998), so the managed toolchain is
  `bynk` alone, and the server pin is v0.510.34. The next bynk release removes
  `bynkc` and the `bynkc-lsp` copy (bynk-lang/bynk#3013); this build no longer
  needs either.
- The contract check uses `bynk fmt -` as its parse oracle, not `bynkc fmt -`.
  Its local-build flag is `--bynk` (or `BYNK`), replacing `--bynkc`.
- The Doctor view says the compiler is in-process, rather than naming a
  `bynkc` version, when `bynk` reports it so.

### Deprecated

- `bynk.compilerPath`. It is no longer passed on as `BYNK_BYNKC`, which `bynk`
  ignores now. The Doctor view no longer offers it as a remedy.

## [0.510.25] - 2026-11-06

Built against `bynk` v0.510.25.

### Changed

- Provisions `bynk-lsp` v0.510.25 (was v0.510.2). (#96, #97, #98)

## [0.510.2] - 2026-11-05

Built against `bynk` v0.510.2.

### Added

- Highlights a multi-line string with a language tag (bynk#2958) in that
  language: `"""sql`, `"""json`, `"""html`, `"""css` and `"""js`, and their
  `r"""` raw forms. `\(…)` interpolation in the non-raw form stays Bynk, even
  inside the embedded language's own strings and comments (`'\(n)'` in SQL,
  `"\(x)"` in JSON). Comment toggling in the body uses the embedded language
  (`--` for SQL), and the embedded colouring always stops at the closing
  `"""`, even when a quote or bracket in the body is still open. An unknown tag
  such as `"""graphql` is coloured as a tag on a plain string. (#90)
- Highlights raw strings (`r"…"`, `r#"…"#`) and multi-line strings (`"""…"""`,
  `r"""…"""`) (bynk#2619). It also highlights the contextual keywords `private`, `par`,
  `json {` and the `stub … after`/`never` latency words, the `IsoDate`
  refinement, and the full escape set (`\r`, `\0`, `\u{…}`). This brings the
  grammar in line with the site copy, which changes with it. (#90)

### Fixed

- Uses the language server's new name, `bynk-lsp` (bynk-lang/bynk#2946). It
  downloads `bynk-lsp-<target>` and looks for `bynk-lsp` on `PATH`. If there is
  no `bynk-lsp`, it falls back to `bynkc-lsp`, the name before bynk v0.510.
  A copy cached under the old name is still used. The integration tests
  accept either name, so the nightly run against bynk@main, which builds only
  `bynk-lsp`, passes again. (#89)
- The doctor report's "set path" action works again with bynk v0.510.2, which
  renamed the language-server row `bynkc-lsp` → `bynk-lsp`; the old label is
  still recognised. (#92)

## [0.508.4] - 2026-11-05

Built against `bynk` v0.508.4.

### Changed

- Requires VS Code 1.144.0 or later (was 1.140.0); the integration suite runs
  on 1.144.0. (#83)

### Fixed

- Highlights a reserved word that names a field or member (bynk#2837) as a
  property or method before semantic highlighting loads, or where it is off: a
  field label before `:` (`{ type: String }`, `Push(from: …)`) and a member on
  the `.`'s line (`a.type`, `fn Sorted.from(…)`, `r.message`). (#79)

## [0.492.1] - 2026-11-03

Built against `bynk` v0.492.1.

### Fixed

- Keeps the extension in step with `bynk` main's editor contract: `const` is
  highlighted as a declaration keyword, the server's `constant` and `escape`
  semantic token types are declared, mapped to theme scopes and coloured by both
  themes, and the
  `bynk doctor` fixture follows the compiler's golden. (#72)
- Highlights `Decimal` as a built-in type.
- Highlights decimal literals (`1.20d`, `5d`, `0.005d`) as numbers. (#73)

## [0.447.0] - 2026-10-30

Built against `bynk` v0.447.0.

### Added

- **Bynk: Send Request** sends a request to the `from http` handler at the
  cursor, on the dev server, and shows the status, timing, headers and body. The
  form comes from the handler's wire contract: one field per `:name` path
  parameter, a headers box shared by the context's routes, and a JSON body
  pre-filled with a skeleton of the body's type. Like the wire contract it
  follows the cursor unless pinned, and it offers to start the dev server when
  none is running. A `Send request` CodeLens above each HTTP handler opens it
  (`bynk.sendRequest.codeLens`, on by default), as does the Project view's
  handler menu. (#67)
- **Doc examples node in the Testing view.** A suite with doc-comment examples
  now shows a "Doc examples" child holding them. Running it runs just those
  cases; running the suite still runs everything. The `doc-example` tag is
  unchanged, and case ids, seed pins, file runs and code lenses work as before.
  No new `bynk test` flag is needed.
- **Bynk: Tail Deployed Logs…** streams a deployed Worker's logs with
  `bynk tail`, in a terminal, with stack frames rewritten to `.bynk` lines. It
  asks for the environment, and for the context when the project has several.
  Needs a `bynk` with the command (v0.436.0 or newer).

### Changed

- Internal: the Doctor, Deploy Plan, npm Requirements, Explanation, Sweep Plan
  and Refined Type panels keep their state in instances created at activation
  and disposed with the extension, not in module-level variables. No
  user-visible change, except that the open panels are now closed when the
  extension deactivates.
- A save refreshes the project it is in, not the whole workspace. The Project
  view reloads only that project, `bynk deps` is cached until the project's
  `bynk.toml` or `bynk.lock` changes, State Migrations are re-read only for the
  project that changed, a `bynk.toml` save rescans only the files under it for
  file decorations (bulk reads are bounded), and Show Compiled Output rebuilds
  only the views in the edited project, one compile per project.
- The Testing view shows one top-level item per Bynk project, with every test id
  namespaced by its project. It discovers all the workspace's projects, so Refresh
  with a non-Bynk editor focused no longer empties the tree, and a run goes to the
  project its items belong to rather than the focused editor's. A project that
  does not compile shows its error on its item. "Run against…" runs only the
  projects that declare the target. Seed pins carry over in a single-project
  workspace; in a larger one they can be pinned again.
- Test discovery runs on save, on open and when the active editor changes, instead
  of on every keystroke, and only for the project involved. Its compile errors no
  longer go to Problems, where they duplicated the language server's.
- Changing `bynk.executablePath` restarts the server.
- Internal: `testing.ts` is split into tree, discovery, run, report, driver, seed
  and target-picker modules. The seed memory and the record of what the `bynk`
  driver understands are now owned by `activate()` and passed in rather than held
  at module level, and `dirtyBuffers`, the diagnostic severity map and
  `escapeHtml` each have one definition.
- `bynk.executablePath`, `bynk.bynkPath` and `bynk.dev.args` are
  machine-scoped, so a workspace's settings cannot redirect them.
- The pure unit tests run in plain Node (`npm run test:unit`), with a coverage
  floor (`npm run test:unit:coverage`) and in CI right after the type check. The
  webview renderers now have jsdom tests, including that markup in a name or
  message renders as text.
- The Mermaid live panels no longer keep their webview alive while hidden; they restore from the host when shown again.
- One project-root rule everywhere (#40): the nearest `bynk.toml` at or above a file, never above its workspace folder (a loose file walks up, stopping below the home directory), so a stray `~/bynk.toml` no longer makes the LM tools or `/fix` run `bynk` against the home directory. The `bynkc: check` task is now one per project (a nested project is named in the command, so its diagnostics land on its own files), and `launch.json` debugging uses a nested project holding the active file.

### Fixed

- A project directory deleted while its file is open no longer makes Debug,
  test runs or the dev server say `bynk` is not installed. The cached project
  root is re-checked on use, and a start that fails because its working
  directory is gone now names that directory.
- Open Show Compiled Output views no longer cancel each other's builds, which
  left a view without highlighting until the next edit.
- A `bynk migrate status` that started before a sweep can no longer put its
  pre-sweep answer back in the State Migrations cache.
- Live panels (wire contract, agent state, sequence diagram and the rest) no longer show a stale render when commands or cursor moves overlap, and a refresh cut short by a cursor move into a handler with no model is redone.
- Bynk Logs rebuilds its output channel once per buffer's worth of lines instead of on every line once the buffer is full.
- Clicking through to a location in a view checks the message and reports a file that can no longer be opened, instead of failing silently.
- The refined-type explorer interprets each clause's structured `predicate` instead of running the server's JavaScript `check` text (#35). Only a `matches` pattern is run, as a regular expression under a time limit. A clause it cannot check is reported as "could not be checked" rather than passed or failed: an invalid pattern, an unknown kind, a condition that does not fit the type, an `Int` bound beyond 2^53 (already rounded by JSON), or a clause from a server older than v0.443.0, which shows "needs bynk v0.443.0 or newer".
- Export OpenAPI saves only the unsaved `.bynk` files, not every dirty document.
- The `@bynk` chat participant's Apply fix command rejects a malformed proposal with a message instead of throwing.
- The Test CodeLens provider disposes its event subscriptions.
- Starting and restarting the language server is serialized, so overlapping
  restarts or a download no longer leave two servers running, and a successful
  "Download Server" no longer shows "not running" (#31).
- Activation no longer waits on the "no server" prompt or a server download;
  the download can be cancelled and times out on a stalled connection (#31).
- A language client that fails to start is no longer left assigned (#31).
- The server's `--version` check no longer blocks the extension host, and the
  status bar no longer shows a stale project name when editors switch quickly.
- A debug session no longer freezes once the debugged CLI has written about
  64 KB: its output is read for the life of the session, and goes to the
  **Bynk Debug** output channel.
- The dev server, debug sessions and test runs stop through one helper: a
  process group on Linux and macOS, `taskkill /T /F` on Windows (untested on a
  real Windows machine), and no console window per debug session. Cancelling a
  test run ends the whole tree, and its cancellation listener is disposed.
- A missing `bynk` for the `bynkc: check` task is found by resolving the
  executable when the task starts (exit code 127 stays as a POSIX fallback).
- The packaged VSIX no longer ships the compiled test build (`out/src/**`) when
  tests were built before packaging, and CI now fails if it would.

## [0.436.0] - 2026-10-29

Built against `bynk` v0.436.0.

### Added

- **Bynk: Export OpenAPI…** writes an OpenAPI 3.1 document for the project's
  `from http` services with `bynk openapi`, as JSON or YAML by file name. It
  offers to save unsaved Bynk files first. Needs a `bynk` with the command
  (v0.436.0 or newer).
- Contract diff shows the compatible/breaking **verdict and reasons** for a
  changed service contract, when the language server reports them (v0.436.0 or
  newer).
- Explorer files with a contract break are marked with a `!` badge and a warning
  tint (`bynk.fileDecorations.contractBreaks`).
- `@bynk /fix` and `/learn` compile what they show before showing it. A fix
  that checks clean is offered as **Apply fix**; one that could not be checked
  as **Apply unchecked fix**.
- The doctor and migration-status fixtures are checked against the goldens the
  editor contract now ships, so drift from the compiler fails CI.

### Changed

- README: features are grouped, Testing is its own section, and the commands
  and settings tables list everything the extension contributes.
- Internally, new features register in one sorted table (`src/features.ts`) and
  webview bundles are discovered by a marker, so concurrent features no longer
  conflict on the same lines.

## [0.434.1] - 2026-10-27

First release from its own repository (`bynk-lang/vscode-bynk`), extracted from
the compiler repository. The language server and `bynk` toolchain are still
downloaded from the compiler's releases, pinned to `v0.434.0`.
