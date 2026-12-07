# Design: contract-aware rename (#227)

| | |
|---|---|
| **Status** | Settled (3 December 2026). Design only: no feature code in this change. The maintainer answered the questions in section 8; the answers are recorded under "Decisions" there. |
| **Issue** | #227. Builds on the Contract Diff view (#2467 in `bynk-lang/bynk`, the extension's `src/contractDiff.ts`) and the agent state, wire contract and type model requests. |
| **Pinned toolchain** | bynk v0.884.8 (`package.json` `bynkServerVersion`); minimum server v0.434.0 (`bynkServerMinVersion`). |
| **Verified against** | The compiler source at tag `v0.884.8` (`bynk-lang/bynk`, commit `f49a27d`, read-only), and this repository at `786bc80`. |

## 1. What it is, and what the research changed

In Bynk a plain rename can be the most expensive edit there is. Renaming an agent class, a `store` field, an event field or a field of a type on the wire is, to the compiler, a remove plus an add: stored state is orphaned, `bynk.schema.lock` refuses the change, or callers stop decoding. F2 does not know.

Four facts from the source shape everything below.

1. **The server already renames all of these, plainly.** `rename` in `bynk-lsp/src/lib.rs:5302` plans edits over the binding index for types, fns, methods, record fields, capability ops, agents and units (`bynk-ide/src/index_queries.rs:1042`, error text at 1054). It validates collisions and re-binding, and it deliberately runs with the schema lock **off** (`lib.rs:5384`, comment "#2081: `Off`": "A rename that changes an event non-additively is not refused; the next diagnostics round reports it on `bynk.toml`"). So today F2 on a locked field produces a rename the next `bynk check` refuses. The extension must add the contract awareness; the server will not.
2. **`replaces` exists for both shapes at the pin**, with a precise grammar (section 4.3). Field `replaces` landed in v0.791.0 (the compiler release rows), not v0.884.8 as #227's "Slices" note expects; the issue's "expected in v0.884.8" is a floor, not the introduction.
3. **`replaces` is checked against the lock.** `agent New replaces Old` with an `Old` the lock does not record is `bynk.agent.replaces_unknown`; `name: T replaces old` with an `old` the lock does not record is `bynk.field.replaces_unknown`. So writing `replaces` is right only for a symbol the lock already holds. For a never-built or never-locked symbol the plain rename is correct, and adding `replaces` would *introduce* an error. Detection must therefore answer "is this name in the lock?", not just "is this an agent or a stored field?".
4. **The server advertises custom requests under `initializeResult.capabilities.experimental`** (`lib.rs:5979-5988`, one `true` flag per request) and reports `serverInfo.version` (`lib.rs:3448`). The extension already feature-detects this way (`src/lmTools.ts:69`). There is no flag for field `replaces`, so that one is version-gated.

**Goals**

- G1. F2 on an agent class offers to write `agent New replaces Old` when the lock records `Old`.
- G2. F2 on a field in a stored, locked or wire position offers `replaces`, or (where it cannot be written) warns, says what breaks and offers **Rename anyway** or **Cancel**, with a link to Contract Diff.
- G3. Anything else renames exactly as today, with no extra round trip the user can feel.
- G4. After a contract-aware rename, Contract Diff reports the change as compatible. A test asserts it.
- G5. A server older than a request or feature degrades to the plain rename, never to a broken or half-applied one.

**Out of scope**: the web build (the web worker serves no rename, so the feature is desktop-only; nothing is registered there); renaming a `removed agent`; `bynk migrate`; editing `bynk.schema.lock` or `bynk.deploy.lock` (section 4.5); a rename that the server itself refuses (collision, capture), which stays refused.

## 2. What the server and compiler give us

### 2.1 Requests, first versions, and the fallback

The extension's own requests already ride `client.sendRequest` with the hub cache (`src/contractDiff.ts:41`). "First version" is the earliest compiler release whose release page names the request; where no shipped release page does, the entry says so rather than guessing.

| Need | Request or source | First version | Missing: fallback |
|---|---|---|---|
| Is this name recorded in the lock, and would a plain rename break it? | `bynk/contractDiff` (project-scoped; `changes[]` with `class: compatible \| breaking`, `lock` state) | v0.429.0 (`v0-434-0.md:15`) | Cannot be missing on a supported server: `bynkServerMinVersion` v0.434.0 is newer. |
| Which agent class is at the cursor, and which store fields does it write | `bynk/agentStateModel` (agent-scoped; handlers, machines, `effects` writes by path) | Earlier than v0.633.5, which only added `invariants` (`v0-639-1.md:42`); the first release is not on any shipped release page (see F3). Flag `experimental.agentStateModel`. | No flag: skip the agent-state signal and use the syntactic and lock signals below. |
| Is a type on the wire | `bynk/wireContract` (handler-scoped, file plus position) | No later than v0.406.0, inferred from the language-model tools row (`v0-434-0.md:41`); the first release is not on a shipped page (F3). Flag `experimental.wireContract`. | No flag: treat "wire" as unknown (below). |
| For a type: wire, locked, or stored by which agents | `bynk/typeModel` (`types[].boundary = { wire, locked: "event" \| "agent" \| absent, store: string[] }`, `fields[]`, `loc`) | v0.875.0 (`v0-884-5.md:34`; `bynk-lsp/src/type_model_request.rs:36`). Flag `experimental.typeModel`. | No flag: treat as unknown (below). |
| Field `replaces` writable | Compiler version | v0.791.0 (`v0-884-5.md:209`); storage kinds v0.798.0, v0.803.0; nested records v0.793.0, v0.813.0 | `serverInfo.version` below v0.791.0: no field `replaces`; warn-only. |
| Agent `replaces` writable | Compiler version | v0.380.0 (`v0-403-3.md:73`) | Always present on a supported server. |

**The fallback rule.** An *unknown* answer (request or flag missing, or the request fails) means *we cannot tell*, and the rule is to fall through to the server's plain rename **unchanged** and unannotated, exactly as today. We never block or rewrite a rename on a guess. The one exception is the case we can see without any request: the symbol is an agent class or a `store` field and `bynk.schema.lock` records it (section 4.2, signal L). That needs no server request, so it works back to v0.434.0.

