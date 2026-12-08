// #333 slice 4: the entry of `out/features/devServer.js`: the dev server (`devServer.ts`) and Bynk
// debugging (`debug.ts`). They share one decision (a `bynk dev` session and a dev debug session hold the
// same ports, so the debugger asks before it stops the first), and both are started by a user's command or
// by VS Code asking the shells (`devServerShell.ts`, `debugShell.ts`) for a task or a configuration.

import type * as vscode from "vscode";

import type { ApprovalState } from "./approvalsShell";
import { registerDebug } from "./debug";
import type { DebugBody } from "./debugShell";
import { registerDevServer } from "./devServer";
import type { DriverSupport } from "./testStream";

export function registerDevServerBody(
  context: vscode.ExtensionContext,
  approvals: ApprovalState,
  driverSupport: DriverSupport,
  bindDebug: (body: DebugBody) => void,
): void {
  registerDevServer(context, approvals);
  bindDebug(registerDebug(context, driverSupport));
}
