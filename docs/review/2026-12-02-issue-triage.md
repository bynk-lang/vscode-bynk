# Issue and pull request triage, 2 December 2026

A read-only triage of every open issue and open pull request in
`bynk-lang/vscode-bynk`, taken on 2 December 2026 at about 09:30 UTC against
`main` at `e11c94f`. Nothing on GitHub was changed: no comments, labels,
closures, edits or reviews. The coordinator applies housekeeping after the
maintainer agrees.

**How to read it.** Each item has one class: CLOSE-DONE, CLOSE-SUPERSEDED,
CLOSE-OBSOLETE, UPDATE, KEEP or NEEDS-DECISION. Sizes are rough (S under a
day, M a few days, L a week or more). "Design first" means a short design
document should precede code.

## Limits of this triage

- **The compiler repository could not be read.** The request to attach
  `bynk-lang/bynk` read-only was denied, and I did not work around that.
  Everything about the compiler comes from this repository's CI logs and
  issue text. The status of the compiler issues that block most of the
  feature backlog (`bynk#3773`, `#3784`, `#3785`, `#3786`, `#3787`, `#3788`,
  `#3789`, `#3790`, `#3791`, `#3792`, `#3793`, `#3794`, `#3803`–`#3806`) is
  therefore **unverified**. They may well have shipped between the pin
  (v0.639.1) and the latest release (v0.884.8). Auditing them is the first
  item of Batch 2.
- Open issues were re-listed at the start: 16 issues and 3 PRs, the same as
  the brief, none new. **#248 merged during the triage** (09:27 UTC, see
  below).

## Summary

| # | Title | Class | Size | Design first | Needs compiler |
|---|---|---|---|---|---|
| #4 | CI "CodeWindow: detected unresponsive" | CLOSE-DONE | S | no | no |
| #7 | Publish to Open VSX | NEEDS-DECISION | M | no | no |
| #10 | `bynk_search_book` on vscode.dev | UPDATE | M | yes | possibly (wasm) |
| #208 | Sequence labels by parameter name | KEEP | M | no | yes (#3773) |
| #217 | Coverage on the architecture map | KEEP | M | yes | yes (#3784) |
| #219 | Deployment diagram | KEEP | L | yes | partly (#3786) |
| #220 | Class diagram of the domain model | KEEP | L | yes | yes (#3785) |
| #222 | Revert from the editor, gradual rollouts | UPDATE | S (part 2: M) | part 2 | part 2 (#3789) |
| #223 | Production errors as problems | KEEP | M | yes | yes (#3788) |
| #224 | Production request traces | KEEP | M | yes | yes (#3788, #3790) |
| #225 | Platform limits warnings | UPDATE | M | no | yes (#3791, #3803–#3806) |
| #226 | Worker size budget | KEEP | M | no | yes (#3792) |
| #227 | Contract-aware rename | UPDATE | M | yes | partly (#3793) |
| #228 | Migration step for agent state | KEEP | M | no | half (#3794) |
| #238 | Compatibility with bynk@main broken | KEEP | S–M | no | no (tests lag the compiler) |
| #243 | Test explorer shows `actual` | KEEP | S | no | pin bump needed |
| PR #239 | Pin → v0.655.0 | CLOSE-SUPERSEDED | – | – | – |
| PR #249 | Pin → v0.884.8 | KEEP | – | – | – |
| PR #248 | vscode-languageclient 11 → 12 | CLOSE-DONE (already merged) | – | – | – |

## 1. The red CI: #238, #239 and #249

### Diagnosis in one paragraph

**The extension's tests and fixtures lag the compiler; the compiler has not
regressed and the harness is not at fault.** Between v0.639.1 (the pin) and
current `main` the compiler tightened some diagnostics, changed its explain
links and changed how `bynk eval` prints values. The extension's test sources
still use the old language and the old output. Each failure below is a test
or fixture that encodes behaviour the compiler has deliberately moved on
from. I cannot read the compiler's changelog (see Limits), so "deliberately"
rests on the diagnostics being specific, language-level rules (a cron
parameter type, a missing `by` clause) rather than crashes. A maintainer
should confirm against the compiler's changelog when writing the fix.

