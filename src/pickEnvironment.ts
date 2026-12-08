// #333 slice 3: the environment picker the deploy body, the deployment diagram and the production watch
// all use. In the core so the last two do not each carry a copy of it (nor load the deploy body for it).

import * as vscode from "vscode";

import { lockEnvironments, validEnvironmentName } from "./deployPlan";

/** Environments recorded in `bynk.deploy.lock` (`default` always first), then
 *  "New environment…". `undefined` when cancelled. */
export async function pickEnvironment(
  root: vscode.Uri,
  opts: { placeHolder?: string; recordedOnly?: boolean } = {},
): Promise<string | undefined> {
  let recorded: string[] = [];
  try {
    const text = new TextDecoder().decode(
      await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "bynk.deploy.lock")),
    );
    recorded = lockEnvironments(text);
  } catch {
    /* no lock yet: nothing deployed */
  }
  if (opts.recordedOnly) {
    if (recorded.length === 0) {
      void vscode.window.showInformationMessage(
        "Bynk: bynk.deploy.lock records no deployed environment, so there is no Worker to tail. Deploy first.",
      );
      return undefined;
    }
    return (
      await vscode.window.showQuickPick(
        recorded.map((n) => ({ label: n, description: "recorded in bynk.deploy.lock" })),
        { placeHolder: opts.placeHolder },
      )
    )?.label;
  }
  const names = ["default", ...recorded.filter((n) => n !== "default")];
  const NEW = "$(add) New environment…";
  const picked = await vscode.window.showQuickPick(
    [
      ...names.map((n) => ({
        label: n,
        description: recorded.includes(n) ? "recorded in bynk.deploy.lock" : "not deployed yet",
      })),
      { label: NEW, description: "" },
    ],
    { placeHolder: opts.placeHolder ?? "Which environment should the deploy plan target?" },
  );
  if (!picked) return undefined;
  if (picked.label !== NEW) return picked.label;
  return vscode.window.showInputBox({
    prompt: "New environment name (`bynk deploy --env NAME`)",
    validateInput: (v) =>
      validEnvironmentName(v)
        ? undefined
        : "Use no spaces, and don't start with `-`.",
  });
}
