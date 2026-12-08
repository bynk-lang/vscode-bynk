// #326: see `lazyFeatures.ts`.

/** The bundles and the commands each one's registration registers; `lazyFeatures.unit.test.ts`
 *  checks the lists against the source. No `vscode` import, so a test can read it. */
export const LAZY_COMMANDS = {
  chatParticipant: ["bynk.chat.applyFix"],
  modelDiff: ["bynk.compareModel", "bynk.compareModelBetween", "bynk.compareModelPullRequest"],
  deploymentDiagram: [
    "bynk.showDeploymentDiagram",
    "bynk._deploymentDiagram",
    "bynk._deploymentPosts",
    "bynk._deploymentPageMessage",
    "bynk._cancelDeploymentPlan",
  ],
  openapi: ["bynk.exportOpenapi"],
  productionWatch: [
    "bynk.production.watch",
    "bynk.production.watchTraces",
    "bynk.production.openSampling",
    "bynk.production.stop",
    "bynk.production.menu",
    "bynk._productionSummary",
    "bynk._productionLogDir",
  ],
  projectTree: [
    "bynk.project.refresh",
    "bynk.migrate.showAgentState",
    "bynk.migrate.writeStep",
    "bynk.migrate.compareShape",
    "bynk.project.showArchitectureMap",
    "bynk.project.showDocumentation",
    "bynk.project.sequenceDiagram",
    "bynk.project.wireContract",
    "bynk.project.sendRequest",
    "bynk._projectTreeSnapshot",
    "bynk._sawExternalChange",
    "bynk._projectTreeState",
  ],
  revert: ["bynk.revert"],
  notebook: ["bynk.notebook.new", "bynk.notebook.insertHandlerCall", "bynk.notebook.chooseUnit", "bynk.notebook.promoteCell", "bynk.notebook.promoteNotebook"],
  testing: [
    "bynk._watchTests",
    "bynk.runTestsAgainst",
    "bynk.runTests",
    "bynk.debugTests",
    "bynk.runTestCase",
    "bynk.debugTestCase",
    "bynk.rerunWithSeed",
    "bynk.pinSeed",
    "bynk.unpinSeed",
    "bynk.runTestsInFile",
  ],
  scenario: ["bynk.scenario.run", "bynk.scenario.runAgainst", "bynk.scenario.promote", "bynk.scenario.showOutput", "bynk._scenarioSave"],
} as const;
