# ESM spike: can the core and the lazy features be ES modules?

Status: **spike result** (#333; the spike in section 2.3 of `bundle-architecture.md`, asked for on 8 December
2026). It is findings, not a migration, and nothing in the bundle plan depends on it. No file under `src/`,
`scripts/` or `package.json` changed: the spike tooling is in `docs/design/esm-spike/` (outside the VSIX, as
`docs/**` is in `.vscodeignore`) and rewrites `lazyFeature.ts` in memory while it builds.

Everything below was run, not read: a real VS Code **1.145.0** (the `engines.vscode` floor; its extension host
reports Node 24.22.1 and Electron 43.8.3) under xvfb, on the code at `83a278d` (bynk pin v0.915.0), esbuild
0.28, on 8 December 2026. KiB are 1024 bytes of minified output.

## Answer

| Question | Result |
|---|---|
| 1. Does the host load `main` as ESM on `^1.145.0`? | **Yes**, as `"type": "module"` with `.js`, or as `.mjs` with no `type`. `vscode` must be imported as a namespace or by name, not by default. |
| 2. Does `import()` work? | **Yes**, from the ESM core to features, and from a CommonJS stub to an ESM core. |
| 3. `format: "esm"` and `splitting` | Builds and runs. 28 chunks; **964.5 KiB loaded at activation (today 968.7)**; module identity holds, by construction. |
| 4. What breaks | Nothing in the host. The build, `lazyFeature.ts`, `check-bundle.mjs` and `measure-bundle.mjs` need real work (section 4). |
| 5. Recommendation | **Adopt later, not now**: after slice 8, if the shared-chunk list is still the maintenance cost. About **5 to 8 working days**. |

## 1. Loading `main` as ESM (probes, `probes/`)

Six tiny extensions, one run, `probes/run-probes.cjs`:

