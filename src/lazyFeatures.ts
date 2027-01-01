// #326: the features whose implementation loads on first use (see `lazyFeature.ts`).
// Each is built as `out/features/<name>.js` from the module its `register…` lives
// in (`scripts/lazy-features.mjs`); nothing here may import those modules except as
// a type, or the bundle would carry them again (the build checks).
//
// What each keeps eager, besides the proxies for its commands (`package.json`
// contributions and `when` clauses are untouched):
//   modelDiff          nothing else: three commands.
//   deploy             the `bynk.environments` view (an `EnvironmentsShell`, loading the body on the first
//                      `getChildren`) and the Worker size status bar item (in `workerSizes.ts`). The rest of
//                      the deploy family (plan-first deploy, readiness, the Environments tree and commands,
//                      the migrations sweep, Measure Worker Sizes) loads when a command runs or the view asks.
//   deploymentDiagram  nothing else: one command and four test seams.
//   devServer          the `bynk` task provider and the session state other features read
//                      (`devServerShell.ts`). The session, its status bar item (shown only while one
//                      runs), the logs and the commands load when a command runs or a task starts.
//   debug              the `bynk` debug configuration provider and tracker factory (`debugShell.ts`);
//                      the debugger's logic loads when a debug session is configured.
//   livePanels         the restore hooks of the Send Request and agent state panels and the Send
//                      request code lens (`livePanelsShell.ts`); the panels load with a command or
//                      when VS Code restores one.
//   approvals          the pending count the Project view's badge reads, its event, the failed-task
//                      cue and `noteDriverOutput` (`approvalsShell.ts`); the listing, the review
//                      and the Problems entries load for a command or for output that reports an
//                      unapproved requirement.
//   platformLimits     nothing else: no command; it loads when a Bynk document is open and
//                      `bynk.platform.limitHints` is on (`currentPlan` is `platformPlan.ts`).
//   notebook           the notebook serializer, so a `.bynknb` opens at once; the
//                      kernel and the cell commands load when a notebook opens or a
//                      command runs.
//   chatParticipant    the participant itself, its followups and its icon, so @bynk is
//                      offered from the start; the handler loads on its first request, and
//                      so does the "apply fix" command it offers.
//   edgeCases          the opt-in code lens above an HTTP handler (`edgeCasesShell.ts`): it draws from the
//                      document symbols and runs the command, so only the command loads the body.
//   refinedExplorer    the client capability and the hover middleware that trusts the "Try values…" link
//                      (`refinedExplorerShell.ts`); the command and the panel load when it first runs.
//   openapi, revert   nothing else: one command each.
//   doctor             `offerDoctor` and `reportBynkNotFound` (`doctorShell.ts`), which other features call;
//                      the checklist, its panel and `bynk.doctor` load when the command runs.
//   dependencies       the upgrade lenses' provider for `bynk.toml` and the Project view's "open the manifest"
//                      command (`dependenciesShell.ts`); it answers an empty list unless the lenses are on and the
//                      file is a manifest. The commands load with the first one, or the first lens shown.
//   emittedOutput      the `bynk-emitted:` document provider (`emittedOutputShell.ts`), so a restored tab opens;
//                      the views, the compile and the highlighting load when Show Compiled Output runs.
//   fileDecorations    the Explorer decoration provider (`fileDecorationsShell.ts`). It cannot answer without the
//                      body's scan, so the first request VS Code makes (the Explorer's first paint) loads it.
//   lmTools            the six desktop language model tools' registrations and their `prepareInvocation`
//                      (`lmToolsShell.ts`); the first `invoke` loads what they do. The two core tools
//                      (`lmToolsCore.ts`) are eager, since the web build has them too.
//   renameContract     the rename middleware's shell (`renameContractShell.ts`): an ordinary rename is forwarded
//                      to the server's edit with nothing loaded; one whose edit touches a line that could hold an
//                      agent class or a field loads the body, which classifies it and may ask the user.
//   faults             the `bynk.faults` view and the `bynk.faults.configured` context key (`faultsShell.ts`); the body
//                      loads when the view opens or a command runs, and nothing is asked before that.
//   productionWatch    the `bynk.production.watching` context key, and the Problems entries, the
//                      code lens and the Production Errors tree (a contributed view and a provider),
//                      which show an idle watch until the hub loads; the hub, its sessions, the
//                      status bar item (it exists only while a session does) and the commands load
//                      when a command runs.
//   projectTree        the `bynk.project` view, its badge, the manifest watcher, the stored-shape
//                      document scheme and the State Migrations commands (`projectTreeShell.ts`).
//                      Its provider loads the body on the first `getChildren`: a view restored
//                      visible loads it at start-up, one in a closed container never does.
//   queryImpact        the `bynk.query` and `bynk.impact` views and `bynk.showQuery`, which only focuses one
//                      (`queryImpactShell.ts`). Their providers load the body on the first `getChildren`; the
//                      commands, the answers and the rows' tree items load with it.
//   scenario           nothing else: its CodeLens and code actions are for `bynk-http`
//                      documents, so the first one open loads it (already open ones at
//                      activation too). Anything that needs the routes of a project
//                      (`routeProvider.ts`) loads it too.

import * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

import { type ApprovalsShell, registerApprovalsShell } from "./approvalsShell";
import type * as Approvals from "./approveRequirements";
import type * as ChatParticipant from "./chatParticipant";
import type * as Dependencies from "./dependencies";
import { registerDependenciesShell } from "./dependenciesShell";
import type * as Doctor from "./doctor";
import type * as EmittedOutput from "./emittedOutput";
import { registerEmittedOutputShell } from "./emittedOutputShell";
import type * as FileDecorations from "./fileDecorations";
import { registerFileDecorationsShell } from "./fileDecorationsShell";
import type * as LmTools from "./lmTools";
import { type LmToolBodies, registerLmToolsShell } from "./lmToolsShell";
import { registerCoreLmTools } from "./lmToolsCore";
import type * as RenameContract from "./renameContract";
import { type ProvideRename, type RenameBody, provideRename } from "./renameContractShell";
import type * as EdgeCases from "./edgeCases";
import type * as Deploy from "./deployBody";
import type * as DeploymentDiagram from "./deploymentDiagram";
import { type DebugBody, registerDebugShell } from "./debugShell";
import type * as Debug from "./debug";
import type * as DevServer from "./devServer";
import { registerDevServerShell } from "./devServerShell";
import { type LivePanelsShell, registerLivePanelsShell } from "./livePanelsShell";
import type * as LivePanels from "./livePanelsBody";
import type * as PlatformLimits from "./platformLimits";
import type * as RefinedExplorer from "./refinedExplorer";
import type { DriverSupport } from "./testStream";
import { registerEdgeCasesLens } from "./edgeCasesShell";
import { type EnvironmentsShell, registerEnvironmentsShell } from "./environmentsShell";
import { lazyFeature, loadedLazyFeatures, requireFeature } from "./lazyFeature";
import { LAZY_COMMANDS } from "./lazyCommands";
import { chatUnavailableAnswer } from "./lazyFeatureCore";
import type * as ModelDiff from "./modelDiff";
import type * as Notebook from "./notebook";
import type * as Openapi from "./openapi";
import type * as QueryImpact from "./queryImpactBody";
import { type ImpactShell, type QueryShell, registerQueryImpactShell } from "./queryImpactShell";
import type { TestApi } from "./testing";
import type * as ProjectTree from "./projectTree";
import { SourceClock } from "./sourceClock";
import { registerProjectTreeShell, type ProjectTreeShell } from "./projectTreeShell";
import type { ApprovalState } from "./approvalsShell";
import type * as Faults from "./faults";
import { type FaultsShell, registerFaultsShell } from "./faultsShell";
import type * as Revert from "./revert";
import type * as TailHub from "./tailHub";
import { registerProductionProblems } from "./tailProblems";
import { registerNotebookSerializer } from "./notebookSerializer";
import { NOTEBOOK_TYPE } from "./notebookFileCore";
import { setScenarioLoader } from "./routeProvider";
import type * as Scenario from "./scenario";
import type { ViewRefresh } from "./viewRefresh";

export function lazyModelDiff(context: vscode.ExtensionContext, hub: ViewRefresh, client: () => LanguageClient | undefined): void {
  lazyFeature<typeof ModelDiff>(context, {
    name: "modelDiff",
    label: "Compare Model",
    commands: LAZY_COMMANDS.modelDiff,
    register: (m) => m.registerModelDiff(context, hub, client),
  });
}

