// The features built as their own bundles under `out/features/` and loaded on
// first use (#326). `src/lazyFeatures.ts` has the stub for each; the entry is
// the module that holds the feature's `register…` function. A new entry needs
// a stub there and a budget in `check-bundle.mjs`.
// Modules the core keeps for the lazy bodies to share (#333, slice 3). `scripts/build.mjs` counts a module
// as the core's when `src/extension.ts` reaches it, and a lazy body then takes its instance from the core
// instead of bundling a copy. A module that only lazy bodies import (the plan runner's queue, which every
// plan and revert dry run goes through, or the parsers three bodies share) would be a copy in each body,
// and a copy of state is a bug (two plans overlapping). List it here and the core holds one instance,
// exporting only the names the bodies take (as for any shared module). Keep this short: each entry is
// bytes in `extension.js` that the lazy bodies need.
export const coreKeeps = [
  // `bynk deps` and its cache (#333, slice 7): the Project view (`projectTree`) and the upgrade lenses (`dependencies`) both read it,
  // and a copy in each would be two caches of one answer. 1.3 KiB.
  "src/dependenciesLoad.ts",
  // The field `replaces` insertion (#333, slice 7): the rename body (`renameContract`) and the Project view body (`projectTree`, the migration
  // step) both compute it. Stateless, 2.4 KiB; a copy in `projectTree.js` takes it over its budget.
  "src/fieldReplacesInsertCore.ts",
  // The Worker groups of a project and the context names the bodies read them by (#333, slice 4): Send Request
  // (`livePanels`), the scenario runner, the deploy family, the deployment diagram, the production watch and Revert
  // each take them. Until slice 4 the eager Send Request panel kept them in the core; without it, each body bundled a copy.
  "src/contextNames.ts",
  "src/deployPlan.ts",
  "src/ledgerDriftCore.ts",
  "src/pickEnvironment.ts",
  "src/planQueueCore.ts",
  "src/planRunner.ts",
  // The last whole-project test run: `testRun.ts` (the testing body) records it, `deployReadiness.ts` (the deploy body) reads it.
  "src/testResults.ts",
  // How a request is sent and its answer worded (#333, slice 4): Send Request (`livePanels`) and the scenario runner both send
  // requests this way. Stateless, 1.2 KiB; a copy in each body would take `scenario.js` over its budget.
  "src/sendRequestHttp.ts",
  // What the scenario runner, the notebook and Generate Edge Cases share of the scenario grammar and of writing a call (#333, slice 5):
  // route resolution, writing a step, the HttpResult table, writing a call. Stateless; a copy in each body would take `notebook.js` and
  // `edgeCases.js` over their budgets. Since slice 8 only that shared part is here (1.8 and 6.5 KiB): parsing, running and checking a
  // scenario (`scenarioRunCore.ts`) and promoting one to a test (`scenarioTestCore.ts`) are in the scenario body alone.
  "src/scenarioCore.ts",
  "src/scenarioPromoteCore.ts",
  // The wire contract diff (#333, slice 6): `modelDiffCore.ts` (in the core for the scratch problems) reaches it, so the core holds
  // it for the model diff body, and the Impact view (`queryImpact`) asks which handlers carry a type. Stateless; without the entry the probe,
  // which tree-shakes the core to the scratch problems, does not see it as the core's and the Impact body bundles 2.6 KiB of it again.
  "src/wireDiffCore.ts",
  "src/workerGroups.ts",
  "src/workerGroupsStore.ts",
];

export const lazyFeatures = [
  { name: "approvals", entry: "src/approveRequirements.ts" },
  { name: "chatParticipant", entry: "src/chatParticipant.ts" },
  { name: "deploy", entry: "src/deployBody.ts" },
  { name: "deploymentDiagram", entry: "src/deploymentDiagram.ts" },
  { name: "debug", entry: "src/debug.ts" },
  { name: "dependencies", entry: "src/dependencies.ts" },
  { name: "doctor", entry: "src/doctor.ts" },
  { name: "devServer", entry: "src/devServer.ts" },
  { name: "edgeCases", entry: "src/edgeCases.ts" },
  { name: "emittedOutput", entry: "src/emittedOutput.ts" },
  { name: "fileDecorations", entry: "src/fileDecorations.ts" },
  { name: "lmTools", entry: "src/lmTools.ts" },
  { name: "livePanels", entry: "src/livePanelsBody.ts" },
  { name: "modelDiff", entry: "src/modelDiff.ts" },
  { name: "notebook", entry: "src/notebook.ts" },
  { name: "openapi", entry: "src/openapi.ts" },
  { name: "platformLimits", entry: "src/platformLimits.ts" },
  { name: "refinedExplorer", entry: "src/refinedExplorer.ts" },
  { name: "productionWatch", entry: "src/tailHub.ts" },
  { name: "projectTree", entry: "src/projectTree.ts" },
  { name: "queryImpact", entry: "src/queryImpactBody.ts" },
  { name: "renameContract", entry: "src/renameContract.ts" },
  { name: "revert", entry: "src/revert.ts" },
  { name: "scenario", entry: "src/scenario.ts" },
  { name: "testing", entry: "src/testingBody.ts" },
];
