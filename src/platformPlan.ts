// #333 slice 4: the one platform-limits fact the eager code reads. The request timing diagram's CPU note
// reads the plan, so it is here and not in the body (`platformLimits.ts`, `out/features/platformLimits.js`).

import * as vscode from "vscode";

import { toPlan, type Plan } from "./platformLimitsCore";

/** The plan the account is on, from `bynk.platform.plan` (the lower limits by default). */
export function currentPlan(): Plan {
  return toPlan(vscode.workspace.getConfiguration("bynk").get("platform.plan"));
}
