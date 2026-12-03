// #267 (slice 4 of #219): what the deployment page may point at, and which
// environment it opens on. Pure: no `vscode` import. The page never names a file:
// it names an element id from the model the host sent, and the host looks the id
// up here, in a table it built itself from the architecture model.

import type { DeploymentModel } from "./deploymentCore";
import { validEnvironmentName } from "./deployPlan";
import type { ArchLoc, ArchModel } from "./webview/architectureTypes";

/** Element ids as `diagram/deployment/ir.ts` makes them. */
export const contextId = (worker: string, i: number): string => `${worker}#c${i}`;
export const bindingId = (worker: string, i: number): string => `${worker}#b${i}`;
export const triggerId = (worker: string, i: number): string => `${worker}#t${i}`;

/** Each element of `model` the architecture model can point at, by id.
 *  A context opens its declaration. A Durable Object binding opens the agent of
 *  the same name when exactly one of the Worker's contexts declares it; a cron
 *  trigger opens the one cron service the Worker's contexts declare. Everything
 *  else (KV, queues, secrets, services, routes, domains) has no declaration the
 *  model can name, so it is absent here and inert on the page. */
export function revealTable(model: DeploymentModel, arch: ArchModel | null | undefined): Map<string, ArchLoc> {
  const out = new Map<string, ArchLoc>();
  if (!arch || !Array.isArray(arch.nodes)) return out;
  const nodes = new Map(arch.nodes.map((n) => [n.name, n] as const));
  for (const w of model.workers) {
    const mine = w.contexts.map((c) => nodes.get(c)).filter((n) => n !== undefined);
    w.contexts.forEach((c, i) => {
      const loc = nodes.get(c)?.loc;
      if (loc) out.set(contextId(w.id, i), loc);
    });
    w.bindings.forEach((b, i) => {
      if (b.kind !== "do") return;
      const hits = mine.flatMap((n) => (n.agents ?? []).filter((a) => a.name === b.name));
      if (hits.length === 1) out.set(bindingId(w.id, i), hits[0].loc);
    });
    const crons = mine.flatMap((n) => (n.services ?? []).filter((s) => s.protocol === "cron"));
    if (crons.length === 1) {
      w.triggers.forEach((t, i) => {
        if (t.kind === "cron") out.set(triggerId(w.id, i), crons[0].loc);
      });
    }
  }
  return out;
}

/** The environments the page's dropdown offers: `default`, the ledger's, and the
 *  one on show (so the dropdown always names what is drawn). Valid names only. */
export function environmentChoices(recorded: readonly string[], current?: string): string[] {
  const names = ["default", ...recorded.filter((n) => n !== "default")];
  if (current !== undefined && !names.includes(current)) names.push(current);
  return names.filter(validEnvironmentName);
}

/** Which environment the command opens on when none is given. Nothing stored means
 *  ask. A stored name that is valid and still listed is used. A stored name that is
 *  valid but no longer listed (a new environment, or one since removed) asks, so a
 *  user can still reach an environment the ledger does not record yet. Only a stored
 *  value that is not a valid name at all falls back to `default`. */
export function chooseEnvironment(stored: unknown, listed: readonly string[]): { kind: "use"; name: string } | { kind: "pick" } {
  if (stored === undefined) return { kind: "pick" };
  if (typeof stored !== "string" || !validEnvironmentName(stored)) return { kind: "use", name: "default" };
  return listed.includes(stored) ? { kind: "use", name: stored } : { kind: "pick" };
}

/** Whether the host may act on a page's request that runs something: only in a
 *  trusted workspace, for a project the host holds, that is a local folder. */
export function pageMayAct(state: { trusted: boolean; hasTarget: boolean; local: boolean }): boolean {
  return state.trusted && state.hasTarget && state.local;
}