### Failing checks, by source

| Failure | Where it fails | Cause (test side) |
|---|---|---|
| `bynk.cron.bad_params`: an `on schedule` parameter must be `Instant` or `CronSchedule`, got `Int` | integration, "Insert Handler Call for a cron and a queue handler (#213)" | `test/suite/notebookCallKinds.test.ts:30` declares `on schedule("0 * * * *") (at: Int)` |
| `bynk.actor.missing_by_on_queue`: an `on message` handler must declare its actor with a `by` clause | same test | the `on message(message: EmailJob)` handler at `test/suite/notebookCallKinds.test.ts:36` has no `by` |
| `bynk.actor.missing_by_on_call` (three times, on the KV unit) | web build, "analyses for cloudflare, as bynk-lsp does" (`test/web/suite/web.test.ts:98`) | the web fixture's KV unit has `on call` handlers with no `by` clause |
| Explain links are now `https://bynk-lang.org/d/<code>` | integration, "Bynk explain (#2098)" and "bynk_explain_diagnostic returns the toolchain's explanation and Book link (#2463)" | `test/suite/explain.test.ts:72` and `test/suite/lmTools.test.ts:100` expect `…/book/reference/types/` (these run against the real toolchain; the fake `bynk`'s Book-search link at `test/fixtures/fake-bynk/bynk:40` is a different URL and is unaffected) |
| `bynk eval` now prints a refined-type `Err` as a multi-line, key-sorted record (`Err({\n  field: "Percent", … rule: { hi: {tag: "IntBound", …} … }`) | integration, "Bynk notebooks (#151) runs the cells with bynk eval…" | `test/suite/notebook.test.ts:158` asserts the output `startsWith('Err({ field: "Percent"')` |
| `test/fixtures/doctor.golden.json` differs from the compiler's golden `doctor` output | `npm run check:contract` | the fixture was last refreshed in #174 (`158c843`), and the contract's `goldens` has since moved |

### Which run showed what

- **Nightly compat, first red run (22 November, bynk@main).**
  [Run 45012422322](https://github.com/bynk-lang/vscode-bynk/actions/runs/45012422322):
  contract check **passed**; the integration step failed with two tests, both
  the explain link (`/d/<code>`). That is the compiler change that opened #238.
- **Nightly compat, latest (1 December).**
  [Run 46733148856](https://github.com/bynk-lang/vscode-bynk/actions/runs/46733148856)
  fails earlier, at **"Contract check against main"**: the doctor golden
  differs. Because that step precedes the integration step, **the integration
  tests did not run**. Every nightly since the first one whose contract step
  failed (somewhere between 22 November and 1 December; I did not check each)
  may be hiding further integration failures. The ten runs on #238 are 22 November and each night
  from the 23rd to 1 December (comments on #238, linked there).
- **#239 (pin v0.655.0), CI run
  [46493540611](https://github.com/bynk-lang/vscode-bynk/actions/runs/46493540611).**
  Integration: three failures (cron `Int`, and the two explain links).
  Build: one failure, the web test above (`missing_by_on_call`). Contract
  check passed at v0.655.0, so the doctor golden changed somewhere between
  v0.655.0 and v0.884.8.
- **#249 (pin v0.884.8), CI run
  [46830400890](https://github.com/bynk-lang/vscode-bynk/actions/runs/46830400890).**
  Build fails at the doctor golden (so the web test did not run). Integration
  fails with four tests: the three above plus the `bynk eval` output change.
  Failing job logs: integration
  [143285753410](https://github.com/bynk-lang/vscode-bynk/actions/runs/46830400890/job/143285753410),
  build
  [143285752916](https://github.com/bynk-lang/vscode-bynk/actions/runs/46830400890/job/143285752916).

### Is #239 superseded by #249?

Yes. Both edit the same two lines of `package.json` and `package-lock.json`
(pin and extension version). #249 is later and higher (v0.884.8 against
v0.655.0), and `scripts/next-server-pin.sh` never moves a pin backwards, so
#239 can only ever be a stale step. Its failures are a strict subset of
#249's. If #239 merged first, #249 would conflict. **#239 should be closed,
not repaired.** #249 is the one to turn green.

### Is the armed auto-merge a risk?

Both PRs have squash auto-merge armed by `bynk-lang-pull-requests[bot]`
(`pin-bump.yml`, last step). Both are red, so neither can merge today; the
`Protect main` ruleset is active (I could not read its required reviews). The
risk is what happens when they go green:

1. **No human review gate is visible.** Once a fix lands and CI is re-run,
   a 245-release pin jump merges on its own, and sets the extension's `version`
   to `0.884.8` (the script follows the compiler's version). Merging does not
   publish (a tag does, via `release.yml`), so the exposure is `main` carrying
   a new pin and version, not a Marketplace release. That is moderate, not
   severe.
2. **The stale one is the dangerous one.** If #239's CI were ever re-run green
   against a fixed `main`, it would merge the older pin, then #249 would sit in
   conflict.
3. **No changelog.** Pin PRs touch no `CHANGELOG.md`; `release.yml` refuses a
   tag with no section for the version, so the next release still needs a
   hand-written changelog entry.

Recommendation: close #239 (which drops its auto-merge), and let the
maintainer decide whether #249 may auto-merge (Open question 2).

### Suggested fix (one PR, refs #238)

Update the test sources and fixtures to the language and output of v0.884.8.
**Target the pin, not `main`**, so the fix is green in PR CI against #249's
pin and the nightly compat run catches the next drift.

- Give the cron handler an `Instant` or `CronSchedule` parameter, and add `by`
  clauses where the compiler now requires them (the queue `on message`
  handler, the web KV unit's `on call` handlers).
- Expect the new explain link in the two assertions. The fake `bynk`'s
  Book-search answer is a different URL and needs no change.
- Relax the notebook assertion to the value, not its layout (or match the
  multi-line form).
- Refresh `test/fixtures/doctor.golden.json` **from the contract's `goldens`**,
  as the check says, and read whatever consumes the doctor output for a new
  shape.
- Run the compat workflow's two checks so a contract failure no longer masks
  the integration run (`if: ${{ !cancelled() }}` on the integration step, or run
  them as two jobs). This is a separate small change.

After it merges, #249 needs a re-run (the maintainer's or the coordinator's;
I take no workflow action). Also confirm the nightly compat run goes green,
then close #238 by hand: `compat.yml` only opens issues and comments on them.

## 2. Issues

### #4 — CI "CodeWindow: detected unresponsive" — CLOSE-DONE

- **Evidence.** The mitigation shipped in the old repository
  (`bynk-lang/bynk#2361`) and travelled here: `test/runTest.ts` carries the
  single retry (`BYNK_TEST_STARTED_MARKER`, "VS Code failed before the suite
  started; retrying once", lines 65–91) and the `--disable-gpu` and
  `--disable-dev-shm-usage` flags.
- **Is it still happening?** No. I searched the logs of the integration job
  of every non-cancelled run since 27 October 2026: **123 runs (82 CI, 41
  nightly compat; 1 run had no integration job)**, from
  [run 40579978571](https://github.com/bynk-lang/vscode-bynk/actions/runs/40579978571)
  (27 October) to
  [run 46850039950](https://github.com/bynk-lang/vscode-bynk/actions/runs/46850039950)
  (2 December). **Zero** lines `detected unresponsive`, **zero** lines
  `failed before the suite started`. One run's log was nearly empty (cancelled early). The only red integration jobs in the window are the
  genuine assertion failures above.
- **Caveat.** Zero retries have fired, so the retry is unproven; the hang may
  simply be rare. The issue's own close criterion ("once the nightly compat
  run and the next few PRs stay clean") is met for the hang, though the
  nightly is red for other reasons.
- **Action.** Close with a comment giving the counts and: "Reopen with the VS
  Code main-process log from the hung window if `retrying once` ever appears;
  try a fresh `--user-data-dir` per attempt then." No design document.

### #7 — Publish to Open VSX — NEEDS-DECISION

Publishing is the maintainer's alone; I describe what it would need and do
nothing towards it.

- **The issue text is out of date.** It describes `release.yml` jobs
  `publish-vscode`, `github-release`, a `publish_openvsx` dispatch input and
  "download the `vsix` artifact the job already builds". The current
  `release.yml` has two jobs, `vsix` and `publish` (environment
  `vscode-marketplace`, Entra ID OIDC via `azure/login`, `vsce@4.0.0`,
  `--skip-duplicate`), triggers only on `v[0-9]+.[0-9]+.[0-9]+` tags, and has
  no `workflow_dispatch`, no GitHub Release job and no pre-release handling.
  Any work needs the body rewritten first.
- **What it would need.**
  1. Maintainer account setup: an Open VSX login, the Eclipse Foundation
     Publisher Agreement, an access token, and the `bynk-lang` namespace
     (verified via an `EclipseFdn/open-vsx.org` issue).
  2. A GitHub environment (say `openvsx`) restricted to `v*` tags holding the
     token as a secret; Open VSX does not accept Entra ID, so the secret is a
     long-lived credential (the one new standing secret in the repository).
  3. A `publish-openvsx` job that downloads the same `vsix` artifact, with
     `ovsx` pinned to an exact version, and `needs: vsix` (so one tag publishes
     the same file to both registries).
  4. Docs: README install text, and the CHANGELOG.
  5. Optional: a required reviewer on both environments.
- **Question.** Publish to Open VSX at all, and with which credential
  (Open question 3). Size M for the workflow and docs; the manual setup is
  the maintainer's.

### #10 — `bynk_search_book` on vscode.dev — UPDATE

- **Evidence.** `bynk_search_book` is desktop-only (`when: "!isWeb"`, per the
  issue; the web build, `src/web`, runs the compiler as WebAssembly).
- **The tail of the issue is stale.** Its last paragraph asks to check "the
  new Node step in `release.yml` that generates `llms-full.txt`". That step is
  in the compiler's `release.yml`; this repository's `release.yml` has no such
  step.
- **Suggested new body (replace the last paragraph; keep the rest):**
  > Open question: serve the hosted `llms-full.txt` with a CORS header that
  > allows vscode.dev and github.dev (smallest change, needs the website
  > owner), or embed the Book in the `bynk-wasm` module (matches versions,
  > adds about 2 MB). Not yet a proposal; needs a decision on which side
  > carries the cost before any design. The `llms-full.txt` release-step check
  > belongs to the compiler repository, not here.
- **Design first**: yes, small. Compiler involvement: the wasm option only.
  Size M. Low priority.

### #208 — Sequence diagram: label by parameter name — KEEP

- **Evidence.** Open, with no merged PR (no commit references it). Blocked on
  `bynk#3773` (structured `head` / `args`); status unverified. The extension
  has no `args`-based labelling today (`src/sequenceMessages.ts` has no
  `args`).
- **Action.** First check whether `bynk#3773` shipped in a release ≤ v0.884.8.
  If so it needs a pin bump (Batch 1) and then it is a normal feature: pure
  logic core with unit tests, plus an older-server fallback. Fallback-only
  length shortening is the issue's own "only if #3773 is far off" option.
- No design document (the issue is already a design). Size M.

### #217 — Coverage on the architecture map — KEEP

- **Evidence.** No merged PR; follows #183/#194/#197 (coverage on the state
  view, sequence diagram and sidebar, in `CHANGELOG.md` 0.639.2 and 0.639.3).
  Blocked on `bynk#3784` (whole-declaration ranges on
  `bynk/architectureModel`); status unverified.
- Design first: yes (a short note on how the map shows per-member marks and
  collapsed-unit summaries, reusing `projectCoverageCore.ts`). Size M.

### #219 — Deployment diagram — KEEP

- **Evidence.** No merged PR. Environments view, deploy plan code and worker
  groups already exist (`src/deployPlan.ts`, `src/workerGroups.ts`, #186).
  Blocked in part on `bynk#3786` (plan reports member contexts and triggers);
  the issue itself describes an unblocked first slice (routes and custom
  domains from `bynk.toml`, crons and queue consumers from
  `bynk/wireContract`, flagged as derived).
- Design first: **yes**. It is the largest new view in the backlog and
  decides how #222 and #226 draw onto it. Size L. Needs the compiler for the
  complete version only.

### #220 — Class diagram of the domain model — KEEP

- **Evidence.** No merged PR. Blocked on `bynk#3785` (`bynk/typeModel`);
  no request returns the project's type graph. Status unverified.
- Design first: yes. Size L. Cross-repo.

### #222 — Revert from the editor, gradual rollouts — UPDATE

- **Evidence.** Part 1 shipped: `3951fdb` "Revert… a deployment from the
  editor (#222, part 1) (#236)", and `CHANGELOG.md` Unreleased "Revert… for a
  deployment (#222, part 1)": commands `bynk.revert`, `bynk.environments.revert`
  (`package.json`), dry run first, confirmation, Worker groups by `--worker`.
  Part 2 (`bynk deploy --percentage` / `--promote`) is blocked on `bynk#3789`.
- **Suggested edit** (retitle and tick the box):
  > **Title:** Gradual rollouts from the editor (revert shipped in #236)
  >
  > - [x] Part 1: Revert… on an environment, Worker group or context (#236,
  >   in Unreleased)
  > - [ ] Part 2: gradual rollouts: Deploy… "Gradually: 10% / 50% / custom";
  >   stable/candidate split in the Environments view; Promote and Revert on a
  >   split. Blocked on `bynk#3789`.
  > - [ ] Revert and Worker versions on the deployment diagram once #219 exists.
- Part 2 needs a design note (split display, promote semantics). Size M.

### #223 — Production errors as problems — KEEP

- **Evidence.** No merged PR. `bynk.tailLogs` and `bynk.environments.tail`
  exist, but only for readable output; the issue is blocked on
  `bynk#3788` (`bynk tail --format json`). Privacy rules are specified
  (no bodies or headers, memory only).
- Design first: yes (grouping, windowing, Problems source and code-lens
  behaviour, privacy review). Size M. Cross-repo.

### #224 — Production request traces — KEEP

- **Evidence.** No merged PR. The local trace machinery it extends shipped
  (#143/#190, timing diagram #218/#230). Blocked on `bynk#3790` (sampled
  tracing in deployed Workers) and `#3788`; wants `#3787` (`start_ms`).
- Design first: yes, and **after #223** (shares the tail stream). Size M.
  Cross-repo.

### #225 — Platform limits warnings — UPDATE

- **Evidence.** Part 1 shipped: `4d01948` (#237), `CHANGELOG.md` Unreleased
  ("CPU-time notes and payload-size hints (#225, part 1)",
  `src/platformLimitsCore.ts`, `bynk.platform.plan`). The maintainer's
  comment on the issue (20 November) already lists what remains upstream:
  `bynk#3803` (agent store write types), `#3804` (handler writes to KV and
  queues), `#3805` (`cpu_ms` on trace events), `#3806` (length refinements on
  `List` and `Map`), and the older `#3791` (subrequest counts).
- **Suggested edit** (add a checklist to the body):
  > - [x] Part 1 (#237): limits table; CPU-time note on Show Request Timing;
  >   payload-size hints where the shape is static
  > - [ ] Subrequest hint and `loop` fragment: `bynk#3791`
  > - [ ] Agent `store` write hints: `bynk#3803`
  > - [ ] KV and queue producer-side hints: `bynk#3804`
  > - [ ] Measured CPU time replaces the approximation: `bynk#3805`
  > - [ ] Silence "possibly over 128 KB" for bounded collections: `bynk#3806`
- Each item is small once its blocker ships; no design document. Size M
  in total.

### #226 — Worker size budget — KEEP

- **Evidence.** No merged PR. Blocked on `bynk#3792` (sizes from `bynk build`
  / `bynk deploy --plan`). The issue rightly refuses to measure wrangler's
  bundle itself. Depends on #219 for part of its display and on the
  readiness check (`src/deployReadiness.ts`, shipped in #231).
- No design document needed. Size M. Cross-repo.

### #227 — Contract-aware rename — UPDATE

- **Evidence.** No merged PR. Per the issue, agent class renames and
  warn-before-rename are possible today; field renames without breakage need
  `bynk#3793`.
- **Suggested edit** (split into slices so the unblocked half can ship):
  > - [ ] Slice 1 (no compiler change): rename of an agent class offers
  >   **Rename with `replaces`** (`agent New replaces Old`); renaming a field
  >   at a stored, locked or wire position warns in the rename preview, says
  >   what breaks, and offers **Rename anyway** / **Cancel** with a link to
  >   Contract Diff
  > - [ ] Slice 2 (needs `bynk#3793`, and `bynk#3785` for exact field
  >   positions): **Rename with `replaces`** on fields; a test asserts Contract
  >   Diff then reports compatible
- Design first: **yes**. It decides whether to wrap the server's rename or
  provide a second provider, and how the preview is shown. Size M.

### #228 — Migration step for agent state — KEEP

- **Evidence.** No merged PR. The State Migrations view exists
  (`src/migrationsView.ts`, `bynk.migrate.*`). The issue itself splits the
  work: the side-by-side locked-versus-current view needs nothing new; the
  **Add migration from version N** code action is blocked on `bynk#3794`.
- Slice 1 (side by side) can start now without a design document. Size M
  (slice 1 is S–M). Cross-repo for slice 2 only.

### #238 — Compatibility with bynk@main broke — KEEP

- **Evidence.** Section 1 above. The cause is stale test sources and
  fixtures, not the compiler. Ten comments are the bot's "Still failing:"
  lines with run links.
- **Action.** Keep open until the fix PR merges and one nightly run is green;
  close it by hand then (`compat.yml` never closes an issue; if the next night
  fails it comments on #238 while open, or opens a new issue once closed). Suggested comment for the coordinator to post once the maintainer
  agrees: the cause table and the fix list from Section 1, and that the
  integration step has been masked by the contract check since the first nightly whose contract step
  failed (between 22 November and 1 December).
- No design document. Size S–M (one PR).

### #243 — Test explorer shows `actual` — KEEP

- **Evidence.** No merged PR. `src/testReport.ts:176` builds the failure
  message from `c.message` and `location` only, and `JsonCase` in
  `src/testPlan.ts:37` (`JsonCase`) has no `actual` field. The compiler change is
  `bynk#3980` (PR `bynk#4228`), which post-dates the issue (24 November) and so, presumably, the
  v0.639.1 pin (unverified).
- **Dependency.** It needs a pin at or after the release carrying `#4228`
  (the fix for #238 and merging #249 get it there, assuming v0.884.8 includes
  it; verify). Until then there is nothing to display.
- Small and well specified: add `actual` to `JsonCase`, to the `TestMessage`
  as `actualOutput` (VS Code diff), tests for a record with and without
  `actual`. No design document. Size S.
- Note: the issue's "if the extension is maintained outside this repository,
  move this issue there" no longer applies; the issue is in the right place.

## 3. Pull requests

### #239 — chore: point at bynk v0.655.0 — CLOSE-SUPERSEDED

Superseded by #249 (same lines, higher version). Red: see Section 1. Auto-merge
armed. Closing is a coordinator action; it also removes the stale auto-merge.

### #249 — chore: point at bynk v0.884.8 — KEEP

The pin that matters. Red for the reasons in Section 1, none of which is in
the PR itself (it changes only `package.json` and `package-lock.json`, +2/−2
each). Hold until the fix PR is on `main`, then re-run its CI. Check
`bynkServerMinVersion` stays at v0.434.0 (nothing here needs a newer server
than that), and that the "Server pin names a usable release" job
(green) confirms v0.884.8 carries all assets. A changelog entry for the version is still needed at release time.

### #248 — vscode-languageclient 11.0.1 → 12.0.0 — CLOSE-DONE (merged)

**Already merged** at 09:27 UTC today as `e11c94f`, by auto-merge armed by the
maintainer, with its own CI green
([run 46850039950](https://github.com/bynk-lang/vscode-bynk/actions/runs/46850039950):
build, integration against the pinned server, server pin). Nothing to merge or
close; it is only still listed because the listing was taken a minute earlier.

- **What changed (from the package manifests and release pages; I did not read
  the client's source).** The 12.0.0 release has no notes ("Prepare new
  release"), and no changelog could be read. The manifests differ by:
  `minimatch` `^10.2.6` → `^11.0.9` (a major), `vscode-languageserver-protocol`
  `3.18.6` → `3.18.7` (with `vscode-jsonrpc` 10.0.2, whose notes concern
  cancellation and semaphore handling). `engines.vscode` is `^1.91.0` in
  both, the `exports` map is identical, and `@types/vscode` 1.106.0 in both.
  No removed or renamed API is visible. The extension requires VS Code
  `^1.145.0`, well above the library's floor.
- **Is it safe?** Probably. `tsc` (`npm run check`) passed, and the integration
  suite ran against the pinned server. Behavioural changes in the client
  runtime are unverified.
- **Interaction with `bynkServerMinVersion`.** None expected: that field is
  about which requests the extension may send to an old `bynk-lsp`, while the
  library version governs the extension's own protocol machinery. The LSP
  wire protocol stayed in the 3.18 line.
- **Follow-up.** Watch the first CI on `main` after this merge and tonight's
  compat run for language-client regressions (a server that fails to start,
  or a changed capability), then nothing further.

## 4. Plan

**Batch 0: housekeeping (after the maintainer agrees; coordinator).** No code.
Close #239 (superseded) and #4 (with counts); update #222 and #225 (checklists
above) and #10 (body); post the diagnosis on #238. Decide on #249's
auto-merge (Open question 2). Lane: coordinator, one sitting.

**Batch 1: unblock CI and compat (before anything else).**
- *1a.* One PR "Update tests and fixtures for compiler v0.884.8", `Refs #238`
  (Section 1). Design first: no. Depends on nothing. S–M. One lane.
- *1b.* Separate small PR: make the compat workflow report both the contract
  check and the integration run (`if: ${{ !cancelled() }}`). S. May merge in either
  order, and is independent of 1a.
- Then, by the maintainer or coordinator: re-run #249's CI; confirm tonight's
  compat run is green, then close #238 by hand (Batch 0 housekeeping). No lane
  writes this.

**Batch 2: refresh the blockers (needs #249 merged).**
- *2a.* Audit of the compiler issues listed in "Limits": which have shipped
  and in which release. Output: a comment-ready table. Design first: no. S.
  Needs compiler read access, which this lane did not have.
- *2b.* **#243**, `actual` in the test explorer. S. One lane, one PR. Depends
  on a pin that carries `bynk#4228`.
- *2c.* Any of #208, #217 and #226 that 2a shows unblocked (each a small
  feature behind a dependency-free core). M each, one PR each, can run in
  parallel lanes.

**Batch 3: unblocked feature slices (can start now; design first).**
- #227 slice 1 (agent `replaces` rename, warn-before-rename). Design note
  first; then one PR. M.
- #228 slice 1 (locked shape beside the current one). One PR. S–M.
- #219 first slice, after a design note that also fixes how #222 and #226 draw
  into it. L, split into: design note; data model and layout; interaction.

**Batch 4: features behind the compiler (after 2a).** #220 (L, design first),
#223 then #224 (M each, design first, shared tail stream; #224 after #223),
#225 and #222 part 2 (as each blocker lands). One PR per issue or slice.

**Batch 5: maintainer decisions.** #7 (Open VSX), #10 (web book search). No
lane until decided; the work is then M and S–M.

**Release.** After Batch 1 the Unreleased section (typed HTML, revert,
platform limits) and the new pin are releasable. Cutting the release
(changelog heading, tag, publish) is the maintainer's alone.

## 5. Open questions for the maintainer

1. **Which compiler does the compat fix target?**
   (a) v0.884.8, the pin in #249; (b) `main` at the time of writing, which may
   move again before the PR lands. *Recommendation: (a).* It makes the fix
   verifiable in the PR's own CI, and the nightly compat run absorbs drift.

2. **Should pin PRs keep auto-merging?**
   (a) Keep as is; (b) disarm #239 and #249 now and re-arm after the fix;
   (c) require a human approval for pin PRs from now on. *Recommendation:
   (b) now (close #239; leave #249 unarmed until the fix is in), and keep
   (a) afterwards* since the pin PR already gets the full CI. Revisit (c) if a
   bump ever merges something that surprises you.

3. **Open VSX (#7): publish, and with what?** (a) Yes, with a scoped token
   secret in a tag-restricted `openvsx` environment; (b) yes, but wait for
   Open VSX OIDC publishing; (c) no. *Recommendation: (a) if there is demand
   from Cursor and VSCodium users; the cost is one standing secret and a
   second publishing path to look after. (b) if you would rather not hold a
   long-lived token.* Either way the manual account and namespace steps are
   yours.

4. **Close #4 now?** (a) Close with the counts and a reopen trigger; (b) keep
   open until the nightly is green again. *Recommendation: (a).* 123 runs and
   no hang, and the issue's own criterion is met.

5. **Web Book search (#10): which route?** (a) CORS on `llms-full.txt`;
   (b) embed the Book in the wasm module (+2 MB); (c) leave desktop-only.
   *Recommendation: (c) for now, then (a) if the website can send the header.*

6. **Can the coordinator audit the compiler blockers?** The 16 `bynk#…`
   dependencies could not be read from here. (a) Coordinator audits and posts
   the table; (b) attach `bynk-lang/bynk` read-only to a lane. *Recommendation:
   (a)*, as it decides what Batches 2 and 4 contain.

7. **Which feature first once CI is green?** (a) #243 then the newly unblocked
   from the audit; (b) the dependency-free slices (#227, #228); (c) the
   deployment diagram (#219) as the anchor. *Recommendation: (a) then (b);
   start #219's design note in parallel, because three other issues build on
   it.*

8. **Release after Batch 1?** Unreleased holds three features, and the pin
   will be 245 releases ahead. (a) Cut a release once the fix and #249 are
   merged; (b) wait for #243 and the first unblocked features. *Recommendation:
   (a)*, so users get the new pin sooner and the next release is smaller.

## Addendum, 12:30 UTC

Added at the coordinator's request. These facts were checked by the
coordinator from `bynk-lang/bynk` (which this triage could not read), and are
not independently verified here. The body above is unchanged.

1. **Compiler blockers.** v0.884.8 was published on 2026-12-02 at 07:08 UTC, so
   everything closed on or before 1 December is **expected** to be in it. That
   is an expectation, not verified against a build.
   - **Closed as completed:**
     - 30 November: `#3773`, `#3784`, `#3785`, `#3786`, `#3788`, `#3791`,
       `#3794`, `#3804`.
     - 26 November: `#3787`, `#3793`.
     - 27 November: `#3803`.
     - 1 December: `#3790`, `#3792`.
     - `#3980`, via PR `#4228` (merged 24 November).
   - **Closed as not planned:** `#3805` (`cpu_ms`).
   - **Still open:** `#3789` (gradual deployments) and `#3806` (`List` / `Map`
     length refinements).

   So once #249 merges, everything is unblocked except #222 part 2 and the #225
   length-refinement item, and Batch 2a's audit is done.
2. **Batch 1a** is being done by the maintainer directly on #249 (six commits
   on the PR branch). The remaining notebook work is tracked in #251, with
   draft PR #252. #239 was closed by the maintainer.
3. **#248 is merged**, as recorded above.