**Version caution.** The running server's `serverInfo.version` is the `bynk-lsp` crate version, which can differ from the compiler's for a user-supplied server (`src/server.ts:84`). Section 8 asks whether to gate on that string, or probe the feature by shape (try the edit, check the server's own diagnostics).

### 2.2 What the server does not give

- **No field position.** `typeModel.fields[]` has a name and type text but no location; only the type has `loc`/`extent` (`type_model_request.rs:54-62`). A field's range comes from the rename request's own edits (the declaration edit is one of them) or from a small scan of the declaration.
- **No "this symbol is locked" bit per field.** `boundary.locked` is per type (reached from a locked event, or a locked agent's store). A field of a locked type is locked; an agent's own `store` fields are locked when the agent class is in the lock.
- **No rename-with-clause.** The server cannot write `replaces`; the extension builds that edit.

## 3. Options at a glance

| Decision | Choice | Why |
|---|---|---|
| Provider | Wrap the server's rename through `vscode-languageclient` `middleware` | One provider: no double edit, no ordering race, no pass-through to get wrong (4.1). |
| Detection | Cursor syntax plus the lock for classes; typeModel/contractDiff/wireContract for fields; all best-effort | Needs no request on the common path (4.2). |
| Decision UI | A modal with the choices; `needsConfirmation` labels only on the generated clause | A modal is the only built-in with buttons for a three-way choice (4.4). |
| Safety | Never touch either lock file; never write `replaces` unless the lock records the old name | 4.5. |

## 4. The design

### 4.1 One provider: wrap, do not register a second

VS Code takes a rename in two steps: `prepareRename` (resolves the range and placeholder, or refuses), then `rename` (returns the `WorkspaceEdit`). With two providers for one language, VS Code orders them by document-selector score and registration order, uses the first that answers `prepareRename`, and for the edit takes the first provider whose result is not empty. This is VS Code behaviour, not something the extension controls, and I have not pinned it to a source line in this repository; a test asserts whichever ordering holds (section 6). The consequences are why a second provider is the wrong shape:

- If the second provider is ordered first and *passes through* (returns `undefined`), VS Code falls to the server's provider, and the server's plain edit is applied with no warning: a silent pass-through. If it is ordered second, it is never reached.
- If it answers, it must still produce the server's edits (collision and capture validation are the server's work, `lib.rs:5302-5420`). Re-issuing `textDocument/rename` ourselves duplicates the server's work and diverges from it over time.
- Two edits can double up if both providers' results are merged by a client or extension host.

**Recommendation: middleware.** `vscode-languageclient` v12 (`package.json:2187`) exposes `middleware.prepareRename` and `middleware.provideRenameEdits`, each with `next`. They sit in the client the extension already builds (`src/extension.ts:299`, beside `provideHover` and `provideCodeLenses`). The flow:

```
prepareRename(doc, pos)   -> next()                      (server: range + placeholder, or refuses)
provideRenameEdits(doc, pos, newName)
   1. classify(doc, pos)                                 (pure, 4.2)           -> plain | agentClass | field
   2. plain             -> return next()                 (today's behaviour, no detour)
   3. contract-aware    -> edit = await next()           (the server's validated edit)
                           choice = await ask(...)       (4.4)
                           Cancel                        -> return an empty WorkspaceEdit          (Q13, as decided in slice 1)
                           Rename anyway                 -> return edit
                           Rename with replaces          -> return addReplaces(edit, ...)   (4.5)
```

Properties this gives: the server's edit is always the base, so its refusals (collision, capture, alias) still win and the modal never offers to proceed past one; the extension only ever *adds* one insertion; a Cancel must apply nothing and ideally show nothing. Two candidates misbehave in VS Code's rename controller, as the review of this note pointed out and I have not verified: a plain `throw` is reported as an error notification ("Rename failed to compute edits"), and returning `null`/`undefined` makes VS Code try the next provider and, with none, show "No result." The mechanism first chosen was `vscode.CancellationError`, which the host may treat quietly; **superseded by the slice 1 check: Cancel returns an empty `WorkspaceEdit` (see Decisions, Q13);** the slice 1 test observes what the user sees (question 13) and the choice changes if it does not hold; neither leaves a partial edit; and with the extension inactive nothing changes.

**`prepareRename`.** Wrap it only to carry the classification forward: call `next()`, and if it refuses (returns `null`/throws), return that unchanged, so a symbol the server will not rename never gets a modal. Do **not** compute the classification in `prepareRename` for the modal; `prepareRename` fires on every F2 and must stay fast. Re-classify in `provideRenameEdits`, which already has the user's intent (a typed name). The one use of the prepare step beyond pass-through is to reject a new name early where the extension can: nothing planned.

### 4.2 Detection: the pure classifier

A dependency-free module `renameContractCore.ts` (no `vscode` import, like `deploymentCore.ts`) classifies the symbol at a position from three kinds of evidence. It returns:

```ts
type RenameContext =
  | { kind: "plain" }
  | { kind: "agentClass"; unit: string; name: string; locked: boolean; classRange: Range }
  | { kind: "field"; owner: string; name: string; where: ("store" | "event" | "wire" | "locked")[];
      replaces: boolean /* the declaration already has a clause */ ; declRange: Range }
  | { kind: "unknown" };   // could not tell: treated as plain
```

Signals, cheapest first:

- **S, syntax, at the declaration.** F2 is often started from a *use* (`self.owner`, `event.owner` in a handler, a reference to `Cart`), where the cursor is not on the declaration. So S does not read the cursor: it reads the **declaration**, found from the server's own edit set (`next()` has already run; the one edit that lands in a declaration position is the symbol's declaration, and every use site shares it), or failing that from a `textDocument/definition` lookup. The declaration's token is the name in `agent <Name>` (class), `store <name>:` inside an `agent` (store field), `<name>:` inside an `event … = { }` (event field), or `<name>:` inside a `type … = { }` (record field). A lexical scan of the open document, in the style of `in_replaces_position` (`bynk-ide/src/field_rename.rs:97`). No request.
- **L, the lock.** `bynk.schema.lock` (read-only; the extension already reads it, e.g. `src/deployReadiness.ts:52`) keys classes as `[agents."<unit>.<Class>"]` and events as `[events."<unit>.<Event>"]` with `[[…fields]]` (`bynk-tests/tests/system/agent_state_schema_lock.rs:94`; extension fixture `test/suite/contractDiff.test.ts:34-47`). A class or event field is **locked** iff its entry is in the lock. This signal is the one that gates `replaces`, because of `replaces_unknown` (section 1, fact 3). Lock absent or unreadable (`contractDiff.lock` is `absent` or `unreadable`): nothing is locked, and the rename is plain.
- **T, the type model** (v0.875.0). For a record field, `bynk/typeModel` gives the owning type's `boundary`: `wire`, `locked`, `store`. Any of them means the field is in a contract position. The agent's own store fields do not need it (S plus L).
- **C, contract diff.** `bynk/contractDiff` `changes[]` and `services[]` say what is already breaking. Used after the rename (4.4 and 6), and before it to tell the user "this is already breaking" if it is.
- **W, wire contract** (flag `wireContract`). Cursor in a handler: whether this record is a request or response type. Redundant where T answers; kept as the fallback when `typeModel` is missing but `wireContract` is present.

Decision table (agent class and field, v0.884.8):

| Symbol | Evidence | Result |
|---|---|---|
| Agent class | S; lock records `<unit>.<Class>` | `agentClass`, offer `replaces` |
| Agent class | S; lock absent or lacks it | `plain` |
| Store field | S; its agent's class in the lock | `field` where `store`, `locked` |
| Event field | S; event in the lock | `field` where `event`, `locked` |
| Record field | T: `boundary.wire` / `locked` / `store.length > 0` | `field` with those positions |
| Record field | `typeModel` missing, `wireContract` present | `field` where `wire` if W says so, else `unknown` |
| Any | request fails or times out | `unknown`, treated as `plain` |
| Agent class, store field, event or record field | Cursor on a **use**, not the declaration (`self.owner`, `Cart.ping(…)`): S runs on the declaration found from the edit set or definition | the same row as for the declaration |
| Anything else (fn, type, method, capability, local) | S shows none of the above | `plain` |

