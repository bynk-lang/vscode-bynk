// #333 slice 3: the deploy feature's body, built as `out/features/deploy.js` and loaded on first use
// (`lazyDeploy` in `lazyFeatures.ts`). One registration for the deploy family: plan-first deploy and its
// readiness check, the Environments view's provider and commands, the State Migrations sweep and
// Measure Worker Sizes. What stays in the core is what VS Code asks for at activation (the
// `bynk.environments` view's shell, the size status bar item) and what the other lazy bodies share
// (`deployPlan.ts`, `planRunner.ts`, `pickEnvironment.ts`, `migrationsStore.ts`, `workerSizes.ts`).

import type * as vscode from "vscode";
import type { LanguageClient } from "vscode-languageclient/node";

import type { ApprovalState } from "./approveRequirements";
import { registerDeploy } from "./deploy";
import { type EnvironmentsProvider, registerEnvironments } from "./environmentsView";
import type { EnvTreeNode } from "./environmentsCore";
import { registerMigrations } from "./migrationsView";
import { sharedMigrationsStore } from "./migrationsStore";
import type { SourceClock } from "./sourceClock";
import type { ViewRefresh } from "./viewRefresh";
import { registerMeasureWorkerSizes } from "./workerSizesMeasure";

export type { EnvironmentsProvider };

/** Register everything the deploy family's commands need; returns the Environments view's provider, which the shell takes. */
export function registerDeployBody(
  context: vscode.ExtensionContext,
  approvals: ApprovalState,
  hub: ViewRefresh,
  client: () => LanguageClient | undefined,
  environmentsView: vscode.TreeView<EnvTreeNode>,
  sources: SourceClock,
): EnvironmentsProvider {
  registerDeploy(context, approvals, hub, client, sources);
  registerMigrations(context, sharedMigrationsStore());
  registerMeasureWorkerSizes(context);
  return registerEnvironments(context, hub, client, environmentsView);
}