export function lazyDeploy(
  context: vscode.ExtensionContext,
  approvals: ApprovalState,
  hub: ViewRefresh,
  client: () => LanguageClient | undefined,
): void {
  let shell: EnvironmentsShell | undefined;
  // From activation, not from the body's load: a test run is stale if a source was saved after it began.
  const sources = new SourceClock(hub);
  context.subscriptions.push({ dispose: () => sources.dispose() });
  const feature = lazyFeature<typeof Deploy>(context, {
    name: "deploy",
    label: "deploy",
    commands: LAZY_COMMANDS.deploy,
    register: (m) => {
      // Set before anything can trigger the load; a throw here is reported as a failed start.
      if (!shell) throw new Error("Environments view shell not registered");
      shell.bind(m.registerDeployBody(context, approvals, hub, client, shell.view, sources));
    },
  });
  shell = registerEnvironmentsShell(context, () => feature.ensureLoaded());
}

export function lazyDeploymentDiagram(context: vscode.ExtensionContext, hub: ViewRefresh, client: () => LanguageClient | undefined): void {
  lazyFeature<typeof DeploymentDiagram>(context, {
    name: "deploymentDiagram",
    label: "deployment diagram",
    commands: LAZY_COMMANDS.deploymentDiagram,
    register: (m) => m.registerDeploymentDiagram(context, hub, client),
  });
}

export function lazyNotebook(context: vscode.ExtensionContext): void {
  context.subscriptions.push(registerNotebookSerializer());
  lazyFeature<typeof Notebook>(context, {
    name: "notebook",
    label: "notebook",
    commands: LAZY_COMMANDS.notebook,
    notebookTypes: [NOTEBOOK_TYPE],
    register: (m) => m.registerNotebook(context),
  });
}

export function lazyScenario(context: vscode.ExtensionContext, hub: ViewRefresh): void {
  const feature = lazyFeature<typeof Scenario>(context, {
    name: "scenario",
    label: "request scenario",
    commands: LAZY_COMMANDS.scenario,
    documentLanguages: ["bynk-http"],
    register: (m) => m.registerScenario(context, hub),
  });
  setScenarioLoader(() => feature.ensureLoaded());
  context.subscriptions.push({ dispose: () => setScenarioLoader(undefined) });
}

/** The npm requirement approvals (#333, slice 4). What stays eager is the count the Project view's badge reads, the
 *  event, the cue from a failed `bynkc` task, and `noteDriverOutput`, which loads the body only when driver output
 *  reports an unapproved requirement (`approvalsShell.ts`); the review, the listing and the Problems entries load
 *  with the first command or report. */
export function lazyApprovals(context: vscode.ExtensionContext): ApprovalsShell {
  let shell: ApprovalsShell | undefined;
  // A seam that would let another extension approve without the modal: registered in the extension tests only.
  const test = context.extensionMode === vscode.ExtensionMode.Test;
  const feature = lazyFeature<typeof Approvals>(context, {
    name: "approvals",
    label: "npm requirement approvals",
    commands: LAZY_COMMANDS.approvals.filter((id) => test || id !== "bynk._approveAction"),
    register: (m) => {
      // Set before anything can trigger the load; a throw here is reported as a failed start.
      if (!shell) throw new Error("approvals shell not registered");
      m.registerApproveRequirements(context, shell);
    },
  });
  shell = registerApprovalsShell(context, () => feature.ensureLoaded());
  return shell;
}

/** The dev server (#333, slice 4): the `bynk` task provider and the session state other features read stay eager
 *  (`devServerShell.ts`); the session, the status bar item, the logs and the commands load when a command runs or a
 *  task starts. */
export function lazyDevServer(context: vscode.ExtensionContext, approvals: ApprovalState): void {
  const feature = lazyFeature<typeof DevServer>(context, {
    name: "devServer",
    label: "dev server",
    commands: LAZY_COMMANDS.devServer,
    register: (m) => m.registerDevServer(context, approvals),
  });
  registerDevServerShell(context, () => feature.ensureLoaded());
}

/** Bynk debugging (#333, slice 4): the `bynk` debug configuration provider and the tracker factory stay eager
 *  (`debugShell.ts`); the debugger's logic loads when a debug session is configured. Its own body, so a debug session
 *  does not load the dev server, nor the other way round. */