Typical F2 stays on the cheap path: S answers "not a candidate" from the open document, and only a candidate field pays one cached `typeModel` request (`hub.cache`, as `contractDiff.ts:49`).

### 4.3 The `replaces` syntax, verified at v0.884.8

All references are `bynk-lang/bynk` at tag `v0.884.8` (`f49a27d`).

**Agent class.** `agent New replaces Old { … }`.
- Grammar: after `agent` and the new name, if the next token is the identifier `replaces`, consume it and read one identifier, then expect `{`. `replaces` is contextual: an `Ident` whose text is `replaces`, recognised "only between the name and the body" (`bynk-syntax/src/parser/declarations.rs:3930-3941`). AST: `AgentDecl.replaces: Option<Ident>` (`bynk-syntax/src/ast.rs:2017-2019`, "State-migrations S3 (#2248)"). One old name, no list, no dotted or qualified form.
- Checks (explain entries in `bynk-syntax/src/diagnostics.rs`):
  - `bynk.agent.replaces_live` (:849): `Old` is still declared, so both claim the data. To rename, delete `Old`.
  - `bynk.agent.replaces_unknown` (:854): the lock records no class `<unit>.Old`.
  - `bynk.agent.class_conflict` (:648): each recorded class gets one fate (`replaces` or `removed agent`); a rename onto a class with its own history is refused (it would merge two histories); renaming one old class twice is refused.
- Effect: the lock moves `Old`'s entry and history to `New` (`bynk-tests/tests/system/agent_state_schema_lock.rs:617-650`), recording `renamed_from = ["Old"]` so a mistyped later `replaces` is still `replaces_unknown` (:789-806); the build emits a Cloudflare `exports` tombstone (:747-790); `bynk deploy` plans it. Release row v0.380.0 (`v0-403-3.md:73`). Plain-rename failure mode: `bynk.agent.class_conflict` (the old class "can't just disappear from source").