| Probe | Shape | Result |
|---|---|---|
| a | `"type": "module"`, `main: ./ext.js`, `import * as vscode from "vscode"` | activates; `require` is undefined in it, `import.meta.url` is the file |
| b | `main: ./ext.mjs`, no `type`, `import * as vscode` | activates |
| c | `main: ./ext.mjs`, `import vscode, { commands } from "vscode"` | **fails**: `The requested module 'vscode' does not provide an export named 'default'` |
| d | CommonJS stub (`.js`) that `await import("./core.mjs")`; the core `import()`s `lazy.mjs` | activates, all three load |
| e | CommonJS that `require()`s an `.mjs` | works (Node's `require(esm)`, Node 24 in this host) |
| f | ESM core and ESM "feature" sharing `state.mjs` and `vscode` | one instance of each: the feature reads the core's state, and `vscode` is the same object |

So `import * as vscode from "vscode"` and named imports work, which is what every `src/` file already writes
(no `import vscode from` anywhere). Only 1.145.0 was run; it is the floor, so newer hosts are the same or
better, but the claim is for that version.

## 2. `import()` and the CommonJS stub

Both work in the real extension, not only in probes. `build-esm.mjs --entry=cjs-stub` makes `main` a
`stub.cjs` that `import()`s `extension.js`; it activated and loaded `testing`, `scenario` and `notebook` on
first use, the same as the baseline. A stub is therefore a fallback if a future host regressed ESM `main`, but
it buys nothing otherwise: `splitting` needs the **whole** build to be ESM, so the core cannot stay CommonJS
and also share chunks with the features.

`LazyFeature.load` is already `await`ed (`lazyFeatureCore.ts`), so `import()` fits it. The five synchronous
`requireFeature` callers (the chat handler, three in `lmTools.ts`, `virtualServer.ts`) are the awkward part
(section 4).

## 3. Build, chunk graph, sizes, identity

`node docs/design/esm-spike/build-esm.mjs --stage <dir>`: one esbuild call, `format: "esm"`,
`splitting: true`, entries `src/extension.ts` and the nine lazy features, `chunkNames: "chunks/[name]-[hash]"`,
`.js` plus `"type": "module"`. `virtualServer` stays a separate build (the browser language client is a
different set of files, so no chunk is shared with the core).

Needed to make it run: a banner in **every output file** giving `require`, `__filename` and `__dirname`
(`createRequire(import.meta.url)`), because the bundled CommonJS packages (`vscode-languageclient`,
`vscode-jsonrpc`, `semver`) call `require("child_process")` and similar. Without it the extension fails at
activation: `Dynamic require of "child_process" is not supported`. The banner costs about 0.35 KiB a file
(about 8 KiB at activation). esbuild's `inject` does not replace it: it does not reach esbuild's own
`__require` helper, and that build fails the same way.

### Chunk graph

28 chunks, plus the 654.7 KiB core file and nine feature files:

- **23 chunks (309.8 KiB) are reached statically from the core**, so they load at activation. Each is used
  by the core and at least one lazy feature; none is core-only. That is the old `__bynkCore` set (227 KiB of
  our own modules plus the shared packages), cut by esbuild into one chunk per distinct set of users.
- **5 chunks (15.6 KiB) are reached by lazy features only** (`revertCore`, `deploymentOverlayCore`,
  `testTargetPicker`, `promoteCheck`, `richDiagnostics`): modules two or more features share that the core
  does not hold. Today each feature carries its own copy; this is the `features/common.js` the plan
  sketches (2.3), found by the build. A module leaves the core's closure the moment slices 2 to 7 stop eager
  code importing it, with no list to edit.
- The largest chunks: `requestTraceCore` (13 modules, 40.4 KiB, 9 entries), `deployReadinessCore` (7,
  39.8), `scenarioCore` (3, 39.1; core, scenario, notebook), `deployPlan` (7, 30.8), `edgeCasesCore` (5, 25.9).

### Sizes against today

| | Today (`main`) | ESM, splitting | ESM, no banner |
|---|---:|---:|---:|
| Loaded at activation | 968.7 | **964.5** (core 654.7 + 23 chunks) | 956.5 |
| All Node bundles on disk | 1620.9 | 1597.3 | 1583.6 |
| Same build with `splitting: false` | | 1722.7 total, 890.6 loaded | |

The activation figure barely moves because the shared modules are still shared by a core that loads them:
splitting keeps an export that any entry uses, so it recovers about 12 KiB of the 19 KiB the plan's lower
bound allows (1.4, 2.2), not the 72 KiB. The same saving is available from slice 1 (named exports) without
changing the build. The `splitting: false` row is the point of the existing design: 69 `src/` modules would
sit in more than one file.

Features, today to ESM (own file plus any chunk the core does not already load; the lazy-only chunks count
for each feature that uses them, so the column does not sum): `scenario` 30.9 to 30.1, `testing` 32.6 to
30.9, `notebook` 48.1 to 46.6, `modelDiff` 20.0 to 18.2, `revert` 12.5 to 11.5, `chatParticipant` 18.3 to
17.8, `deploymentDiagram` 29.5 to 31.9, `productionWatch` 37.6 to 40.1, `openapi` 2.9 to 2.4, `lmBook` 7.0 to
6.8, `lmArchitecture` 3.3 to 2.9, `virtualServer` 409.5 to 410.4 (separate build; 365 KiB of duplicate
stays until slice 9).

### Module identity

The `__bynkCore` design guarantees one instance of each shared module. With ESM it holds **by construction**:
across the core and the nine features, **0 of 216 `src/` modules appear in more than one output file** (the
build prints this). The host agreed: a feature's `import()` and the core share the one instance (probe f),
and `import()` and `require(esm)` of the same file return the same namespace (checked in Node 22). The
`fromCore` plugin, `coreEntry` and the `import *` of 50 modules go away.

### Activation time

Median of five fresh hosts, `activate()` timed by a runner (`host-run.cjs`; no server starts, `activationEvents`
removed so the first activation is the timed one): **CommonJS 295 ms** (207 to 355), **ESM 338 ms** (277 to
399). The ranges overlap, so this does not show a regression, but 23 extra files to resolve and read is the
plausible cost and it cannot be ruled out. The plan's instrument 2 (an in-host timing seam) would settle it.

Behaviour in the host matched the baseline in every variant: 158 `bynk.*` commands, no lazy feature loaded
after activation, `testing` after `bynk._watchTests`, `scenario` after a `.bynk-http` opens, `notebook` after
a `.bynknb` opens.

## 4. What breaks

| Area | Finding |
|---|---|
| **Unit tests** | None of them load the bundle: `tsconfig.test.json` compiles a `src` subset to CommonJS for mocha. One test asserts `manifest.main === "./out/extension.js"` (`web-manifest.unit.test.ts:57`). `import.meta` cannot be used in that subset (`module: commonjs`), so the ESM-only parts must stay in the build, not in `src/`. |
| **Host tests** | `runTest.ts` follows `main`, so they load the ESM extension unchanged. `lazy.first_use.test.ts:74-76` reads `out/extension.js` and `out/features/testing.js` by name, so `.mjs` needs an edit. **`npm test` itself was not run** (it fetches a bynk toolchain); `host-run.cjs` ran the real extension in 1.145.0 instead. |
| **Web build and tests** | `build-web.mjs` writes `out/web/` and never reads `out/extension.js`; `@vscode/test-web` runs that. Unaffected by a `main` change. Not run here (it needs the wasm fetch). |
| **`lazyFeature.ts`** | `require(path.join(__dirname, "features", …))` has no ESM equivalent: `__dirname` would be the chunk's folder, not the core's, so the path must come from the extension (`context.extensionUri`; the spike used `extensions.getExtension(…).extensionPath`). `load` becomes `import()`. The five synchronous `requireFeature` callers can stay synchronous through `createRequire(…)` and `require(esm)`, which works on this host's Node 24 and needs Node 22.12 or later. **A retry semantic is lost**: `LazyFeature` retries a failed load on the next trigger, which a failed `require` allows (checked: the second attempt succeeds) but a failed `import()` does not, because ESM caches an evaluation error. A missing file still retries; a feature that throws while evaluating stays failed until reload. |
| **`package.json` `type`** | `"type": "module"` at the repo root would make Node treat the CommonJS test output (`out/test/*.js`) as ES modules. Use `.mjs` (probe b, and `--ext=mjs` for the real extension, which activated), or an ESM `out/` folder with its own `package.json`. |
| **`scripts/build.mjs`** | `sharedWithCore`, `coreEntry`, `fromCore` (about 80 lines) are replaced by one `splitting` call. The check "`<entry>` is in the core bundle" has to be rebuilt from the metafile (the spike does: the static `import` closure of the core must not contain a feature's entry module). `--watch` with `splitting` and source maps was not tried. |
| **`scripts/check-bundle.mjs`** | Run unmodified over the staged `out/`, it **passes** ("Bundle OK", 3487 KiB, 28 files), which is the problem: it opens only `extension.js` and `features/<name>.js`, so an unresolved `require` in a chunk is not seen, and the per-file budgets see a 654.7 KiB core (budget 970) and feature files without their shared chunks. Budgets must become budgets on a *closure* (the core plus every chunk it reaches), and the plan's eager-module allowlist must be fed from the metafile. |
| **`scripts/measure-bundle.mjs`** | Takes one metafile per output file and names the shared set through `__bynkCore`. It would need to read a chunked build as a graph. Not run against ESM. |
| **Packaging (`vsce`)** | Works: `vsce package` of the staged extension succeeded, 41 files under `out/{extension,chunks,features}` against 13 today, VSIX 1,275,516 bytes against 1,265,916 (+9.4 KiB), with a stand-in for the web entry. `.vscodeignore` needs no change. |
| **Elsewhere** | Webview pages stay `iife`. `virtualServerWorker.ts` is built by `build-web.mjs` and unaffected. Stack traces and the retry message now say `ERR_MODULE_NOT_FOUND` and `Cannot find module … imported from`; `lazyFailureMessage` shows the message, so wording changes. |

## 5. Recommendation: adopt later

**Not now.** The change is feasible and the extension host is not the obstacle, but today it buys little and
touches the files every slice in the plan edits:

- The bytes are 4 KiB at activation (12 without banners), the same order as slice 1, which needs no new
  build. The saving that is only ESM's is the 15.6 KiB of lazy-only chunks and no hand list of shared
  modules.
- The build, both scripts and the budgets are the plan's measuring instruments, and slices 0 to 8 depend on
  them being stable. Changing the build under them adds risk to every slice's before-and-after numbers.
- Activation cost is unmeasured and may be worse (23 files), against a plan whose point is activation weight.

**Adopt after slice 8**, when the core is near 700 KiB, if the maintenance of the shared list is still a cost:
`features/common.js` by hand, the `__bynkCore` entry and its probe, and the "is in the core" check. Revisit
sooner if a second hand-built shared chunk is wanted, or if the host drops CommonJS `main`. In both cases
start from `.mjs` and `createRequire`, not from the stub.

### Effort

About **5 to 8 working days** for one person, including review, about a third of it the budget work:

| Piece | Days |
|---|---:|
| `build.mjs`: `splitting`, banner, metafile-based "feature is in the core" check, `--watch` | 1 to 1.5 |
| `lazyFeature.ts`: extension path, `import()`, the five sync callers, the lost retry (re-arm by loading again, or accept) | 0.5 to 1 |
| `check-bundle.mjs`: closure budgets, chunk scanning, the allowlist from the metafile | 1 to 2 |
| `measure-bundle.mjs`: graph-aware accounting | 1 to 2 |
| Tests: names in `lazy.first_use`, a chunk-load host test, a first-use failure test; a full `npm test` and `test:web` | 1 to 1.5 |
| The in-host activation measurement, and a decision on the 23 files (fewer chunks via `chunkNames` or merging) | 0.5 to 1 |

Open risks the spike did not close: `npm test` and `test:web` on an ESM build, `--watch`, source maps across
chunks, and the activation-time question.

## Reproducing

```bash
npm ci && npm run build            # the baseline `out/` (the staged CommonJS copy uses it)
export VSC_CACHE=/tmp/vsc-cache    # where test-electron keeps VS Code 1.145.0
xvfb-run -a node docs/design/esm-spike/probes/run-probes.cjs 1.145.0 /tmp/probes   # section 1
node docs/design/esm-spike/build-esm.mjs --stage /tmp/stage-esm                    # section 3 (report on stdout)
node docs/design/esm-spike/stage-baseline.mjs --stage /tmp/stage-cjs
xvfb-run -a node docs/design/esm-spike/host-run.cjs 1.145.0 /tmp/stage-esm /tmp/run-esm   # sections 2 and 3
```

`build-esm.mjs` takes `--ext=mjs`, `--entry=cjs-stub`, `--no-banner`, `--inject` and `--no-split`, which are
the variants quoted above. `host-run.cjs` rewrites the staged `package.json` (it clears `activationEvents`).
