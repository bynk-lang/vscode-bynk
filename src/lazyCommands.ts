// #326: see `lazyFeatures.ts`.

/** The bundles and the commands each one's registration registers; `lazyFeatures.unit.test.ts`
 *  checks the lists against the source. No `vscode` import, so a test can read it. */
export const LAZY_COMMANDS = {
  // The npm requirement approvals (#333, slice 4): the review command and, in the extension tests only, its seam.
  approvals: ["bynk.approveRequirements", "bynk._approveAction"],
  chatParticipant: ["bynk.chat.applyFix"],
  modelDiff: ["bynk.compareModel", "bynk.compareModelBetween", "bynk.compareModelPullRequest"],
  deploymentDiagram: [
    "bynk.showDeploymentDiagram",
    "bynk._deploymentDiagram",
    "bynk._deploymentPosts",
    "bynk._deploymentPageMessage",
    "bynk._cancelDeploymentPlan",
  ],
  // Debugging (#333, slice 4) has no command of its own: VS Code asks `debugShell.ts` for a configuration, which loads it.
  debug: [],
  // The dev server (#333, slice 4): its commands and the dev logs'.
  devServer: [
    "bynk.showLogs",
    "bynk.filterLogs",
    "bynk.clearLogs",
    "bynk.logLines",
    "bynk.startDevServer",
    "bynk.stopDevServer",
    "bynk.restartDevServer",
    "bynk.devServerMenu",
  ],
  // The Send Request panel and the agent state view (#333, slice 4).
  livePanels: ["bynk._sendRequestSend", "bynk._sendRequestPayload", "bynk.sendRequest", "bynk._readLiveInstance", "bynk.showAgentState"],
  // Generate Edge Cases and the refined-type explorer (#333, slice 5).
  edgeCases: ["bynk.generateEdgeCases"],
  refinedExplorer: ["bynk.exploreRefinedType"],
  openapi: ["bynk.exportOpenapi"],
  // The remainder (#333, slice 7). The rename middleware and the language model tools register no command; the lens provider,
  // the `bynk-emitted:` provider and the decoration provider are the shells'. `bynk._fileDecoration` is a test seam.
  doctor: ["bynk.doctor"],
  dependencies: ["bynk.addDependency", "bynk.fetchDependencies", "bynk.publish", "bynk.dependencies.upgrade"],
  emittedOutput: ["bynk.showCompiledOutput"],
  fileDecorations: ["bynk._fileDecoration"],
  lmTools: [],
  renameContract: [],
  // The platform-limit hints (#333, slice 4) register no command: `lazyPlatformLimits` loads them when a Bynk document is open.
  platformLimits: [],
  productionWatch: [
    "bynk.production.watch",
    "bynk.production.watchTraces",
    "bynk.production.openSampling",
    "bynk.production.stop",
    "bynk.production.menu",
    "bynk._productionSummary",
    "bynk._productionLogDir",
  ],
  // The Query and Impact views (#333, slice 6): their commands and test seams. `bynk.showQuery` only focuses the view, so it is the shell's.
  queryImpact: ["bynk.showImpact", "bynk.query.refresh", "bynk.query.pickCapability", "bynk.query.open", "bynk._impactAnswer", "bynk._queryAnswer"],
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
  // The deploy family (#333, slice 3): plan-first deploy and its readiness check, the Environments
  // view's commands, the State Migrations sweep and Measure Worker Sizes.
  deploy: [
    "bynk.deploy",
    "bynk.showDeployPlan",
    "bynk.checkDeployReadiness",
    "bynk.tailLogs",
    "bynk._deployReadiness",
    "bynk.measureWorkerSizes",
    "bynk.migrate.refresh",
    "bynk.migrate.sweep",
    "bynk.environments.refresh",
    "bynk.environments.showPlan",
    "bynk.environments.checkReadiness",
    "bynk.environments.deploy",
    "bynk.environments.tail",
    "bynk.environments.revert",
    "bynk.environments.sweep",
    "bynk.environments.showContractDiff",
    "bynk._environmentsSnapshot",
  ],
  // The Faults view (bynk-lang/bynk#5771).
  faults: ["bynk.faults.refresh", "bynk.faults.setKey", "bynk.faults.openPage", "bynk._faultsSnapshot"],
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