export function lazyDebug(context: vscode.ExtensionContext, driverSupport: DriverSupport): void {
  let bindDebug: ((body: DebugBody) => void) | undefined;
  const feature = lazyFeature<typeof Debug>(context, {
    name: "debug",
    label: "debugger",
    commands: LAZY_COMMANDS.debug,
    register: (m) => {
      if (!bindDebug) throw new Error("debug shell not registered");
      bindDebug(m.registerDebug(context, driverSupport));
    },
  });
  bindDebug = registerDebugShell(context, () => feature.ensureLoaded());
}

/** The Send Request panel and the agent state view (#333, slice 4): their restore hooks and the Send Request lens stay
 *  eager (`livePanelsShell.ts`); the panels load with the first command, or when VS Code restores one. */
export function lazyLivePanels(context: vscode.ExtensionContext, hub: ViewRefresh): LivePanelsShell {
  let shell: LivePanelsShell | undefined;
  const feature = lazyFeature<typeof LivePanels>(context, {
    name: "livePanels",
    label: "Send Request and agent state",
    commands: LAZY_COMMANDS.livePanels,
    register: (m) => {
      if (!shell) throw new Error("live panels shell not registered");
      shell.bind(m.registerLivePanels(context, hub));
    },
  });
  shell = registerLivePanelsShell(context, hub, () => feature.ensureLoaded());
  return shell;
}

/** The platform-limit hints (#333, slice 4): diagnostics and a code lens on Bynk documents, so the body loads when one
 *  is open and the hints are on. With `bynk.platform.limitHints` off it never loads. */
export function lazyPlatformLimits(context: vscode.ExtensionContext, hub: ViewRefresh, output: vscode.LogOutputChannel): void {
  const feature = lazyFeature<typeof PlatformLimits>(context, {
    name: "platformLimits",
    label: "platform limits",
    commands: LAZY_COMMANDS.platformLimits,
    register: (m) => m.registerPlatformLimits(context, hub, output),
  });
  const wanted = (): boolean =>
    vscode.workspace.getConfiguration("bynk").get<boolean>("platform.limitHints", true) &&
    vscode.workspace.textDocuments.some((d) => d.languageId === "bynk");
  const trigger = (): void => {
    if (wanted()) void feature.ensureLoaded();
  };
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument((d) => d.languageId === "bynk" && trigger()),
    vscode.workspace.onDidChangeConfiguration((e) => e.affectsConfiguration("bynk.platform.limitHints") && trigger()),
  );
  trigger();
}

/** Generate Edge Cases (#333, slice 5). Only the opt-in code lens above an HTTP handler is eager (`edgeCasesShell.ts`;
 *  it runs the command and loads nothing); the command and its notebook and scenario writers load on its first use. */
export function lazyEdgeCases(context: vscode.ExtensionContext, hub: ViewRefresh): void {
  registerEdgeCasesLens(context, hub);
  lazyFeature<typeof EdgeCases>(context, {
    name: "edgeCases",
    label: "Generate Edge Cases",
    commands: LAZY_COMMANDS.edgeCases,
    register: (m) => m.registerEdgeCases(context, hub),
  });
}

/** The refined-type explorer (#333, slice 5). The hover capability and the hover middleware that trusts its link are
 *  eager (`refinedExplorerShell.ts`, used by `extension.ts`); the command and the panel load on first use. */
export function lazyRefinedExplorer(context: vscode.ExtensionContext, client: () => LanguageClient | undefined): void {
  lazyFeature<typeof RefinedExplorer>(context, {
    name: "refinedExplorer",
    label: "Explore Refined Type",
    commands: LAZY_COMMANDS.refinedExplorer,
    register: (m) => m.registerRefinedExplorer(context, client),
  });
}

/** Bynk: Doctor (#333, slice 7). `offerDoctor` and `reportBynkNotFound` are the core's (`doctorShell.ts`); the checklist
 *  and its panel load when the command runs. */
export function lazyDoctor(context: vscode.ExtensionContext): void {
  lazyFeature<typeof Doctor>(context, {
    name: "doctor",
    label: "Bynk Doctor",
    commands: LAZY_COMMANDS.doctor,
    register: (m) => m.registerDoctor(context),
  });
}

/** Dependencies and the registry (#333, slice 7). The lens provider for `bynk.toml` and the command that opens a manifest
 *  are the shell's (`dependenciesShell.ts`); Add Dependency, Fetch, Publish and the upgrade load the body, as does the
 *  first manifest shown with the lenses on. */
