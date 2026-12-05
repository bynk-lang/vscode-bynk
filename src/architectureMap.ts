// #851: "Bynk: Show Architecture Map" — the whole-project architecture
// webview, the third consumer of the shared webview substrate (`webviewHost.ts`)
// #846 introduced and #847 extracted. Issues the `bynk/architectureModel`
// custom LSP request (project-scoped — see `bynk-lsp/src/architecture_request.rs`)
// for the active file's project and renders the result as a Mermaid `flowchart`.
//
// DECISION B (per-project, nearest `bynk.toml`): like the sequence/documentation
// views, this needs an active `.bynk` editor to resolve *which* project's round
// to read — the request's `textDocument` is that resolution key, not a scope
// restriction on the result (the model covers every context/adapter in that
// project, not just the active file).

// #2093: the panel is now a `LivePanel`: it refreshes on any `.bynk` or
// `bynk.toml` edit in the project, and survives a reload. The model fetch goes
// through the shared `ModelCache` (`requestArchitectureModel`), so another
// consumer of the same model shares one request per refresh.

import * as vscode from "vscode";
import { registerLocalCommand } from "./virtualWorkspace";
import type { LanguageClient } from "vscode-languageclient/node";

import { type ArchCoverage, coverageUris, transitionTally } from "./architectureCoverageCore";
import { ids } from "./diagram/structure/architecture";
import { diagramMessages } from "./diagramHost";
import { commandTarget, LivePanel, type ViewTarget } from "./livePanel";
import { modelCoverage } from "./modelCoverage";
import { projectRootFor } from "./projectRoots";
import { isShowDomainModel } from "./sequenceMessages";
import type { ViewRefresh } from "./viewRefresh";
import type { ArchModel, ArchPayload } from "./webview/architectureTypes";
import type { AgentStateModel } from "./webview/stateTypes";
import { allowedPageUri } from "./webviewHost";

interface ArchitectureModelParams {
  textDocument: { uri: string };
}

/** Fetch the architecture model for the project `uri` belongs to, through the
 *  hub's cache (`fresh` for an explicit command). The cache keys on the
 *  project root, not the file, so the map and the project sidebar (#2097)
 *  share one request per refresh whichever of the project's files each
 *  names. */
export async function requestArchitectureModel(
  client: LanguageClient,
  hub: ViewRefresh,
  uri: string,
  fresh = false,
): Promise<ArchModel | null> {
  const root = await projectRootFor(vscode.Uri.parse(uri));
  const params: ArchitectureModelParams = { textDocument: { uri } };
  return hub.cache.get(
    `bynk/architectureModel:${root?.toString() ?? uri}`,
    () => client.sendRequest<ArchModel | null>("bynk/architectureModel", params),
    { fresh },
  );
}

/** The run's coverage of the model's files, with each stateful agent's
 *  transitions where the server gives its state model (as the sidebar does; an
 *  older server, or an agent it does not answer for, is counted by handlers). */
async function coverageFor(client: LanguageClient, model: ArchModel): Promise<ArchCoverage | undefined> {
  const coverage = await modelCoverage.forUris(coverageUris(model));
  if (!coverage || Object.keys(coverage.files).length === 0) return coverage;
  const transitions: NonNullable<ArchCoverage["transitions"]> = {};
  const agents = model.nodes.flatMap((n) => (n.agents ?? []).filter((a) => (a.state ?? []).length > 0).map((a) => ({ unit: n.name, agent: a })));
  await Promise.all(
    agents.map(async ({ unit, agent }) => {
      try {
        const state = await client.sendRequest<AgentStateModel | null>("bynk/agentStateModel", {
          textDocument: { uri: agent.loc.uri },
          position: agent.loc.range.start,
        });
        if (!state || state.agent !== agent.name) return;
        const tally = transitionTally(coverage, agent.loc.uri, state.machines);
        if (tally) transitions[ids.agent(unit, agent.name)] = tally;
      } catch {
        // No state model: the agent's handlers are counted instead.
      }
    }),
  );
  return Object.keys(transitions).length > 0 ? { ...coverage, transitions } : coverage;
}

export function registerArchitectureMap(
  context: vscode.ExtensionContext,
  hub: ViewRefresh,
): LivePanel<ArchPayload> {
  // Model-diagrams slice 4: drawn by the diagram engine with ELK, not Mermaid.
  const shared = diagramMessages(context, "architecture map");
  const view = new LivePanel<ArchPayload>(context, {
    viewType: "bynkArchitectureMap",
    commandLabel: "Show Architecture Map",
    script: "architecture.js",
    vendorScripts: ["elk.js"],
    globalName: "__BYNK_ARCH_MODEL__",
    followsCursor: false,
    title: () => "Bynk Architecture Map",
    request: async (client: LanguageClient, target: ViewTarget, h: ViewRefresh, fresh: boolean) => {
      const model = await requestArchitectureModel(client, h, target.uri, fresh);
      if (!model) return null;
      // #217: the last coverage run's lines for the files the model's
      // declarations are in, if there is a run.
      const coverage = await coverageFor(client, model);
      return { model, uri: target.uri, ...(coverage ? { coverage } : {}) };
    },
    missMessage:
      "Bynk: no architecture model for this project (not a project file, or no committed analysis yet).",
    onMessage: (message) => {
      if (shared.handle(message)) return;
      if (isShowDomainModel(message) && allowedPageUri(message.uri)) {
        void vscode.commands.executeCommand("bynk.showDomainModel", message.uri);
      }
    },
    onDispose: () => shared.dispose(),
  }, hub);
  context.subscriptions.push(
    view,
    // #217: a coverage run, or clearing it, redraws the marks in place.
    modelCoverage.onDidChange(() => void view.refresh()),
    registerLocalCommand("bynk.showArchitectureMap", (uriArg?: unknown) => {
      const target = commandTarget(uriArg, undefined, false);
      if (!target) {
        void vscode.window.showErrorMessage(
          "Bynk: Show Architecture Map needs a .bynk file open (to resolve the project).",
        );
        return;
      }
      return view.show(target);
    }),
  );
  return view;
}
