// The features built as their own bundles under `out/features/` and loaded on
// first use (#326). `src/lazyFeatures.ts` has the stub for each; the entry is
// the module that holds the feature's `register…` function. A new entry needs
// a stub there and a budget in `check-bundle.mjs`.
export const lazyFeatures = [
  { name: "chatParticipant", entry: "src/chatParticipant.ts" },
  { name: "deploymentDiagram", entry: "src/deploymentDiagram.ts" },
  { name: "modelDiff", entry: "src/modelDiff.ts" },
  { name: "notebook", entry: "src/notebook.ts" },
  { name: "openapi", entry: "src/openapi.ts" },
  { name: "productionWatch", entry: "src/tailHub.ts" },
  { name: "projectTree", entry: "src/projectTree.ts" },
  { name: "revert", entry: "src/revert.ts" },
  { name: "scenario", entry: "src/scenario.ts" },
  { name: "testing", entry: "src/testingBody.ts" },
];
