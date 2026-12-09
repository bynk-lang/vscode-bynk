# Bundle architecture: where the bytes go, and a plan for lasting headroom

Status: **agreed by the maintainer on 8 December 2026** (#333, phase 1: measure and plan). This
change holds only the plan, a measurement script (`scripts/measure-bundle.mjs`) and an opt-in
metafile switch in `scripts/build.mjs`. Refactoring follows slice by slice, in later PRs.

All numbers are from `main` at `3f60cc7` (bynk v0.915.0 pin), esbuild 0.28, measured on 8 December
2026 with `node scripts/measure-bundle.mjs --activation`. KiB means 1024 bytes of minified output.
"Estimate" marks anything that is a judgement, not a measurement, with its basis.

## Summary

- `out/extension.js` is **968.7 KiB** (budget 970) and the desktop total is **3836 KiB** (budget 3840).
  Each feature PR has had to raise a budget or squeeze under it because the budgets are measured to
  the byte and nothing else gives way.
- **43% of `extension.js` is the language client**: `vscode-languageclient`, `vscode-jsonrpc`,
  `vscode-languageserver-protocol` and `-types`, plus the `minimatch`/`semver` they drag in come to
  **~420 KiB**. It is needed at activation and cannot be made lazy. Our own code is **~533 KiB**, in
  162 modules. The budget fight is over that 533 KiB.
- **~79% of the core never runs during activation** (about 763 of 966 KiB, measured with V8 coverage
  against a stub host). Of our own code, **442 of 533 KiB** is idle at start-up. That is the
  addressable part.
- **The "shared with a lazy feature" mechanism itself costs 78 KiB** (core 968.7 against 890.3 without the entry; section 1.4 gives the 72 KiB of it that is unused exports of the 50 modules). The core re-exports 50 modules
  for the lazy bodies with `import * as`, which defeats tree-shaking of their unused exports. The core
  without that entry is 890.3 KiB, not 968.7.
- **Two much larger duplicates sit outside `extension.js`**: `out/features/virtualServer.js` carries a
  second copy of the language client (404.5 KiB duplicated; **~365 KiB** would be saved once the bundle keeps only its own 45 KiB), and the eight diagram pages each bundle
  `src/diagram/*` (**~433 KiB** across the pages). Neither affects start-up, but together they are
  **~800 KiB (21%) of the desktop total**, which is the budget that is at 3836 of 3840.
- Minifier settings have nothing left to give (measured, below). Dropping dependencies has little to
  give. The levers are structural.
- **Proposed targets:** `extension.js` about **700 KiB** (about 28% below today) with a **740 KiB**
  budget; desktop total about **3050 KiB** with a **3200 KiB** budget. Plus a CI check that makes any
  new eager module a visible, reviewed line, so the ceiling stops being hit by accident.
- **Start-up time is not the main prize.** A cold `require()` of the minified core takes about 54 ms
  against a stub host (median of 15 processes), roughly 5 ms per 100 KiB. Shrinking the core by 270 KiB
  is worth about 15 ms of parse time on this machine. The case for the work is budgets, package size
  and the cost of every future feature, not a start-up regression. Activation time still gets measured
  in each slice (see Slices) so we know rather than assume.

## 1. Where the bytes go

Reproduce with `npm run measure:bundle` (add `-- --activation` for the coverage and timing pass,
`--json` to diff two runs, `--without=a.ts,b.ts` to ask what leaves the core if nothing eager imported
those modules).

### 1.1 The desktop bundles

| Bundle | KiB | Share of 3836 |
|---|---:|---:|
| `elk.js` (shared copy of ELK) | 1461.4 | 38.1% |
| `extension.js` | 968.7 | 25.3% |
| `features/virtualServer.js` | 409.5 | 10.7% |
| 14 webview pages (everything else in `out/*.js`) | 754.1 | 19.7% |
| 11 other `features/*.js` | 242.7 | 6.3% |
| **Total** | **3836.3** | |

`elk.js` is 1461 of its 1792 KiB budget, so it has about 330 KiB of slack that is not in use. The ELK
copy is already shared by the pages through `sharedElk` in `build.mjs`.

For orientation, the same files compress to 279 KiB (`extension.js`) and 1132 KiB (all desktop
bundles together) with `gzip -9`; the VSIX is what users download, not the raw total.

### 1.2 `extension.js` by package

| Group | KiB |
|---|---:|
| Our code (`src/`) | 533.0 |
| `vscode-languageclient` | 256.2 |
| `vscode-jsonrpc` | 60.3 |
| `vscode-languageserver-protocol` | 51.1 |
| `vscode-languageserver-types` | 27.5 |
| `semver` | 17.5 |
| `@isaacs/nonrecursive-glob-match` | 11.6 |
| `vscode-languageserver-textdocument`, `brace-expansion`, `balanced-match` | 8.4 |
| Core entry and wrapper | 2.5 |

`semver` is required only by `vscode-languageclient/lib/node/main.js` (version checks). The glob matcher
and `brace-expansion` come in through the client's nested `minimatch` (19.2 KiB), used by
`fileOperations` and `globPattern`. The runtime dependencies in `package.json` are
`vscode-languageclient`, `vscode-languageserver` and `vscode-languageserver-textdocument`; the last two
are used only by the web worker, not by the Node core.

### 1.3 `extension.js`: the largest modules of ours

Minified bytes in the bundle; "idle" is the share of the module that never ran during activation
(section 1.6).

| KiB | Idle | Module | Why it is in the core |
|---:|---:|---|---|
| 21.4 | 98% | `scenarioCore.ts` | Shared with the lazy `scenario` body; eager code reaches it through `edgeCasesCore` and `scenarioPromoteCore` |
| 18.1 | 80% | `scenarioPromoteCore.ts` | `edgeCases.ts` (a provider) |
| 15.2 | 97% | `notebookCore.ts` | The notebook serializer and `lazyFeatures.ts` |
| 14.6 | 89% | `deployReadinessCore.ts` | `deploy.ts` (commands) |
| 14.4 | 80% | `projectTree.ts` | The contributed Project view |
| 12.5 | 85% | `deployPlan.ts` | Four eager importers |
| 10.4 | 69% | `modelDiffCore.ts` | `extension.ts` (`isModelDiffScratch`, `scratchProblems`) |
| 10.0 | 91% | `requestTraceCore.ts` | Six eager importers |
| 9.7 | 97% | `edgeCasesCore.ts` | `edgeCases.ts`, `sendRequest.ts` |
| 9.4 | 97% | `migrationStep.ts` | `projectTree.ts` |
| 9.2 | 85% | `devServer.ts` | Status bar, task provider, five importers |
| 8.6 | 98% | `wireDiffCore.ts` | `modelDiffCore`, `impactView` |
| 8.0 | 79% | `livePanel.ts` | The nine live views (restored panels) |
| 8.0 | 66% | `sendRequest.ts` | `registerSendRequest`, `edgeCases`, `projectTree` |
| 7.9 | 93% | `deploy.ts` | The feature table (`features.ts`) |

### 1.4 What is in the core only because a lazy feature also needs it

The core entry names the 50 `src/` modules that a lazy bundle and the eager code both reach, as
`__bynkCore`, with `import * as` (`coreEntry` in `build.mjs`). The 50 modules are 227.4 KiB in the core.
Measured three ways:

| | KiB |
|---|---:|
| Those modules as the core holds them now (every export kept) | 227.4 |
| What the eager code alone uses (the same modules, tree-shaken, no entry) | 155.4 |
| At least what the eager code or any one lazy feature uses (lower bound on need) | 208.2 |
| The core with the shared entry removed | 890.3 |

So the sharing keeps **72 KiB** of exports that no eager code calls. At most **19 KiB** of that is used
by nobody; at least **53 KiB** is code the lazy bodies call, held in the core because the bodies take
their module instance from it (the 208.2 KiB is a lower bound, since it takes the largest single feature's
need per module, so the dead part can only be smaller). The mechanism is right (one instance of each module's state) but its blanket `import *` is the most
expensive part of it. The standalone sizes show why sharing is worth having: the nine lazy features
built with no sharing total 414 KiB, and with it 232 KiB.

### 1.5 Duplicates

| Where | Duplicated | Cost |
|---|---|---:|
| `virtualServer.js` and `extension.js` | `vscode-languageclient` (243.2), `vscode-jsonrpc` (52.2), `-protocol` (50.5), `-types` (27.5), glob matcher (11.6), 6.7 of our own | **404.5 KiB** |
| Eight diagram pages | `src/diagram/style.ts` (181.5; 8 copies of 26.6), `viewport.ts` (35.9; 7), `structure/draw.ts` (34.3; 5), `structure/layout.ts` (17.4; 5), `interact.ts` (12.3; 8), `export.ts`, `toolbar.ts`, `live.ts` | **~330 KiB** |
| `docview.js` and `explainview.js` | `markdown-it` (50.5), `entities` (23.3), `linkify-it` (11.0), `uc.micro` (5.2) | **~90 KiB** |
| **Pages together** | | **432.7 KiB** |

The cost is every copy but the largest, so it is the bytes that would go if one copy were shared. The
lazy feature bundles duplicate only a few KiB of stubs, so nothing else is duplicated; `web/extension.js`
(441.6 KiB, budget 600) is a separate target and bundles the browser client (244.3 KiB) by design.

### 1.6 What activation needs

`activate()` runs a stub `vscode` host, with V8 precise coverage over an unminified build. Section markers
in esbuild's output give each module's bytes, and the executed fraction is scaled onto the minified
sizes. Caveats: the pass is the same on every machine, because the stub points `bynk.executablePath` at a path that does not exist, so no server is found, resolved or downloaded and the language client is not started, so the client's idle share is
overstated, and a real session runs more than `activate()` does. Module idle shares in section 1.3 come from an earlier run of the same pass and differ by a few points. It is an upper bound on what
start-up needs, not a measurement of a real host.

| Group | Minified KiB | Never ran during activation |
|---|---:|---:|
| `src/` | 532.9 | **442.5** (83%) |
| `vscode-languageclient` | 256.2 | 224.0 |
| `vscode-jsonrpc` | 60.3 | 42.0 |
| `vscode-languageserver-types` | 27.5 | 17.2 |
| the rest | 89.2 | ~37.5 |
| **Total** | **966.1** | **763.2** (79%) |

The timing, in the same stub host: `require()` of the minified `extension.js` has a median of **54 ms**
(range 53 to 70, 15 cold processes) and `activate()` runs in about 15 ms, because nearly everything it
does is registration. Parse cost is therefore roughly proportional to bytes and about 5 ms per 100 KiB;
V8 pre-parses rather than compiles functions that never run, which is why 79% idle is cheaper than 79%
of the time.

### 1.7 What making a module lazy would save, upper bound

`scripts/measure-bundle.mjs` ranks modules by the bytes that only they keep in the core (the module plus
every module only it reaches). The largest, subtree (own):

| Subtree KiB | Module | Contents |
|---:|---|---|
| 37.2 (14.4) | `projectTree.ts` | itself, `migrationStep`, `migrationStepCore`, `migrationShapeCore`, `migrationRenameCore`, `projectCoverageCore` |
| 28.6 (7.9) | `deploy.ts` | `deployReadiness`, `deployReadinessCore`, `workerSizes` family |
| 21.4 | `scenarioCore.ts` | reached through two eager providers |
| 18.1 | `scenarioPromoteCore.ts` | `edgeCases.ts` |
| 15.2 | `notebookCore.ts` | the serializer |
| 13.2 (12.5) | `deployPlan.ts` | |
| 12.0 (8.0) | `sendRequest.ts` | |
| 11.7 (9.2) | `devServer.ts` | |
| 10.7 (6.2) | `impactView.ts` | |
| 10.3 (3.2) | `platformLimits.ts` | |
| 10.0 (3.7) | `agentStateView.ts` | |
| 9.8 (4.8) | `approveRequirements.ts` | |
| 9.8 (6.0) | `debug.ts` | |

These overlap, so they are not added. The `--without` mode counts the union: if nothing eager imported
the modules of a group, the core would shrink by

| Group (module names) | KiB (upper bound) |
|---|---:|
| The #333 list: `projectTree`, `migrationStep`, `devServer`, `sendRequest`, `platformLimits`, `approveRequirements` | 81.1 |
| Deploy family: `deploy`, `deployPlan`, `workerSizes`, `environmentsView`, `migrationsView` | 69.2 |
| Dev, debug and live helpers: `devServer`, `debug`, `sendRequest`, `agentStateView`, `agentInspect`, `platformLimits`, `approveRequirements` | 63.7 |
| Edge-case code actions and what they drag in (`edgeCases`, `edgeCasesCore`, `refinedExplorer`, `scenarioPromoteCore`, with `scenarioCore` behind them) | 61.1 |
| Impact and Query views, `agentStateView` | 32.4 |
| `lmTools`, `renameContract`, `fileDecorations`, `emittedOutput`, `dependencies`, `doctor` | 42.9 |
| **Everything above, together** | **318.2** (70 modules) |

These are upper bounds: a feature's eager shell stays, and a module that is shared with a lazy body stays
too (section 1.4).

## 2. Levers

### 2.1 Eager shells and lazy bodies for the rest of the big features

The mechanism exists (`lazyFeature.ts`, `lazyFeatureCore.ts`, `lazy-features.mjs`) and has done nine
features. Estimate for the remaining groups: **60 to 70% of the upper bound**, since a shell of a
contributed view, a provider or a status item is typically a quarter to a third of the feature's code.
Basis: one data point. The testing split (#353) moved 29 KiB (997.0 to 968.0 KiB) out of a feature
whose shell (controller, profiles, discovery triggers) stayed, but the shell's size was not recorded
separately, so the 60 to 70% is a judgement, to be replaced by measurements as slices land.

| Feature | Upper bound KiB | Estimate KiB | Shell that must stay eager |
|---|---:|---:|---|
| projectTree, migrationStep | 37.2 | 25 to 30 | The `bynk.project` view, its provider registration and badge; the body builds nodes from the model |
| deploy, deployPlan, workers, environments, migrations | 69.2 | 45 to 50 | The `bynk.environments` view, the commands' proxies, the tasks |
| devServer, debug, sendRequest, agentState, platformLimits, approveRequirements | 63.7 | 35 to 45 | Status bar item, task provider, debug adapter factory and configuration provider, the live panels' restore hooks |
| edgeCases, refinedExplorer, scenarioPromoteCore | 61.1 | 35 to 45 | The code-action and hover providers' registration |
| impactView, queryView | 32.4 | 20 to 25 | The two contributed views |
| lmTools, renameContract, fileDecorations, emittedOutput, dependencies, doctor | 42.9 | 20 to 25 | The rename middleware, the file decoration provider, the `lm` tool registrations |
| **Total** | **318.2** | **~180 to 220** | |

### 2.2 The 78 KiB that sharing itself costs

Replace the blanket `import * as mN` in the core entry (`coreEntry` in `build.mjs`) with named
exports of only what the lazy bodies import. The unused exports are then tree-shaken. Two steps:

1. **Named re-exports (mechanical).** Probe each feature build for the names it takes from each shared
   module and generate `export { a, b } from ...`. Saves up to **19 KiB** (the part nobody uses).
2. **Move feature-only exports out of the shared modules (case by case).** Where a shared module's
   exports split cleanly into "eager uses" and "only the lazy body uses" (for example `scenarioCore` as
   `edgeCasesCore` reaches it), put the second half in a module that only the body imports. Saves up to
   **~50 KiB** more.

**Step 1 landed (slice 1).** `scripts/core-exports.mjs` builds each feature as ESM with the shared
modules external, reads the `import { … } from` statements esbuild prints for them, and `coreEntry`
exports those names only, as getters (so a binding a module reassigns stays live). Measured: `extension.js`
969.6 to 958.5 KiB (-11.1 KiB, not the 19 KiB upper bound: the getters cost 5 KiB, and a name any one
feature takes keeps its code). A namespace use, `export *` or a dynamic `import()` of a shared module
exports it whole; a default import is refused. In `--watch`, where the core's
exports are fixed at start-up, each rebuilt feature is probed again and the build fails if it takes a
name the core does not export, so that miss is a build error, not a first-load error. A one-shot build
reads the same sources twice and cannot differ, so it does not re-probe.

Combined, up to **~70 KiB** from the core, with no change to the 50 shared modules' instance identity
(that is what the sharing is for) and no feature duplicated. Risk: a feature that imports a name that
the probe missed fails at its first load. The existing `lazyFeatures` host tests catch that, and the
build check "is in the core bundle" already catches the opposite mistake.

### 2.3 Shared chunks or a shared runtime

**Node (the core and the lazy features).** esbuild's `splitting` needs `format: "esm"`; the extension's
`main` is CommonJS and features are `require`d, so `splitting` does not apply to the existing design.
What we already do is the CommonJS equivalent: a feature's `require("../extension.js").__bynkCore`
is a shared chunk, with the core as the chunk. Hand-built shared chunks stay the way to share between
features: if two or more lazy features need a module the core does not, it goes into one
`out/features/common.js` that the stubs `require` (single instance, no copies). A full ESM move (core and
features as ESM, shared chunks from `splitting`) would give automatic chunking but needs a spike: it
depends on the extension host loading an ESM entry and on `import()` working from a CommonJS stub in
the host version `engines.vscode` allows (`^1.145.0`). I would not make it part of this plan until that is
shown; none of the numbers here depend on it.

**`virtualServer.js` (410 KiB, 404.5 KiB of it duplicated).** The bundle exists because the browser
language client (`vscode-languageclient/browser`, `browser` condition) talks to the wasm worker over
`postMessage`. It duplicates the same `lib/common/*` files the core already holds. Two ways to share:
(a) build the client in `virtualServer.js` from the core's copy: a Node `LanguageClient` takes a
`MessageTransports` as its server options, so the worker's reader and writer can be handed to it. The
build's sharing step refuses packages today, because the core would export one wrapped for ESM
(`__toESM`), which breaks a package whose `module.exports` is a function; `vscode-languageclient`
exports an object, so it could be allowed by name; or (b) a `features/lsp.js` chunk that both load. Either takes `virtualServer.js` to about 45 KiB
(the web build's own `src/` share measures 40.4 KiB). **Saves ~365 KiB of the total, 0 of `extension.js`.**
Needs a spike, since the browser and Node clients differ in transport setup and defaults.

*Done (slice 9, option (a)).* The spike showed it works, and `virtualServer.js` is **9.1 KiB**, not 45:
the web build's 40 KiB share was mostly its own client. The core entry exports `__bynkPackages`
(`vscode-languageclient/node`, named by the bundle's `corePackages` in `server-bundles.mjs`), and the
bundle's build takes the package from there by name; `src/web/wasmClient.ts` is unchanged and still the
web build's client. What differs from the browser client: the Node client has no reader for a worker
thread (two small classes over `AbstractMessageReader` and `AbstractMessageWriter` stand in for
`BrowserMessageReader` and `BrowserMessageWriter`); its constructor checks the host version (the core
already does); `processId` in `initialize` is the extension host's, not `null` (the worker ignores it);
stop and restart look for a child process, and there is none. The common base class means options and
middleware behave alike. A package may be shared by name only if its `module.exports` is an object.

**Webview pages (432.7 KiB duplicated).** Two options, both with the page contract (CSP, nonce, message
checks) unchanged:

- A shared runtime script for `src/diagram/*`, loaded before the page like `elk.js` (the host's
  `vendorScripts` in `livePanel.ts`), with the pages importing it from a global exactly as `sharedElk`
  does. No new moving parts; the pages become 25 to 60 KiB smaller each; saves **~330 KiB** for the
  diagram code plus ~90 KiB for a shared `markdown-it` (`docview` and `explainview`).
- `format: "esm"` with `splitting` and `<script type="module">` for the pages. esbuild would find the
  shared code itself, but the CSP and `asWebviewUri` handling for chunk imports needs changing in every
  host (`webviewHost.ts`, `livePanel.ts`, `modelDiffHtml.ts`, `cliView.ts`).

I recommend the first. Neither affects the activation path. The saving matters for the total budget only.

### 2.4 Dependencies

- **Language client and its stack: 420 KiB, no replacement.** It is required at activation and has no
  lighter alternative that does what we use (`middleware`, dynamic registration, semantic tokens, notebook
  sync). Do not spend effort here.
- **`minimatch` + `@isaacs/nonrecursive-glob-match` + `brace-expansion` + `balanced-match`: ~35 KiB** are in
  the core for the client's file-operation and glob-pattern matching. An esbuild alias to a stub would
  save about 35 KiB but changes the behaviour of the client's `workspace.fileOperations` and relative
  patterns, which we do not use but the library does. Not recommended without a package-level test.
- **`semver` (17.5 KiB)** is used by the Node client entry alone. Same trade-off. Not recommended.
- Dev dependencies (`markdown-it`, `elkjs`) are bundled into pages only; they are already shared or
  single-use apart from the `markdown-it` duplicate above.

So the dependency lever is worth about 0 to 50 KiB at real risk. It stays off the plan.

### 2.5 Minifier and tree-shaking settings

Measured by building the core entry (890.3 KiB) with each option on and off:

| Setting | Result |
|---|---|
| `legalComments: "none"` | 0 KiB: the bundle holds no legal comments |
| `target` `node18` to `node22` or `es2022` | 0 KiB |
| `drop: ["console"]` | 0 KiB: nothing logs through `console` |
| `minifyIdentifiers: false` | 0 KiB: identifiers are not what is large |
| `keepNames: true` | +49.0 KiB: do not turn this on |

`minify` is already `true`, `treeShaking` is the default for a bundle, and there are no source maps in
the shipped build. The only tree-shaking loss that matters is the one in section 2.2. Settings are not a
lever, and the per-module allowances in section 4 would catch `keepNames` if it were ever added.

### 2.6 Webview bundles and on-demand server bundles

- Pages are already small apart from the duplicates in 2.3; the largest is `docview.js` at 101.5 KiB,
  half of it `markdown-it`.
- `elk.js` at 1461 KiB is 38% of the total and is shared once. Its budget has 330 KiB of slack that
  should be tightened when the budgets are reset (section 4).
- The on-demand bundles (`lmBook` 7.0 KiB, `lmArchitecture` 3.3 KiB) are fine as they are. The pattern
  is the right one for a feature with no command to proxy and should be the template for new tools.

## 3. Target architecture

### What stays eager

Only what VS Code asks for at activation, and only as a shell:

1. **The language client** and the code that starts it (`server.ts`, the status bar items, `startServer`).
2. **Command proxies** for every command id in `package.json`, so a command invoked before its body has
   loaded loads it and replays (this is `lazyFeature`; commands that only forward are free).
3. **Context keys** (`bynk.hasProject` and others), because `when` clauses read them from the start.
4. **Contributed views' shells**: `registerTreeDataProvider`/`createTreeView` with a provider whose first
   call into the model loads the body. A view in a closed container never asks, so the body stays
   unloaded; a view restored visible loads it at start-up, as today.
5. **Providers VS Code asks for without a command** (code actions, code lenses, hover, rename middleware,
   file decorations, task and debug providers, the notebook serializer): registered as shells that load
   the body on first call, or on the first matching document, as `scenario` does.
6. **A webview panel's restore hook** (`registerWebviewPanelSerializer`): registered eagerly, loads the
   body when VS Code restores the panel (`onWebviewPanel:` activation events are already declared).
7. **Status bar items that must exist before use**, kept to the item and its click command.

Everything else is a body: the model reading, rendering, hosts, runners, parsers, formatters, and the
`…Core.ts` logic behind them, in `out/features/<name>.js`, loaded with `require` on first use.

### The rule every new feature follows

> A new feature is lazy by default. Its `register…` function lives in its own module and is reached only
> through `lazyFeature` (a stub in `lazyFeatures.ts`, its commands in `LAZY_COMMANDS`, an entry in
> `lazy-features.mjs`, a budget in `check-bundle.mjs`). Eager code may import it with `import type` and
> nothing else; the build already refuses a value import (`is in the core bundle`).
>
> A feature may keep a shell eager only for the seven reasons in the list above, and the shell
> imports nothing from the body except types. Logic the shell and the body both need goes in a small
> `…ShellCore.ts`, not in the body's `…Core.ts`. If a shell has to import a large `…Core.ts` to answer
> VS Code, the answer is to split the module, not to raise the budget.
>
> A feature with no command to proxy (a language model tool, a service) is an on-demand bundle
> (`server-bundles.mjs`), required where it is used.

Two lazy bodies that share a module the core does not use (the plan runner's queue, which every plan
and revert dry run goes through, is the case) would each bundle a copy, and a copy of state is a bug.
`coreKeeps` in `scripts/lazy-features.mjs` lists such modules: the build counts them as the core's, so
the bodies take one instance from it (slice 3 keeps `deployPlan`, `planRunner`, `pickEnvironment`,
`planQueueCore` and `ledgerDriftCore` this way). Keep the list short; each entry is bytes in `extension.js`.

This is what `.github/review-guidelines.md` should say under "pure logic in a `…Core.ts` module": a
feature PR whose diff adds a module to the core says why.

## 4. Budget policy

### Targets

Proposed, to be confirmed after the slices have landed and been measured (section 5):

| Bundle | Today | Target | Budget | Headroom over target |
|---|---:|---:|---:|---|
| `extension.js` | 663.5 | ~700 | 697 | the measurement plus 5% (slice 11) |
| Desktop total | 3091.1 | ~3050 | 3246 | the measurement plus 5%; the target was not reached (slice 11 note) |
| `elk.js` | 1461.4 | 1461 | 1535 | 5% |
| `features/virtualServer.js` | 9.3 | ~45 | 10 | 5% |

Basis for `extension.js`: 968.7 minus about 70 (2.2), minus 180 to 220 (2.1) is 680 to 720.
For the total: 3836 minus about 365 (virtualServer), minus 330 to 430 (pages), plus about 100 for the
per-feature module overhead and the duplicates a split introduces.

### The rules

1. **A feature PR does not raise a budget.** The only budgets a feature PR touches are its own feature
   bundle's (new, or its existing one). A PR that cannot fit in the headroom says so, and a separate
   PR (with the maintainer's approval) raises the budget, with the measurement.
2. **A raise of `extension.js` is acceptable only** for code that is genuinely activation-bound (section 3,
   items 1 to 7), with the shell's size in the PR description, and only up to the target plus its
   headroom. Past that, the PR splits something first.
3. **The headroom is the working space, not a reserve to spend**: when a PR lands under the target,
   the budget moves down to the new measurement plus the 5% rule, in the same PR, so the slack does not
   accumulate for the next feature to consume.
4. **The raise history in `check-bundle.mjs` is replaced** by one line per budget: its target, its
   measurement and the date. The roughly 40 lines of "was X, now Y" comments are the record of the problem, and
   git has them.

### A CI check against eager creep

Size budgets let a raise through by editing a number. The check below makes a new eager module a diff
a reviewer has to look at:

- `scripts/build.mjs` always writes `.bundle-meta/extension.json` (the core's module list with bytes;
  git-ignored and not shipped, since `.vscodeignore` and `--package` already refuse stray files under
  `out/`).
- `scripts/eager-modules.json` is committed: each `src/` module allowed in the core, with its byte
  budget (current measurement rounded up to 1 KiB) and a one-line reason (`"contributed view shell"`).
- `check-bundle.mjs` fails when the core holds a module not in the file ("new eager module
  `src/foo.ts` (N KiB): put it behind `lazyFeature`, or add it to `scripts/eager-modules.json` with the
  reason"), when a listed module grows past its allowance, or when the allowances add up to more than
  the budget. A build option that inflates every module, such as `keepNames` (+49 KiB measured), trips it too.
- The file is seeded with today's 162 modules and a reason of `"legacy: to be split (#333)"` for
  everything in the plan's slices; each slice removes its entries. After the plan, the file lists only
  shells, and a new line in it is a reviewable event.
- In CI, `node scripts/measure-bundle.mjs --activation` runs after the build and its summary goes to the
  job log (informational: timing is noisy on shared runners, so it does not fail the build; the bytes
  and the module list do).

## 5. Slices

Ordered by risk and by what each unlocks. Each is one PR; each ends with
`node scripts/measure-bundle.mjs --activation` before and after, in the PR description. "Needs a host"
means the integration suite (`npm test`, VS Code 1.145 under xvfb) as well as the unit tests.

| # | Slice | Saves (`extension.js`) | Saves (total) | Risk | Verification |
|---|---|---:|---:|---|---|
| 0 | **Guard rails**: build writes `.bundle-meta`, `eager-modules.json` seeded, `check-bundle.mjs` check, `measure-bundle.mjs` in CI (informational), activation timing line (below), budget policy in `check-bundle.mjs` | 0 | 0 | None to users; adds a CI failure mode for new eager modules | The check fails on a deliberately added eager import (a test in `scripts/`); unit tests unchanged |
| 1 | **Named exports** for the shared core (2.2, step 1) | up to 19 | up to 19 | Low: a missed name fails a lazy body's first load | `lazyFeatures` unit tests; `lazy.first_use` and `lazy_features` host tests; build check |
| 2 | **Project tree and the migration step** (37.2 upper) | 25 to 30 | same | **Medium**: `bynk.project` is a contributed view VS Code restores; the badge, the `when` clauses on its menus and the migrations rows read its state | Host tests for the view: restored visible and restored hidden; the body does not load until `getChildren` is first called (new `bynk._lazyFeatures` assertion); `lazy.first_use` |
| 3 | **Deploy, environments, migrations view, worker sizes** (69.2 upper) | 45 to 50 | same | Medium: the `bynk.environments` view, tasks that report to the approvals, `deployPlan` has four eager importers | Same view assertions; deploy and environments unit tests; `check:contract` |
| 4 | **Dev server, debug, send request, agent state, platform limits, approvals** (63.7 upper). **Done:** `extension.js` 879.8 to 824.6 KiB (55.2 KiB); five bodies, `devServer.js` 17.0 KiB and `debug.js` 11.2, `livePanels.js` 18.8 (Send Request and the agent state view), `platformLimits.js` 11.7, `approvals.js` 10.9; desktop total 3048.3 to 3062.8 KiB (the stubs and the bodies' own overhead) | 35 to 45 | same | **High**: a status bar item, a task provider, a debug adapter factory and configuration provider, and `LivePanel` restores; other eager modules import their exports | Host tests that start the dev server and a debug session from a cold window; a restored `bynkSendRequest` and `bynkAgentState` panel |
| 5 | **Edge-case providers and scenario code** (61.1 upper): shell for the code actions and hover, body for `scenarioPromoteCore` and `edgeCasesCore`. **Done, in part:** `extension.js` 824.6 to 804.4 KiB (20.2 KiB); two bodies, `edgeCases.js` 16.2 KiB and `refinedExplorer.js` 7.3; desktop total 3062.8 to 3066.4 KiB. There was no code-action or hover provider to shell: the Edge cases lens is eager and loads nothing (`edgeCasesShell.ts`), the scenario code actions were already in the lazy scenario body, and the hover capability and link trust stay in `refinedExplorerShell.ts`. `scenarioCore` and `scenarioPromoteCore` are `coreKeeps` (39 KiB stay in the core): the scenario, notebook and edge-case bodies each use them, and a copy in each takes `scenario.js` (32 KiB budget) and `notebook.js` (52) over budget. About 28 KiB more can leave the core by moving the scenario-only parts into `scenario.js`, which needs its budget raised: slice 8 (maintainer, 8 December 2026) | 35 to 45 | same | Medium: providers fire on a document open; the first request waits for the load | Host tests with a `.bynk` document open at activation; the scenario tests |
| 6 | **Impact and Query views** (32.4 upper). **Done:** `extension.js` 804.4 to 782.9 KiB (21.5 KiB); one body, `queryImpact.js` 24.5 KiB (both views: Impact's rows open their source through `bynk.query.open` and both draw with `treeNodes.ts`, so two bodies would bundle those twice); desktop total 3066.4 to 3069.4 KiB. `wireDiffCore` is `coreKeeps` (stateless, 8.5 KiB): `modelDiffCore`, which stays in the core for the scratch problems, reaches it, and a copy in the Impact body is 2.6 KiB | 20 to 25 | same | Medium: two contributed views, as slice 2 | As slice 2 |
| 7 | **The remainder**: `lmTools`, rename middleware, file decorations, emitted output, dependencies, doctor (42.9 upper). **Done:** `extension.js` 782.9 to 738.2 KiB (44.7 KiB, above the estimate because the rename middleware's three modules, the doctor's report and the Book-search and emitted-output modules all left); six bodies, `renameContract.js` 17.5 KiB, `lmTools.js` 9.0, `doctor.js` 8.6, `fileDecorations.js` 8.5, `emittedOutput.js` 8.3, `dependencies.js` 7.6; desktop total 3069.4 to 3087.0 KiB. One body each: the rename middleware and the decorations are providers asked at different times from the commands, and a Doctor run should not parse the dependencies. The rename shell forwards an ordinary rename after one pass over the server's edit (the body's own line prefilter, shared as `renameContractShellCore`); the decorations load at the first request VS Code makes (the Explorer's first paint), since a badge needs the scan and a generated client can be at any path. `dependenciesLoad` and `fieldReplacesInsertCore` are `coreKeeps` (3.2 KiB together) | 20 to 25 | same | Medium: the rename middleware is on the client's request path, so the shell must forward without loading anything | The contract-aware rename tests; the language model tool tests |
| 8 | **Move feature-only exports out of shared modules** (2.2, step 2). **Done:** `extension.js` 738.7 to 703.6 KiB (35.1 KiB); desktop total 3087.4 to 3087.1 KiB (the code moved, none duplicated). `scenarioCore` 20.8 to 1.8 KiB and `scenarioPromoteCore` 17.8 to 6.5 KiB stay for the notebook and Generate Edge Cases; parsing, checking and running a scenario (`scenarioRunCore`) and promoting one (`scenarioTestCore`) are in `scenario.js` alone (31.3 to 61.7 KiB, budget raised). Three small moves that fit their bodies: `testStreamReader` (testing), `tailSamplingReadCore` (production watch), `projectModelBuild` (Project view). Left in the core because the body would pass its budget: `notebookCore` (8.7 KiB, notebook), `modelDiffCore` (8.9, modelDiff), `migrationsCore` (2.9, deploy), `workerSizeCore` (2.3, deploy: 56.04 KiB against 56), `lmRender` (2.7, lmTools), `sendRequestCore` (3.2, livePanels), `dependenciesCore` (3.2, dependencies): about 32 KiB for slice 11 to take once the budgets are reset | up to 50 | up to 50 | Low per module, but reaches across features | Build check; every lazy feature's first-use test |
| 9 | **`virtualServer.js` shares the client** (2.3) | 0 | **~365** | Medium: browser and Node clients differ; only runs for virtual folders | The virtual workspace host tests, the worker test (`test:worker`), the web smoke tests; a spike PR first |
| 10 | **A shared runtime for the diagram pages** and a shared `markdown-it` (2.3). **Done:** desktop total 3836.3 to 3443.2 KiB (about 393 KiB); `runtime-diagram.js` 71.1 KiB, `runtime-markdown.js` 97.3 KiB. `src/webview/live.ts` stays in the pages (10.5 KiB a page, but sharing it would make five pages that draw nothing load the engine). | 0 | **~330 to 430** | Medium: every page's first paint depends on a script load order | The webview tests, every page opened in the host; CSP unchanged (the shared script is under `localResourceRoots` like `elk.js`) |
| 11 | **Reset the budgets** to the measurements plus the policy's headroom, replace the comment history. **Done (9 December 2026):** `extension.js` 703.6 to 663.5 KiB (40.1 KiB), desktop total 3087.1 to 3091.1 KiB (the moved code is copied where a second body uses it). Four of slice 8's seven modules left the core by splitting off the part eager code reads: `notebookCore` (file format and serializer stay, `notebookFileCore`), `modelDiffCore` (scratch checkout rule and `scratchProblems` stay, `modelDiffScratchCore`), `migrationsCore` (the status document stays, `migrationsStatusCore`), `dependenciesCore` (`parseDeps` and `compareVersions` stay, `dependenciesDepsCore`); `wireDiffCore` left `coreKeeps` since its reason was `modelDiffCore`. Not moved: `workerSizeCore` (the status bar item and `deployPlan` read most of it), `lmRender` (also used by `lmArchitecture.js` and the web build), `sendRequestCore` (the scenario body uses `devTarget` too). Our own code duplicated across the Node bundles is 18.8 KiB (10.5 before; `notebookCore` 4.3 in `edgeCases` and `notebook`, `wireDiffCore` 2.5, `migrationsCore` 1.5 across five bodies (deploy, deployment diagram, Project view, revert, scenario), `cliView` 2.1, `revertCore` 1.9, `richDiagnostics` 1.7, `testTargetPicker` 1.3, `dirtyBuffers` 1.0, `promoteCheck` 1.0, `testTargets` 0.6), left as it is: putting a module in `coreKeeps` moves its bytes into the core (nothing saved for two bodies) and the total is under 0.2% of it. Every budget is its measurement plus 5% rounded up (the maintainer approved the raises on 9 December 2026; `bynk_wasm_bg.wasm` stays at 25 MiB, an upstream artefact), one comment line each, and the `eager-modules.json` allowances are rounded the same way | | | None | `check-bundle.mjs` passes at the new numbers |

Slices 2 to 8 are independent of 9 and 10, and 9 and 10 only touch the total. **Slices 9 and 10 run in
parallel with slices 1 to 8** (agreed, section 7), in their own lanes, since their files do not overlap (slices 2, 3 and 4 touch `features.ts` and `extension.ts`, which is
where the conflicts will be).

**Spike (separate, non-blocking): ESM core and features.** Whether the extension host loads an ESM
entry and whether `import()` works from a CommonJS stub on `engines.vscode` `^1.145.0` (2.3). It has no
slice number because no slice waits for it; its result is a note, and only a later proposal would change
the architecture.

**Activation time** is measured with three instruments, so no slice is judged on bytes alone:

1. `scripts/measure-bundle.mjs --activation`: cold `require()` of the minified core, median of 15, and
   the V8 coverage numbers above. Quick, stable to a few milliseconds, but a stub host.
2. In the host: slice 0 records `performance.now()` around `activate()` and logs `activated in N ms`
   to the Bynk LSP output channel, with the value exposed to the integration suite as a test seam
   (`bynk._activationTiming`, not contributed). A host test asserts a generous ceiling (for example
   1500 ms on CI) to catch a large regression, not to measure.
3. By hand, once per slice 2 to 8: `Developer: Show Running Extensions`, "Activation Time" for Bynk,
   before and after, on a project open with the Project view visible and again with it hidden. The
   numbers go in the PR.

## 6. Risks

- **Contributed views restored at start-up.** VS Code reads `contributes.views` and activates the
  extension on `onView:` implicitly (the extension is already active for any `.bynk` or `bynk.toml`
  workspace), and calls `getChildren` for a view that is visible. A shell that loads its body on first
  `getChildren` is lazy only for a view whose container is closed; for a visible one it moves the load
  from `activate()` to the first view paint, still before the user acts. That is not worse than today,
  and it needs to be said in each PR, not assumed. Badges and descriptions that the shell sets
  without the body (such as the pending-approvals badge) must have a no-body path.
- **`when` clauses and context keys.** `package.json` is not touched by any slice. A `when` clause that
  reads a key the body sets would be wrong until the body loads: keys stay in the shell (rule 3).
- **Commands invoked before the body loads.** `lazyFeature` handles this (replay, one in-flight load,
  failure leaves the proxies and shows an error). The risk is the other kind: a command id registered
  by the body that is not in `LAZY_COMMANDS`. `lazyFeatures.unit.test.ts` holds the list against the
  source; extend it to every slice.
- **Test seams and exports others read.** The eager modules that import a feature's exports
  (`devServer`'s state, `sendRequest`'s panel, `platformLimits`) are why #326 stopped short. Slice 4
  has to invert those reads (a getter on the shell, filled in when the body loads) or move the state
  into the shell. This is the hardest part of the plan, and the reason slice 4 is last of the large ones.
- **Module identity.** A module with state loaded twice (a copy in the body, one in the core) gives two
  `scratchProblems`. The build's "shared with the core" step prevents this for `src/`; slice 1's
  named exports must keep it, and its probe must treat a re-export of a stateful module as shared.
- **The web build.** `src/web/extension.ts` is a separate entry (441.6 KiB, budget 600) bundling 17
  shared `src/` modules. It must not import `lazyFeature.ts` (it `require`s `out/features/`, which a
  browser has no filesystem for), so no slice may make a module the web build shares import
  `lazyFeature`. `check-bundle.mjs --web` already asserts the web bundle requires only `vscode`; slice 0
  adds the list of those 17 modules to it. Slices that touch `virtualServer` (9) run the web smoke tests
  and `test:worker`.
- **Integration tests need a host.** Slices 2 to 7 change when code loads, which only a host shows
  (`npm test`, xvfb, VS Code 1.145). CI runs them; a lane without a display cannot, so each slice's PR
  waits for the `integration` job and lists the tests that cover the shell.
- **The language client is not lazy.** Anyone expecting the core to reach 500 KiB will be disappointed:
  420 KiB of it is the client. The target of 700 KiB is the reachable one.
- **Estimates.** Section 2.1's savings are 60 to 70% of the measured upper bounds, from one data point
  (testing). They will be replaced by measurements as slices land, and the targets in section 4 are
  reviewed after slice 4, when about half of it is known.

## 7. Decisions (8 December 2026)

1. Targets and policy in section 4: agreed (`extension.js` 700 KiB target and 740 KiB budget; desktop
   total 3050 KiB target and 3200 KiB budget).
2. The eager-module allowlist CI check: agreed.
3. The order of slices 0 to 11: agreed. Slices 9 and 10 run in parallel with slices 1 to 8, not after them.
4. Slice 10: the shared runtime script, not ESM pages with `splitting`.
5. The ESM spike on the core and features (2.3): agreed. It stays a spike, and nothing in the plan
   depends on it.