export function lazyDependencies(context: vscode.ExtensionContext): void {
  let shell: ReturnType<typeof registerDependenciesShell> | undefined;
  const feature = lazyFeature<typeof Dependencies>(context, {
    name: "dependencies",
    label: "dependencies",
    commands: LAZY_COMMANDS.dependencies,
    register: (m) => {
      // Set before anything can trigger the load; a throw here is reported as a failed start.
      if (!shell) throw new Error("dependencies shell not registered");
      shell.bind(m.registerDependencies(context));
    },
  });
  shell = registerDependenciesShell(context, () => feature.ensureLoaded());
}

/** Show Compiled Output (#333, slice 7). The `bynk-emitted:` provider is the shell's (`emittedOutputShell.ts`); the views
 *  load when the command runs. */
export function lazyEmittedOutput(context: vscode.ExtensionContext, hub: ViewRefresh): void {
  let shell: ReturnType<typeof registerEmittedOutputShell> | undefined;
  lazyFeature<typeof EmittedOutput>(context, {
    name: "emittedOutput",
    label: "Show Compiled Output",
    commands: LAZY_COMMANDS.emittedOutput,
    register: (m) => {
      if (!shell) throw new Error("compiled output shell not registered");
      shell.bind(m.registerEmittedOutput(context, hub));
    },
  });
  shell = registerEmittedOutputShell(context);
}

/** Explorer file decorations (#333, slice 7). The provider is the shell's (`fileDecorationsShell.ts`) and cannot answer
 *  without the body's scan, so the first request VS Code makes loads the body; see there. */
export function lazyFileDecorations(context: vscode.ExtensionContext): void {
  let shell: ReturnType<typeof registerFileDecorationsShell> | undefined;
  const feature = lazyFeature<typeof FileDecorations>(context, {
    name: "fileDecorations",
    label: "file decorations",
    commands: LAZY_COMMANDS.fileDecorations,
    register: (m) => {
      if (!shell) throw new Error("file decorations shell not registered");
      shell.bind(m.registerFileDecorations(context));
    },
  });
  shell = registerFileDecorationsShell(context, () => feature.ensureLoaded());
}

/** The language model tools (#333, slice 7). The two the web build shares are registered here too, as before; the six that
 *  need the language client or the CLI are registered by `lmToolsShell.ts` and load their body on the first `invoke`. */
export function lazyLmTools(context: vscode.ExtensionContext, client: () => LanguageClient | undefined, hub: ViewRefresh): void {
  registerCoreLmTools(context);
  let tools: LmToolBodies | undefined;
  const feature = lazyFeature<typeof LmTools>(context, {
    name: "lmTools",
    label: "language model tools",
    commands: LAZY_COMMANDS.lmTools,
    register: (m) => {
      tools = m.createLmTools(client, hub);
    },
  });
  registerLmToolsShell(context, async () => ((await feature.ensureLoaded()) ? tools : undefined));
}

/** The contract-aware rename (#333, slice 7): the language client's `provideRenameEdits` middleware, which forwards an
 *  ordinary rename with nothing loaded (`renameContractShell.ts`). */
export function lazyRenameContract(context: vscode.ExtensionContext): ProvideRename {
  const feature = lazyFeature<typeof RenameContract>(context, {
    name: "renameContract",
    label: "contract-aware rename",
    commands: LAZY_COMMANDS.renameContract,
    // The module registers nothing: the shell calls it.
    register: () => undefined,
  });
  const body = async (): Promise<RenameBody | undefined> =>
    (await feature.ensureLoaded()) ? requireFeature<typeof RenameContract>("renameContract") : undefined;
  return (...args) => provideRename(body, ...args);
}

/** Not in package.json: which lazy features have loaded, for the integration tests. */
export function registerLazySeam(context: vscode.ExtensionContext): void {
  context.subscriptions.push(vscode.commands.registerCommand("bynk._lazyFeatures", () => loadedLazyFeatures()));
}

const PARTICIPANT_ID = "bynk.chat";
const FOLLOWUPS: Record<string, vscode.ChatFollowup[]> = {
  explain: [{ label: "Propose a fix", command: "fix", prompt: "" }],
  fix: [{ label: "Explain the diagnostic", command: "explain", prompt: "" }],
  learn: [{ label: "Walk through this project", command: "architecture", prompt: "" }],
  architecture: [{ label: "Learn about services", command: "learn", prompt: "services" }],
};