**Field.** `name: T replaces old` and `store name: Kind[T] replaces old` (bynk-lang/bynk#3793).
- Grammar: `Parser::parse_field_replaces(label)` (`bynk-syntax/src/parser.rs:1348-1367`): if the next token is the identifier `replaces`, bump it and read one name; `label = true` reads it as a record field *label* (so a keyword is allowed as the old name), `false` as a plain identifier (store fields). It is optional and contextual, so a field, type or value named `replaces` elsewhere is unaffected.
  - Record and event fields: `bynk-syntax/src/parser/types.rs:345-349`, **after the type and its `where` refinement and before the `= <init>`**.
  - Store field: `bynk-syntax/src/parser/declarations.rs:4315-4318`, **after the annotations (`@indexed(…)`) and before `=`**.
  - AST: `replaces: Option<Ident>` on the record field (`ast.rs:3463-3467`) and on the store field (`ast.rs:2128-2130`).
- Checks:
  - `bynk.field.replaces_conflict` (`diagnostics.rs:2284`): refused when the clause names the field itself, when `old` is still another field of the same record or agent, when two fields replace the same name, and when the lock records both names as separate fields.
  - `bynk.field.replaces_unknown` (:2302): `old` must be a field the lock already records for that event or agent.
  - `bynk.field.replaces_needed` (:2289) and `bynk.field.replaces_settled` (:2290): a store field's clause must stay while any stored version in the lock holds the old name; `settled` says when it can go.
  - Not valid on a `Map`, `Set`, `Cache` or `Log` in the base release, but the release rows widen this: Map/Set v0.798.0, Cache/Log/indexed Map v0.803.0 (`v0-884-5.md:200,193`). The hover text still says "Not for a `Map`, `Set`, `Cache` or `Log`" (`bynk-ide/src/field_rename.rs:12`), which disagrees with the release rows: F4.
- Effect: a stored `Cell` keeps its state, a locked event field stays additive, a wire field still decodes the old key (v0.791.0, `v0-884-5.md:209`); the lock records `renamed_from = ["old"]` (`bynk-tests/tests/system/field_rename_lock.rs:111,128,216,304`) and the field's schema version steps (`:96-118`, "a rename is a step"). Nested record fields inside an event or a `store` value (v0.793.0, v0.813.0).
- Plain-rename failure mode for comparison: `bynk.agent.non_additive_state_change` ("field(s) removed: owner … `owner` was removed and `ownerName` added with the same stored shape", `agent_state_schema_lock.rs:118-138`) and `bynk.event.non_additive_schema_change` for events.

**Not found in v0.884.8.** A single clause cannot carry several old names (one `Option<Ident>`); chained renames (`a` → `b` → `c`) are held in the lock's `renamed_from` list, but I did not find a test of editing an existing clause to a new old name (open question 7). No syntax names a *type* rename or a *service* rename; there is none, so those stay plain.

### 4.4 The preview and the confirmation

Options for showing "this breaks stored state":

| Option | What it is | Fit |
|---|---|---|
| **A. Modal** (`showWarningMessage({ modal: true, detail }, …buttons)`) | A native dialog after the user presses Enter on the new name. Buttons: **Rename with `replaces`** (where possible), **Rename anyway**; Cancel is added by VS Code. | Best: a three-way choice with a long, structured `detail`. Focus is trapped, announced by screen readers, Esc cancels. |
| **B. `needsConfirmation`** (`WorkspaceEditEntryMetadata { needsConfirmation, label, description }`) | Marks edits so VS Code opens the **Refactor Preview** panel with them listed and checkable. | Good for *showing the edit*, wrong for the *decision*: it has Apply and Discard, not a three-way choice, and the warning text can only live in an entry's `label`/`description`. |
| **C. Notification** (information message with a button) | Non-blocking. | Wrong for a warning that must precede the edit; right for the *after* (below). |

**Recommendation: A, with B on the generated clause only, plus C afterwards.**

1. **Modal, before applying**, for a contract-aware rename (section 4.2 not `plain` or `unknown`). Message: `Rename "<old>" to "<new>"?` Detail (plain text, one line per thing, in the order of the issue):
   - Header, by position: "`<old>` is stored by the agent `<Agent>`" / "is a field of the locked event `<Event>`" / "is on the wire in `<handler or type>`" (from `typeModel.boundary`, up to three names, then "and N more").
   - **What breaks** without `replaces`, one bullet each that applies:
     - **State.** "Stored `<Agent>` records keep the old name; the build refuses the change as a removal plus an addition (`bynk.agent.non_additive_state_change`)." Agents only.
     - **Lock.** "`bynk.schema.lock` records the old name; the change is not additive (`bynk.event.non_additive_schema_change`)." Locked events and agents.
     - **Callers.** "Clients that send or read `<old>` on the wire stop matching; the service contract hash changes." Wire fields, from `contractDiff.services`.
   - **What `replaces` does** (when offered): "writes `replaces <old>` so stored state, locked history and old wire keys are read under the new name."
   - Buttons: **Rename with `replaces`** (default, when the lock records the old name and the server can parse it, 4.1/2.1); **Rename anyway**; Cancel. In the extension API the first item is the one Enter activates and Cancel is only the Esc/close affordance (`isCloseAffordance`), so the order is chosen deliberately: **Rename with `replaces`** first where it is offered.
   - When `replaces` cannot be written (server below v0.791.0, a clause already exists, the declaration is not a recognised shape, or the lock does not record the name): the first button is absent, the detail says why in one line, and the items are an explicit **Cancel** first (`isCloseAffordance: true`, so Enter and Esc both cancel) and **Rename anyway** second. The safe choice is the one Enter picks. A rename of a never-locked symbol is `plain`: no modal at all.
2. **~~`needsConfirmation` on the generated clause only.~~ Dropped in slice 1 (see Decisions, Q4): a flagged entry opens the Refactor Preview whatever `editor.rename.enablePreview` says. The clause keeps its `label` and `description` and is not flagged.** What was proposed: The inserted ` replaces Old` carries `{ needsConfirmation: true, label: "Keep stored data: replaces Old", description: "bynk.schema.lock" }`. With `editor.rename.enablePreview` on (the user's choice), the Refactor Preview lists it as its own checkable row, so the user can see exactly what was added, and unchecking it yields a plain rename. Without that setting, the entry is applied with the rest. (Whether `needsConfirmation` on one entry forces the panel open on its own is VS Code behaviour I have not verified here; open question 4.)
3. **After a plain "Rename anyway"**, an information message: "Renamed `<old>`. This is breaking against the lock. **Show Contract Diff**." No **Undo** button: the extension cannot undo a multi-file rename by command (`undo` acts on the active editor), so it leaves Undo to the editor and states nothing about it (open question 12) **Show Contract Diff** runs `bynk.showContractDiff` for the file (`src/contractDiff.ts`, command contributed at `package.json:686`). It is a button and not a link inside the modal because a modal's detail is plain text; a link there would be unreliable and invisible to keyboard and screen-reader users. After **Rename with `replaces`** the message is "Renamed with `replaces`. **Show Contract Diff** to confirm it is compatible."

**Accessibility and keyboard.** The modal and the notification are native, so focus, tab order, Esc and screen-reader announcement are VS Code's. Text states the consequence in words, not by colour or icon; button labels carry the action ("Rename with `replaces`"), not "OK". The item Enter activates is the safe one (`replaces` where offered, else an explicit Cancel). Refactor Preview is keyboard-operable (arrow keys, space to toggle, `Ctrl/Cmd+Enter` to apply, `Esc` to discard). The Contract Diff view itself is covered by its own accessibility work, not this one.

### 4.5 Edits

**What a contract-aware rename touches.**

- The **declaration**: the server's name edit, unchanged.
- **Every reference**: the server's edits, unchanged (`plan_rename` adds the declaration and all references, `index_queries.rs:1075`; doc-link rewrites per `lib.rs:5352`).
- **One insertion**: the `replaces` clause, added to the declaration.
  - Class: ` replaces Old` immediately after the **new name** in `agent New`. The new name's edit is the server's declaration edit, whose end is the insertion point; no scan is needed. `agent Basket replaces Cart {`.
  - Field: ` replaces old` at the end of the field's type, refinement and annotations, before any ` = <init>`, `,`, newline or `}`. The scan starts from the declaration edit (the new name), skips `: Type` with bracket depth (`Cell[String]`, `Map[K, List[V]]`), a `where …` refinement and `@…(…)` annotations, and stops at the first depth-zero `,`, `}` or newline, or at a depth-zero **assignment** `=`. A `where` refinement is an expression and contains `=` itself (`where self >= 0`, `==`, `<=`, `!=`), so a bare `=` is not a stop: it counts only when it is not part of `==`, `>=`, `<=` or `!=`. Better, the refinement is skipped by structure (to the end of its expression) rather than by character. Slice 2 handled **single-line** declarations; **slice 3 extends the scan across lines** with the same depth rules (see Decisions, "Slice 3"), and anything it cannot place for certain still falls back to **Rename anyway** with the reason shown. Where a clause already exists, see open question 7.

**Never touched**, enforced by a unit test (section 6):

- `bynk.schema.lock`. The compiler writes it on build (`bynk-tests/tests/system/field_rename_lock.rs`, "reading and writing the lock the way `bynk-driver`'s production callers do"). A rename edits source only; the next `bynk compile`/`build` records `renamed_from`. Editing the lock by hand is exactly what `bynk.agent.replaces_unknown` text warns about.
- `bynk.deploy.lock`. The deploy ledger; only `bynk deploy` writes it.
- Any file outside the server's edit set, and any `.bynk` file not already in it. The extension adds one text insertion to one document that the server's edit already names, so no new file is ever opened or created.
- The migration of stored state itself. `replaces` carries data forward at load; `bynk migrate` is separate.

**Applying.** The server's edit is versioned `documentChanges` across files (`lib.rs:5315-5321`, "versioned edits"). The middleware receives a `vscode.WorkspaceEdit` the client has already converted from that, and the public API carries no `documentChanges` versions, so the version stamp is the client's to keep, not `addReplaces`'s. `addReplaces` adds one `replace`/`insert` to that `WorkspaceEdit` for the declaration's file, with `{ needsConfirmation, label }` metadata. The class insertion is a zero-width insert exactly at the end of the server's replace range for the name, and a test asserts VS Code applies it after the replacement (`agent Basket replaces Cart`, not the clause landing before `Basket`). Edits are not merged into other files; if the declaration's file is not in the set, the rename is `plain` and the extension says nothing.

## 5. Risks

| Risk | Mitigation |
|---|---|
| Writing `replaces` for a name the lock does not record creates an error. | Offered only when signal L confirms the lock records the old name (4.2). |
| `serverInfo.version` is the crate version, not the compiler's, for user-supplied servers. | Slice 2 asks the server first: `experimental.fieldReplaces` (bynk-lang/bynk#4975) says it parses the clause; only without that flag is the reported version gated (v0.791.0), and a version that does not parse is warn-only. Question 6. |
| Reading `bynk.schema.lock` ties the extension to the lock's file format. | Slice 2 asks `bynk/lockedSymbol` (bynk-lang/bynk#4977) when the server advertises it, and takes its answer as the authority for classes and fields; the read-only reader (slice 0) is the fallback for a server that does not, which includes the pin, v0.884.8. Question 8. |
| `bynk/lockedSymbol` answers nothing for a position it does not resolve (see Decisions, slice 2). | A record field is offered `replaces` only on `recorded: true`; no answer is warn-only, never a guess from the model or a field of the same name. |
| Field-insertion scan mis-positions the clause. | Single-line declarations only in slice 2; the unit tests cover the shapes in 4.3; the integration test asserts the compiler accepts the result. |
| The modal annoys users renaming freely before the first build. | No modal when the lock is absent or lacks the symbol, which is the common case in a new project. |
| A stale `typeModel` or lock after an edit misclassifies. | `typeModel` comes through the hub cache, which the server's committed rounds invalidate (`src/viewRefresh.ts`), so it is as fresh as the last analysis round; the lock is read from disk at rename time. An unsaved lock edit is irrelevant (the lock is never hand-edited). |
| The hover text disagrees with the release notes about `Map`/`Set`/`Cache`/`Log` (F4). | We write the clause for every store field; if the compiler refuses a kind, the next diagnostics round says so. |
| Middleware sits on every rename; a slow `typeModel` would slow F2. | Candidates only (S); one cached request; 1.5 s budget then `unknown` (plain). |
| The clause is left in source after it settles. | Not our concern: `bynk.field.replaces_settled` says when to delete it; we may link it later. |

## 6. Testing

Unit (dependency-free, `test/suite/*.unit.test.ts`, no `vscode`):

- **Classifier.** Table-driven over the decision table in 4.2: each symbol kind, **started from the declaration and from a use site** (`self.owner`, a reference to the class), against lock present or absent, `typeModel` present or missing, request failure, an old server without the flag.
- **Edit building.** `addReplaces` over a table of declarations: class header; `name: T`; `name: Cell[String]`; `name: T where …`; with a trailing comma; with `@indexed(by: x)`; with `= init`; with `where self >= 0`, `where self == x`, `<=` and `!=` refinements (the clause lands after the refinement, never inside it); multi-line (refused); an existing clause (refused or replaced per question 7); a keyword-looking old name. Asserts the exact inserted text and offset, and that the result re-parses with the grammar in 4.3.
- **Lock safety.** The edit set never names `bynk.schema.lock` or `bynk.deploy.lock`, and never a URI outside the server's.
- **Prompt copy.** A pure function builds the modal detail from the classification: snapshot per position, including the "cannot write `replaces`" reasons.

Integration (`test/suite/`, against the **real pinned server**, as `contractDiff.test.ts` is: "against the real language server"; there is no need for a fake):

1. Seed a project with a `bynk.schema.lock` recording `agents."shop.Cart"` with store `owner`, and source declaring `agent Cart`.
2. Run the rename through the wrapped provider (`vscode.commands.executeCommand("vscode.executeDocumentRenameProvider", uri, pos, "Basket")`, with the modal choice answered by a stub). Apply the edit; assert the source reads `agent Basket replaces Cart`.
3. Assert the **lock file is byte-identical** before and after.
4. Wait for `bynk/contractDiff` (`requestContractDiff` with `fresh = true`) and assert **no `breaking` change** for the class and no `bynk.agent.class_conflict`. A **negative control**: the plain "Rename anyway" path on a fixture shows a `breaking` row, so the assertion is not vacuous.
5. The same for an event field and a `store` field (`owner` → `ownerName replaces owner`), against v0.884.8.
6. Fallback: a unit test over the classifier with the capability flags absent (the pure function takes the flags as input), and one on a **record field of a wire type**, where the rename is the server's edit unchanged with no modal. A locked agent class or store field still raises the modal without any flag, because signal L needs no request; the test asserts that too. No stub of `initializeResult` is used.

The VS Code provider-ordering claim in 4.1 gets its own small test (a second rename provider registered in the test host, assert the order), so the choice of middleware is justified by an observation, not an assertion.

## 7. Slices

Refining #227's two slices: the research does not change their split, but changes their content and adds a prerequisite.

- **Slice 0 (new, S): classifier and lock reader.** `renameContractCore.ts`: the pure classification (4.2), the read-only lock reader for `agents.*` and `events.*`, the version gate, and unit tests. No UI. This is the prerequisite for both slices and is what makes the fallback rule testable on its own.
- **Slice 1 (S–M): agent class and the warning.** The middleware wrap; **Rename with `replaces`** for a locked agent class; the modal and the post-rename **Show Contract Diff** message for a locked or wire field; **Rename anyway** / **Cancel**. Needs only `contractDiff` (v0.429.0, below the floor) and `typeModel` (v0.875.0, optional). The integration test for the class, with its negative control. A further assertion: choosing Cancel leaves every document unchanged and raises no error notification.
- **Slice 2 (M): field `replaces`, for event fields and record fields.** Built as described in the Decisions below (3 December 2026). *Note from slice 1:* `bynk-lsp` v0.884.8 refuses to rename a `store` field (`prepareRename` returns no range: the editor says "The element can't be renamed.", on the declaration and on a use; event fields, record fields and agents rename). So the `store` case of this slice, and integration test 5's `store` field, cannot go through F2 at this pin; slice 2 is event and record fields until the server renames store fields (bynk-lang/bynk#4980). Slice 1 does not work around it (`renameContract.test.ts` pins the refusal). The single-line field insertion (4.5); `experimental.fieldReplaces`, then the version gate (v0.791.0); event and record fields; the integration tests for fields. Not blocked on the pin bump: v0.884.8 is already the pin, and on it the fallback path (the lock reader, the version gate) is what runs.
- **Slice 3 (S, follow-up): the long tail.** Multi-line declarations; an existing clause (kept as Q7 (b), reworded); surfacing `bynk.field.replaces_settled` ("delete the clause") as a quick fix. Built as described in the Decisions below (3 December 2026).

## 8. Open questions for the maintainer

1. **Wrap or a second provider?** (a) Middleware on the server's provider. (b) A second provider. **Recommend (a)**: one edit, the server's validation stays, no ordering to rely on.
2. **Where is the decision made?** (a) A modal with **Rename with `replaces`** / **Rename anyway** / Cancel. (b) The Refactor Preview only. (c) A notification afterwards only. **Recommend (a)**, with the generated clause labelled for the preview and a **Show Contract Diff** message after the edit.
3. **Is the default button the safe one?** (a) `replaces` is the default; Esc cancels. (b) Always Cancel. **Recommend (a)** where `replaces` is offered, Cancel otherwise.
4. **`needsConfirmation` on the clause: keep or drop?** It is only useful if VS Code shows the preview when set, which I have not verified in this repository. (a) Keep, behind `editor.rename.enablePreview`. (b) Drop it. **Recommend (a)**, verified by a test host check in slice 1; drop if it has no effect.
5. **A never-locked symbol.** (a) Plain rename, no prompt. (b) Prompt anyway "this will break once locked". **Recommend (a)**: writing `replaces` would be an error (`replaces_unknown`).
6. **How to gate field `replaces`.** (a) `serverInfo.version` >= v0.791.0. (b) Probe the result (apply the clause, check the next diagnostics round for a parse error, tell the user what to check). (c) Ask the compiler team for an `experimental.fieldReplaces` flag. **Recommend (a) now, (c) as a request** (the crate-version caveat in 2.1 is the reason).
7. **A field that already has a `replaces` clause** (a second rename). (a) Replace the old name with the previous one, keeping the lock's history. (b) Refuse and fall back to **Rename anyway**. (c) Refuse with an explanation. **Recommend (b) in slice 2** until the compiler's behaviour for a clause edit is confirmed by a test.
8. **Where to confirm what the lock holds.** (a) Read `bynk.schema.lock` from the extension (read-only). (b) Ask for a request that returns "locked" per symbol. **Recommend (a) now**; (b) as a compiler request that would also remove the lock-format coupling.
9. **Stored fields of `Map`/`Set`/`Cache`/`Log`.** The release rows say they can be renamed with `replaces` (v0.798.0, v0.803.0); the clause's hover text says they cannot (F4). **Recommend offering the clause for all kinds**, relying on the compiler's own diagnostic if it disagrees.
10. **Which signals gate the modal?** (a) Lock plus `typeModel`, as designed. (b) Lock only, ignoring `wire`. **Recommend (a)**: wire-only changes are exactly the case the issue wants to catch, and `typeModel` is available at the pin.
11. **Timing budget.** 1.5 s for the classifier before falling to a plain rename: right, or should the rename wait?
12. **Undo after a multi-file rename.** I believe VS Code applies a rename as one undoable workspace edit, so Undo in any affected editor reverts every file, but I have not confirmed this. (a) Offer no Undo button, and do not mention Undo. (b) Confirm in the test host and, if one undo group holds, say "Undo reverts the rename" in the message. **Recommend (a)** until (b) is shown; slice 1 adds the check.
13. **How does Cancel end?** (a) Throw `vscode.CancellationError`. (b) Return `null`. (c) Throw an ordinary error. The review of this note says (b) shows "No result." and (c) an error notification; neither is verified here. **Recommend (a)**, with a slice 1 test that observes what the user sees and changes the choice if (a) is not quiet.

### Decisions (3 December 2026)

The maintainer accepted every recommendation above, with these answers recorded:

- **Q2:** a modal, with **Show Contract Diff** offered after the edit.
- **Q3:** **Rename with `replaces`** is the default where it is offered; otherwise the safe choice is Cancel.
- **Q5:** a never-locked symbol gets a plain rename with no prompt.
- **Q7:** a field that already has a `replaces` clause falls back to **Rename anyway** in slice 2.
- **Q9:** the clause is offered for every store kind.
- **Q10:** the lock plus `typeModel` gate the modal, wire positions included.
- **Q1, Q4, Q11, Q12, Q13** (the technical questions) go as recommended: middleware; `needsConfirmation` on the clause; the 1.5 s classifier budget; no Undo button; Cancel by `vscode.CancellationError`. Each is settled by the **slice 1 test-host check** this note describes (the provider ordering in 4.1, whether `needsConfirmation` opens the preview, what the user sees on Cancel, whether one undo group covers a multi-file rename). If a check shows the recommendation does not hold, the slice changes the choice and records it here.
- **Q6 and Q8:** (a) now, that is, gate field `replaces` on `serverInfo.version` and read `bynk.schema.lock` from the extension. **Answered since by the compiler:** `experimental.fieldReplaces` (bynk-lang/bynk#4975, asked for in #4967) and the request `bynk/lockedSymbol` (bynk-lang/bynk#4977, asked for in #4968) are on bynk main, in no release yet; the latest tag is v0.884.8. See "Slice 2" below.

### Slice 1 test-host checks (3 December 2026)

Run in the VS Code 1.145.0 test host against the pinned server v0.884.8 (`test/suite/renameContract.test.ts`), with the rename controller's behaviour read from that build's `workbench.desktop.main.js`. Two recommendations did not hold and are changed; the rest hold.

- **Q1, provider ordering: holds, and sharpens the case for the wrap.** A second `registerRenameProvider({ language: "bynk" })` was asked first and its edit won; the language client's provider, and so the middleware, was never reached (0 modal calls). A second provider would therefore skip the warning silently. The middleware stays. A consequence to know: another extension that registers a rename provider for Bynk bypasses the wrap; nothing here can prevent that.
- **Q4, `needsConfirmation`: does not hold, so it is dropped.** An edit entry marked `needsConfirmation` held `applyEdit` for the Refactor Preview with `editor.rename.enablePreview` set to `false`, and the document did not change while it waited (VS Code's `BulkEditService.apply` opens the preview when `showPreview` or any entry is flagged). Flagged, the clause would open a second dialog after the modal on every `replaces` rename. The clause is inserted without the flag; its `label` and `description` stay, so the Refactor Preview still names it when the user asks for one with Ctrl+Enter.
- **Q11, 1.5 s budget: holds.** A class rename end to end, with the modal answered at once, took 95 to 180 ms. The budget is `CLASSIFY_BUDGET_MS`, covers reading the declaration, the lock and at most one `typeModel` request, and a timeout or failure gives the server's rename (unit-tested with `withBudget`).
- **Q12, one undo group: holds.** One `undo` in file A reverted both files of a two-file edit. The message after the edit still carries no Undo button and says nothing about Undo (the recommendation stands); saying "Undo reverts the rename" is now supported if wanted.
- **Q13, how Cancel ends: does not hold, so it changes.** The rename controller shows a rejected `provideRenameEdits` as an error notification ("Rename failed to compute edits"), and a result with a `rejectReason` as an information message. An ordinary thrown error, and `vscode.CancellationError` too (the extension host reports it as `rejectReason: "Canceled"`; `executeDocumentRenameProvider` threw `Error: Canceled`), therefore show "Canceled"; `undefined` shows "No result." (the controller tries each provider and then reports "No result."). An **empty `WorkspaceEdit`** is returned as a result with no reason, applies nothing (`apply` returns early on no edits) and shows nothing. Cancel now returns an empty edit; the test asserts the call returns and that no document or notification changed. What the controller shows could not be observed through the extension API, so this rests on the VS Code source above and the observed return value.

**A store field is not renameable by the server at v0.884.8.** `prepareRename` refuses it, on the declaration and on a use (the editor says "The element can't be renamed."); event fields, record fields and agents rename. Section 4.2's store-field row and integration test 5's `store` case (`owner` to `ownerName replaces owner`) therefore cannot be reached through F2 at this pin. The classifier keeps the row (it costs nothing and applies if the server learns to rename them), and a test pins the refusal so a server that starts renaming store fields is noticed. Slice 2's `store` field work depends on that.

### Slice 2 (3 December 2026)

The maintainer approved field `replaces` for **event fields and record fields**; store fields waited for bynk-lang/bynk#4980 (the server's refusal to rename one) and are offered from slice 4. What was built, and how it degrades:

- **Feature detection (Q6).** `experimental.fieldReplaces` when the server advertises it; otherwise the reported `serverInfo.version` against v0.791.0 (`fieldReplacesAvailable`). A version that does not parse is warn-only.
- **Locked or not (Q8).** When the server advertises `bynk/lockedSymbol`, its answer for the declaration's position is the authority, for a class too: the lock reader is not consulted. The reply is read strictly (`readLockedSymbol`); a request that fails, times out or answers a shape this version does not read is unknown (the server's rename), logged once. `lock: absent` and `unreadable` are not locked. Without the request (the pin, v0.884.8) the slice 0 reader decides, as before.
- **Event fields.** Offered when the server says `recorded: true`, or, without it, when the lock reader finds the old name in the event's current entry. A field the locked event does not record yet is warn-only: the modal, with **Cancel** first.
- **Record fields.** Offered only on `recorded: true` from `bynk/lockedSymbol`. Without the request, or without an answer, they stay warn-only (`lockRecordsField: false`); there is no tie through `typeModel`, and no match on the field name alone. The `paths` of a nested record are not read by the extension. At the pin this means a record field is never offered the clause. And at bynk main (449db57e), a request **by position** answers nothing for a position that is not an agent, an event or one of their fields (`locked_symbol` in `lib.rs`: "a stored record type, a field of one is not what this request is about"), so a plain `type` record's field gets no answer until the server resolves such a position to the entry that carries it; filed as bynk-lang/bynk#4981. The record-field path stays warn-only until it is answered; no interim tie is built.
- **The insertion (4.5).** `fieldReplacesInsertion` (pure, unit-tested): after the field's type and its `where` refinement, before an `= init`, a comma or a comment, on one line. It refuses, so the modal is warn-only with the reason: a type or refinement left open at the end of the line, a trailing operator, a block comment, an existing clause, a `where` together with an `=` initialiser, and an old name that is not an identifier. Multi-line declarations and an existing clause are slice 3.
- **Never a lock file.** The edit gains one insertion in the declaration's own document; the runtime guard against an edit naming `bynk.schema.lock` or `bynk.deploy.lock` is unchanged, and the host tests assert both locks are byte-identical.
- **Tests.** Against the real v0.884.8 server (the fallback path): an event field with `replaces` (the clause text, a compatible contract diff, a byte-identical lock) with two negative controls (a plain rename leaves a breaking row; a lock that does not record the old name offers no clause), and a multi-line declaration refused. The `bynk/lockedSymbol` path is unit-tested against recorded answers from bynk main (`locked_symbol_request.rs` and `lib.rs`, cited in `renameContractCore.unit.test.ts`) and exercised in the host through the real middleware with a faked client that advertises the request and the flag. When a release carries the request, the host tests should run against it.

### Slice 3 (3 December 2026)

- **Multi-line declarations.** `fieldReplacesInsertion` scans across lines with the same bracket depth as on one line. A field ends at a depth-0 `,` or `}`, or at a newline at depth 0 when the span so far does not end in an operator and the next line starts a new field (`name:`), an annotation, `store`/`key`/`on`/`fn`/`let` or a closing bracket, or the text ends; a next line that starts with `where` continues the refinement. Comments between lines are skipped and CRLF is handled. Refused, so the modal stays warn-only with the reason: a span that ends in an operator at the end of the text, a next line that starts with an operator or an initialiser or is of a shape not known, a type still open at the end of the text, a block comment, a string left open on its line, a `where` refinement together with a bare `=` initialiser anywhere in the span, and an existing clause. The slice 2 refusals therefore hold across lines. (The real server does not parse a block comment inside a type, so that refusal is unit-tested only.)
- **An existing clause (Q7): (b) stays.** A field or a class that already has a `replaces` clause is refused with **Rename anyway** and Cancel, as settled. I found no compiler test of editing a clause (`field_rename_lock.rs` has none), and the compiler says a record or event field's clause also lets its decoders accept the old key from a wire client, which the lock cannot see. A clause names one old name, so rewriting `replaces a` to `replaces b` would drop `a` for those clients, and the extension cannot verify what the wire does. Only the wording changed: "already has a replaces clause, and a clause names one old name, so a second rename would drop the first". Tests pin the refusal for an event field and a class.
- **`bynk.field.replaces_settled`.** At v0.884.8 it is a warning, raised only for a `store` field (the compiler's explanation lists `store_field`; there is none for a record field, whose clause also serves wire clients, or an event field). Its range is the old name after `replaces`, its source is `bynk-lsp` (observed on the real server, not `bynk`), and it carries no suggestion, so the server offers no code action. The extension adds a quick fix, **Delete the settled `replaces old` clause**, from `replacesSettledCore.ts` (pure) and `replacesSettled.ts` (the provider, desktop only): it deletes exactly ` replaces old`, including its leading whitespace, from the diagnostic's range, only for that code and source, and refuses (offers nothing) when the text there is not `replaces <that identifier>` set off on the same line. It edits one document and never a lock. It does not depend on #4980: deleting a clause is not a rename. Tests: the real server raises the warning for a lock whose retained shapes no longer hold the old name, the fix leaves the declaration otherwise byte-identical and the warning clears; with a retained version that still holds the old name there is no warning and no fix.

### Slice 4: `replaces` on a `store` field (4 December 2026)

The pinned server (v0.902.18) renames a `store` field of every kind (bynk-lang/bynk#4980), parses `replaces` on it (`experimental.fieldReplaces`, whose comment in `bynk-lsp` names the store field), and answers `bynk/lockedSymbol` for one with `kind: "storeField"` (`recorded` is the field's presence in the class's current recorded shape). The compiler records `renamed_from` in the lock and keeps the field's history on the new name. What was built:

- **When it is offered.** The server advertises `experimental.fieldReplaces` **and** answered `bynk/lockedSymbol` for the declaration with `recorded: true`, the field has no clause, and the insertion point is certain. The clause goes after the field's type and its annotations (`@ttl`, `@retain`, `@indexed`), before an `= init`: `store hits: Cache[String, Int] @ttl(5.minutes) replaces old`. An annotation on a *later* line is refused for a store field, because whether it belongs to the field is not verified.
- **Gating (supersedes Q6 for store fields).** The capability, never the version. Without the flag, or with the extension's own lock read instead of the server's answer (no `lockedSymbol`, or a request that failed), the modal is warn-only: Cancel first, **Rename anyway**, and the reason. A server that does not rename a store field (v0.884.8 and older) refuses `prepareRename`, so no modal is reached at all. Record fields still wait for bynk-lang/bynk#4981 and are unchanged.
- **The modal** adds, with the clause: "Stored records keep their value under `old`; keep the clause while any stored version in bynk.schema.lock holds that name (`bynk.field.replaces_needed`), and delete it once `bynk.field.replaces_settled` says so." The settled quick fix from slice 3 deletes it.
- **Tests.** Unit: `fieldOffer` for a store field (offered; refused without the flag, without the server's answer, when not recorded, with a clause, with a refused insertion), the lock reader's store field never offered, the insertion after each annotation and the next-line `@` refusal, the modal's wording. Host: the real server (clause text, the use renamed, both locks byte-identical, a compatible contract diff, and a negative control where **Rename anyway** leaves a breaking change) and a faked client for each refusal.

## 9. Findings outside this document's scope (for the coordinator)

- **F1.** #227 says the field `replaces` (bynk-lang/bynk#3793) is "expected in v0.884.8 (#249)". The release rows put it in **v0.791.0**, with storage kinds in v0.798.0 and v0.803.0 and nested records in v0.793.0 and v0.813.0 (`v0-884-5.md:193-209`). The issue text may want correcting.
- **F2.** The issue cites `AgentEntry.renamed_from` as "v0.639.1"; I found the clause in v0.380.0 (`v0-403-3.md:73`) and `renamed_from` in `bynk-check/src/contract_compat.rs:118`. I could not tie `v0.639.1` to the clause from the source, so I used v0.380.0.
- **F3.** No shipped release page names the first version of `bynk/agentStateModel` or `bynk/wireContract` (the earliest rows are additions to them). Slice 0 uses the capability flags, not a version, for both; confirm the first versions with the compiler team if the exact floor matters.
- **F4.** `bynk-ide/src/field_rename.rs:12` (`REPLACES_DOC`) says "Not for a `Map`, `Set`, `Cache` or `Log`", but the release rows say Map/Set (v0.798.0) and Cache/Log/indexed Map (v0.803.0) can be renamed with `replaces`. One of them is stale.
- **F5.** `bynk-lsp/src/lib.rs:5261` (`prepare_rename`) says it refuses "locals, methods, record fields…", but `plan_rename` accepts methods and record fields (`index_queries.rs:1049`). The comment is stale; the behaviour matters here.
- **F6.** The server has no "is this symbol locked" request; the extension must parse `bynk.schema.lock` (open question 8).

## Appendix: sources read

All `bynk-lang/bynk` paths are at tag [`v0.884.8`](https://github.com/bynk-lang/bynk/tree/v0.884.8) (`f49a27d`); line numbers are at that tag. Read-only.

**Compiler: syntax and checks**
- [`bynk-syntax/src/parser/declarations.rs` 3930-3941, 4315-4318](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-syntax/src/parser/declarations.rs): `agent New replaces Old`; store-field clause.
- [`bynk-syntax/src/parser/types.rs` 345-349](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-syntax/src/parser/types.rs): record/event field clause.
- [`bynk-syntax/src/parser.rs` 1348-1367](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-syntax/src/parser.rs): `parse_field_replaces`.
- [`bynk-syntax/src/ast.rs` 2017, 2128, 3463](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-syntax/src/ast.rs): the `replaces` fields.
- [`bynk-syntax/src/diagnostics.rs` 648, 849, 854, 2284-2302](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-syntax/src/diagnostics.rs): the agent and field diagnostics and their explanations.
- [`bynk-ide/src/field_rename.rs`](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-ide/src/field_rename.rs): editor surfaces of the clause; `in_replaces_position`.
- [`bynk-check/src/contract_compat.rs` 118, 463](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-check/src/contract_compat.rs): `renamed_from`.

**Compiler tests**
- [`bynk-tests/tests/system/field_rename_lock.rs`](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-tests/tests/system/field_rename_lock.rs): field `replaces` against the lock (events, store fields).
- [`bynk-tests/tests/system/agent_state_schema_lock.rs` 118-138, 617-650, 747-806](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-tests/tests/system/agent_state_schema_lock.rs): plain store-field rename refused; class rename moves history; tombstones; mistyped `replaces`.

**Server: rename and requests**
- [`bynk-lsp/src/lib.rs` 5244-5420, 5860-5875, 5940-5988, 3446-3452](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/lib.rs): `prepare_rename`, `rename` (lock `Off`), `RenameOptions`, the custom-request flag table, `serverInfo`.
- [`bynk-ide/src/index_queries.rs` 58-67, 1030-1075](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-ide/src/index_queries.rs): `prepare_rename`, `RenamePlan`, `plan_rename`.
- [`bynk-lsp/src/type_model_request.rs`](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/type_model_request.rs), [`contract_diff_request.rs`](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/contract_diff_request.rs), [`agent_state_request.rs`](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/agent_state_request.rs), [`schema_lock.rs`](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/src/schema_lock.rs).
- [`bynk-lsp/tests/rename_validation.rs`](https://github.com/bynk-lang/bynk/blob/v0.884.8/bynk-lsp/tests/rename_validation.rs): what the server's rename validates (collisions, capture, units, aliases); it has no contract case.

**Release rows** (`site/src/content/docs/reference/releases/`)
- [`v0-403-3.md:73`](https://github.com/bynk-lang/bynk/blob/v0.884.8/site/src/content/docs/reference/releases/v0-403-3.md) (v0.380.0, class `replaces`); [`v0-434-0.md:15,41`](https://github.com/bynk-lang/bynk/blob/v0.884.8/site/src/content/docs/reference/releases/v0-434-0.md) (v0.429.0 contract diff, v0.406.0 language-model tools); [`v0-639-1.md:42`](https://github.com/bynk-lang/bynk/blob/v0.884.8/site/src/content/docs/reference/releases/v0-639-1.md); [`v0-884-5.md:34,193-209`](https://github.com/bynk-lang/bynk/blob/v0.884.8/site/src/content/docs/reference/releases/v0-884-5.md) (v0.875.0 `typeModel`; v0.791.0, v0.793.0, v0.798.0, v0.803.0, v0.813.0 field `replaces`).

**This repository**
- `docs/design/deployment-diagram.md` (the shape), `package.json` (`bynkServerVersion`, `bynkServerMinVersion`, `vscode-languageclient`), `src/extension.ts:299` (client middleware), `src/contractDiff.ts` (`requestContractDiff`), `src/lmTools.ts:60-76` (capability-flag detection), `src/webview/contractDiffTypes.ts`, `src/webview/stateTypes.ts`, `src/server.ts:466-500` (version parsing), `src/deployReadiness.ts:52` (lock file), `test/suite/contractDiff.test.ts` (real-server integration pattern and lock fixture).
- Issue [#227](https://github.com/bynk-lang/vscode-bynk/issues/227).

### Slice 5: `replaces` on a record field, through its carriers (6 December 2026)

bynk-lang/bynk#4981 (bynk main, after the pin v0.902.18) lets `bynk/lockedSymbol` answer **by position** for a field of an ordinary record type. This slice reads that answer; nothing else in the design changes. What was built:

- **The answer.** `kind: "recordField"` and `carriers[]`: one `{ entry, kind, path, recorded, replaceable, standing? }` per locked event or agent class and position the record sits at, in the lock's path syntax, and `reason: "lockPredatesPaths"` when a lock written before per-path shapes cannot say. `readLockedSymbol` reads them strictly: a carrier that is not of that shape is a `failed` reply (unknown), never a guess. Recorded answers from the real server (bynk main at 72229c64) are the unit tests' fixtures.
- **When it is offered.** The server advertises `experimental.fieldReplaces`, **and** it answered `kind: "recordField"` with at least one carrier, **every** carrier `recorded` and `replaceable`, and the top-level `recorded` true (`recordFieldRecorded`; a reply that contradicts itself is not recorded), the field has no clause and the insertion point is certain. One clause serves every carrier: the server judged each at its own path. The modal lists up to five carriers ("Carried by: - event shop.ShipmentSent, at to.street").
- **When it is not, and what is said.** One carrier not recorded: it is named with its path ("a replaces clause must hold at every locked entry that carries the record"). `lockPredatesPaths`: "Build the project to rewrite it, then rename again". A carrier beneath a map key (`replaceable: false`): "which the lock does not record, so no replaces clause can apply there". No answer at all (`null`): either no locked entry carries the record or the server predates #4981, and the reason says both ("the server needs a newer bynk to say (bynk-lang/bynk#4981)"), because the two cannot be told apart and the rename stays warn-only either way. There is no new capability flag; the request's answer is the capability, as for #4968.
- **No lock, no contract.** With `lock: absent` or `unreadable` the carriers are only where the record is used, so they are not evidence of a locked position; the field is judged by `typeModel` and `wireContract` as before.
- **`typeModel` need not answer.** The carriers are evidence of a locked position of their own, so a record field they record is still offered the clause when `typeModel` fails or is missing.
- **Replaces the "held in agent state" refusal.** The slice 4 rule that never offered a clause for a record field an agent stores is gone: the carriers now say what the lock records for it.
- **Tests.** Unit: the real answers (recorded, one carrier unrecorded, a lock predating paths, no lock), each malformed carrier, a carrier beneath a map key, answers that contradict themselves, the modal's carriers, `typeModel` failing. Host (real server): with a server that answers by position, **Rename with replaces** writes `road: String replaces street`, the lock is byte-identical and Contract Diff reports no breaking change; with one that does not (the pin), the same rename is warn-only and says it needs a newer bynk; with a lock that does not record the path, warn-only on either. A test seam, `bynk._lockedSymbolAt`, tells the two servers apart.

Left open on #227 after this slice: nothing the compiler is waiting on. Store fields (#4980) and `bynk/lockedSymbol` as the primary source are in the pin (slice 4); record fields are this slice.
