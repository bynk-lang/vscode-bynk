# Design: the deployment diagram (#219)

| | |
|---|---|
| **Status** | Settled (3 December 2026). The maintainer answered every question in section 8; the answers are recorded there. One issue per slice (section 7) is opened next. |
| **Issue** | #219. Builds on #182 (Worker groups), #150 (Environments view), #221 (readiness), #236 (Revert). Shapes #222, #226, #223, #224. |
| **Pinned toolchain** | bynk v0.884.8 (`package.json` `bynkServerVersion`); minimum server v0.434.0 (`bynkServerMinVersion`). |
| **Verified against** | The compiler source at tag `v0.884.8` (`bynk-lang/bynk`, read-only), and the repository at `8e1c603`. |

## 1. Context and goals

The architecture map and the component view answer "how is my *code* related?". Neither answers the two questions people ask just before and just after a deploy:

1. **"What will `bynk deploy` create?"** Which Workers, which bindings and triggers on each, and what is new, reused, or left behind.
2. **"Why are these contexts one Worker?"** Which `[deploy.workers.<key>]` group holds which contexts, and what that group's single Worker exposes.

**Bynk: Show Deployment Diagram** draws a UML deployment view for one environment: Workers as nodes, their contexts nested inside, bindings and triggers as artefacts on the node, service-binding and queue edges between nodes, and the plan and ledger state laid over it.

**Goals**

- G1. Draw exactly what the plan says, without re-deriving it. Where the plan lacks a fact, say so (assets, below); never invent it.
- G2. One data model that #222 (revert and rollout splits), #226 (size budget) and #223/#224 (production errors and traces) add to without reshaping it.
- G3. Dependency-free core with unit tests over fixtures (`…Core.ts`, no `vscode` import), matching `deployPlan.ts` and `environmentsCore.ts`.
- G4. Safe by construction: names only for secrets, no credentials read, the webview untrusted.

**Out of scope**

