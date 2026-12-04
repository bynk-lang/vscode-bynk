# Design: writing the migration step (#228)

| | |
|---|---|
| **Status** | Settled (3 December 2026). Design only: no feature code in this change. The maintainer answered the ten questions in section 8 as recommended; the answers are recorded under "Decisions (3 December 2026)" there. |
| **Issue** | #228. Builds on the State Migrations view (#2468, `src/migrationsView.ts`, `src/migrationsCore.ts`, the `migrations` and `migrationClass` nodes of `src/projectTree.ts`), the Contract Diff view (`src/contractDiff.ts`), and the server's **Add migration from version N** (bynk-lang/bynk#3794). Related: the contract-aware rename (#227, `docs/design/contract-aware-rename.md`). |
| **Pinned toolchain** | bynk v0.884.8 (`package.json` `bynkServerVersion`); minimum server v0.434.0 (`bynkServerMinVersion`). |
| **Verified against** | The compiler source at tag `v0.884.8` (`bynk-lang/bynk`, commit `f49a27d`) and on bynk main at `449db57e` (read-only), and this repository at `2b1c0a9`. |

## 1. What it is, and what the research changed

A `store` field of an agent class that changes in a way deployed data cannot be read through (a field removed, retyped, or moved to another storage kind) is refused with `bynk.agent.non_additive_state_change`. The way through is a `migrate from N` step in the agent, which reads the version `N` record through a record type and writes the new fields. Writing one by hand means reading the old shape out of `bynk.schema.lock`. #228 asks the extension to do that reading, and to show the result in the State Migrations view.

Two terms are used throughout. **The locked shape** is the shape `bynk.schema.lock` records for a class at its current `version`. **The declared shape** is what the source's `store` fields declare now. The note's central gap is that the first is readable and the second is not.

Six facts from the source change what #228 expects.

