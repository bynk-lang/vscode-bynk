# Bynk for VS Code

[![License: MIT OR Apache-2.0](https://img.shields.io/badge/license-MIT%20OR%20Apache--2.0-blue.svg)](#license)

Language support for the **[Bynk](https://github.com/bynk-lang/bynk) language**
(`.bynk` files) in Visual Studio Code: syntax highlighting plus full language
features backed by the
[`bynk-lsp`](https://github.com/bynk-lang/bynk/tree/main/bynk-lsp) language
server, which the extension finds or downloads for you.

The extension activates on any `.bynk` file, or on any workspace containing a
`bynk.toml`.

Install it from the Visual Studio Marketplace (`bynk-lang.bynk-vscode`), or run
`code --install-extension bynk-lang.bynk-vscode`.

## Features

The features are grouped below: the editor, testing and debugging, running and
deploying, views of the project, and AI assistance. Each command is listed again
under [Commands](#commands), and each setting under [Settings](#settings).

### Editing

- **Syntax highlighting** — a TextMate grammar, mirrored from the
  [tree-sitter grammar](https://github.com/bynk-lang/bynk/tree/main/tree-sitter-bynk)
  (the source of truth).
- **Colour themes** — **Bynk Dark** and **Bynk Light**, one palette in two
  schemes (amber keywords, cyan types, teal capabilities), with colours for the
  language server's semantic tokens (capabilities, services, agents, providers,
  annotations) as well as the grammar's scopes. Pick one with *Preferences: Color
  Theme*. Every token colour holds 4.5:1 contrast on the editor background; the
  themes are the same palette as the [playground](https://playground.bynk-lang.dev).
- **Bynk in Markdown** — ` ```bynk ` and ` ~~~bynk ` fenced code blocks in
  Markdown files are highlighted in the editor with the same grammar. (VS
  Code's built-in Markdown *preview* highlights with highlight.js, not TextMate,
  so fences there stay plain.)
- **Markdown in doc comments** — the Markdown in `---` doc-blocks and `--- text`
  one-line docs is highlighted: headings, emphasis, inline code, links, list and
  quote markers, and ` ```bynk ` examples as Bynk. With
  `bynk.inlineDocRendering.enable` the comments are also rendered in place.
- **Live diagnostics** — errors and warnings as you type, exactly as
  `bynkc check` reports them, each tagged with its dotted category.
  **Bynk: Explain Diagnostic Code…** (and the **Explain** quick fix) shows the
  installed compiler's explanation of a code, offline.
- **Hover** — type signatures and doc blocks. Hover a refined type for example
  values and a box that checks a value you type (**Explore Refined Type**).
- **Go-to-definition** and **find references** for types, functions,
  capabilities, services, and agents.
- **Rename** — workspace-wide and validated. Renaming an agent class that `bynk.schema.lock` records asks first: **Rename with replaces** writes `agent New replaces Old`, so stored state and locked history carry over; **Rename anyway** makes the plain rename, which the build then refuses; Cancel changes nothing. A locked event field asks the same, with **Rename with replaces** when the lock records the field (`orderRef: String replaces orderId`); a field of a record type asks too: with a `bynk-lsp` that says every locked event or agent class carrying the record records the field (bynk-lang/bynk#4981), **Rename with replaces** writes `road: String replaces street`, and the question lists those entries; otherwise it asks **Rename anyway** or Cancel, saying why (an entry that does not record the field, or a server that needs a newer bynk). All offer **Show Contract Diff** afterwards. The clause is written on single-line and multi-line fields where its place is certain, and a field that already has one gets only **Rename anyway** and Cancel. When the compiler says a `store` field's `replaces old` is no longer read (`bynk.field.replaces_settled`), a quick fix deletes it. Anything else, and any symbol the lock does not record, renames without a question. It never edits `bynk.schema.lock` or `bynk.deploy.lock`.
- **Completion**, **inlay hints** (inferred types), and **semantic tokens**
  (type-aware highlighting).
- **Code actions** — quick fixes for diagnostics that carry a suggestion,
  **Fill match arms** for a non-exhaustive `match`, **Inline variable**,
  **Generate provider stub**, **Organise `uses`/`consumes`**
  (`source.organizeImports`) and **Fix all** (`source.fixAll.bynk`). Run them on
  save with `"editor.codeActionsOnSave": { "source.organizeImports": "explicit",
  "source.fixAll.bynk": "explicit" }` in a `"[bynk]"` settings block.
- **Formatting** and **range formatting** via `bynk-fmt` (honours
  `editor.formatOnSave`).
- **Document & workspace symbols** and **document highlights**.
- **Why does this need `Logger`?** — hover a capability in a `given` clause for
  the shortest chain of agent-handler calls from that declaration to the
  capability's use, each step a link to source; the **Show capability path**
  quick fix opens a peek over every chain.
- **Compiled output** — **Bynk: Show Compiled Output** opens the TypeScript the
  compiler emits for the active file, read-only, beside it. It is compiled from
  your unsaved buffers, and the cursor in either editor highlights the matching
  lines in the other.
- **Explorer decorations** — a two-letter badge naming each file's context, a
  red tint on files whose tests failed in the last run, and a warning tint on
  files with a contract break. Each is a setting (`bynk.fileDecorations.*`).
- **`bynk.toml` editing** — completion, hover and validation for every table and
  key of the project manifest, from the
  [`bynk.toml` JSON Schema](https://bynk-lang.org/schemas/bynk.toml.json) this
  extension associates with it. A TOML extension that reads JSON Schemas does the
  editing: install [Even Better TOML](https://marketplace.visualstudio.com/items?itemName=tamasfe.even-better-toml)
  (recommended, not required; the extension suggests it once, the first time you
  open a `bynk.toml` without it).
- **Dependencies** — **Bynk: Add Dependency…** looks an `org/package` up in the
  registry, offers its versions and adds it; **Fetch Dependencies** fetches them;
  a CodeLens in `bynk.toml` shows when a newer version is available (**Upgrade
  Dependency**; turn it off with `bynk.dependencies.upgradeLenses`);
  **Bynk: Publish…** shows the package, version, registry and file list and
  publishes only after you confirm. Every registry query goes through `bynk`.
- **Status bar** — the active project name (click to open `bynk.toml`) and the
  language-server state (click to show its output).

### Testing

Run a project's `test` and `integration` blocks from the Testing view (or
**Bynk: Run Tests**). The extension runs `bynk test --format ndjson`, so each
case's result appears as that case finishes, with its duration (a `bynk` that
predates the stream is run with `--format json` instead). Compile failures land
in the Problems panel, and a failing assertion links to its `.bynk` line.

- **Doc examples.** A suite with doc-comment examples shows a **Doc examples**
  node holding them (they also carry the `doc-example` tag for the view's
  filter). Run the node to run just those cases; run the suite to run everything.
- **Running a selection.** What you select is what runs and what is reported:
  any selection of cases and suites is one `bynk test` process, narrowed with
  `--suite` and a repeated `--case`, and only the tests you picked are reported.
  (A `bynk` that predates the set filter is run as before: one process per case
  for a handful of cases, and the whole project for more.) A suite whose tests
  are all declared in one file opens that file, and **Bynk: Run Tests in This
  File** (also in the editor's context menu) runs every test declared in it.
- **In the editor.** A **`▷ Run Test | Debug Test`** CodeLens (and native gutter
  run/debug glyphs) sit at each test; disable the lens with `bynk.testCodeLens`.
- **Tiers.** Each test is tagged with its tier (`unit`, `integration` or
  `system`; set by an `as` clause on its `case` or `suite`), so the Testing
  view's filter selects by tier.
- **Coverage.** **Run with Coverage** runs `bynk test --coverage`: the Test
  Coverage view shows each `.bynk` file's line percentage and the gutter marks
  covered and uncovered lines (line level; it needs `tsc` and `node`). On a
  single test case it measures that case alone and the run is named for it
  (`Coverage: <case>`); on anything else it measures the whole project and says
  so in the run output. Reports are never merged across runs, and a case's
  report is not a slice of the whole project's.
- **Coverage on the model views.** After a coverage run, **Show Agent State** and **Show Sequence Diagram** mark the transitions, calls and branches no test ran (dashed amber; tested ones are green), with counts such as "3 of 5 transitions tested". This projects *line* coverage of the whole run onto each element's source range, so it cannot say which test reached what, and it warns when the source has changed since the run. **Show test coverage** hides it; **Bynk: Clear Model Coverage** removes it. **Show Architecture Map** does the same for services and agents (`2 of 3 handlers tested`; a collapsed unit carries a summary of its members, an open one marks them, and a handler with no executable line is left unmarked). It needs a language server from bynk v0.884.8, which sends the declarations' source ranges; with an older one the map is unchanged and says coverage needs a newer `bynk`.
- **Watch.** The Run profile has a **Watch** toggle (continuous run). With it on
  for an item, saving a `.bynk` file or `bynk.toml`, or changing one outside the
  editor, reruns that item after a one-second quiet period; several saves in a
  burst are one rerun. A change during a run cancels it and starts a new one, so
  runs never overlap and a cancelled run reports nothing. Turning Watch on does
  not itself run the tests. A failure to run (a missing `bynk`, a crashed
  runner) is offered once per Watch session and noted in the run output after
  that, and a compile failure still reaches the Problems panel on each run.
  Debug, Coverage and **Run against…** are not continuous.
- **Run against a target.** The **Run against…** profile runs the `system`
  tests against a target: `dev` (a local `bynk dev` the driver starts and stops)
  or a target declared under `[test.targets]` in `bynk.toml`, with the last
  choice remembered. A deployed target keeps its state between runs, and the run
  output says which target ran. The extension only passes a target's name: the
  driver refuses a bare URL and a `production = true` target, and its message is
  shown. A test that uses what a deployed target cannot honour (`advance Clock`,
  say) refuses the run, with a **Retry, skipping unsupported cases** action. A
  test a remote run skipped shows as skipped, with the driver's reason in the run
  output, not as a failure. Run against a target is run-only, not offered for
  Debug or Coverage.
- **Property tests.** A failed `property` or history property shows its seed and
  counterexample as parts of the failure. **Re-run with This Seed** (on the
  test, in the Testing view) runs that one test again with `--case` and `--seed`
  and reproduces it. **Pin This Seed** keeps the seed in the workspace (never in
  `bynk.toml` or source), shows it beside the test, and passes it to a run of
  that one test; a suite or whole-project run always draws a fresh seed. A pin is
  shown as stale, and not passed, once the property tests of its suite change (an
  added, removed or reordered one), because the seed could then draw a different
  stream; **Unpin Seed** clears it.
- **Agent invariants.** A failure that an agent's `invariant` or `transition`
  caused names it: a line such as `Violated invariant Wallet.nonneg` that opens
  the declaration. A failed history gets one line for each step the agent refused
  (`Step 2 (Spend) was refused by invariant Wallet.nonneg`), because a refused
  step is recorded as data and would otherwise not show which declaration
  refused it; the line opens the declaration, and a second line opens the handler
  the step called when the language server can place it. A declaration line the
  driver could not place opens the failed test instead. A refusal in a `system`
  suite or a remote run is not reported, since the agent runs behind the service
  boundary and the case never sees it.

### Debugging

- **Debugging** — set a breakpoint in a `.bynk` file and press **Debug**: in the
  Test Explorer (Node, `bynk test --inspect`) or via a `bynk` `launch.json`
  config for the dev-server worker (workerd, `bynk dev --inspect`). On one test
  it debugs just that case; on a suite or several tests it debugs that selection
  as one run (a `bynk` that predates the set filter debugs the whole project and
  says so). Delegates to VS Code's JavaScript debugger; breakpoints resolve to
  the exact `.bynk` statement through the emitted source maps.
- **`bynkc: check` build task** — type-check the whole project on demand, errors
  routed to the Problems panel.

### Running and deploying

- **Dev server** — **Bynk: Start Dev Server** (or the `bynk: dev` task) serves
  the project, or one context you pick, with `bynk dev`. A status-bar item shows
  what is serving (`dev: 3 contexts`); click it to open or copy a context's URL,
  or to stop or restart the server. A failing rebuild lands in the Problems panel
  and clears on the next good one. The task works as a `preLaunchTask`: it
  counts as started once every context answers.
- **Worker logs** — **Bynk: Show Worker Logs** opens the *Bynk Logs* output
  channel with the dev server's workers' output, tagged by context. A stack
  frame is rewritten by the driver to its `.bynk` line, so Ctrl/Cmd-click opens
  the source that threw. **Filter Worker Logs** narrows by level and context.
  The last 5,000 lines are kept in memory only; nothing is written to disk.
- **Plan-first deploy** — **Bynk: Deploy…** picks an environment and a scope,
  shows the `bynk deploy --dry-run` plan (upload order, what each context
  creates or sets, required secrets, orphans), and only then runs `bynk deploy`
  in a terminal, where the driver asks you to confirm. The extension never passes
  `--yes` or `--prune`, and never handles a secret value.
- **Deploy readiness** — **Bynk: Check Deploy Readiness…** gathers what can go
  wrong in a deploy to one environment into one panel: breaking service
  contracts against what is live and event or agent schema changes against
  `bynk.schema.lock` (the contract diff), pending state migrations
  (`bynk migrate status`), secrets the environment still needs and what the plan
  would leave behind (the plan's `secrets` and `orphans`), a context that would
  move Worker script so its agent state starts empty (`bynk` refuses that, and
  the check says so), each Worker's size against Cloudflare's limit (below), and
  the last test run. Each check is passed, a warning or
  failed, and links to the view that fixes it. **Failed** is only a refusal
  `bynk` itself or Cloudflare would make: it blocks the extension's Deploy. A **warning** lets
  you choose **Deploy anyway** after a confirmation that names it. **Deploy…**
  and **Show Deploy Plan** run the check first. Read-only: nothing is provisioned or deployed, and only
  secret *names* are read, never a value. Answers are kept per environment and
  source state, and the open panel refreshes on save. (`bynk deploy --dry-run`
  records its schema in `bynk.schema.lock` even when it only plans; the editor
  puts an existing file back byte for byte.)
- **Worker size** — each Worker's uncompressed bundle size against Cloudflare's
  Worker-size limit, 64 MiB on every plan (since 4 September 2026 Cloudflare
  checks only the uncompressed bundle; the old 3 MB and 10 MB compressed limits
  are gone, so `bynk.platform.plan` plays no part). A status bar item shows the
  largest Worker (amber past 80% of the limit, red past it), the Environments
  view shows each Worker's size and, in its tooltip, its five largest modules
  and the change since the last build ("+120 KiB since last build"), and
  **Check Deploy Readiness** fails when a Worker is over the limit. The sizes are
  `bynk`'s, from Wrangler's own dry-run bundle (`bynk` v0.884.8 or later): the
  extension never measures a bundle itself, and never runs anything when a
  folder opens. They come from the deploy plan the extension already runs (Show
  Deploy Plan, Check Deploy Readiness, Deploy), or from **Bynk: Measure Worker
  Sizes**, which runs `bynk build --target workers --format json`. With a
  toolchain that reports no sizes, or a Worker `wrangler` could not bundle, no
  size is shown and the readiness check says it was **not checked**, never
  passed.
- **Environments** — the sidebar's **Environments** view has one node per
  environment in `bynk.deploy.lock`: each context's deployed service contract
  hashes, which contexts differ from the working tree (compatible or breaking),
  and the agent classes whose state version lags (`bynk migrate status`). Inline
  actions run Show Deploy Plan, Deploy…, Tail Logs and Sweep Migrations… for the
  environment with their usual confirmations (never `--yes`), and Show Contract
  Diff for a context. Everything is read locally; nothing contacts Cloudflare.
  A **Worker group** (`[deploy.workers.<key>]` in `bynk.toml`, which deploys
  several contexts as one Worker) is one node holding its member contexts.
- **Revert…** — right-click an environment, a Worker group or a context in the
  Environments view (or **Bynk: Revert Deployment…**) to make the previous
  deployment live again with `bynk revert`. It first runs `bynk revert --dry-run`
  and shows its verdict, or each refusal and why, in the **Bynk Revert** output
  channel; only if nothing is refused does a confirmation naming the environment
  and Worker(s) appear (a production-like environment also asks you to type its
  name), and then `bynk revert --yes` runs with its output streamed there. A Worker
  group goes back as one (`--worker <key>`). `bynk revert` reads Cloudflare even on
  a dry run, so it needs `CLOUDFLARE_API_TOKEN` (with D1 read access) and
  `CLOUDFLARE_ACCOUNT_ID` in the environment VS Code runs in; the extension never
  stores, reads or asks for them, and never passes the flags that override a refusal
  (`--accept-schema-ahead`, `--accept-secret-changes`).
- **Worker groups** — a context in a `[deploy.workers.<key>]` group runs, deploys
  and reverts as part of that group's one Worker, which `bynk` names by the
  group's key. The extension reads the groups from `bynk.toml` and follows them:
  Send Request and scenarios on the dev server go to the group's single port;
  **Run Scenario Against…** looks a member up under `url.<key>` in the target;
  Deploy and Show Deploy Plan offer the group as one choice and run `bynk deploy
  --worker <key>` (a member cannot be deployed alone, and naming one means its
  group); Tail Deployed Logs offers the group too, and tails it with `--context
  <key>`, as `bynk tail` has no `--worker`. A project with no groups is unchanged.
- **State migrations** — the sidebar's **State Migrations** node shows
  `bynk migrate status` for each agent class (version, floor, live and
  retirable `migrate` steps, environments) and links to its agent state view.
  **Bynk: Sweep State Migrations…** shows the sweep plan and runs `bynk migrate
  sweep` in a terminal for you to confirm there; production environments first
  ask you to type their name.
- **Send Request** — the `Send request` CodeLens above a `from http` handler
  (or **Bynk: Send Request**) opens a panel that sends that handler a request on
  the dev server. It has a field per `:name` path parameter, a headers box
  (shared by the context's routes, so an `Authorization` header is typed once)
  and, for a route with a `body`, a JSON body pre-filled from the body's type.
  It shows the response's status, timing, headers and body, pretty-printed when
  it is JSON. It follows the cursor from handler to handler unless pinned, keeps
  what you typed per route, and offers to start the dev server when none is
  running. The request is sent by the extension, only ever to the URL the dev
  server reports for the handler's context.
- **Request scenarios** — a `.bynk-http` file is an ordered list of requests you
  can rerun after every change and share in the repository. **Save to
  scenario…** in the Send Request panel appends the form to one (by default
  under `<project>/scenarios/`; any `**/*.bynk-http` in a project is found),
  with the last response's status as an expectation. Credential headers
  (`Authorization`, `Cookie`, tokens) are saved as `{{env.NAME}}`, never as typed.
  Each step is a `###` block, so a diff shows only what changed:

  ```
  @context shop            # the context serving the routes (or one per step)

  ### create
  POST /items
  Content-Type: application/json

  { "name": "widget", "qty": 2 }

  ? status == 201
  ? body.id exists

  ### fetch
  GET /items/{{create.body.id}}
  Authorization: Bearer {{env.TOKEN}}
  ? body.name == "widget"
  ? header content-type contains "json"
  ```

  `{{step.status}}`, `{{step.body.a.b[0]}}` and `{{step.header.location}}` read
  an earlier step's response; `{{env.NAME}}` reads an environment variable, and
  its value never appears in the results (every occurrence of it is hidden, so a very short value such as `1` would also hide those characters elsewhere; prefer real secrets). An expectation is `? status == 201`,
  `? body.path exists | absent | == | != | contains <json>` or `? header name
  … <json>`; values are always JSON. The editor checks each step against the
  wire contract, asking the language server for the project's HTTP handlers:
  the route must exist (name the `@context` when several contexts serve it),
  a JSON body must match the handler's `body` type, and captures must name an
  earlier step. What an earlier step's response carries is checked too, as
  warnings only (the contract says what a handler declares, not what a running
  service answers): `{{create.body.id}}` and `? body.id exists` are checked
  against the response's type, `T` for a status the handler answers with a
  value (or its declared success when the step expects no status) and only
  `error` for an error message; a raw body, a redirect and a status the
  handler does not name are left alone. A captured value is also checked against
  where it is used, in a body field or a path parameter (a string into an `Int`).
  A contract change shows up as a diagnostic. A `Run scenario`
  CodeLens runs every step on the dev server, `Run step` runs one with the
  steps it reads, and the results appear inline (status, timing and each
  expectation) and in the **Bynk Scenario** output channel. A step that reads a
  failed or missing value is skipped, not sent, and the run carries on with the
  steps that don't depend on it.

  **Promote to test suite** (the lens, or **Bynk: Promote Scenario to Test
  Suite**) turns a scenario into a `system`-tier suite under `tests/`, so
  exploring becomes a regression test. The suite is one case of typed calls, as
  a `system` case writes them: the route's pattern and typed arguments rather
  than JSON, `{{create.body.id}}` as the earlier answer's value, and
  `? status == 201` as the `HttpResult` variant that carries it
  (`let Created(item) <- api.PUT(…) else { expect false }`). Credentials are the
  case's `by <Actor>`, which you pick; a suite never carries a header credential
  or an environment value. Whatever a suite cannot express is listed at the top
  of the file and in the summary you confirm before it is written: response
  headers other than a redirect's `Location` (a test cannot read them), list-index
  paths, a query string, and a step that reads any of these, which is left out.
  With the response's type known (a server from `v0.633.4`), `? body.name
  contains "x"` on a String field is written as `expect item.name.contains("x")`,
  and `? body.id exists` on a field the type requires is noted as holding by its
  type; `absent`, an Option field and a field the contract doesn't type stay listed. The suite
  is checked with `bynk check` first, in a scratch copy of the project that
  includes your unsaved buffers, and nothing is written if it does not check. It is a one-way copy: the scenario and the suite are not kept in
  sync.
  **Run against…** (the lens, or **Bynk: Run Scenario Against…**) runs the
  scenario against a deployment instead: it offers `dev` and the targets under
  `[test.targets]` in `bynk.toml`, as **Run System Tests Against…** does, and
  sends each step to the target's `url.<worker>` for the step's context
  (`shop.orders` is `shop-orders`). A context the target doesn't serve is
  reported on its step and nothing is sent for it. A run against a deployed
  target is confirmed first. A target marked `production = true` is refused and
  not offered, as `bynk test --against` refuses it: scenarios send real writes,
  so they follow the same rule, and running against production would be a
  change to that shared policy in `bynk-lang/bynk`, not an editor setting. A
  target only *named* `prod`, `production` or `live` is allowed, but a run that
  sends a `POST`, `PUT`, `PATCH` or `DELETE` to it asks you to type the
  target's name. Credentials come from
  the environment only: against a target a literal `Authorization` or token
  header in the file is refused (write `{{env.NAME}}`), a URL with credentials
  in `bynk.toml` is refused, and the target's declared `secrets` are hidden from
  the results like every `{{env.…}}` value.
- **Notebooks** — **Bynk: New Notebook** creates a `.bynknb` notebook of
  Markdown and Bynk cells. On vscode.dev a `.bynknb` opens and edits but has no kernel to run it (that needs the `bynk` CLI); on desktop, running a code cell evaluates it with
  `bynk eval`, which compiles and runs it as a one-case suite for a unit of your
  project, under the test runtime, and shows the value of its last expression
  with its type, in Bynk's terms (`Ok(25)`, `Some(3)`, `Err({ field: "Percent", … })`).
  A cell that doesn't check shows each error on its own line; an unstubbed
  capability or a timeout shows as the cell's error (a failed `expect` is shown as
  below). Nothing is
  deployed and nothing reaches the network: a capability the cell calls needs a
  `stub` line in the cell, as in a suite.
  - **Re-run effects are named.** A `let x <- …` from an earlier cell runs again in
    every later cell, so a stub that counts calls can answer differently: the
    output says "Re-ran `let x <- …` from cell N". A cell edited since it last ran
    is left out, and the output says so.
  - **Handler cells** (`// @handler` on a cell's first line) call a handler of the
    cell's unit as a unit-test case does: `stub` lines, then a call such as
    `let r <- api.POST("/todos", Todo { title: "a", done: false }) by User(UserId.unsafe("bob"))`.
    The output is the response, as the `HttpResult` variant, its status and its payload
    (`Created({ done: false, title: "a" })`), with the JSON as an alternate output.
    **Bynk: Insert Handler Call…** picks one of the unit's handlers, grouped by kind
    (HTTP routes, `on call`, cron, queue and event handlers), and writes the call for
    it with placeholder arguments of the right types: `svc.call(…)`,
    `svc.schedule("<expr>")`, `svc.message(…)` or `svc.event(…)`, and the `by` clause where
    the handler runs as an actor with an identity. Other kinds
    show their value as an expression does (a queue handler's verdict as
    `{ variant: "Ack" }`), and promoting offers checks that follow the
    result type (`is Ok(_)`, `is Ack`, …). WebSocket handlers are not offered yet. The cell
    runs inside the unit's own unit-tier suite when it has one (`bynk eval --suite`),
    so its `stub`s, `fn`s and fixtures apply (where the suite and the cell stub the
    same operation, the suite's answers), and on its own otherwise; the output says
    which. The response is read when the call is the cell's last statement; end the
    cell with an expression of your own to show something else. A raw or page answer shows
    its fields (`Raw({ body: "…", contentType: "text/plain" })`); a stream is named, not read. A handler cell's `let`s are not sent ahead of later cells (that would
    call the handler again, outside the suite).
    A cell that ends in `trace(Cap.op)` shows the calls the capability's `stub` received,
    each a record of the operation's parameters.
  - **`expect` lines** in an expression or handler cell are checked as in a unit-tier
    `case`. Running the cell shows each as passed (`✓`) or failed (`✗`) in an
    **Expectations** output, a mark after the line in the cell, and, for a failure, an
    error on that line with the values compared, as `bynk test` gives them
    (`expected: a > 99999`, `actual:   1500 > 99999`). The value or response is shown
    as before, and a cell with a failed `expect` fails its run. For example:

    ```bynk
    // @handler
    stub Mailer.send(_) returns true
    let r <- api.POST("/todos", Todo { title: "a", done: false }) by User(UserId.unsafe("bob"))
    expect r is Created(_)
    expect trace(Mailer.send).length() == 1
    ```

    `bynk eval` stops at the first failed `expect` and reports no value, so the extension
    runs the cell again with each failed `expect` blanked out (one more run per
    failure, within the cell's one time limit) to show every outcome and the value. The
    value shown is the cell's last statement's: a cell that ends in an `expect` has none
    (a handler cell still shows its response), so put the expression last to see it.
    Earlier cells' `let`s carry forward, but their `expect` lines don't. A failure is
    matched to its line by the text of the `expect`, so the same `expect` written twice
    in a cell may be marked on the wrong one, and two `expect`s that contradict each
    other on the same value (`expect a == 1`, then `expect a == 2`) don't compile
    (`bynk.codegen.tsc_failed`, shown on the second). A cell that took more than one
    run says so in its output. Refined-type cells have no `expect` lines.
  - **Promote a cell to a test case** — **Bynk: Promote Cell to Test Case…** (the
    beaker on a code cell) writes the cell as a `case` in the unit's unit-tier suite
    (`tests/<unit>.bynk`, or the suite for that unit wherever it is), creating the suite
    when there is none; **Bynk: Promote Notebook to Suite…** does the same for every
    code cell of one unit, a case per cell. The suites are the source of truth: `bynk test`,
    CI and the Test Explorer run what is written, and the notebook is not run by any of
    them. It is a one-way copy.
    - The cell's `stub` lines go to the case and its `consumes` to the suite; the earlier
      cells' `let`s the cell uses are written ahead of it; its own `expect` lines are kept; a
      handler cell's call is bound (`let response <- api.POST(…) by Visitor`).
    - **The output is offered as assertions, never asserted unconfirmed.** If the cell has
      no `expect` of its own and has run, a list of checks to tick is shown: for a response
      `expect r is Created(_)` and its payload's fields, for a value its equality, its
      variant or its fields, for a refined-type cell each candidate's accepted or refused
      outcome. Only what is ticked is written. An output with no literal to compare with
      (a value of a refined or opaque type, a list of records) is listed in the summary and
      as a `// Not carried:` comment in the case. One equality is offered per value.
    - **The Markdown narrative comes along.** The Markdown cells directly above a code cell
      become the case's doc comment (`--- text`); the nearest heading above is its name
      (else the cell's first line), which you confirm or edit; the notebook's first heading
      becomes the suite's doc comment when the suite is created.
    - **Nothing existing is disturbed.** A case is added before the suite's closing brace,
      in the suite's own indentation, with the `consumes` it lacks; a name already used in
      the suite is refused. The result is checked with `bynk check` in a scratch copy of the
      project, with your unsaved buffers, and **nothing is written if it doesn't check**
      (the compiler's error is shown, and an assertion on a value the notebook can't type
      is the usual cause: untick it). A summary says what was not carried before you write.
    - A notebook with cells of several units writes each unit's cells to that unit's own
      suite in one go: one summary lists the suites it will create or extend, and all of
      them are checked together before any is written. A cell that has not run since it was
      edited is promoted without assertions offered.
    - This gives tests for cron, queue, event and `on call` handlers too: a cell may call
      `sched.schedule(…)`, `q.message(…)` or `svc.call(…)` with `stub`s as a unit-tier
      case does, and promoting it carries the call and its `expect`s (no assertion is
      offered from the output of a call that is not an HTTP handler's).
  - **Edge cases for a route** — **Bynk: Generate Edge Cases…** (palette, with the cursor on
    an HTTP handler, the opt-in `Edge cases` CodeLens, `bynk.edgeCases.codeLens`, the
    **Generate edge cases** button in **Send Request** for the route it shows, or the
    **Generate edge cases for `METHOD /path`** code action on a `.bynk-http` scenario step
    that resolves to a route) writes
    a notebook of boundary values for the route's refined inputs to `edge-cases/` in the
    project, and opens it. Each refined field of the request (a body's record fields, a
    path or query parameter) gets values from its type's predicates: at and just past each
    `InRange` bound, `-1`/`0` for `NonNegative`, `0`/`1` for `Positive`, empty and one
    character for `NonEmpty`, at and just past a `MaxLength` (just short of and at a
    `MinLength`, around a `Length`), and the explorer's examples for a `Matches` pattern.
    - **The compiler decides accept or refuse, never the predicate**: every value is run
      through the real constructor, `Type.of(…)`, in one `bynk eval` (as a refined-type
      cell does), and the cell is written from the answer.
    - **One field at a time.** Each case holds the other fields at a value the compiler
      accepted, so a failure names one field. An accepted value is a handler cell (the
      typed call, with the route's success asserted by an `expect`); the notebook then
      runs, and **Promote Notebook to Suite…** keeps it as a suite.
    - **A refused value is asserted on the constructor** (`expect Percent.of(101) is
      Err(_)`), not through the route: at the unit tier a value that breaks a refined type
      does not compile as a call's argument, and the raw `Wire(…)` input that reaches the
      route's own refusal is `system`-tier only, which `bynk eval` does not run (bynk
      v0.639.1). So that the route's own refusal is covered too, the refused values are
      also written to `edge-cases/<route>.bynk-http`: a scenario step each, sending the
      value raw in the JSON body (or path) with the other fields valid, and expecting
      the boundary's `400` (the Book: a refinement violation is a `400`
      `RefinementViolation` before the handler runs). It runs with **Run scenario**
      against `bynk dev`; the generated steps have not been run by the extension's tests.
      A credential for an actor is `{{env.AUTHORIZATION}}`, never written into the file.
    - **Left out, and said so in the notebook:** a `Float` bound (no exact "just past"),
      a bound beyond 2^53 or a length over 256, an opaque type, a refined type inside a
      list, an option or a sum, and any predicate the extension does not read.
  - **A cell runs only when you run it**, never on open, hover or save: it is
    your code, at the trust of `bynk test`. A notebook in an untrusted workspace
    won't run. A cell is stopped after `bynk.notebook.timeoutSeconds` (60).
  - **The unit** a cell runs in is the one on its first line, `// @unit
    shop.money`, else the notebook's (**Bynk: Choose Notebook Unit…**, asked for
    on the first run and kept in the file). Your unsaved `.bynk` edits are
    evaluated.
  - **Earlier cells' `let`s** carry forward: `bynk eval` keeps nothing between
    runs, so the extension sends the top-level `let`s of the earlier cells that
    ran, in the same unit, ahead of the cell. A cell edited since it ran, or never
    run, contributes nothing; `consumes` and `stub` lines of the cells that send `let`s are hoisted, once each, and a cell's own `stub` for a capability replaces an earlier cell's (the output names the stubs it applied from earlier cells).
    Only `let`s start at the left margin and continue on indented lines. The
    output says which cells' `let`s it used.
  - The file is JSON with each cell's source as lines, so a diff shows what
    changed. **Outputs are not saved**, so no value or stubbed data reaches the
    repository.
  - **Refined-type cells** try candidate values against a refined type. Start the
    cell with `// @refined Percent`, then write one candidate per line (an
    expression of the type's base type; blank lines and `//` comments are skipped):

    ```
    // @refined Percent
    50
    150      // too big
    -1
    ```

    Running it sends every candidate through the real compiled constructor,
    `Percent.of(…)`, in one `bynk eval` call, and shows one table: each candidate,
    `accepted` or `refused`, and for a refusal the message of the `ValidationError`
    (`must be in range [0, 100]`). A candidate that doesn't type-check as the
    constructor's argument (`"x"` for an `Int`) is marked `does not check`, with
    its diagnostic on its own line. It runs the project, so it runs only when you
    run it, and the same unit, trust and timeout rules apply (the timeout is for the whole cell, both calls together). A cell where no candidate reached the constructor, such as a misspelt type name, shows what was found but is not marked as run successfully.
  - Cells that call a handler with stubbed capabilities are to follow.
- **Export OpenAPI** — **Bynk: Export OpenAPI…** writes an OpenAPI 3.1 document
  for the project's `from http` services with `bynk openapi`, as JSON or YAML by
  the file name you choose. It needs a `bynk` that has the command, and offers to
  save unsaved Bynk files first, since the export reads from disk.
- **Doctor** — **Bynk: Doctor** shows `bynk doctor`'s readiness checklist
  (compile, test, dev and deploy, editor) with each gap's remedy as buttons: run
  it in a terminal after you confirm, open a link or setting, or copy it. A test,
  debug or dev-server failure on a missing tool offers **Run Doctor**.
- **Review pending npm requirements** — when a check, dev or deploy-plan run
  reports an npm package awaiting `bynk approve`, it appears in Problems, as a
  badge on the **Bynk** view, and in a notification with **Review…**. **Bynk:
  Review Pending npm Requirements…** shows each package, what asks for it and
  why, and approves one package at a time; **Approve all** asks you to confirm.

#### Faults (experimental)

[Bynk Faults](https://github.com/bynk-lang/faults) collects the faults of your deployed Workers. Say where your copy is, in `bynk.toml`:

```toml
[faults]
url = "https://faults.example.com"
```

A **Faults** view then appears in the Bynk sidebar, listing the open faults, latest first. Select one to open its `.bynk` line, or use its link button to open its page in Bynk Faults, where you can mark it as fixed. A note above each line with a fault says how often it happened and when, and opens the same page.

- **Bynk: Set Faults Read Key…** keeps the read key in VS Code's secret storage, for that address only. `./deploy.sh <folder> --new-read-key` in Bynk Faults makes one. Nothing is read until you set it: `BYNK_FAULTS_KEY` from your environment isn't used here, because a project you open could name any address.
- It reads with `bynk faults` when you open the view, when you refresh it, and when you come back to it after five minutes. Nothing runs before you open the view.
- A fault's message isn't shown, because it can hold your users' data. Its page has it.
- The line is from the deployed version, so it may have moved in your copy.

It needs `bynk` v1.6.0 or later, and Bynk Faults 0.2.0 or later. A copy behind a sign-in page, such as Cloudflare Access, can't be read yet.

#### Watching production

**Bynk: Watch Production Errors…** runs `bynk tail --format json` for one or more of a project's deployed Workers and shows what it finds in four places while it runs (the sampled-trace overlay follows):

- **Problems.** One Warning per distinct error (grouped by its top `.bynk` frame and message, so "order 4417 not found" and "order 9 not found" are one), at that frame's line, source `bynk production`: `OrderNotFound × 14 in the last hour, last seen 2 min ago (staging)`. It says only the exception's name (when it is an identifier, else `Error`), the count, the age and the environment, never the message, because Problems entries are readable by every installed extension and by Bynk's language-model tools. The line is as of your working copy when the watch started; once you edit that file its entries become Information and say so.
- **A code lens** over the handler: `⚠ 14 production errors in the last hour (staging)`, which opens the error in the view below.
- **Production Errors**, a view in the Bynk sidebar (shown only while watching): environment, Worker, error, then each recent occurrence with its redacted message and its frames, which open their source when the file is inside the workspace. Errors with no `.bynk` frame in the workspace are listed under **No `.bynk` frame**. This is the only place the message appears.
- **The status bar**, counting the exceptions; its tooltip names each Worker's environment and deployed script, says whether Cloudflare has reported an overload (counts are then marked incomplete, with the time) or the stream dropped, and whether your working copy is the build last deployed.
- **Production request traces**, when the deployed Worker records some (**Watch Production Traces…**): in the sequence diagram's trace picker and in **Show Request Timing**, next to the local requests. A **Source** filter lists **Local** (the default when there are local traces, so nothing changes for you), each watched environment, or **All**. You can **compare** a production request with a local one of the same route (a production route is a declared pattern, `GET /users/:name`, and matches the local path `GET /users/alice`); the page then says one was measured on Cloudflare and the other on your machine, and an export of a production request says so in its title. A call into another Worker joins that Worker's trace when both are watched, within one environment and never across sources. Sampling is a **deploy-time** setting: the pages say what the last deploy recorded ("sampling deployed at 1%", when `bynk.deploy.lock` records it) apart from what `bynk.toml` configures now and from what has been seen ("31 sampled requests seen in this watch"), never that tracing is on, and a link opens `bynk.toml` at the table. Production traces are held in memory only, at most 10 per route per Worker and about 8 MiB in all, and go when you Stop.

It is built to be easy to see and easy to stop:

- **Off until you ask.** Nothing streams when you open a project. Each start shows a modal saying what it reads (exceptions and sampled request traces), which Workers, that it is **kept in memory only and never saved**, how it stops, and the cost and limits: tailing is not stored by Cloudflare and is not documented as billed, it takes one of a Worker's 10 live-log slots (two windows are two slots), Cloudflare may drop messages under heavy traffic (it sends an overload message when it does, and the counts are then marked incomplete), and a sampled request adds one log line to the Worker. All of a project's Workers you tick are read by one `bynk tail` run, one per environment. With `bynk` v0.915.0 or later, two environments of one project can be watched at once; before it, a project is watched by one run at a time.
- **Visibly on, one click to stop.** The status bar item exists exactly while a watch does; its menu stops it, and so does **Bynk: Stop Watching Production**. It also stops by itself after `bynk.production.idleMinutes` (60) with no event, and when the window closes. Stopping clears everything it held.
- **Nothing written to disk, no credential.** Events live in memory. No Output channel receives them (VS Code writes a channel's content to its log folder). The extension asks `bynk tail` for exceptions, sampled requests and overload messages only (`--events`), so log lines never reach it, and with `bynk.production.messages` set to `hidden` it also asks for no free text (`--omit-text`); otherwise an exception's message is redacted and truncated before anything keeps it. This needs `bynk` v0.909.1 or later; one too old to know the flags is told to update, and nothing runs without them. The extension never stores, reads or asks for a Cloudflare credential: `bynk` and Wrangler use their own login, or `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from the environment VS Code started in.
- **Lines come from your working copy.** Frames are mapped through the code you have now, which may differ from what is deployed; `bynk tail` says whether it does (from `bynk.deploy.lock`), and the tooltip and a notice say so when it does.

If the stream drops it reconnects (five attempts, with a backoff) and says counts may be incomplete. If it cannot start (for example Wrangler needs you to log in), it offers **Open in a terminal**, where Wrangler can ask.

### Views of the project

- **Project sidebar** — a **Bynk** view in the activity bar lists the project's
  contexts, commons, adapters, and test suites. Each unit expands to its
  declarations (services and agents expand to their handlers) and to
  **Consumes** / **Consumed by** groups for its `consumes` edges. Every node
  opens its source; handler nodes have inline **Sequence Diagram** and
  **Wire Contract** actions, and unit nodes **Show Documentation**. After
  **Run with Coverage**, handler nodes say `tested`, `partly tested` or
  `not tested` and agent nodes `3 of 5 transitions tested` (their handlers'
  share when the state model has none); this is whole-run line coverage, so it
  says a handler's lines ran, never which test reached it, and the tooltip warns
  when the source has changed since. **Bynk: Clear Model Coverage** removes it.
  The view refreshes on the same trigger as the live views below.
- **Query view** — a **Query** view under the Bynk activity bar answers four
  ready-made questions about the open project (the active file's, else the
  workspace's), each a list that opens its source:
  **Events** (who emits each event and who subscribes, and how it is delivered),
  **Capabilities** (per context: what it declares, consumes and provides, the
  handlers that use each through `given`, and the suites that `stub` it),
  **Reachability** (the handlers from which a capability can be reached, through
  `given` and the calls between handlers, across contexts; pick the capability
  with the view's title button) and **Untested** (routes, handlers and agent
  transitions no line of which ran in the last **Run with Coverage**: whole-run
  line coverage, so it never says which test reached what). It needs a language
  server from bynk v0.625.3 for events and capabilities, and v0.634.4 for the
  calls Reachability follows; it says so when the server is older. For a single
  function or handler, VS Code's own **Show Call Hierarchy** works on Bynk
  and follows calls across contexts (bynk v0.626.1 and later).
- **Impact view** — **Bynk: Show Impact** (in a `.bynk` file's context menu, or
  the Command Palette) on a type, event or service opens an **Impact** view in
  the sidebar listing everything that depends on it, each row opening its
  source: the **other units** that mention it (grouped by unit), consume its
  unit or call it (across contexts); an event's **emitters and subscribers**;
  **the boundary** (the handlers whose wire contract carries it, in the request
  or the response, what the contract diff reports changed against
  `bynk.schema.lock`, and the deployed service contracts that changed, with
  their environments); the routes of the **generated TypeScript client**
  (`[build.client]`) that carry it; and the **tests** that mention it, by case.
  For a type, the boundary also lists every **event, agent class and `on call`
  service that reaches it**, changed or not, with where in it the type sits and
  how it stands against `bynk.schema.lock` and each environment of
  `bynk.deploy.lock`.
  References are by name, as the language server resolves them. It builds on the Query view's
  models and needs a language server from bynk v0.625.3 (v0.634.4 for the calls
  between handlers); the view says what an older one could not tell it.
- **Live model views** — the sequence diagram, documentation page, architecture
  map, wire contract, agent state view and contract diff (see Commands) open
  beside the editor and stay current: they refresh when you save (or as you type,
  with `bynk.views.refresh`), the sequence and wire-contract views follow the
  cursor from handler to handler (pin one to freeze it), and open views come back
  after a window reload. Open them from the editor title bar, the Command
  Palette, the `Show Sequence` CodeLens above each handler, the `Show State`
  CodeLens on each agent, or an optional `Wire contract` CodeLens beside a
  handler's (`bynk.viewsCodeLens`). The agent state view follows the cursor from
  agent to agent.
- **Contract diff** — **Bynk: Show Contract Diff** lists every boundary change
  since `bynk.schema.lock` (events and agent state), each classified compatible
  or breaking, and every service contract whose hash differs from the live
  record in `bynk.deploy.lock`. For a service change the view shows the
  compatible/breaking verdict and the reasons behind it, when the language
  server has them.

### AI assistance

- **Tools for AI agents** — language-model tools a chat agent in VS Code
  (Copilot's agent mode, or another extension) can call to ask the installed
  toolchain instead of guessing: `bynk_get_diagnostics`,
  `bynk_explain_diagnostic`, `bynk_describe_symbol`, `bynk_get_documentation`,
  `bynk_get_architecture` (`context` lists one context's handlers' capability uses, and `event` an event's emitters and subscribers), `bynk_get_wire_contract`, `bynk_check` and
  `bynk_search_book` (the Book text of your installed `bynk`, labelled with its
  version; with a newer `bynk` it also takes `detail: "titles"` for a cheap list
  of matches with section ids, `section` to fetch one by id, and `releases` to
  search release notes; an older `bynk` says it needs a newer one; on vscode.dev and
  github.dev it reads the hosted Book, which follows the latest bynk). All are
  read-only. Refer to one in chat with `#`, for example
  `#bynkExplain`.
- **`@bynk` chat participant** — `@bynk /explain`, `/learn`, `/architecture` and
  `/fix` in the Chat view, answering from those tools and citing their sources.
  `/fix` proposes an edit as a diff you apply with a button; it never applies one
  itself. A proposed fix, and the examples `/learn` shows, are compiled with
  `bynk compile` before they are shown (your unsaved buffers included, nothing in
  the project changed): the answer says whether the fix checked clean, and a fix
  that could not be checked is offered as **Apply unchecked fix**.

All `.bynk` language features come from `bynk-lsp`; the extension is the
client that provisions and launches it.

## In the browser (vscode.dev, github.dev)

The extension also runs as a web extension, so opening a Bynk repository in
[vscode.dev](https://vscode.dev) or [github.dev](https://github.dev) (press
<kbd>.</kbd> on a GitHub repository) needs no install. There is no `bynk-lsp`
in a browser: a web worker runs the Bynk compiler built to WebAssembly
(`bynk-wasm`, the engine behind the playground) and provides:

- syntax highlighting, snippets and inline doc-comment rendering;
- live diagnostics;
- hover (the inferred type at the cursor);
- completion;
- **Bynk: Show Domain Model**, the class diagram of the project's types (needs a project);
- **Copy Playground Link** and **Open in Playground**;
- the AI-agent tool `bynk_search_book`, answered from the hosted Book (see below).

A workspace folder with a `bynk.toml` at its root is read as a **project**
(its `bynk.toml` and every `.bynk` file below it, honouring `[paths]`), and
analysed as a whole, so a `uses` of a sibling commons resolves, and every
file's errors show in the Problems panel, open or not. The status bar reads
**Bynk (web)**. A `.bynk` file outside every project is analysed **on its
own** (**Bynk (web, single-file)**): a name from another unit can't resolve
there, so those errors, and the unresolved-name errors they cause, are hidden
rather than shown as false errors. Everything that needs a process or a local
filesystem is desktop-only and hidden on the web: tests, debugging, the dev
server, deploy, **Bynk: Doctor**, the getting-started walkthrough, tasks, scaffolding, the server download, the **Bynk** project
sidebar, the sequence, documentation, architecture and wire-contract views (the domain model is the exception),
diagnostic explanations, and the AI-agent tools other than
`bynk_get_diagnostics`, `bynk_describe_symbol` and `bynk_search_book`. Their settings still show in the Settings editor (VS
Code can't hide a setting per host) but do nothing on the web. Open the folder
in desktop VS Code for the full language server.

**`bynk_search_book` in the browser.** A chat agent can search the Bynk Book on
vscode.dev and github.dev with the same input as on the desktop (`query`, or
`detail: "titles"` then `section`, and `releases`). With no `bynk` in a browser
the text comes only from the hosted Book, `https://bynk-lang.org/llms-full.txt`,
fetched once and kept in memory for the session. **The hosted Book follows the
latest bynk, not the version you run**, so it may describe features your toolchain
lacks; every result names the Book version and says so. If the site cannot be
reached the tool fails with "Could not reach the hosted Book", never with an
empty "no match".

## Virtual workspaces

A virtual workspace is a folder on a file system that is not on your disk, such as
GitHub Repositories or a repository opened in vscode.dev. The extension declares
**limited** support for them, because `bynk` and `bynk-lsp` need a local folder:

- **vscode.dev and github.dev:** the web build described above works, with
  diagnostics, hover, completion and the playground.
- **Desktop VS Code on a virtual folder** (for example GitHub Repositories): the same
  language features as the web build. The WebAssembly compiler runs in the extension
  host and reads the folder through VS Code, so you get diagnostics, hover and
  completion, plus syntax highlighting, snippets, inline doc rendering, notebook files
  and the playground commands. The status bar reads **Bynk (virtual)** for a file it
  serves. Every command that runs `bynk` (tests, debugging, the dev server, deploy,
  dependencies, the project views and the rest) is hidden, and navigation and rename
  need the local server. If one is still invoked, from a keybinding or a task, it says
  that it is unavailable in a virtual workspace and runs nothing. If the extension
  install lacks the web bundles, the status bar reads **Bynk: limited** (highlighting,
  snippets and the playground only) and the error says what is missing.
- **A workspace that mixes local and virtual folders:** each kind keeps its own server.
  The local folders use `bynk-lsp` exactly as before, and the virtual folders use the
  WebAssembly server, which reads only the virtual folders. Neither answers for the
  other's files. The `bynk` commands work on the local folder and refuse the virtual
  one. Adding or removing a folder that changes which servers apply offers to reload the
  window.

Open the folder locally (clone it first) for the full extension.

## The language server

The extension needs the `bynk-lsp` binary and resolves it in this order, most
explicit first:

1. the `bynk.executablePath` setting, when set;
2. `bynk-lsp` on your `PATH` (a dev or global install), or `bynkc-lsp`, its name
   before bynk v0.510, if there is no `bynk-lsp`;
3. a copy previously downloaded by the extension;
4. otherwise it **downloads** the release matching this build for your platform
   from GitHub, verifies it against the release `SHA256SUMS`, and caches it.

So in the common case the extension just works — no manual server install. The
version it downloads is pinned per extension build (`bynkServerVersion` in
`package.json`); if a `bynk-lsp` already on your `PATH` reports a different
version, the extension warns but still uses it.

**Minimum version.** The extension needs `bynk-lsp` v0.909.1 or later
(`bynkServerMinVersion` in `package.json`). With an older one, an error says that
a newer bynk is needed and how to update it: point `bynk.executablePath` at a
newer binary, update or remove the `bynk-lsp` on your `PATH`, or run **Bynk:
Download Language Server**. Some features still check for newer capabilities
than the minimum, and say so where they do.

If no server can be provisioned — an `executablePath` that doesn't resolve, an
unsupported platform, or a failed download — the failure is loud and actionable
(an error notification, a status-bar indicator, and commands to retry) rather
than silently degrading to grammar-only highlighting.

On a platform with no prebuilt server, build it from a checkout of the
[`bynk` repository](https://github.com/bynk-lang/bynk) and point the setting at it:

```sh
cargo build --release -p bynk-lsp   # → target/release/bynk-lsp
```

## The toolchain (`bynk`)

Checking, testing, `bynk dev`, debugging and deploy run the `bynk` driver, which
compiles in-process: there is no separate `bynkc` to install (since bynk
v0.510.34). You don't need Rust or `cargo install` for it. The extension
resolves `bynk` the way it resolves the server:

1. the `bynk.bynkPath` setting, when set;
2. `bynk` on your `PATH`;
3. otherwise it **downloads** `bynk` from the same release as the server,
   verifies it against `SHA256SUMS`, and caches it beside the server.

The downloaded copy also goes on the `PATH` of new integrated terminals (after
your own `PATH`, so an install of yours still wins), so `bynk dev` and
`bynk deploy` work there too. Run **Bynk: Install Toolchain** to fetch it on
demand, or set `bynk.toolchain.autoInstall` to `false` to manage it yourself.
Node, `tsc` and `wrangler` are separate prerequisites; **Bynk: Doctor** checks
them.

A release cut before this binary was published has none to download; that
shows as "not installed" in the Bynk LSP output, and the install guide applies.

## Commands

Available from the Command Palette under **Bynk**:

| Command | What it does |
| ------- | ------------ |
| **Bynk: Restart Language Server** | Re-provision and restart the server. |
| **Bynk: Download Language Server** | Force a fresh download of the pinned server. |
| **Bynk: Show Language Server Output** | Open the "Bynk LSP" output channel. |
| **Bynk: Open Project Config (bynk.toml)** | Open the workspace's `bynk.toml`. |
| **Bynk: New Project** / **Bynk: New Context** | Scaffold a project or a context file. Works without the server, and never overwrites an existing file. |
| **Bynk: Run Tests** | Run the project's tests via `bynk test --format ndjson` and report them in the Testing view as each case finishes. |
| **Bynk: Run Tests in This File** | Run every test declared in the active `.bynk` file (or the file you right-click). |
| **Bynk: Run System Tests Against…** | Pick a target (`dev` or one from `[test.targets]`) and run the project's `system` tests against it (`bynk test --against`). |
| **Bynk: Debug Tests** | Run the tests under the inspector, so breakpoints in `.bynk` sources pause. |
| **Bynk: Show Sequence Diagram** | A UML sequence diagram of the handler at the cursor: its capability, context, and agent calls, and — in an agent's handler — its writes to the agent's own state, as notes. Click an element, or select it with the arrow keys and press Enter, to open its source; the element under the editor's cursor is marked. Lifeline heads stay pinned as you scroll; fragments fold (Space on a fragment's tab); zoom with the toolbar, Ctrl/Cmd + scroll or `+`/`-`/`0`. A `?` shows as a `break`, and a call into an agent or another context has a ↗ link to the callee's own diagram. Messages are labelled short: a long argument shows its parameter name (`Raw(body, contentType)`), with the full source in the tooltip; **Show full labels** switches the diagram, and what **Copy as Mermaid** writes, back to the source text (short labels need `bynk-lsp` v0.884.8 or later). **Copy as Mermaid**, **Save as SVG…** and **Save as PNG…** export it. Follows the cursor into other handlers unless pinned. While `bynk dev` runs, a **request trace** is laid over the diagram of the handler a request went through (from **Send Request → Show trace**, or any request): the calls it made are coloured, in the order and with the time each took, what it did not touch is faded, a failing call is red, and the request's error is shown with stack frames that open the `.bynk` source. Choose among the last 20 requests per route (ids in a path count as one route), or compare two. **Show Request Timing** in the trace bar opens that request as a timing diagram (see below). |
| **Bynk: Show Documentation** | The active file's declarations, rendered as a reference page. |
| **Bynk: Show Architecture Map** | A whole-project UML system view: contexts and adapters as components inside a system boundary, their `consumes` edges (cycles marked), the actors that call in, the platform units capabilities are wired from, and events. Open a unit in place to see its services, agents, capabilities and providers; click anything to open its source, or a unit's ↗ to open its component view. |
| **Bynk: Show Component View** | One context opened up as a UML component diagram: its services, agents and providers as parts, with their operations (and each agent's key and state); a provided port for each service and a required port for each capability or consumed service it needs; and, in grey, who calls in and what satisfies its requirements. Follows the cursor's context. An operation's ↗ opens its sequence diagram. |
| **Bynk: Show Domain Model** | A UML class diagram of the project's declared types, from the language server's `bynk/typeModel`: a group per unit (folded to start; open one from its toggle) and a box per type with its stereotype (`record`, `sum`, `refined`, `alias`, `opaque`) and its fields, variants or base (a defaulted field is marked `= …`). A `has` edge runs from a type to each declared type it mentions; between folded units the edges are counted. A type at a boundary says so in words under its name, with a heavier outline: `wire` (reaches a service handler or an event, directly or through what it contains), `locked` (reached from an event or agent in `bynk.schema.lock`) and `stored` (held in an agent's `store` field). Click a type to open its declaration, or a field or variant line to open that line; a field's inline refinement (`where MaxLength(100)`) shows on its line, a refined collection has an `elements` edge to the types it holds, and a generic type is named with its parameters (`Box[T]`); a box's tooltip and the list view say why a type is on the wire or locked (the event or handler, the event or agent); **Save as SVG** and **Save as PNG** export what the page shows. Opening a unit that would draw more than 300 types asks first. **Filters:** by unit, **Boundary types only**, by mark (a type with any pressed mark stays), and the neighbourhood of a type (select it and press **F**, 1 to 3 hops, following what it mentions, what mentions it, or both; **Escape** or **Show all** leaves it); a filtered view shows what matched with every unit open. Run the command with the cursor in a type (palette, or the editor's context menu) and it opens on that type's neighbourhood. Every box has a ↗ that runs **Show Impact** for its type (or press **I** on it); **Copy as Mermaid** copies the types the picture shows as a `classDiagram` (labels carry the unit, `shop.orders.Order`; names are escaped so none can start a line of Mermaid); **Show as list** swaps the drawing for the same types as headings and nested lists (the filters apply, and it is offered when a project is too big to draw); a box is read out as a sentence (`Order, record in shop.orders, 4 fields, wire, locked by event, stored in Cart.order`). Needs a language server that answers `bynk/typeModel` (bynk v0.875.0 or later; the extension's minimum is newer); an older one is told so on the page. On the web (vscode.dev, github.dev) it is asked of the WebAssembly compiler, which answers the same request: the diagram redraws on a save or **Refresh**, there is no **Show Impact** link, and the `locked` mark needs the project's `bynk.schema.lock`, which the web build does not read, so it is absent there. Not available on a desktop virtual folder. |
| **Bynk: Show Wire Contract** | The JSON wire shape of the service handler at the cursor. Follows the cursor into other handlers unless pinned. |
| **Bynk: Send Request** | Send the HTTP handler at the cursor a request on the dev server: path parameters, headers and a JSON body pre-filled from its type, then the response. Follows the cursor into other handlers unless pinned. |
| **Bynk: Generate Edge Cases…** | With the cursor on an HTTP handler (or from Send Request, or a scenario step's code action), write a notebook of boundary values for the route's refined inputs, with the accept or refuse of each asked of the compiler. See Notebooks. |
| **Bynk: Run Scenario** | Run the `.bynk-http` scenario in the active editor on the dev server, with the results inline. Also a `Run scenario` / `Run step` CodeLens in the file. |
| **Bynk: Promote Scenario to Test Suite** | Write the scenario as a `system`-tier test suite under `tests/`, listing what a suite cannot express, after the compiler has checked it. Also a `Promote to test suite` CodeLens. |
| **Bynk: Run Scenario Against…** | Run the scenario against `dev` or a `[test.targets]` target from `bynk.toml`, confirming a deployed target first, refusing one marked `production = true`, and asking for the name of a production-named target before a write. Also a `Run against…` CodeLens. |
| **Bynk: Show Agent State** | The state machines of the agent at the cursor: for each `store` Cell of an enum or sum type, a UML state machine generated from its handlers (the initial state, a dashed `?` where a computed write lands, unreachable states faded) and a handler × state table of what each handler does from each state, with moves a `transition` would refuse at commit marked ⚠, and each handler's effects — what it writes, reads and calls on each path (shown instead for an agent with no state field). Click a state or transition to open its source; zoom, **Copy as Mermaid**, **Save as SVG…** and **Save as PNG…** as on the other diagrams. Follows the cursor from agent to agent, highlighting the handler under it and its transitions. While `bynk dev` runs, a **Live instances** section lists the agent's running instances by key; choose one to see its stored state in Bynk's own terms, its schema version against the class's (linking to State Migrations when behind), and its recent transitions to step through, and the diagram marks the state it is in. Read-only, local dev server only (`bynk dev inspect`). |
| **Bynk: Show Contract Diff** | Boundary changes since `bynk.schema.lock` and service contracts that differ from `bynk.deploy.lock`'s live record, each marked compatible or breaking. Refreshes when either lock changes. |
| **Bynk: Show Last Request Trace** | Open the sequence diagram of the handler the newest traced request went through, with its trace over it. Needs the dev server started from the editor (traces come from `bynk dev --trace-events`, `bynk.dev.traceRequests`). |
| **Bynk: Show Request Timing** | A UML timing diagram of one request, the newest by default (also **Show Request Timing** in the sequence diagram's trace bar, and offered when **Show Last Request Trace** finds the newest request has no handler to open): a lifeline per participant (the handler, each capability, and each called Worker or agent) on a shared time axis in ms from the request's start, a bar per step. A call into another Worker that was traced too (`request`/`parent`, bynk v0.632.2) expands into that Worker's own steps, nested under it. The **longest chain** is outlined: the longest step at each level, followed into the callee (where most of the time went, not a computed critical path). A failing step is red and a pending one amber and dashed, as on the sequence overlay; hover shows the step and its duration, and click (or Enter) opens its call site. Pick another request of the route, or **Compare with** one: the two are stacked on one scale, with each step's change against the first. **Copy as Mermaid** writes a `gantt` chart (whole milliseconds), and **Save as SVG…** / **PNG…** export it. **Start times:** a runtime that reports each step's `start_ms` (the offset from the request's start) has its steps drawn where they began, so overlap and gaps show. A runtime from bynk v0.799.0 reports it (the pinned server does); an older one reports only how long each step took, so for such a request, or for any step without a start, steps are drawn end to end in the order they ran: overlap and gaps between steps are not shown. The legend and every export say which applies. Traces stay in memory and are never logged. |
| **Bynk: Show Deployment Diagram** | A UML deployment view of what `bynk deploy` would create in one environment (pick it, or `default`), from the same dry-run plan **Show Deploy Plan** reads: each Worker as a node with the contexts it holds (a Worker group's members are inside one node), its bindings (KV, Durable Objects, queues with their role, secrets by name only, service bindings, foreign services, and any other kind as a generic chip), its triggers (crons, routes, custom domains, workers.dev; the plan reports routes and domains only for a Worker group), its upload order as a numbered badge, a new Worker dashed with a `+`, and arrows for service bindings (solid) and queues (dashed, from producer to consumer). A plan that carries refusals is drawn with the refusals listed above it, verbatim; a refusal with no plan lists the refusals alone. Ledger orphans are listed beneath, and drawn as faded dashed ghosts in a column beside the drawing, never connected to anything. **The overlay (what `bynk.deploy.lock` and the language server add):** the diagram first paints a skeleton of your Worker groups and the ledger, marked "not planned yet", and starts the plan beside it; if the plan is cancelled or fails the skeleton stays, with a **Plan…** button (the same request as **Refresh**: it runs nothing else). Each Worker shows its plan action (`+ deploy`, or `redeploy`) and its drift against what is live, in the Environments view's own words (in sync, compatible change, breaking change, contract changed, new service, service removed, not deployed), each with a glyph as well as a tint, or "drift unknown" when the language server cannot say. A Worker a refusal names has a red outline and says "refused". Changing `bynk.deploy.lock`, or the language server catching up, updates the drift live **without a plan**. Editing a source file, `bynk.toml` or `bynk.schema.lock` (other than the plan's own read-only write) only marks the plan stale, with a banner; **Refresh** plans again. Needs bynk v0.874.0 or later, which reports each Worker's contexts and triggers: with an older `bynk` nothing is drawn and the message says what to update, and a missing or failing `bynk` is explained, never a blank panel. **The plan builds your project** (and, where Wrangler is installed, bundles each Worker), so it runs only in a trusted workspace, only when you ask (the command, or **Refresh**), one plan at a time, and never passes `--yes` or `--prune`. `bynk.schema.lock` is put back byte for byte after the run.  **Interaction and export:** click a context (or focus it and press Enter or Space) to open its source; a Durable Object binding or cron trigger opens its declaration when the language server can name exactly one, and every other element is inert. The **Environment** dropdown lists `default` and the environments in `bynk.deploy.lock`, plans the one you pick, and is remembered per workspace (the command reopens on it, and asks again if it is no longer recorded). **Other…** opens the environment picker, for one `bynk.deploy.lock` does not record yet. **Show secrets** (on by default) is page-only and shows secret names, never values. **Copy as Mermaid** copies the diagram as a Mermaid flowchart with labels escaped and **secret names left out**; **Save as SVG** and **Save as PNG** export exactly what the page shows, so secret names appear when **Show secrets** is on: turn it off before exporting a screenshot. Mermaid and SVG exports carry account-facing resource names (queue and KV titles, script names), so check them before you share them.  **Size, versions and Revert:** a Worker the plan gave a size shows `raw / limit` (the uncompressed bundle against Cloudflare's 64 MiB limit), with ⚠ past 80% and ✗ past 100% as well as amber and red, and the compressed size, the change since the last measurement ("+120 KiB since last build") and the five largest modules in its tooltip; with no size from `bynk` there is no badge. **Show versions** asks Cloudflare for each Worker's live and rollback-target version, so it runs only when you press it (it runs `bynk revert --dry-run`, which needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` where VS Code runs; without them the page says so, and the extension never reads, stores or asks for them). **Revert…** appears beside each Worker `bynk.deploy.lock` records as deployed and starts the same **Bynk: Revert…** flow as the Environments view: a dry run, a confirmation naming the environment and Worker, and an extra typed confirmation for a production-like environment. A Worker group goes back with `--worker`. Not available in the web editor. |
| _Platform limits_ | Hints for Cloudflare Workers limits, chosen by `bynk.platform.plan` (the free plan's lower ones by default). **CPU time:** when the time a request spent outside its traced calls in **Show Request Timing** is at least half the plan's CPU limit, the legend says so and names the calls that took the longest, and says that this is *wall-clock* time in `bynk dev` and not CPU time, which is lower and is not measured (waiting on a call is not CPU time, so a request that only waited gets no note). **Payload sizes:** an Information diagnostic (`bynk limits`; `bynk.platform.limitHints` turns it off) on a queue handler whose message holds a `Bytes`, `List` or `Map` the type does not bound ("may be larger than a queue allows", with the limit; the code links to Cloudflare's documentation). An HTTP request body is not flagged: the platform refuses an oversized one before the Worker runs. **Subrequests:** an Information diagnostic and a `may make one subrequest per item of …` CodeLens on a handler whose calls sit inside a fold, map, loop or recursion (from the sequence model's repeated-call marking; the lens opens the diagram), with the limit for what is called: agents are Durable Objects, which the free plan allows 1,000 calls to per request, while it allows 50 to another Worker or an outside service; a capability may be either, so its hint gives both, and **Show Sequence Diagram** draws a `loop` fragment around those calls (fold it with Space, like an `alt`). Calls to the toolchain's capabilities that make no request (`Clock`, `Crypto`, `Locale`, `Logger`, `Random`, `Secrets`, `Version`) are not counted. **Writes:** an agent `store` write of a `Bytes`, `List` or `Map` the type does not bound ("may exceed a Durable Object value limit", naming both the SQLite-backed 8 MB and the legacy key-value-backed 128 KB limit, because the model does not say which a deployed class is), and a KV put or queue send of a `Bytes`, `List` or `Map` (a named type is judged only when the handler's own wire contract shows its shape). Each hint rests on a fact the language server states, and is left out when the server does not give it: a bare `String` is not flagged, nor is an emitted event. The limits live in one table, `src/platformLimitsCore.ts`, each with its Cloudflare documentation URL. |
| **Bynk: Compare Model with…** | Pick a git ref (the first choice is the merge base with the default branch) and see what changed in the project's model against the working tree: contexts, adapters, `consumes` edges, services and agents added, removed or changed; boundary and service-contract changes, classified compatible or breaking where the language server classifies them; a compatible or breaking verdict, with reasons, for each handler's wire contract; each handler whose sequence diagram differs, with the calls it gained and lost; agent states, handlers and transitions, stored fields (added, removed, or stored in another shape), and each agent's `invariant` and `transition` rules (added, removed, or with a changed predicate); and capabilities and their providers. Each row opens its source in the working tree, and the differences are also drawn on the architecture map and on the state diagram of each agent whose states changed: added elements green, changed amber, removed ones as dashed ghosts. A handler's row opens to its sequence diagram before and after, with what differs marked + (added), − (removed) or ~ (changed). **Bynk: Compare Model Between Revisions…** compares any two refs (or a ref and the working tree), and a pull request in the GitHub Pull Requests view has **Compare Bynk Model for Pull Request**. A revision whose locked dependencies were never fetched (`bynk fetch`) is analysed without them, and the page says so. Also on the Source Control view's title bar. |
| **Bynk: Show Compiled Output** | The TypeScript the compiler emits for the active file, read-only, beside it. Compiled from your unsaved buffers through `bynk compile`; the cursor in either editor highlights the matching lines in the other, and the output follows your edits. |
| **Bynk: Explain Diagnostic Code…** | The installed compiler's explanation of a diagnostic code, in a panel, offline: pick a code from the Problems panel or type one. The **Explain** quick fix on a diagnostic opens the same panel. |
| **Bynk: Explore Refined Type** | Opened by the **Try values…** link in a refined type's hover: example values from the type's domain (fixed seed, so they stay put) and a box that checks a value you type against the predicate, naming each clause that fails. Runs none of your project's code. |
| **Bynk: Install Toolchain** | Download `bynk` and `bynkc` (checksum-verified) and put them on the `PATH` of new integrated terminals. |
| **Bynk: Start Dev Server** | Serve the project with `bynk dev` in a terminal. In a multi-context project it asks which context to serve (**All contexts** first). |
| **Bynk: Stop Dev Server** | Stop the dev server and every worker it started. |
| **Bynk: Restart Dev Server** | Stop the dev server and start it again with the same contexts. |
| **Bynk: Dev Server Menu** | The status-bar item's menu: open or copy a context's URL, stop or restart. |
| **Bynk: Show Worker Logs** | Open the *Bynk Logs* channel: the dev server's workers' output, with stack frames at their `.bynk` lines. |
| **Bynk: Filter Worker Logs** | Show only some levels (all, warnings and errors, errors) and some contexts. |
| **Bynk: Clear Worker Logs** | Empty the log buffer and the channel. |
| **Bynk: Deploy…** | Pick an environment and a scope (the whole project, a Worker group or one context), review the dry-run plan, then deploy from the plan in a terminal. `bynk` asks you to confirm before it changes anything. |
| **Bynk: Show Deploy Plan** | The same plan for review only. It never deploys. |
| **Bynk: Measure Worker Sizes** | Run `bynk build --target workers --format json` and show each Worker's uncompressed size against Cloudflare's limit in the status bar and the Environments view. Needs `bynk` v0.884.8 or later and an installed `wrangler`. |
| **Bynk: Check Deploy Readiness…** | Pick an environment and a scope and see every check that could stop or spoil a deploy: contract and schema changes, pending migrations, secrets, orphans, a context moving Worker script, tests. Read-only. **Deploy…** and **Show Deploy Plan** run it first. |
| **Bynk: Tail Deployed Logs…** | Pick an environment (and a context or Worker group, when there are several) and stream the deployed Worker's logs with `bynk tail`, in a terminal, with stack frames at their `.bynk` lines. Needs a `bynk` with the command (v0.436.0 or newer). |
| **Bynk: Watch Production Errors…** | Read a deployed Worker's exceptions and sampled request traces with `bynk tail --format json`, and count the exceptions in a status bar item (`Production: staging · 1 Worker · 14 errors`) that exists exactly while a watch does. Off until you ask: each start asks first (see **Watching production** above). Tick one or more Workers; they are read by one run. |
| **Bynk: Watch Production Traces…** | The same watch, for **sampled request traces**: it checks that `bynk.production.status` is `all` (a status filter hides them) and what `bynk.toml` configures (`[deploy.environments.<env>] trace_sample`), says plainly when nothing is configured (no trace will arrive; exceptions still do) and offers **Open bynk.toml**. The sampled requests then appear in the sequence diagram's trace picker and the timing diagram, tagged `production (staging)`, beside the local ones. |
| **Bynk: Stop Watching Production** | End the watch and clear what it held. Listed only while something is being watched; the status bar item's menu also stops one environment. |
| **Bynk: Copy Playground Link** / **Bynk: Open in Playground** | Share the selection (or a single-file program, whole) as a [playground](https://playground.bynk-lang.dev) link. The code is compressed into the URL fragment, so it never reaches a server; a snippet too large for a link is refused, not truncated. The link opens your code as it is; the playground's Run calls only the `on call` handler of a `service playground`, so code without one opens and shows diagnostics but Run has nothing to call (the command says so). Also in the editor context menu, and on the web. |
| **Bynk: Export OpenAPI…** | Write an OpenAPI 3.1 document for the project's `from http` services (`bynk openapi`), as JSON or YAML by file name. |
| **Bynk: Apply Fixes Across Project…** | Pick diagnostic codes (those in the Problems panel, or typed) and apply only their fixes in every file with `bynk check --fix=<codes>`: the project-wide version of the per-file Fix All, for a migration such as the per-file `consumes` warnings. Saves open Bynk files first; reports the files changed and what remains. |
| **Bynk: Add Dependency…** / **Bynk: Fetch Dependencies** | Look an `org/package` up in the registry and add a version (`bynk add`); fetch the project's dependencies (`bynk fetch`). |
| **Bynk: Publish…** | Show the package, version, registry and files (`bynk publish --dry-run`), and publish after you confirm. |
| **Bynk: Show Capability Path** | Open the peek over every chain of agent-handler calls from a `given` capability to its use. Offered as a quick fix. |
| **Bynk: Sweep State Migrations…** | Show the sweep plan and run `bynk migrate sweep` in a terminal. |
| **Bynk: Write Migration Step…** | For an agent class whose state change needs a `migrate` step, apply the language server's own **Add migration from version N** action and put the cursor on the first `_` hole. The file does not parse until the holes are filled; the command says so and how many there are. Offered on the class's row in **State Migrations**, in the Command Palette (a quick pick when several classes wait) and, from the server, as the lightbulb on the diagnostic. Once the holes are filled and the file is saved the row says the step is accepted and that a build records the next version, and a message says so once; when a build records it, the row goes and a second message says so. When the compiler names one rename (a removed and an added field of the same shape) the command first offers **Rename with replaces**, which adds ` replaces old` to the renamed `store` field and keeps the stored data with no step, ahead of **Write migration step instead**. It never edits `bynk.schema.lock` or runs the build. |
| **Bynk: Compare Stored Shape…** | For an agent class whose state change needs a `migrate` step, open the shape `bynk.schema.lock` recorded beside the shape the source declares, in the editor's own diff view (F7 steps to the next difference), both headed by the compiler's list of what changed. Both shapes are the language server's (`bynk/agentShape`): a record or sum type is recorded with its names erased, so the extension derives neither itself. Offered on the class's row in **State Migrations**, in the Command Palette, and as the last choice of **Write Migration Step…**'s quick pick, which appears only when it offers **Rename with replaces** (otherwise use the row or the palette). Needs a `bynk-lsp` that advertises `agentShape` (every supported version does); when the diagnostic carries no data, it says it needs a newer bynk and does nothing. |
| **Bynk: Review Pending npm Requirements…** | Review the npm packages dependencies' adapters ask for and approve them per package (`bynk approve`). |
| **Bynk: Doctor** | Check whether this machine can compile, test, serve and deploy Bynk, with a remedy for each gap. |

The model views (sequence diagram, documentation, architecture map, component
view, wire contract, agent state, contract diff) are also buttons on the editor title bar of a `.bynk` file. Each
refreshes on the trigger `bynk.views.refresh` sets, has a **Refresh** button of
its own, and is restored after **Developer: Reload Window**.

## Settings

| Setting | Default | Purpose |
| ------- | ------- | ------- |
| `bynk.executablePath` | `""` (auto-resolve) | Absolute path to a `bynk-lsp` binary to use. When empty, the extension resolves the server automatically (see above). |
| `bynk.bynkPath` | `""` (`bynk` on `PATH`) | Path to the `bynk` driver used by the `bynkc: check` task, the Test Explorer, debugging, and the dev server. When empty, `bynk` is taken from `PATH`, then from the toolchain the extension downloaded. |
| `bynk.toolchain.autoInstall` | `true` | Download `bynk` when neither `bynk.bynkPath` nor `PATH` has a `bynk`. |
| `bynk.compilerPath` | `""` | **Deprecated, ignored.** It pinned a `bynkc` for `bynk` (as `BYNK_BYNKC`). `bynk` compiles in-process since v0.510.34, so there is nothing to pin; remove the setting. |
| `bynk.trace.server` | `off` | Trace LSP protocol traffic (`off` / `messages` / `verbose`) in the "Bynk LSP" output channel. |
| `bynk.inlayHints.enable` | `true` | Show Bynk inlay hints (both kinds below). A persistent, Bynk-only preference; takes effect on the next edit or scroll. |
| `bynk.inlayHints.types` | `true` | Inferred-type hints on `let` bindings and lambda parameters. |
| `bynk.inlayHints.parameterNames` | `true` | Parameter-name hints at call arguments. |
| `bynk.docLinks.reportUnresolved` | `hint` | How a `[Name]` doc-comment link that resolves to nothing is reported: `off`, `hint` (faint dots) or `warning`. A did-you-mean quick fix offers the closest in-scope names; escape intentional brackets as `\[TODO]` or put them in a code span. |
| `bynk.testCodeLens` | `true` | Show a `Run Test \| Debug Test` CodeLens above each test case: **Run Test** runs just that case (`bynk test --case <name>`), **Debug Test** runs it under the inspector. The native gutter icons appear regardless. |
| `bynk.debug.semanticValues` | `true` | Show values in the debugger in Bynk's vocabulary (`Ok(42)`, not `{tag: "Ok", value: 42}`), including the inline values beside the code while paused (VS Code's `debug.inlineValues`). |
| `bynk.inlineDocRendering.enable` | `true` | Render `--- … ---` doc comments in place with light Markdown styling while reading the source. |
| `bynk.views.refresh` | `onSave` | When open model views re-request their model: `onSave`, `onType` (about 500 ms after the last edit), or `manual` (the view's Refresh button). A hidden view catches up when shown. |
| `bynk.client.check` | `true` | Warn in the status bar when the generated TypeScript client of a project with `[build.client]` in `bynk.toml` is stale or missing. Runs `bynk client --check` after a save that could change it (not under `bynk.views.refresh` = `manual`), and skips a project that has errors. The status item offers **Regenerate** (when the extension has that command) and **Show difference**; **Bynk: Check Generated Client** checks on demand. |
| `bynk.platform.plan` | `free` | Your Cloudflare Workers plan (`free` or `paid`), which chooses the platform limits the extension warns about: the CPU-time note in **Show Request Timing**, the subrequest hint and the payload-size hints. The default is the free plan's lower limits. |
| `bynk.platform.limitHints` | `true` | Show an Information diagnostic (source `bynk limits`) on a handler or write that may pass a platform limit (subrequests in a loop, a queue message, a KV value or an agent `store` value of `Bytes`, a `List` or a `Map`), and the subrequest CodeLens. It only says "may", and only where the language server's models show it. |
| `bynk.viewsCodeLens` | `false` | Show a `Wire contract` CodeLens above each service and agent handler, beside the `Show Sequence` lens. |
| `bynk.scenario.codeLens` | `true` | Show `Run scenario` and `Run step` CodeLenses, and each step's last result, in `.bynk-http` scenario files. |
| `bynk.sendRequest.codeLens` | `true` | Show a `Send request` CodeLens above each `from http` handler, opening **Bynk: Send Request**. |
| `bynk.edgeCases.codeLens` | `false` | Show an `Edge cases` CodeLens above each `from http` handler, opening **Bynk: Generate Edge Cases…**. |
| `bynk.fileDecorations.contextBadge` | `auto` | Two-letter Explorer badge naming each file's context (and each test file's), with the full name in the tooltip. Commons and adapters carry none. |
| `bynk.fileDecorations.failedTests` | `true` | Tint a file red in the Explorer (and its folders) when a test in it failed in the last run. |
| `bynk.fileDecorations.generatedClient` | `true` | Mark the TypeScript client `bynk client` writes (`[build.client] out`, even outside the project) with a `GN` badge, and warn once on the first edit to it. |
| `bynk.fileDecorations.contractBreaks` | `true` | Mark a file in the Explorer (and its folders) with a `!` badge and a warning tint when the language server reports a contract break in it against `bynk.schema.lock`. |
| `bynk.dependencies.upgradeLenses` | `true` | Show an upgrade CodeLens above each registry dependency in `bynk.toml` when a newer version exists. Each package is looked up at most once per session. |
| `bynk.dev.basePort` | empty (8787) | First port the dev server allocates (`bynk dev --base-port`): context *i* is served on this port + *i*. |
| `bynk.dev.traceRequests` | `true` | Start the dev server with `bynk dev --trace-events`, so each request can be shown as a trace over its handler's sequence diagram. The dev build records each call's kind, target, `.bynk` location, time and outcome, never argument values, and adds the `nodejs_als` compatibility flag. The flag is passed only to a `bynk` of v0.627.1 or later (v0.632.2 follows a call across Workers); with an older or unreadable one the dev server starts without it and the Bynk Logs channel says so once. |
| `bynk.production.confirmStart` | `true` | Ask before **Watch Production Errors…** starts, saying what it reads, where it is kept, which Workers and account, and the cost and limits. |
| `bynk.production.maxWorkers` | `8` | Workers one production watch may name, 1 to 32. All of a project's Workers are read by one `bynk tail` run, so this is a resource guard: each is a `wrangler tail` process and one of its Worker's 10 live-log slots. Each environment of a project is one run. With `bynk` v0.915.0 or later two environments of one project can be watched at once; before it, a project is watched by one run at a time (each run then rebuilds the `.bynk/tail` directory another reads its source maps from). |
| `bynk.production.idleMinutes` | `60` | Stop a production watch after this many minutes with no event, and say so. `0` never stops on idle. |
| `bynk.production.status` | `all` | `all` keeps every request. `error` passes `--status error` to Wrangler, which reduces what leaves Cloudflare but filters by the request's outcome (so it can miss an exception a handler reported in a request that ended `ok`) and hides sampled traces. Applied at the next start. |
| `bynk.production.method` | `[]` | HTTP methods to keep (`--method`); empty keeps all. |
| `bynk.production.samplingRate` | empty | Wrangler's own message sampling (`--sampling-rate`), above 0 and at most 1. It drops messages, so counts become lower bounds. |
| `bynk.production.messages` | `redacted` | What is kept of an exception's message: `redacted` strips control characters, replaces email-shaped strings, long numbers, UUIDs and token-shaped runs, and truncates it (best effort: a message can carry anything the Worker wrote); `hidden` keeps no message text. |
| `bynk.dev.args` | `[]` | Extra arguments forwarded to `wrangler dev` after `--` (for example `["--var", "KEY:value"]`). |

A `bynk: dev` task in `tasks.json` can narrow the contexts and move the ports,
and serve as a debug configuration's `preLaunchTask`:

```json
{
  "label": "serve orders",
  "type": "bynk",
  "command": "dev",
  "contexts": ["commerce.orders"],
  "basePort": 9000
}
```

The dev server and a `mode: "dev"` debug session bind the same ports, so
starting that debug session while the dev server runs asks whether to stop it
first.

Two built-in VS Code settings also apply:

- **`editor.inlayHints.enabled`** — the instant, editor-wide on/off for inlay hints (toggles immediately). Use `bynk.inlayHints.enable` when you want hints off for Bynk specifically and left alone elsewhere.
- **`editor.semanticHighlighting.enabled`** — turns semantic tokens (the type-aware highlighting) on or off. The extension ships theme fallbacks for Bynk's `capability` / `service` / `agent` / `provider` / `actor` / `messages` / `asset` token types, so they colour out of the box.

## Build & install from source

Clone this repository, then from its root:

```sh
npm install
npm run package                       # bundle, then package a .vsix
code --install-extension bynk-vscode-*.vsix
```

`npm run package` bundles the extension with [esbuild](https://esbuild.github.io/)
and packages it with [`@vscode/vsce`](https://github.com/microsoft/vscode-vsce)
(both dev dependencies). Use `npm run build` alone for a plain bundle, or
`npm run watch` while developing — it rebuilds `src/extension.ts` only, so
re-run `npm run build` after changing a webview under `src/webview/`.
`npm run check` type-checks and `npm test` runs the extension tests.

The web extension needs the `bynk-wasm` module, which `npm run fetch:wasm`
downloads from the pinned compiler release into `wasm/`; `npm run build:web`
then bundles `out/web/`. `npm run package` runs both bundles, so
packaging needs the wasm staged first. `npm run test:web` runs the web smoke
tests in a headless Chromium with
[`@vscode/test-web`](https://github.com/microsoft/vscode-test-web) (first
`npx playwright install chromium`).

See also
[Set up editor support](https://bynk-lang.org/docs/editor-and-tooling/editor-support/)
for using `bynk-lsp` with other editors.

## License

Licensed under either of [Apache-2.0](LICENSE-APACHE) or [MIT](LICENSE-MIT) at
your option.