- Live Cloudflare state. Nothing here calls the Cloudflare API (the Environments view's rule, `environmentsCore.ts`). "Deployed" means "the ledger says so".
- Editing: no Deploy, Revert or Prune from the diagram in the first slices (hooks are defined in section 3; the actions stay in the Environments view).
- Runtime traffic and request flow (the sequence and timing diagrams).
- Cloudflare resources the plan does not report (zones, DNS records, account-level settings).
- Comparing two environments side by side (listed as a later option, not designed here).

## 2. Data sources, verified

"Verified" means read in the v0.884.8 compiler source, or in this repository's code and fixtures. "Unverified" means inferred, or not exercised by running the real toolchain. **I did not run `npm run fetch:toolchain`** (the session has no GitHub release-asset access, only read-only git), so no claim below rests on running the binary. Every claim cites the source that decides it. **Slice 1 (#264) added that contract test** (`test/suite/deployPlanContract.test.ts`): it runs the real `bynk deploy --dry-run --format json` on `test/fixtures/deploy-plan-project` and checks the key set against a plan recorded from the same project at v0.884.8. By run, with v0.884.8, are: `contexts[].contexts`, `triggers` (crons, routes, `queue_consumers`; `custom_domains` as an empty list; `workers_dev` was never printed by any run or golden, so it stays verified in source only), `queues[].role`, `size` (with Wrangler installed), `trace_sample`, and a minimal refusal document. The compiler's own golden plan (`every_kind.plan.json`) is the source for the other binding kinds and orphan kinds.

### 2.1 The one command

`bynk deploy --plan --format json --env <name>`. In v0.884.8 `--plan` is a *visible alias* of `--dry-run` (`bynk/src/cli.rs:316`, `#[arg(long, visible_alias = "plan")]`). The extension already runs `--dry-run --format json` (`deployArgs`, `src/deployPlan.ts`), which works on every release that has the plan, so **the extension keeps `--dry-run`**. The alias's first release is unverified, and nothing needs it.

What the run does, which matters for refresh, trust and speed (section 5):

- It **builds** the project. The plan is derived from the emitted `wrangler.toml` files, which is why crons and queue consumers are in it.
- With `--format json` it also **bundles each Worker through `wrangler deploy --dry-run`** to measure its size (`with_worker_sizes`, `bynk/src/deploy/plan/model.rs:1147`, "only a JSON dry run pays for bundling"). It uses only an *installed* Wrangler, never a package-manager runner (`bundle_size.rs:81`), and warns on stderr when it cannot (`no bundle size for Worker …`).
- It writes `bynk.schema.lock` and `.bynk/` output. `deployReadiness.ts` already restores the lock byte for byte (`runPlanReadOnly`); the diagram **must use that path, not a bare `runBynk`**.
- A plan that carries `refusals` is still printed as a JSON document but **exits non-zero** (`model.rs:60-63`, #3797). **Updated in slice 1 (#264), after #262:** `planOutcome` keeps a refused run as `failed` with structured `refusals` and `warnings`, and fails closed (a plan that lists refusals is never a `plan`, even at exit 0). The diagram needs both: draw what the plan shows, and list the refusals (open question 5). It gets the plan from `planOutcomeKeepingPlan`, which calls `planOutcome` and, only when the run was refused *and* its stdout also parses as a full plan, returns `plan-refused` (the same `detail`, `refusals` and `warnings`, plus the parsed `plan`); a refusal document with no plan stays the `failed` it was. There is one refusal path, not two, and `planOutcome`'s answers, which Deploy… and the readiness check read, are unchanged. **A verified limit:** in v0.884.8 a `--dry-run` never prints a full plan beside a refusal (the one plan-time refusal, `recreate_needs_yes`, is made only on a real deploy, `run.rs:557`), so the diagram will in practice draw a refusal as the minimal document (environment, refusals, warnings, order) until a compiler gate prints one; `plan-refused` is ready for it, and its test document is derived, not captured.

### 2.2 Element by element

| Element in #219 | Source | Status |
|---|---|---|
| **Worker (node, script name)** | Plan `contexts[].worker`, the deployed name (`deployed_worker_name`, environment-qualified, #2028). Plan `order` gives upload order. | **Verified** in source (`model.rs:~108`); parsed today (`ContextPlan.worker`, `order`). |
| **Contexts inside a Worker** | Plan `contexts[].contexts` (#3786): a group's members in manifest order, or the single context. | **Verified** in source (`ContextPlan.contexts`, `model.rs:129`). **Not parsed yet** (`ContextPlan` has no such field). Required: see 2.3. |
| **Worker groups** | `bynk.toml` `[deploy.workers.<key>]` via `parseWorkerGroups` (`workerGroups.ts`); the ledger's `contexts`/`script` for a deployed group (`WorkerRecord`, `environmentsCore.ts`). Plan `contexts[].contexts` also says it, but not whether the Worker *is* a group: the compiler keeps `grouped` out of the JSON (`#[serde(skip)]`). A group of one context is therefore indistinguishable from an ungrouped context **in the plan alone**. | **Verified.** Groups come from `bynk.toml`, not the plan. |
| **KV namespaces** | Plan `contexts[].kv[]`: `binding`, `action` (`create`/`reuse`), `namespace` (`kind/kv.rs:517`). | **Verified**; parsed. |
| **Durable Objects** | Plan `durable_objects[]`: `class`, `storage`, `reconciled_by`, plus `jurisdiction` when set (`model.rs`, `PlanDurableObject`). Renames and deletions: `durable_objects_renamed`, `durable_objects_deleted`, `durable_objects_jurisdiction_changed`. | **Verified.** `class`/`storage`/`reconciledBy` parsed; `jurisdiction` and the three change lists not parsed. |
| **Queues (produce/consume)** | Plan `queues[]`: `queue`, `action`, and **`role`: `consume` or `produce`** (#3786, `kind/queue.rs:577`). One entry per queue; a queue both consumed and sent to reads `consume`. Plus `triggers.queue_consumers` (account names) and `event_queues` (event delivery's own queues, #3898). | **Verified** in source. `role` and `event_queues` not parsed. Required: see 2.3. |
| **Secrets (names only)** | Plan `secrets[]`: `name`, `origin`, `action` (`set`, `overwrite`, `keep`, `set if absent or re-keyed`), optional `on_missing`; `secrets_complete`. The struct has **no value field**, so the plan cannot carry one (`PlanSecret`, `model.rs`). Origins: `declared`, `supplied`, `managed` (the extension's comment also lists `read`). | **Verified** that no value is carried. `origin` values unverified for `read` (see open question 9's note on parsing leniently). `secretsComplete` is parsed and **must be drawn** ("not every secret is listed"): a silent short list is the failure the compiler's comment warns about. |
| **Service bindings between Workers** | Plan `binds_to[]`: target Worker names, each by deployed name (`model.rs`, `binds_to`). Edge from this Worker to each. | **Verified**; parsed. Direction is caller → callee (the Worker holding the binding calls it). |
| **Service bindings to foreign services** | Plan `foreign_services[]`: `binding`, `worker`. Never provisioned; whether it exists is not claimed. | **Verified**; parsed. |
| **Assets** | **Not in the plan.** The emitter writes an `[assets]` block into a Worker's `wrangler.toml` when the Worker or a commons it `uses` serves static files (`workers_emit.rs:850-870`); files come from `<project>/assets/` (`bynk-project/src/assets.rs`). | **Unverified as a diagram source.** Options in 2.4. |
| **Crons** | Plan `triggers.crons[]` (#3786, `PlanTriggers`), sorted. | **Verified** in source. **Not parsed yet.** Required: see 2.3. |
| **Routes, custom domains** | Plan `triggers.routes[]`, `triggers.custom_domains[]`. The compiler fills them **only from a `[deploy.workers.<key>]` group's own entry** (`model.rs:1138`, `groups.get(worker)`): an ungrouped context reports none. | **Verified**; the "only groups" rule is **a fact the legend must state**. `bynk.toml` is the same data (`parseWorkerGroups` does not read routes today). |
| **workers.dev** | Plan `triggers.workers_dev`: `true`/`false`, or **absent** when the config leaves it to Wrangler's default (`PlanTriggers`). Three states, not two. | **Verified** in source. |
| **Plan `action`** | Worker level: `deploy` (first time) or `redeploy` (`ContextPlan.action`). Resource level: KV and queues `create`/`reuse` (queues also `create or reuse`). **There is no Worker-level `create`/`reuse`/`delete`**, which differs from #219's wording ("create, reuse or delete"). Deletion appears only as an orphan. | **Verified.** #219's wording is corrected here. |
| **Orphans** | Plan `orphans`: `kv`, `workers`, `queues`, and, when non-empty, `r2`, `vectorize`, `d1` and more (`Orphans`, `ledger.rs:1293`). Reported only: `--prune` is never passed by the extension. | **Verified.** The extension parses `kv`, `workers` and `queues` only. |
| **Ledger drift** | `bynk.deploy.lock` (`parseDeployLock`) for "deployed", and `requestContractDiff` for drift states `in-sync`/`compatible`/`breaking`/`changed`/`added`/`removed` (`DriftState`, `environmentsCore.ts`). Per Worker, not per context, for a group (`buildGroup`). | **Verified** (existing, shipped in #150/#186). Drift is *contract* drift, not "the code changed since deploy". The ledger holds no timestamps. |
| **Bundle size** (#226) | Plan `contexts[].size`: `raw_bytes`, `gzip_bytes`, `largest_modules[]` (up to 5, `{name, bytes}`), `limit_bytes`. Absent when Wrangler could not bundle. **`limit_bytes` is always absent in v0.884.8** (`bundle_size.rs:205`, `limit_bytes: None`; nothing assigns it). | **Verified** in source. The limit **must come from the extension** (open question 8). `platformLimits.ts` has no Worker-size row yet. |
| **Sampled tracing** (#224) | Plan top-level `trace_sample` (#3790), present only when above zero. | **Verified** in source. |
| **Plan-level messages** | `refusals[]` and `warnings[]` (#3797): `code`, `message`, flat subject fields, optional `override` flag. Always present. | **Verified**; not parsed. Needed by the diagram (2.1). |
| **Agent moves** | Plan `moves[]` (`--move-agent`). | Verified present; **out of scope** (the diagram never passes `--move-agent`). |
| **Worker versions** (#222) | Not in the deploy plan. `bynk revert --dry-run` reports `live_version`/`target_version` per Worker (`test/fixtures/revert-plan.json`, parsed by the existing revert code). | **Verified** in the fixture; a second, slower command (section 3.1). |

### 2.3 Older CLIs: require the fields

The minimum is **v0.434.0**, but `bynk-lsp` and the `bynk` CLI are different binaries: the plan is the **CLI's**. The extension provisions both at the pinned release. **Decided (3 December 2026):** there are no known users on a custom `bynk.bynkPath` with an older CLI, so there are **no derived fallbacks** (no `bynk.toml`, ledger or `bynk/wireContract` stand-ins). The diagram requires the fields, and says which `bynk` is needed when they are missing.

**Detect by field, not by version.** The releases, **read from the compiler's release notes in slice 1** (`site/src/content/docs/reference/releases/`, the root `CHANGELOG.md` being no longer maintained): **v0.870.0** first reports each Worker bundle's raw and gzip size (#3792), and **v0.874.0** first reports each Worker's contexts and triggers and each queue's role (#3786). So the first release carrying both is **v0.874.0**, which the "needs bynk v… or later" message names (`MEMBERS_MIN_BYNK` in `deploymentCore.ts`; sizes have their own constant, `SIZE_MIN_BYNK`, v0.870.0). The release notes name the features, not the issue numbers, so the match to #3786 and #3792 is by description, not by number. The parser records `capabilities = { members, triggers, queueRoles, size }` from the *presence of the keys* (`planCapabilities`: `members` and `triggers` need the key on every Worker; `queueRoles` needs a `role` on every queue entry, reading as `members` when the plan has no queue entry at all, since both arrived in v0.874.0; `size` needs one Worker with a size), and the renderer degrades per capability:

| Missing | Behaviour |
|---|---|
| `contexts[].contexts`, or `triggers` | The diagram is not drawn. A message says "Show Deployment Diagram needs bynk v… or later (the plan reports each Worker's contexts and triggers); this is `<version>`", with the way to update (the extension's own provisioning, or the `bynk.bynkPath` setting). Nothing partial is shown, because a Worker without its contexts is the misleading picture G1 forbids. |
| `queues[].role` | Queues are drawn as bindings, with no producer or consumer arrows (no arrow rather than a guess). Required together with the two above in practice, since all arrived in #3786. |
| `size` | No size badge; the tooltip says "needs bynk v… or later, and an installed Wrangler". Sizes are also absent when Wrangler cannot bundle, so this is not an error. |
| everything (a CLI that does not run `deploy --dry-run --format json`) | The same message. |

`bynk/wireContract` is per handler, not project-wide (`bynk-ide/src/wire_contract.rs`: "narrowed to *one* handler"; #855), so it is not a source for this diagram.

### 2.4 Gaps that are not in the plan

- **Assets.** Options: (a) not drawn (the plan has nothing to say, and #219 lists it as an artefact); (b) drawn as a single "assets" chip on a Worker when the *emitted* `.bynk/workers/<w>/wrangler.toml` has an `[assets]` block, marked `derived`; (c) ask bynk-lang/bynk to add `assets` to the plan (a `FINDING`/issue for the coordinator). **Lean (c), with (a) until it lands.** Reading emitted TOML is exactly the "re-derive what the plan should say" G1 forbids, and the build output is disposable.
- **Which contexts a Worker group *intends* versus the ledger holds.** The ledger's `contexts` is "as of the push". A drifted group (manifest changed, not yet deployed) is a real, useful signal; the plan reflects the manifest, the ledger the past. Draw the plan's members, mark any difference "changed since last deploy". `buildGroup` already computes a `stale` flag.
- **Event queues** (#3898) and other binding kinds (`r2`, `d1`, `vectorize`, `hyperdrive`, `ratelimits`, `datasets`, `stored_secrets`, `ai_search`, `mtls_certificates`, `containers`) exist in the v0.884.8 plan but are not in #219 or in `deployPlan.ts`. The data model has an open "other binding" kind (section 4) so a new kind draws as a generic chip with its list name instead of vanishing, and a golden test fails when the compiler adds one the model does not know (open question 7).

## 3. How the related issues draw onto it

The principle: **the diagram's data model is a list of Workers, each with typed, keyed *facets*; related issues add facets and actions, never fields on the core types.**

### 3.1 #222: Revert, then rollout splits

- **Revert (shipped as #236)** is an action on a Worker, a group, or an environment. The diagram offers the *same commands* the Environments view uses, with the same arguments (`--worker <key>` for a group; the existing `bynk.environments.revert`). The page posts `{ type: "action", action: "revert", environment, worker }`; the host validates it against the *current* model (section 5.3) and runs the existing command, which keeps `--dry-run` first, the confirmation naming the environment and Workers, and the extra production confirmation. The diagram adds **no** new revert logic.
- **Worker version facet.** `versions?: { live: string; target?: string }`, filled from `bynk revert --dry-run --format json` (`live_version`, `target_version`). It costs a second command and needs credentials (`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`), so it is **opt-in per refresh** ("Show versions"), never part of the default render, and a missing token shows "versions need Cloudflare credentials" rather than prompting. The extension never stores or logs the credentials (#222).
- **Rollout split (blocked on bynk-lang/bynk#3789).** The facet generalises to `versions: { stable: string; candidate?: { version: string; percent: number } }`, drawn as `stable vN · candidate vN+1 (10%)` on the Worker node, with **Promote** and **Revert** as actions. The shape of `bynk deploy --percentage`'s output is unknown, so the slice is **only** the facet type, the node label slot, and the action allow-list entry (slice 6); the data comes when #3789 lands.

### 3.2 #226: Worker size budget

- **Facet** `size?: { gzipBytes: number; rawBytes: number; limitBytes?: number; largestModules: {name: string; bytes: number}[] }`, from the plan's `size` as given.
- The **diagram** draws a bar or badge on the Worker node: `rawBytes / limit` (the uncompressed size; `gzipBytes` is reference only, in the tooltip), amber past 80 %, red past 100 %, and a tooltip with the five largest modules. No size: no badge, and a tooltip saying why when the plan's stderr warned.
- The **limit** is the extension's, as one value: a new `platformLimits` row ("Worker size, uncompressed"), **64 MiB on all plans**, compared with `raw_bytes`. **Updated (3 December 2026, from the size lane, #259):** per Cloudflare's changelog (`developers.cloudflare.com/changelog/post/2026-09-04-increased-worker-size-limit/`) and the limits page (`/workers/platform/limits/#worker-size`), the compressed 3 MB (Free) and 10 MB (Paid) limits were removed on 4 September 2026; only the uncompressed bundle ("Total Upload") counts, and gzip size is reference only. This supersedes the earlier free/paid caveat: there is no plan setting for size. I have not independently re-read those pages; the implementer confirms the figure and the "Total Upload" wording at implementation. The plan's `limit_bytes` wins when present, but what it will mean (compressed or uncompressed) is **to be confirmed with the compiler** before the extension trusts it; `limit_bytes` is never set in v0.884.8.
- The **status bar, readiness check and trend** (#226's other parts) read the same parsed `size`. The shared parser and the facet type are slice 1; the diagram is a consumer, not the owner. The trend ("+120 KiB since last build") is workspace state keyed by environment and Worker; not the diagram's concern.
- Bundling costs time (it runs Wrangler), so size arrives with the plan, not independently. "Plan took 14 s, mostly bundling" is the honest cost; see refresh (4.5).

### 3.3 #223 and #224: production errors and traces

These are **overlays on the same Worker nodes**, keyed by *deployed Worker name* (the key every source here shares):

- **#223 error count facet**: `errors?: { count: number; windowSeconds: number; lastSeenMs: number }` on a Worker, drawn as a badge ("⚠ 14"). Click opens the Production Errors tree filtered to that Worker (a command, not a diagram feature). In memory only; the diagram holds no event.
- **#224** adds nothing to the diagram beyond an optional "traced at 10 %" label from the plan's `trace_sample` (verified present). The trace picker lives on the sequence and timing diagrams.
- **Extension point.** `OverlayProvider`: `(env: string) => Map<workerName, Facet>` plus an `onDidChange` event. The diagram merges providers' facets into nodes and redraws. #223's error store and #222's version fetch each implement it. #226's size is **not** an overlay: it arrives with the plan (3.2), so the model builder fills it as plan data and it changes only when the plan is re-run. Overlays update in place (`postMessage({type:"update"})`, as `LivePanel` already does) and never re-run the plan.

### 3.4 Extension points, summarised

| Point | Defined by | Used by |
|---|---|---|
| Node `facets` (typed, optional, keyed) | `deploymentModel` (section 4) | size, versions, errors, drift |
| `OverlayProvider` | section 3.3 | #222, #223 (size is plan data) |
| Action allow-list | section 5.3 | revert, later promote |
| Legend entries | one per facet | each issue adds its own line |
| `capabilities` flags | section 2.3 | any later field from the compiler |

## 4. Options and leanings

### 4.1 Data model and layout engine

**Model.** A new pure module `src/deploymentCore.ts` (no `vscode` import) with:

```
DeploymentModel {
  environment, order[], capabilities,
  workers: Worker[], edges: Edge[],
  orphans: Orphan[], refusals: Entry[], warnings: Entry[],
  source: "plan" | "plan+ledger"
}
Worker { id (deployed name), group?: {key, scriptName}, action, contexts: Context[],
         bindings: Binding[], triggers: Trigger[], facets: Facets }
Binding { kind: "kv"|"do"|"queue"|"secret"|"service"|"foreign"|"asset"|"other", name, action?, role?, detail }
Trigger { kind: "cron"|"route"|"domain"|"workersDev", text }
Edge { from, to, kind: "service"|"queue", label }
```

Every fact in the model comes from the plan, the manifest groups or the ledger; none is guessed. `buildDeploymentModel(plan, groups, ledger, drift)` is pure and total. The existing `parseDeployPlan` is **extended, not forked** (new optional fields; no existing consumer changes), so Deploy…, readiness and the diagram read one parser.

**Layout and drawing options**

| Option | For | Against |
|---|---|---|
| **A. The structure IR (`diagram/structure`: `StructNode` with children, ports, `diff`, `muted`) and its ELK layout (`layered`, `INCLUDE_CHILDREN`, `ORTHOGONAL`)** | Nested nodes (Worker ⊃ contexts), ports for bindings, ELK, interaction, export and toolbar already exist; the architecture map, component view and state machine share them. | Its `StructNodeKind` is about the *code* model (`context`, `agent`, `adapter`). A Worker node and artefact chips need new kinds, and `StructItem` has roles `operation`/`attribute` only. |
| **B. A sibling `diagram/deployment/` IR and layout, reusing the engine's `svg`, `style`, `viewport`, `interact`, `export`, `toolbar`, `measure`** | The node vocabulary fits (UML «execution environment», «artifact»); no pollution of the structure kinds. Same layering as `sequence/` and `timing/`. | A second ELK layout file, and more code. |
| **C. Mermaid in the page** | Little code. | Contradicts slice 4 of the model-diagrams track (the engine replaced Mermaid for the maps); no interaction, no theme. Mermaid stays an *export*. |

**Lean B, sharing ELK (the same `vendor-elk.ts` bundle) and the engine's shared layers.** The structure IR is the nearest relative, but a deployment node is a different thing (infrastructure, not code), and the issue's own drawing needs artefacts, triggers and two edge kinds. Treat A as acceptable if B proves large: the model in 4.1 above is the stable interface either way, so the choice is reversible. (Open question 1.)

**ELK specifics.** Layered, direction RIGHT, hierarchy `INCLUDE_CHILDREN` as the architecture map does. Edges are Worker→Worker ports (service binding) and Worker→Worker (queue), so they cross hierarchy levels correctly. Upload `order` is **not** the layout order (the layout follows edges); order is shown as a small "1, 2, …" badge on each Worker, because "what is uploaded first" is exactly what a deploy reader needs. Deterministic ids and a stable `elk.randomSeed` so a re-render does not shuffle nodes.

### 4.2 Environment selection

| Option | Notes |
|---|---|
| **A. Quick pick on the command, plus the Environments view's context menu, plus a dropdown in the page** | One environment per panel; switching re-plans. |
| B. One panel per environment | Many panels; each re-plans separately. |
| C. All environments at once, side by side | Compare staging and production; a plan per environment is slow. |

The environment list is the manifest's `[deploy.environments]` names, the lock's environments (`lockEnvironments`), and `default`, as the Environments view and Deploy… already assemble it. **Lean A**, remembering the last choice per workspace (workspace state), singleton panel as the other diagrams (`LivePanel`). C is a later, cheap follow-on once the model exists (the ledger half is local and instant; only the plan is slow). A production-looking environment (`isProductionEnvironment`) is labelled in the header. (Open question 3.)

### 4.3 Drift and plan actions

Two independent axes; **do not merge them into one colour**:

- **Plan action** (what the next deploy does): a *border style / corner glyph* on each Worker: `deploy` (new: dashed border, "+"), `redeploy` (solid). On bindings: `create` (a "+" glyph), `reuse` (none), `keep`/`set` for secrets (text only). Orphans: a ghost node (dashed, faded) in a side column, never connected, labelled "in the ledger, not in the manifest".
- **Ledger drift** (what live looks like vs the working tree): the Environments view's own vocabulary, via `driftLabel`/`worstDrift`: a *fill tint plus a text label* per Worker (`in sync`, `compatible change`, `breaking`, `not deployed`).

Never colour alone: every state has a glyph or text, and the legend lists them (a11y and the exported SVG both depend on it). A Worker that has a drift row and a plan action shows both. A *refusal* (2.1) is a banner above the diagram with each entry's `code` and `message` verbatim (never reworded: the compiler's wording is the contract), and the affected Worker (the entry's subject fields name the context or Worker) gets a red outline.

If the language server is not ready, drift is "unknown" (as the Environments view says "drift unknown"), and the diagram still draws from the plan.

### 4.4 Interaction

- **Click a context** → reveal its source (`reveal` message, `isRevealMessage` + `allowedPageUri`; the architecture map already maps contexts to `ArchLoc`). Locations come from the same architecture model request the map uses, joined by context name; absent when the LSP is not ready, in which case the node is simply not clickable.
- **Click a binding** → open its declaration where one exists (a KV/queue/agent declared in source; `ArchLoc` again), otherwise nothing. Secrets, managed edge keys and foreign services have no declaration; they are not clickable and do not pretend to be.
- **Click a trigger** → the handler (`on cron`, `on http` route) where the LSP can say, otherwise the `[deploy.workers.<key>]` entry in `bynk.toml` for a route or domain.
- **Hover** → a tooltip (all text via `textContent`/`escapeHtml`, never `innerHTML`); the engine's hover also marks the source range in the editor (`diagramMessages`).
- **Keyboard** → the engine's roving tabindex and arrow keys (`interact.ts`) work unchanged, which is a reason for B sharing it.
- **Actions** (slice 5 only): a Worker node's context menu offers the allow-listed actions of section 5.3.

### 4.5 Refresh

The plan is **expensive and not read-only** (builds, runs Wrangler, writes `bynk.schema.lock` and `.bynk/`). The ledger and drift are cheap and local. So:

| Option | Notes |
|---|---|
| A. Re-plan on every `.bynk`/`bynk.toml` edit (as `LivePanel` re-pulls the architecture model) | Wrong cost: seconds per keystroke-save, and writes files. |
| **B. Plan on open and on an explicit Refresh; the ledger/drift overlay refreshes live; source edits mark the diagram "stale" (banner "the project has changed since this plan: Refresh")** | Honest cost, no surprise writes. |
| C. Re-plan on save, debounced and cancellable | Better freshness; still writes on save and still costs. |

**Lean B**, with C as a setting later. The plan runs through the existing `planQueue` (`SerialQueue`), so it cannot overlap a revert or deploy, and it is cancellable. A response older than the latest request is dropped (the `LivePanel` rule). Overlay providers (3.3) update in place without touching the plan. The ledger watcher already exists for the Environments view (`isOwnLockEvent` excludes the extension's own restore of `bynk.schema.lock`). (Open question 4.)

### 4.6 Export

- **Copy as Mermaid.** A pure `deploymentMermaid(model)`: `flowchart LR`, a `subgraph` per Worker (contexts as nodes, bindings as a small stadium node each), service edges `-->`, queue edges `-.->|queue|`. No secret *values* exist to leak; secret names appear as nodes only if the "show secrets" toggle is on, which is **off in the Mermaid copy by default** (names are low sensitivity, but a pasted diagram travels; open question 10). Escape every label for Mermaid (quotes, brackets, `|`, newlines). Same `copyText` message as the other diagrams.
- **SVG and PNG.** Reuse `diagram/export.ts` (`exportSvg`, theme variables resolved, stylesheet inlined) and the host's `saveFile`. `exportSvg` hard-codes `class="bynk-diagram bynk-seq"` and the sequence drawing type; question 1 chose B, so slice 4 makes `exportSvg` take the class (and the drawing type) as a parameter; it is a required part of that slice, not optional.
- **Plan JSON** is not exported: it is the CLI's output, one command away.

### 4.7 The web build (`src/web`)

The web build has the WASM compiler and a browser file system but **no `bynk` CLI, no child processes, no `bynk.deploy.lock`**; the Environments view and every deploy command are hidden by `!isWeb` (`src/web/extension.ts` comment, `package.json`). The diagram's **core** (`deploymentCore.ts`, the Mermaid exporter, the layout) is dependency-free, so it *can* run in the web bundle, but there is nothing to feed it.

| Option | Notes |
|---|---|
| **A. Not offered on web** (`!isWeb` on the command and menus) | Matches every other deploy feature. |
| B. "Open a plan JSON file…" on web | A pure render of a pasted plan; useful for reviewing a CI artefact, but a second entry path to design and test. |
| C. A manifest-only diagram on web (groups and routes from `bynk.toml`) | Much thinner than the real thing and risks being mistaken for it. |

**Lean A.** Keep the core free of Node imports (a unit test imports it under the web tsconfig, as the other cores do) so B stays possible. (Open question 11.)

## 5. Security and privacy

### 5.1 Secrets: names only

- The plan **cannot** carry a secret value (no field exists). The model type has `name`, `origin`, `action`, never a `value`; the type is the guard, and a unit test asserts the parsed model's keys.
- The diagram **never passes `--secrets-file`** (a path; `deployArgs` supports it, the diagram does not use it) and never reads one. No `CLOUDFLARE_*` variable is read, logged or put in a payload. The opt-in version facet (3.1) runs `bynk revert --dry-run`, which reads the credentials *in the CLI process*, as the existing revert command does; the extension does not touch them.
- A secret's name is project-authored text. Treat it as any other: escaped in HTML, escaped in Mermaid. Do not log names to the output channel at default verbosity.
- Privacy of the *environment*: the diagram shows account-facing resource names (queue and KV titles, script names), which can identify a customer or product. Nothing is sent anywhere. Export is a user action, and Mermaid and SVG exports carry those names (a one-line note in the README).

### 5.2 Webview hardening

Follows `.github/review-guidelines.md` exactly:

- The page is built by `renderWebviewHtml` (strict CSP: `default-src 'none'`, nonce-gated scripts, a fresh nonce per render, payload as a JSON global with `<` escaped). **No CSP loosening**; no remote images, no inline handlers. `style-src … 'unsafe-inline'` is the existing shared shell's and is not widened.
- All text from the plan, the manifest, the ledger or the server reaches the DOM through `textContent`/SVG text nodes (the engine's `svg.ts`), or `escapeHtml` where HTML is unavoidable. A name such as `"><img onerror=…>` has a unit test through the whole path (parse → model → draw), and a Mermaid-injection test for the exporter.
- Payload size is bounded: a plan with hundreds of Workers draws, and a truncated "and N more" row replaces an unbounded list in tooltips.

### 5.3 Messages from the page

The page posts: `reveal` (existing), `copyText`, `saveFile`, `highlight`, `pageError` (all existing, handled by `diagramMessages`, already checked by `isRevealMessage`, `isCopyText`, `isSaveFile`, `isHighlight`, `allowedPageUri`), plus **new**, in slices 4 and 5:

| Message | Check before acting |
|---|---|
| `selectEnvironment { name }` | `validEnvironmentName(name)` **and** it is in the environment list the host holds. Never forwarded unchecked to `deployArgs`. |
| `refresh {}` | No payload. Rate-limited to one plan in flight (the queue). |
| `showSecrets { on: boolean }` | `typeof === "boolean"`. Presentation only. |
| `action { action, environment, worker }` (slice 5) | `action` is in a **closed allow-list** (`revert`, later `promote`); `environment` and `worker` are **looked up in the host's current model**, not trusted: an id the host did not send is dropped. The action then runs the *existing* command, which confirms with the user. The page cannot name a flag. |

A new handler **without** a guard is a review blocker. Each guard is a pure function in a `…Core.ts` module with tests for the malformed and hostile cases (missing field, wrong type, an unknown action, an environment that looks like a flag such as `--yes`, a worker not in the model, a `file:` or `command:` URI).

### 5.4 Workspace trust, and what runs when a folder opens

- **Nothing runs on open.** The diagram is command-driven. No activation event, watcher or timer starts a plan.
- **A plan run executes the project's build and, for sizes, Wrangler from the project's `node_modules`** (`detect_in_project`, `bundle_size.rs:81`, which uses only an installed Wrangler). That is running a workspace's code, so the command **requires `vscode.workspace.isTrusted`** and says "trust this workspace first: Show Deployment Diagram compiles and bundles your project" otherwise (the same stance as `edgeCases.ts`/`notebook.ts`). This repository's `package.json` declares **no** `capabilities.untrustedWorkspaces`, so the default (the extension is disabled in Restricted Mode) already covers it; the explicit check is defence in depth and costs one line. I am reporting the absence of the declaration as a `FINDING`.
- **The ledger-only half** (drift, "deployed") reads `bynk.deploy.lock` and runs the LSP's contract diff; both are things the extension already does on open. Showing the ledger overlay *without* a plan (a "not planned yet" diagram built from groups and the ledger) is **decided (question 12): draw it, in slice 3**. It is drawn **after** the trust check, since the command requires a trusted workspace (and the extension is disabled in Restricted Mode anyway); it needs no plan run, which makes the first paint instant.
- **Process safety.** `bynk` runs with an argument list through `runBynk`/`deployArgs`, never a shell string; the plan, cancellable and serialised via `planQueue`, goes through `proc.ts` so the process tree stops. Environment and Worker names are validated (`validEnvironmentName`, `validContextName`) before they reach argv, as `assertNames` already enforces. The diagram never passes `--yes` or `--prune` (it has no deploy mode).
- **Side effect disclosure.** A plan writes `bynk.schema.lock` and `.bynk/` (2.1). The diagram uses `runPlanReadOnly`, so a committed lock is restored byte for byte, and the README says that a plan builds the project.

## 6. Testing strategy (applies to every slice)

- **Pure logic** in `…Core.ts`, tested in `test/suite/*.unit.test.ts` (mocha): parser extensions, model builder, drift/action mapping, Mermaid, escaping, message guards, capability detection.
- **Fixtures.** Extend `test/fixtures/deploy-plan.json` or add `deploy-plan-triggers.json` **copied from the compiler's output**, not hand-written (the review guideline: fixtures that copy the compiler's output must equal it). A fixture per capability set: full (v0.884.8), no members, no triggers, no size; plus one with refusals and one with a binding kind the model does not know. `test/fixtures/groups` supplies manifests and ledgers.
- **Integration.** Against the fake `bynk` (`test/fixtures/fake-bynk`), including a CLI that fails, is missing, prints refusals with exit 1, or is cancelled. One real-toolchain contract test (`npm run fetch:toolchain`, `BYNK_TEST_BIN_DIR`) that runs the plan on a fixture project and checks the field set, which is also what promotes section 2's "verified in source" entries.
- **Webview.** The existing diagram tests' approach (jsdom or the engine's headless measurement) for drawing; no network.
- **Web build.** A test importing `deploymentCore.ts` under the web tsconfig.
- **CHANGELOG** line under Unreleased and a README entry per user-visible slice.

## 7. Slice plan

One PR each, small, in order. **Size** S/M/L is an estimate for the maintainer's planning.

### Slice 1 — Plan model: the parser and the data model (S–M)

Extend `parseDeployPlan` with `contexts[].contexts`, `triggers`, `queues[].role`, `size`, `event_queues`, `jurisdiction`, other binding kinds as `other`, orphans beyond `kv`/`workers`/`queues`, `refusals`, `warnings`, `trace_sample`, and `capabilities` by field presence. Add `deploymentCore.ts` with `buildDeploymentModel`. Make `planOutcome` keep a plan printed with refusals (non-zero exit) instead of dropping it, **keeping every existing caller's behaviour** (a new outcome kind, `plan-refused`, handled where `failed` is today). No UI.

*Acceptance*
- A plan from v0.884.8 yields a model with members, triggers, queue roles and size; an older plan (no such keys) yields `capabilities` all false and no exception.
- Unknown fields and unknown binding kinds do not throw and are kept as `other`.
- `refusals` are returned with a non-zero-exit plan; Deploy… and readiness behave exactly as before (existing tests unchanged and green).
- No `value`-like field exists on a secret in the model.
- Fixtures are compiler output; a real-toolchain contract test checks the key set.
- The compiler changelog is read and the first release carrying #3786 and #3792 is recorded in the document and in the "needs bynk v…" message.

*Tests*: parser (full/old/odd), builder (groups, group of one, orphans, queue edges, `binds_to` edges, foreign services), refusal plan, web-tsconfig import.

### Slice 2 — Static render (M–L)

`bynk.showDeploymentDiagram`, environment quick pick, `diagram/deployment/` IR, layout (ELK) and drawing; `renderWebviewHtml`; trust check; plan run through `runPlanReadOnly` and `planQueue`; legend; "derived" marks; refusal banner; singleton panel. Not on web (`!isWeb`). Registered in `package.json` with a `when`.

*Acceptance*
- For the fixture project the panel shows every Worker, its contexts, bindings, triggers, upload order, and the service and queue edges; a group's members are inside one node.
- An untrusted workspace gets a message and runs nothing.
- A plan without `contexts` or `triggers` (an older `bynk`) draws nothing and shows "needs bynk v… or later", naming the version found; there is no partial or derived drawing.
- Binding kinds the model does not know draw as generic chips (R2 and D1 get their own in slice 6).
- A CLI that fails, is missing, or is cancelled shows an actionable message, not a blank panel.
- CSP and nonce as `renderWebviewHtml`; hostile names render as text.
- `bynk.schema.lock` is byte-identical after a run.

*Tests*: layout determinism on fixtures, draw smoke over each capability set, hostile-name test, trust test, fake-bynk integration (success, failure, cancel, refusal).

### Slice 3 — Plan and drift overlay (M)

Plan action glyphs, orphan ghosts, drift tint and label from the ledger and contract diff, "deployed / not deployed", the stale banner, and a live ledger overlay that does not re-plan.

*Acceptance*
- Before the first plan, the groups and ledger draw a skeleton marked "not planned yet", with a "Plan…" button; it runs nothing (question 12).
- Each Worker shows its `action` and its drift state, each with a glyph or text as well as colour.
- Orphans appear as ghosts, never connected.
- Without the language server the diagram says "drift unknown" and still draws.
- Editing a source file marks the diagram stale and runs **no** plan; Refresh runs one.
- Changing `bynk.deploy.lock` updates the overlay without a plan.

*Tests*: action/drift mapping (pure), ghost layout, stale logic (pure), ledger-watch integration.

### Slice 4 — Interaction and export (M)

Click-to-source for contexts, bindings and triggers; hover marks; keyboard; environment dropdown in the page; Copy as Mermaid; Save SVG/PNG; "show secrets" toggle.

*Acceptance*
- A context, and a binding with a declaration, opens its source; one without is inert.
- Every new page message has a host-side guard with the tests in 5.3.
- Mermaid output parses (checked by the repository's Mermaid test approach, or a strict regex, whichever the other diagrams use) and escapes hostile labels; secrets are absent by default.
- SVG export has resolved theme colours and the right class; PNG saves.

*Tests*: message guards (hostile and malformed), Mermaid golden and escaping, export round trip, keyboard order.

### Slice 5 — Hooks for #222 and #226 (S–M)

`OverlayProvider` and the `facets`' types; the size badge and tooltip with the platform limit row; the version facet (opt-in, from `bynk revert --dry-run`); the action allow-list and its guard for `revert`, reusing `bynk.environments.revert`.

*Acceptance*
- Size shows `raw / limit` (uncompressed) with amber past 80 % and red past 100 %, absent cleanly when there is no size; a plan `limit_bytes` overrides the table once its meaning is confirmed.
- "Show versions" without credentials shows a clear message and prompts for nothing; with them, live and target versions appear.
- Revert from the diagram runs the same dry-run-then-confirm flow as the Environments view, with the production extra confirmation, for a group by `--worker`.
- An `action` message naming an unknown action, environment or Worker is dropped.

*Tests*: size thresholds (pure), overlay merge, action guard (hostile), revert wiring against fake-bynk.

### Slice 6 — First-class R2 and D1 chips (S, follow-up)

Decided with question 7: slice 2 draws every binding kind the model does not know as a generic chip; this slice gives R2 buckets and D1 databases their own chips (name, action, and their orphans, which the plan reports).

*Acceptance*: an R2 bucket and a D1 database from the plan draw with their own glyph and a legend entry; their orphans draw as ghosts; the golden test that fails on an unknown kind still passes for them.

*Tests*: model builder and draw smoke over a plan fixture with `r2` and `d1`.

Rollout splits (#222 part 2) and production errors (#223) get their own issues after #3789 and #3788 land; they use slice 5's providers.

## 8. Open questions for the maintainer

1. **Drawing: shared structure IR or a sibling deployment IR?** (a) Reuse the structure IR and ELK layout with new node kinds. (b) A sibling `diagram/deployment/` sharing ELK and the engine's svg, interaction, export and toolbar. **Lean (b)**: the node vocabulary differs, and the model in 4.1 is the stable interface either way.
   - **Decided (3 December 2026):** (b) a sibling `diagram/deployment/` IR sharing ELK and the engine layers.
2. **Parse `deployPlan.ts` once or fork?** (a) Extend `parseDeployPlan` for every consumer. (b) A separate parser for the diagram. **Lean (a)**: one source of truth, and the extension is lenient already.
   - **Decided (3 December 2026):** (a) extend `parseDeployPlan` for every consumer.
3. **Environment selection.** (a) One at a time with a dropdown. (b) Several panels. (c) Side by side. **Lean (a)**, remembered per workspace; (c) as a later slice.
   - **Decided (3 December 2026):** (a) one environment at a time, with a dropdown, remembered per workspace.
4. **Refresh.** (a) Re-plan on source edits. (b) Plan on open and explicit Refresh, ledger live, stale banner. (c) Re-plan on save. **Lean (b)**, because a plan builds, runs Wrangler and writes files. Is a setting for (c) wanted later?
   - **Decided (3 December 2026):** (b) plan on open and on explicit Refresh; ledger overlay live; stale banner.
5. **A plan with refusals.** The CLI prints a full plan *and* exits non-zero. (a) Draw the plan and list refusals in a banner (needs `planOutcome` to keep it). (b) Show only the refusal text, as now. **Lean (a)**; it is the point of #3797.
   - **Decided (3 December 2026):** (a) draw the plan and list the refusals in a banner.
6. **Fallbacks for a CLI older than #3786.** (a) Derive members and triggers from `bynk.toml`, the ledger and `bynk/wireContract`, marked `derived` (the former fallback slice). (b) Require the field; below it, say "needs bynk ≥ the release that adds it". **Lean (b)** unless users commonly run an older CLI (the extension provisions the pinned one), since `wireContract` is per handler and a poor cron source. If (b), the former fallback slice is dropped. Do you know of users on a custom `bynk.bynkPath`?
   - **Decided (3 December 2026):** (b) require the fields. No users are known on a custom `bynk.bynkPath` with an older CLI, so the former fallback slice and all derived fallbacks are dropped (2.3). The message names which `bynk` is needed.
7. **A binding kind the model does not know** (r2, d1, vectorize, hyperdrive, …, all in the v0.884.8 plan but not in #219). (a) Draw each as a generic chip, and add a golden test that fails when the compiler adds a kind. (b) Only the kinds #219 lists. **Lean (a).** Should first-class chips for r2 and d1 be in slice 2 or a follow-up?
   - **Decided (3 December 2026):** (a) generic chips for unknown kinds, with a golden test that fails on a new kind. First-class R2 and D1 chips are a follow-up (slice 6), not slice 2.
8. **Where does the Worker size limit come from?** `limit_bytes` is always absent in v0.884.8. (a) A single `platformLimits` row. (b) Ask bynk-lang/bynk to fill `limit_bytes`. **Lean both**; the plan's value wins when present.
   - **Decided (3 December 2026):** both: a `platformLimits` row now, and the plan's `limit_bytes` wins when present. Superseded in part on the same day: Cloudflare removed the compressed 3 MB and 10 MB limits on 4 September 2026, so there is one 64 MiB uncompressed limit on all plans, compared with `raw_bytes` (3.2). What `limit_bytes` means is to be confirmed with the compiler.
9. **Secrets in the drawing.** Names only, with origin. Draw them (a) always as chips, (b) behind a toggle, default on, (c) behind a toggle, default off. **Lean (b)**: the names help review ("why does this Worker need STRIPE_KEY?"), and the toggle is for screenshots. Note the plan's `origin` values include `declared`, `supplied`, `managed`; the parser stays lenient on others.
   - **Decided (3 December 2026):** (b) secret chips behind a toggle, default on.
10. **Mermaid export and secret names.** Exclude them by default even when the page shows them (a), or follow the page toggle (b)? **Lean (a).**
   - **Decided (3 December 2026):** (a) exclude secret names from the Mermaid copy by default.
11. **Web build.** (a) Not offered. (b) "Open a plan JSON" on web. **Lean (a)**, keeping the core Node-free so (b) is cheap later.
   - **Decided (3 December 2026):** (a) not offered on web; the core stays Node-free.
12. **A diagram before the first plan.** The ledger and `bynk.toml` can draw a skeleton instantly, without running anything. (a) Show it, marked "not planned yet", with a "Plan…" button. (b) Show nothing until the plan runs. **Lean (a)**: it makes the first paint instant and needs no plan run (drawn after the trust check), at the cost of a second render path. Worth it?
   - **Decided (3 December 2026):** (a) draw a "not planned yet" skeleton from groups and the ledger, with a "Plan…" button (slice 3).
13. **Assets.** (a) Not drawn until the plan reports them. (b) Derive an "assets" chip from the emitted `wrangler.toml`. (c) File a compiler request to add `assets` to the plan. **Lean (c)**, with (a) meanwhile.
   - **Decided (3 December 2026):** (c) ask the compiler to add `assets` to the plan, with (a) not drawn meanwhile.
14. **Upload order.** Draw as numbered badges (lean) or left-to-right layering by `order`?
   - **Decided (3 December 2026):** numbered badges, not layering by `order`.
15. **Naming.** "Show Deployment Diagram" per #219, in the `Bynk` category, also reachable from the Environments view's context menu and the architecture map's title bar?
   - **Decided (3 December 2026):** as proposed: "Show Deployment Diagram", also from the Environments view's context menu and the architecture map's title bar.

## 9. Findings outside this document's scope (for the coordinator)

- **F1.** `package.json` declares no `capabilities.untrustedWorkspaces`. The default (disabled in Restricted Mode) is probably intended and safe, but it is implicit; a one-line explicit declaration would document it.
- **F2.** (Resolved by #262, which names each refusal in Deploy… and the readiness check; slice 1 keeps the plan beside them for the diagram, section 2.1.)
- **F3.** `parseDeployPlan` ignored every v0.884.8 plan key beyond the original set. **Closed in slice 1 (#264)** for the diagram: members, triggers, queue roles, event queues, jurisdiction, size, `trace_sample`, other binding kinds (as `otherBindings`) and orphans beyond `kv`/`workers`/`queues`; Deploy… still shows only what it showed.