export function lazyChatParticipant(context: vscode.ExtensionContext): void {
  const feature = lazyFeature<typeof ChatParticipant>(context, {
    name: "chatParticipant",
    label: "@bynk chat",
    commands: LAZY_COMMANDS.chatParticipant,
    register: (m) => m.registerChatApplyFix(context),
  });
  const participant = vscode.chat.createChatParticipant(PARTICIPANT_ID, async (request, chatContext, stream, token) => {
    if (!(await feature.ensureLoaded())) {
      const answer = chatUnavailableAnswer();
      stream.markdown(answer.markdown);
      return { errorDetails: answer.errorDetails };
    }
    return requireFeature<typeof ChatParticipant>("chatParticipant").handle(request, chatContext, stream, token);
  });
  participant.iconPath = vscode.Uri.joinPath(context.extensionUri, "assets", "bynk-icon.png");
  participant.followupProvider = {
    provideFollowups: (result) => FOLLOWUPS[String(result.metadata?.command)] ?? [],
  };
  context.subscriptions.push(participant);
}

export function lazyOpenapi(context: vscode.ExtensionContext): void {
  lazyFeature<typeof Openapi>(context, {
    name: "openapi",
    label: "Export OpenAPI",
    commands: LAZY_COMMANDS.openapi,
    register: (m) => m.registerOpenapi(context),
  });
}

/** The Faults view (bynk-lang/bynk#5771): the view and its context key are the shell's (`faultsShell.ts`); the body reads
 *  the project's copy of Bynk Faults once the view is open. */
export function lazyFaults(context: vscode.ExtensionContext): void {
  let shell: FaultsShell | undefined;
  const feature = lazyFeature<typeof Faults>(context, {
    name: "faults",
    label: "Faults",
    commands: LAZY_COMMANDS.faults,
    register: (m) => {
      // Set before anything can trigger the load; a throw here is reported as a failed start.
      if (!shell) throw new Error("Faults view shell not registered");
      shell.bind(m.registerFaults(context, shell.view) as Parameters<FaultsShell["bind"]>[0]);
    },
  });
  shell = registerFaultsShell(context, () => feature.ensureLoaded());
}

export function lazyRevert(context: vscode.ExtensionContext): void {
  lazyFeature<typeof Revert>(context, {
    name: "revert",
    label: "Revert",
    commands: LAZY_COMMANDS.revert,
    register: (m) => m.registerRevert(context),
  });
}

export function lazyProjectTree(context: vscode.ExtensionContext, hub: ViewRefresh, approvals: ApprovalState | undefined, log: (line: string) => void): void {
  let shell: ProjectTreeShell | undefined;
  const feature = lazyFeature<typeof ProjectTree>(context, {
    name: "projectTree",
    label: "Project view",
    commands: LAZY_COMMANDS.projectTree,
    register: (m) => {
      // Set before anything can trigger the load; a throw here is reported as a failed start.
      if (!shell) throw new Error("Project view shell not registered");
      shell.bind(m.registerProjectTree(context, hub, shell.view, log));
    },
  });
  shell = registerProjectTreeShell(context, hub, approvals, () => feature.ensureLoaded());
}

export function lazyQueryImpact(context: vscode.ExtensionContext, hub: ViewRefresh, tests: TestApi): void {
  let shells: { query: QueryShell; impact: ImpactShell } | undefined;
  const feature = lazyFeature<typeof QueryImpact>(context, {
    name: "queryImpact",
    label: "Query and Impact views",
    commands: LAZY_COMMANDS.queryImpact,
    register: (m) => {
      // Set before anything can trigger the load; a throw here is reported as a failed start.
      if (!shells) throw new Error("Query and Impact view shells not registered");
      const body = m.registerQueryImpactBody(context, hub, tests, shells.impact.view);
      shells.query.bind(body.query);
      shells.impact.bind(body.impact);
    },
  });
  shells = registerQueryImpactShell(context, () => feature.ensureLoaded());
}

export function lazyProductionWatch(context: vscode.ExtensionContext): void {
  void vscode.commands.executeCommand("setContext", "bynk.production.watching", false);
  const problems = registerProductionProblems(context);
  lazyFeature<typeof TailHub>(context, {
    name: "productionWatch",
    label: "production watch",
    commands: LAZY_COMMANDS.productionWatch,
    register: (m) => m.registerProductionWatch(context, problems),
  });
}