1. **#3794 is merged and shipped, and the pin has it.** The release row is "**v0.872.0** | `bynk-lsp` offers **Add migration from version N** on `bynk.agent.non_additive_state_change`, writing the agent's `migrate from N` step from the shape `bynk.schema.lock` recorded (#3794)" (`site/src/content/docs/reference/releases/v0-884-5.md:38`). The code is `bynk-lsp/src/migration_step.rs` (583 lines at v0.884.8; byte-identical on main `449db57e`), registered at `bynk-lsp/src/lib.rs:56` and called from `code_action` at `lib.rs:4859-4878`. So #228's "Before #3794 lands" half is not a stage on the way to the action: it is the **compatibility path** for servers from `bynkServerMinVersion` (v0.434.0) to v0.871.x, which the extension still supports.
2. **What the action is.** A quick fix titled `Add migration from version N`, kind `quickfix`, whose `edit` is one versioned `documentChanges` entry for the agent's file (`migration_step.rs:265-293`). It has no `data`, no `diagnostics`, no `command`, and is not marked preferred. It inserts `type <Agent>V<N> = { … }` right after the agent (only when an old field has to be read), and `migrate from N (old: <Agent>V<N>) { … }` after the agent's `store` fields, invariants, transitions and existing steps (`plan`, `migration_step.rs:150-262`). It is offered only when a `non_additive_state_change` diagnostic overlaps the request, the lock records the class (or the class it `replaces`), **no `migrate from N` step exists already**, and there is something to write (`plan` returns `None` otherwise).
3. **The step it writes is deliberately not accepted.** A changed (retyped) field and a field new in this version get `field := _`; a removed field gets a commented `drop` for the author to choose; `Set`, `Log` and `Cache` fields, which a step cannot read or assign, get `drop`. The module comment says it outright: a step with a `_` hole "does not parse until the holes are filled", one with only commented `drop`s "fails `migrate_incomplete`", "so there is no re-check on the way out" (`migration_step.rs:23-33`). So right after the action runs the file has errors, by design, and "the build accepts it" is a later event (section 4.4). What the editor then reports was measured on the pinned server and is not what one would guess: see 4.3.
4. **The diagnostic carries text, not data.** `bynk.agent.non_additive_state_change` is an error ranged on the agent's name (`bynk-check/src/schema_registry.rs:1977`). Its message is "agent `X`'s stored state changed in a way deployed data cannot be read through — field(s) removed: a; field(s) retyped: b; field(s) changed storage kind: c", the notes are folded into the same message after `note:`, and `data` is `None` (`bynk-lsp/src/lib.rs:7135-7200`, the diagnostic conversion). Its notes include the rename hint: a removed field and an added one with the same stored shape draw "if it is a rename, write `{to}`'s declaration with `replaces {from}` … no `migrate` step is needed" (#3793, #4482) and then the concrete step to carry it (`schema_registry.rs:2000-2030`).
5. **`bynk migrate status` is blind to exactly the classes #228 is about.** `status_report` refuses a project that has errors ("the project has errors; fix them first (`bynk check`)", `bynk/src/migrate.rs:208-221`), and a pending non-additive change is an error. So while a class needs a step, the State Migrations node shows the driver's refusal and lists no classes; `parseMigrateStatus` has no notion of "pending" (`src/migrationsCore.ts`). #228's "a class with a pending non-additive change shows **Write migration…**" cannot be fed from `migrate status`.
6. **The declared shape is not available as data.** `bynk/agentStateModel` carries handlers, machines, per-handler effects (a write names its field, and its `valueType` and `fieldType` since #3803), invariants, and the wire contract's type table for the agent's `store` types (`bynk-lsp/src/agent_state_request.rs:79-96`), but not the declared `store` fields: a field no handler writes is absent. Document symbols list a store field by name with the detail `store` and no type (`document_symbols.rs:354-362`). `bynk/typeModel`'s `boundary.store` lists field ids only. `agent_snapshot` (`bynk-check/src/schema_registry.rs:570`), which computes the shapes the lock would record now, is reached only through the action and the reconcile. #228's "from the lock and the agent state model" therefore gives the locked shape and only part of the declared shape.

Two more facts decide what "the build accepts it" means.

7. **`bynk/contractDiff` already answers it.** Its agent rows come from "the real reconcile", which "decides whether a build would accept the change (an additive one, or one a `migrate from N` step carries, bumps the version)" (`schema_registry.rs:1810-1855`). A row is `breaking` while the change needs a step, and flips to `compatible` with the detail "…; carried by a `migrate` step" once the step is accepted, with `lockedVersion` still `N`; when the lock is rewritten the row is gone. `bynk/contractDiff` first appears in v0.429.0, below the supported floor.
8. **The version moves only when a compile writes the lock.** `bynk compile` writes the reconciled lock after a successful compile (`bynk-driver/src/compile_cmd.rs:508`); `check` and `test` "read it and never write" (ADR 0493, `bynk-project/src/schema_registry.rs:54`). The compiler's own test shows it: a rename carried by a `migrate` step builds, and only then is the recorded version 2 (`bynk-tests/tests/system/agent_state_schema_lock.rs:342-352`). The extension never builds on its own.

**Goals**

- G1. On the diagnostic, the server's action is offered where the server has it, and the extension adds nothing that could disagree with it.
- G2. A class that needs a step can be found, and a step written, from the State Migrations view with one command.
- G3. After the step is written, the view says where it stands: incomplete, accepted but not recorded, recorded.
- G4. A server older than v0.872.0 degrades to a message and the locked shape, never to a broken or half-applied edit.
- G5. Nothing in this feature edits `bynk.schema.lock` or `bynk.deploy.lock`, or runs a process that does.

**Out of scope**: the web build (the web worker serves no code actions of this kind; the feature is desktop-only); the sweep and the floor (the existing **Sweep State Migrations…**); editing a step the author has begun; `replaces` for store fields until #4980 (section 4.5); a new compiler request (section 8, question 4, asks for them).

## 2. What the server and compiler give us

| Need | Request or source | First version | Missing: fallback |
|---|---|---|---|
| A class has a pending non-additive change; its locked version; what changed | `bynk/contractDiff` `changes[]` with `kind: "agent"`, `class: "breaking"`, `lockedVersion`, `detail` ("field(s) removed: a; …"), `loc` | v0.429.0 | Cannot be missing on a supported server. The same fact is the `bynk.agent.non_additive_state_change` diagnostic (any version). |
| The step text | Code action `Add migration from version N` (`quickfix`; no flag, no `data`) | v0.872.0 | Older server: no action. Probe by asking for code actions on the diagnostic and looking for the title, or gate on `serverInfo.version` >= 0.872.0 (the crate-version caveat of the rename note applies). |
| The locked shape | The lock itself: `[agents."<unit>.<Class>"]`, the entry's shape at its current `version` (`shapes[version == entry.version].fields`: `name`, `kind`, `type`, `refinement`, `renamed_from`). The slice 0 reader of the rename work reads names only and would be extended. | Lock version 2 | Absent or unreadable lock: nothing is recorded, so no step is offered. `bynk/lockedSymbol` (bynk-lang/bynk#4977) answers "recorded" by name, not the shape, so it does not replace this. |
| The declared shape | None as data at v0.884.8 (fact 6). The action's own output carries it: each changed field gets a comment "`x` changed from `Cell[String]` (`old.x`) to `Cell[Int]`". | Action: v0.872.0 | Older server: the diagnostic's text for what changed (removed, retyped, changed storage kind), and a client-side scan of the agent's `store` declarations only if the maintainer wants it (question 3). |
| Whether a build would accept the step | `bynk/contractDiff`: the agent row is `compatible` with "carried by a `migrate` step". Errors on the agent's file (`bynk.agent.migrate_incomplete`, `migrate_shape_mismatch`, a parse error from a `_` hole) say why not. **While the file does not parse the row is misleading** (4.3). | v0.429.0 | None needed. |
| The version is recorded | The lock's `version` is `N+1` (the row has left `contractDiff`; `bynk migrate status` shows the new version and the step) | Lock version 2 | `bynk migrate status` needs a project with no errors. |

## 3. Options at a glance

| Decision | Choice | Why |
|---|---|---|
| The code action | Use the server's as it is: the lightbulb and the Problems panel offer it already. Add nothing that writes a step. | One implementation of the step's rules (`check_step`, `schema_registry.rs:1136`), the server's; the extension cannot drift from it (4.1). |
| Write migration… | A command that asks the server for code actions on the agent's diagnostic, applies the `Add migration from version N` edit it finds, and puts the cursor on the first hole | The command is a convenience over the same action, with a reason to say when there is none (4.2). |
| Where a pending class shows | Rows fed by `bynk/contractDiff`, not by `bynk migrate status` | Status refuses while the error stands (fact 5); contractDiff answers on every supported server (4.3). |
| Before the action exists | A message and the locked shape, no generated step | A step written by the extension would be a second implementation of the compiler's rules (4.6). |
| "Accepted" and "recorded" | Two states read from `bynk/contractDiff` and the lock. The extension does not run the build. | Only a compile writes the lock (fact 8); running it is the maintainer's decision (question 5). |
| The shape comparison | The editor's diff editor over two read-only documents, not a new webview | The built-in accessible diff viewer (4.7). |

## 4. The design

### 4.1 One action, the server's

The lightbulb and the Problems panel already show **Add migration from version N** on a server that has it, with no extension code: VS Code asks the language client for code actions on the diagnostic's range and the server answers. Nothing in this feature registers a second code action that writes a step, for the reason the rename note gave for a second rename provider: two implementations of "what the compiler demands of a step" diverge. The extension's work is **finding** the class, **applying** the server's edit from a command, **moving** the cursor to the work, and **reporting where it stands**.

### 4.2 The command: Write migration…

`bynk.migrate.writeStep` (title **Write Migration Step…**; question 6 asks about the issue's wording). It takes a class (`<unit>.<Agent>`) from a tree node or a pending row, or asks for one when several are pending.

```
writeStep(class)
   1. locate the agent's declaration                        (projectTree.locateAgent, as bynk.migrate.showAgentState does)
   2. vscode.executeCodeActionProvider(uri, agentNameRange, "quickfix")
   3. pick the action titled /^Add migration from version \d+$/     (none -> explain why, 4.6)
   4. guard the edit: one document, the agent's file, no lock file   (editSetAvoidsLocks, as the rename)
   5. applyEdit(action.edit)                                 (one undo group: measured for a multi-file edit in `contract-aware-rename.md`, Decisions, Q12;
                                                              the edit is versioned, so it is refused if the file changed since step 2: re-run 2-5 once, then say "the file changed; nothing was applied")
   6. reveal the first `_` hole in the new `migrate from N` block, and say how many holes there are
```

The command writes nothing itself: the text is the server's. It runs no process and edits no lock, so it needs nothing beyond what the extension already runs with in a trusted workspace (the extension does not run in Restricted Mode: `capabilities.untrustedWorkspaces.supported` is `false`), and it is local-only, not offered in a virtual workspace, as the other `bynk.migrate.*` commands. When the server returns no action the command works out which of the situations in 4.6 applies, in this order, from what the client can see: the server's version (older than v0.872.0), parse errors in the agent's file (the diagnostics), whether the lock records the class (the lock reader), whether a `migrate from N` step already exists in the agent (a lexical scan of the file, with N from the contractDiff row), and last the request failing. When none can be told, it says only that the server offered no step and shows the diagnostic.

**After it runs, the file does not parse, on purpose** (fact 3): the holes are syntax errors. The information message says so in one line ("Step written. Fill the `_` holes; the file will not parse until then."), so nobody mistakes the red for a failure of the command.

### 4.3 Finding the class, and the states of a row

`bynk migrate status` cannot list a pending class, so the State Migrations node gets a second source. A **pending** row is one `bynk/contractDiff` change with `kind: "agent"` (and, for the agent's file, the diagnostic itself); it gives the class, `lockedVersion` N, `detail` (what changed), and `loc` (the agent, so the command and a click can go straight to it).

A class is in one of four states, each a plain-text label:

| State | How the view knows | Label |
|---|---|---|
| **Needs a migration step** | contractDiff agent row, `breaking`; no step from N in the file | "needs a migration step from version N" |
| **Step incomplete** | A `migrate from N` exists; the row is still `breaking`, or the file has errors on the step (`migrate_incomplete`, `migrate_shape_mismatch`), **or the file does not parse** (a hole): the row then reads "recorded in the lock but no longer declared" with no `loc`, and a parse error is on a file that declares the class | "migration step from N is incomplete" (with "the file does not parse" when it is a parse error) |
| **Step accepted, not recorded** | The row is `compatible`, detail "carried by a `migrate` step", `lockedVersion` N | "step accepted: build to record version N+1" |
| **Recorded** | The row is gone; the lock's version is N+1; `bynk migrate status` lists the class with the step | the existing row (`classSummary`) |

**While the file does not parse (measured on the pinned v0.884.8).** Run on a real project (a lock recording `Cart` at version 1 with `owner: Cell[String]`, the source retyping it to `Cell[Int]`), the sequence was:

| After | `bynk/contractDiff` | Diagnostics on the file |
|---|---|---|
| The retype | one row: `breaking`, "field(s) retyped: owner", `lockedVersion` 1, `loc` the agent | `bynk.agent.non_additive_state_change` |
| The server's action is applied (the step has an `owner := _` hole) | one row: `breaking`, **"recorded in the lock but no longer declared"**, `lockedVersion` 1, **`loc` null** | **only** `bynk.parse.expected_expression`; the original diagnostic is gone |
| The hole is filled (`owner := 0`) | one row: `compatible`, "field(s) retyped: owner; carried by a `migrate` step", `loc` back | none |

The rows were stable for the nine seconds watched, `bynk.schema.lock` was byte-identical throughout, and the action was offered beside "Explain `bynk.agent.non_additive_state_change`" at the agent's name. So while a step has holes the compiler treats the unparseable unit as not declaring the class: the row is not absent, it is `breaking` with the detail of a removed class, and it has no location. A state table that reads that row at face value would say the class was deleted. Two rules follow. The first is the **Step incomplete** row of the table above: a `breaking` row whose detail is "recorded in the lock but no longer declared" is **incomplete (the file does not parse)** when a parse error is on a file that still declares the class (found by a lexical scan, as `scanDeclaration` does for the rename), and is a genuine removal (`bynk.agent.class_removed`, not a migration case) only when it does not. The second is about what is announced: a row that is absent, with the lock still at N and a parse error on the agent's file, is **unknown**, so nothing is announced and the previous state is kept.

The first three states come from contractDiff and the diagnostics on the agent's file, so they work on every supported server and need no process. The fourth is the existing view. While `bynk migrate status` is refused for errors, the node shows the pending rows **and** the driver's message, so the refusal is not the only thing on screen.

### 4.4 What "the build accepts it" means, and how the view knows

"The build accepts it" is two events, not one.

1. **The check accepts the step.** The reconcile that a build runs finds the step valid: it parses, it covers every changed field (`migrate_incomplete`), and the old type matches what the lock recorded (`migrate_shape_mismatch`). The editor's committed analysis round runs that reconcile against the lock, so the view knows from `bynk/contractDiff` (the row turns `compatible` with "carried by a `migrate` step") and from the diagnostics clearing. This is "step accepted, not recorded". The lock still says version N.
2. **A compile records it.** The lock gains version N+1 only when `bynk compile` (or a command that compiles and writes) succeeds. The view knows from the lock (a file-watcher event on `bynk.schema.lock`, already how the other views refresh) and from the row leaving contractDiff.

#228 says "after the holes are filled and the build accepts it, the view shows the new version". Read exactly, that is event 2, and the extension does not cause it. So the view shows event 1 as its own state, with the sentence that says what is left, and event 2 when it happens. Whether the extension may run the compile for the author is question 5.

### 4.5 How it relates to the rename work

- **A pure rename needs no step.** When the diagnostic's rename hint is `One` (a removed field and an added field with the same stored shape), the compiler's own note says `replaces` is the fix, for any storage kind (#3793, #4482), and the step is the heavier alternative that also transforms the value. The server's **Add migration** action is still offered in that case. The command should lead with the cheaper answer: say "this looks like a rename" and offer **Rename with replaces** first (question 7).
- **Writing `replaces` here needs structured data.** To offer it the extension would need the old and new names, which today exist only inside the diagnostic's note text (fact 4); parsing prose is the thing the rename work avoided by asking for `bynk/lockedSymbol`. Question 4 asks the compiler for `data` on this diagnostic.
- **After bynk-lang/bynk#4980.** Today F2 on a `store` field is refused by the server, so a store rename is typed by hand and arrives here as a pending change. When #4980 ships, F2 reaches the rename work's field path, which already writes `replaces` for events and refuses stored fields only pending that issue (`fieldOffer`, `renameContractCore.ts`); then a rename done in the editor never produces a pending class, and the step flow is for what a rename cannot carry: a retype, a removal, a new storage kind.
- **The shared rules carry over.** The edit is the server's, in one document, never a lock; an unknown answer degrades to the plain behaviour; the settled-clause quick fix of the rename work (`bynk.field.replaces_settled`) is the same kind of editor-side help for a clause that is no longer needed.

### 4.6 Degrading, and the messages

| Situation | What the user sees |
|---|---|
| Server older than v0.872.0 (no action) | "This language server cannot write the step (needs bynk v0.872.0 or later)." The locked shape is shown (4.8) with the diagnostic's own list of what changed. |
| The lock does not record the class | "`bynk.schema.lock` records no class `X`, so there is no stored shape to migrate from." (A never-built class needs no step.) |
| A step from this version exists | "The class already has a `migrate from N` step. Finish it: <the errors on it>." The state is **Step incomplete**. |
| The file does not parse, so the server cannot plan | The server returns no action; the command says the file has syntax errors and to fix them first. |
| The edit is refused because the file changed since the action was requested (`applyEdit` returns `false`: the edit is versioned) | The command asks the server again once, which re-plans against the new text; if that is refused too, "The file changed; nothing was applied." |
| The request fails or times out | The command does nothing and says so; no edit is applied. |

The extension never synthesises the step itself on an older server. The compiler's `check_step` rules (the old type must match the lock's record structurally, a removed `Set`/`Log`/`Cache` can only be dropped, a record or sum is recorded with its names erased) are not a thing to reimplement; a wrong step is worse than none.

### 4.7 Accessibility of the view changes

The State Migrations view is a tree in the Project sidebar, so what applies is the tree's and the notification's, not a page's.

- **State is text.** Each row's state is the label above, in `description`, with the same words in `tooltip`; the icon (`warning`, a pencil, a check) is decoration and never the only carrier, so no new meaning rests on colour or shape. No custom tint is added.
- **A full sentence for a screen reader.** Set `TreeItem.accessibilityInformation` to the class and its state in one sentence ("Cart, needs a migration step from version 2"), because the label and description are read as two fragments today.
- **Keyboard.** **Write Migration Step…** is reachable four ways: the row's inline action, its context menu, the Command Palette (with a `when` that matches the other `bynk.migrate.*` commands, and `false` for the node-argument form), and the lightbulb on the diagnostic in the editor. Enter on a row keeps its current meaning (open the agent state); it is not overloaded.
- **Where focus goes.** After the command, the editor takes focus with the first hole selected, so a keyboard or screen-reader user lands on the work, and the message counts the holes ("3 holes to fill").
- **No silent state change.** A tree row that changes state is not announced by itself. The three events a user waits on (the step written, accepted, recorded) are each an information message that VS Code announces, raised once per class and not on every analysis round.
- **The shape comparison is the built-in diff editor.** When two shapes are shown side by side (4.8) they are two read-only text documents in `vscode.diff`, so the editor's accessible diff viewer (F7 to the next difference) and its keyboard navigation come for free. A webview table would need its own roving focus, row headers and live regions, which the other pages in this extension implement per page; this feature does not need one.
- **Wording.** Titles are verbs and match the neighbours ("Sweep State Migrations…"); no state is expressed only as an emoji or a glyph.

### 4.8 The compatibility path: the locked shape

For a server without the action, the extension can still show the author what the lock recorded, because the lock is the extension's to read (read-only). The command opens one read-only document, `<Agent> as version N stored it`, listing the locked shape's fields as `name: Kind[Type]` (with `renamed_from` where there is one), headed by the diagnostic's own list of what changed. It does **not** claim to diff against the source: the lock records a record or sum structurally with its names erased, so a textual comparison with a declared `Prefs` would report differences that are not there. A real side by side needs the declared shape as data (question 4); until then the honest unit is the locked shape beside the compiler's own account of what changed.

## 5. Risks

| Risk | Mitigation |
|---|---|
| The extension's idea of a pending class disagrees with the compiler's. | It does not have one: pending is a `bynk/contractDiff` row and the diagnostic, both the compiler's. |
| The command applies an edit that is not the step. | It picks the action by its exact title and kind, requires one document (the agent's file), and refuses an edit that names a lock file; a test asserts each refusal. |
| While a step has holes the compiler reports the class as no longer declared (4.3), and a state table reading the row at face value would say it was deleted. | The classification reads the row together with a parse error on a file that declares the class, and keeps the last state when it cannot tell; unit-tested on the three measured cases. |
| The step makes the file unparseable and the user reads that as breakage. | The message says so, the first hole is selected, and the state says "incomplete" until the holes are filled. |
| `bynk migrate status` is refused for errors and the node looks empty or broken. | The node keeps the pending rows from contractDiff beside the driver's message. |
| The version is never "recorded" because no one builds. | The state "step accepted: build to record version N+1" says what is left, in words. |
| A server newer or older than the pin changes the action's title. | The title is matched exactly and a miss degrades to the message in 4.6; a host test runs against the pinned server on every change, and the nightly compatibility job covers a newer one. |
| The lightbulb action is not tied to the diagnostic (`diagnostics` is unset), so Problems-panel "fix all" does not apply it. | Intended: an `_` hole is a decision for the author, never a bulk fix. |
| The rename hint and the step disagree on what to do. | 4.5: the command leads with `replaces` when the hint is a pure rename, and says why. |

## 6. Testing

Unit (dependency-free, `test/suite/*.unit.test.ts`, no `vscode`):

- **State classification.** A pure `migrationStepCore.ts` maps (a contractDiff agent row or its absence, the diagnostic codes on the agent's file, the lock's version, the presence of a `migrate from N` block) to the four states, table-driven, with every row of 4.3 and the edges: a row `compatible` with a different detail, a stale lock, two pending classes, a class the lock does not record, and the three measured cases of a file that does not parse: a `breaking` row reading "recorded in the lock but no longer declared" with no `loc` and a parse error on a file that declares the class (**incomplete**, not removed); the same row with no parse error and no declaration (a genuine removal, **removed**); and **no row, the lock still at N, a parse error on the agent's file** (**unknown**: no message, the previous state kept).
- **Picking the action.** Exact title and kind; a near-miss title, a command-only action and a multi-document edit are refused; an edit that names `bynk.schema.lock` or `bynk.deploy.lock` is refused.
- **Holes.** Finding the first `_` in the new block, the count, and no false hole in a comment or a string.
- **Messages.** One snapshot per reason in 4.6.
- **The locked shape.** The reader over the compiler's own lock fixtures (`bynk-tests/tests/fixtures/explain/bynk.agent.migrate_incomplete/*/bynk.schema.lock`), `renamed_from` included, an unreadable lock refused.

Integration (`test/suite/`, against the **real pinned server**, which has the action):

1. Seed a project whose lock records `shop.Cart` at version 1 with `owner: Cell[String]`, and whose source retypes it to `Cell[Int]`. Wait for the diagnostic and the contractDiff row (`breaking`, `lockedVersion` 1).
2. Run **Write Migration Step…**. Assert the inserted text is exactly the server's (a `type CartV1` and a `migrate from 1 (old: CartV1)` block with `owner := _`), the file has a parse error, the cursor is on the hole, and **`bynk.schema.lock` is byte-identical**. Then assert the measured state: the row is `breaking` with "recorded in the lock but no longer declared" and no `loc`, the only diagnostic is the parse error, and the view's state is **incomplete (the file does not parse)**, never removed.
3. Fill the hole in the buffer. Assert the contractDiff row turns `compatible` with "carried by a `migrate` step" and the diagnostic clears: state "accepted, not recorded", lock still version 1.
4. Run `bynk compile` on a copy of the project (the staged `bynk`; the test, not the extension, runs it). Assert the copy's lock is now version 2, and that on the original the view reads **recorded** after the lock is replaced.
5. **Negative controls.** A class with a step from N already: no second action, and the message names it. A class the lock does not record: no action. A step whose old type does not match the lock: the state stays **incomplete** with `migrate_shape_mismatch`. A pure rename (a removed and an added field of the same shape): the command leads with `replaces` and the step stays available.
6. Fallback: a faked client with no such action (the real server cannot be old): the message in 4.6 and no edit; a failed request: no edit, one message.

The web build: nothing under `src/web` imports these modules, and `check-bundle.mjs --web` is unchanged, as for the rename work.

## 7. Slices

- **Slice 0 (S): the pure core.** `migrationStepCore.ts`: the state classification, the action picker and its edit guards, the hole finder, the messages, and a lock reader for the locked shape. Unit tests. No UI.
- **Slice 1 (M): Write Migration Step… and the pending rows.** The command (4.2), the pending rows from `bynk/contractDiff` and the "needs a step" and "incomplete" states, the accessibility items of 4.7 for them, the host tests 1, 2, 5 and 6. Needs nothing newer than v0.429.0 for the rows and v0.872.0 for the action.
- **Slice 2 (S): accepted and recorded.** The states of 4.4 (the contractDiff flip, the lock watcher), the messages that announce them, host tests 3 and 4.
- **Slice 3 (S): the compatibility path.** The locked-shape document of 4.8 for servers older than v0.872.0, and its tests.
- **Slice 4 (M, conditional on the compiler): the declared shape and the rename hint.** If the compiler adds `data` to the diagnostic (bynk-lang/bynk#4983) and a request for the declared shape (bynk-lang/bynk#4984), the side-by-side diff of 4.8 and **Rename with replaces** on the diagnostic (Q4, Q7). Not started without them. **As built (maintainer's ruling):** both shipped in v0.902.18. 4.8's slice-3 document can never be reached together with `bynk/agentShape` (every server that answers it has the step action), so the side-by-side is its own command, **Compare Stored Shape…** (`bynk.migrate.compareShape`): on the class's State Migrations row, in the Command Palette and as a choice of **Write Migration Step…**'s quick pick (shown when **Rename with replaces** is offered). It needs `experimental.agentShape` and the diagnostic's `data`; without either it says it needs a newer bynk and does nothing, with no further fallback.

## 8. Open questions for the maintainer

1. **The compatibility path.** Servers from v0.434.0 to v0.871.x have no action. (a) Degrade to a message and the locked shape (4.6, 4.8). (b) Raise `bynkServerMinVersion` to v0.872.0, so the action can be assumed. (c) Both: degrade now, raise it at the next planned raise. **Recommend (a).** (b) drops every user between the two for one feature.
2. **Where a pending class shows.** (a) Rows from `bynk/contractDiff` in the State Migrations node, beside the driver's refusal. (b) Only the diagnostic and the lightbulb, no rows. (c) Make `bynk migrate status` report pending classes (a driver change). **Recommend (a)** now, with (c) as a request to the compiler team: it would remove the second source.
3. **Do we want a declared-shape view without the compiler's help?** (a) No: show the locked shape and the compiler's own list of changes, and wait for a request (4.8). (b) Scan the agent's `store` declarations client-side and diff them, accepting that record and sum types are recorded with their names erased and will not match textually. **Recommend (a).** (b) invents a second reading of the language.
4. **Ask the compiler for what the extension cannot read.** (a) File the asks: `data` on `bynk.agent.non_additive_state_change` (the version, the removed, retyped and re-kinded names, the rename hint) and a request for the declared shape (`agent_snapshot`, `schema_registry.rs:570`), as #4967 and #4968 were filed for the rename work. (b) Parse the message and notes. **Recommend (a).** Slice 4 depends on it.
5. **Does the extension run the compile that records version N+1?** (a) No: show "step accepted: build to record version N+1" and the command to run. (b) Offer a **Build** button that runs `bynk compile` in a terminal. The compiler, not the extension, writes the lock, as in `bynk deploy`. **Recommend (a).** (b) is a small change if you want it, but it is the first thing here that causes a lock write.
6. **The command's name.** The issue says **Write migration…**; the neighbours are **Sweep State Migrations…** and **Show Agent State**. (a) **Write Migration Step…**. (b) **Write migration…** as in the issue. **Recommend (a)**: it says what is written, and matches the tree's wording.
7. **A rename takes the cheaper fix.** When the diagnostic's hint says a removed and an added field share a stored shape, (a) the command offers **Rename with replaces** first, and the step second. (b) The command always writes the step, and the note says `replaces` exists. **Recommend (a)**, but only once the compiler provides the names as data (question 4); until then (b).
8. **Where the cursor lands.** (a) On the first `_` hole, with the count in the message. (b) On the `migrate from N` header. **Recommend (a)**: it is where the work starts.
9. **Several pending classes.** The command takes a class; from the Command Palette with several pending it asks. (a) A quick pick. (b) Write the step for every pending class in turn. **Recommend (a)**: a step is a decision per class, and a hole in each needs the author.
10. **The accessibility bar.** 4.7 relies on the tree's own semantics, an `accessibilityInformation` sentence, message announcements and the built-in diff editor, and adds no webview. (a) That is enough. (b) Also add a documented keyboard walkthrough to the README. **Recommend (a)**, with (b) if a reviewer asks.

### Decisions (3 December 2026)

The maintainer answered all ten questions as recommended. The compiler asks that follow from the answers are filed.

| Q | Decision | Consequence |
|---|---|---|
| 1 | **(a)** Degrade on servers older than v0.872.0: a message and the locked shape (4.6, 4.8). `bynkServerMinVersion` is not raised. | Slice 3 builds the compatibility path. |
| 2 | **(a)** Pending classes show as rows from `bynk/contractDiff` in the State Migrations node. (c) is a compiler request: bynk-lang/bynk#4985, `migrate status` reporting pending classes. | Slices 0 and 1. The rows become one source if #4985 ships. |
| 3 | **(a)** No client-side declared-shape scan. Show the locked shape and the compiler's own list of changes. | The declared shape waits on bynk-lang/bynk#4984. |
| 4 | **(a)** Ask the compiler: `data` on `bynk.agent.non_additive_state_change` (bynk-lang/bynk#4983) and a request for the declared store shape (bynk-lang/bynk#4984). No parsing of the message and notes. | Slice 4 depends on both. |
| 5 | **(a)** The extension does not run the compile that records version N+1. The view says what is left and which command to run. | Nothing here causes a lock write. |
| 6 | **(a)** The command is **Write Migration Step…**. | README and `package.json` use that title. |
| 7 | **(a)** Once the compiler provides the names as data (Q4), the command offers **Rename with replaces** first and the step second; until then **(b)**, the step always, with a note that `replaces` exists. | Slice 4, behind bynk-lang/bynk#4983. |
| 8 | **(a)** The cursor lands on the first `_` hole, with the count in the message. | Slice 1. |
| 9 | **(a)** Several pending classes: a quick pick, one class at a time. | Slice 1. |
| 10 | **(a)** The accessibility bar of 4.7 is enough. A README keyboard walkthrough is added only if a reviewer asks. | Slice 1. |

Compiler asks filed from this note: bynk-lang/bynk#4983 (`data` on `non_additive_state_change`, Q4 and Q7), #4984 (the declared store shape, Q3 and Q4), #4985 (`migrate status` reporting pending classes, Q2c) and #4987 (F7, below).

## 9. Findings outside this document's scope (for the coordinator)

- **F1.** #228 says "Before #3794 lands, … this half needs nothing new from Bynk". #3794 shipped in v0.872.0 and the pin has it, so that half is a compatibility path; and its declared-shape side is not available from the agent state model (fact 6), so it does need something from Bynk.
- **F2.** `bynk migrate status` refuses a project with errors (`migrate.rs:219`), which is exactly the state of a class awaiting a step; #228's "a class with a pending non-additive change shows **Write migration…**" cannot come from it. Filed as bynk-lang/bynk#4985.
- **F3.** `bynk.agent.non_additive_state_change` has `data: None` and its notes are folded into the message (`lib.rs:7135-7200`). The rename hint and the removed, retyped and re-kinded lists exist only as prose. Filed as bynk-lang/bynk#4983, with the declared-shape request as #4984.
- **F4.** The lock's version moves only on a successful `bynk compile`, never on `check`, so "after the build accepts it, the view shows the new version" is two events (4.4).
- **F5.** `bynk/contractDiff` already reports "carried by a `migrate` step" as `compatible` before the lock is written: the compiler's own oracle for "a build would accept this".
- **F6.** The action is not offered once any `migrate from N` exists, even an incomplete one (`plan` returns `None`), so a half-written step has no editor help from the server.
- **F7.** While a step has an unfilled `_` hole, `bynk/contractDiff` reports the class as `breaking` with the detail "recorded in the lock but no longer declared" and no location, and the `non_additive_state_change` diagnostic disappears (measured at v0.884.8, 4.3): the unit that fails to parse is treated as not declaring its agents. A row that says a class is removed when it only does not parse is a compiler-side wart worth reporting; the extension works around it (the rule in 4.3) and does not depend on it being fixed. Filed as bynk-lang/bynk#4987.

## Appendix: sources read

All `bynk-lang/bynk` paths are at tag [`v0.884.8`](https://github.com/bynk-lang/bynk/tree/v0.884.8) (`f49a27d`) unless said otherwise; line numbers are at that tag. Read-only.

**Server: the action and the requests**
- [`bynk-lsp/src/migration_step.rs`](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/migration_step.rs): the action, `plan`, `action`, `actions`; identical on main `449db57e`.
- [`bynk-lsp/src/lib.rs` 56, 4859-4878, 7135-7200](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/lib.rs): the module, where `code_action` calls it, and the diagnostic conversion (`data: None`, notes folded into the message).
- [`bynk-lsp/src/agent_state_request.rs` 79-96](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/agent_state_request.rs), [`document_symbols.rs` 354-362](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/document_symbols.rs), [`contract_diff_request.rs`](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/contract_diff_request.rs): what carries the shape, and what does not.

**Compiler: the diagnostic and the reconcile**
- [`bynk-check/src/schema_registry.rs` 570, 1136, 1246-1284, 1339, 1810-1880, 1960-2030](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-check/src/schema_registry.rs): `agent_snapshot`, `check_step`, `migrate_shape_mismatch`, `migrate_incomplete`, the contractDiff classification (`advanced`), and the diagnostic with its rename hint and notes.
- [`bynk-syntax/src/diagnostics.rs` 813](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-syntax/src/diagnostics.rs): the explanation of `bynk.agent.non_additive_state_change`.
- [`bynk/src/migrate.rs` 79-135, 189-260](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk/src/migrate.rs): `class_statuses`, `status_report` and its refusal for errors.
- [`bynk-driver/src/compile_cmd.rs` 508](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-driver/src/compile_cmd.rs), [`bynk-project/src/schema_registry.rs` 54](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-project/src/schema_registry.rs): where the lock is written, and "`check`/`test` read it and never write (ADR 0493)".

**Compiler tests and releases**
- [`bynk-tests/tests/system/agent_state_schema_lock.rs` 342-400](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-tests/tests/system/agent_state_schema_lock.rs): a rename carried by a step builds and records version 2; the diagnostic suggests a concrete step; a mismatched or incomplete step is refused.
- [`site/src/content/docs/reference/releases/v0-884-5.md:38`](https://github.com/bynk-lang/bynk/blob/v0.884.8/site/src/content/docs/reference/releases/v0-884-5.md): v0.872.0, **Add migration from version N** (#3794).

**This repository**
- `src/migrationsView.ts`, `src/migrationsCore.ts`, `src/projectTree.ts` (the `migrations` and `migrationClass` nodes, `locateAgent`, `bynk.migrate.showAgentState`), `src/contractDiff.ts`, `src/webview/stateTypes.ts`, `src/agentInspectCore.ts` (`schemaStanding`), `package.json` (`bynk.migrate.*`), `docs/design/contract-aware-rename.md` (the shared rules), `docs/design/deployment-diagram.md` (the form).
- Issue [#228](https://github.com/bynk-lang/vscode-bynk/issues/228).
