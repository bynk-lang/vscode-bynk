// The deploy plan's markup (#2101), apart from `deployPlan.ts` (#333 slice 3): the plan, its argument
// lists and its outcomes stay in the core because the lazy bodies of Revert and the deployment diagram
// read them; this half is the deploy body's, and the sweep view's (`PLAN_CSS`). `vscode`-free.

import { commandLine, type DeployPlan, type DeployTarget, deployArgs, entryLine } from "./deployPlan";
import { escapeHtml } from "./escapeHtml";

export interface PlanViewOptions {
  target: DeployTarget;
  /** Offer the Deploy button (Bynk: Deploy…); `false` for Show Deploy Plan. */
  canDeploy: boolean;
  /** Warnings the dry run printed on stderr, shown above the plan. */
  warnings?: string;
  /** #221: the readiness check's verdict, as a line above the plan with a way
   *  into its panel. Absent when the plan was not preceded by the check. */
  readiness?: { line: string; tone: "ready" | "warnings" | "blocked" };
}

const ORIGIN_NOTE: Record<string, string> = {
  declared: "required: give it a value with a secrets file, the environment, or the driver's prompt",
  read: "read by a handler; optional",
  supplied: "named by you",
  managed: "minted by bynk",
};

/** The plan view's body markup. Buttons carry `data-action`, which the host
 *  view's script posts back. Every CLI-supplied string is escaped. */
export function renderPlanHtml(plan: DeployPlan, opts: PlanViewOptions): string {
  const e = escapeHtml;
  const env = e(plan.environment);
  const out: string[] = [];
  out.push(`<header class="env"><h1>Deploy plan: <span class="env-name">${env}</span></h1>`);
  out.push(
    `<p class="scope">${opts.target.context ? `Context <code>${e(opts.target.context)}</code> only` : "Whole project"}` +
      (opts.target.secretsFile ? `, secrets from <code>${e(opts.target.secretsFile)}</code>` : "") +
      `</p></header>`,
  );
  if (opts.readiness) {
    out.push(
      `<p class="readiness ${opts.readiness.tone}">${e(opts.readiness.line)} ` +
        `<button class="link" data-action="readiness">Check Deploy Readiness</button></p>`,
    );
  }
  const warningText = [opts.warnings?.trim() ?? "", ...(plan.warnings ?? []).map(entryLine)].filter((t) => t !== "").join("\n");
  if (warningText) {
    out.push(`<section class="warnings"><h2>Warnings</h2><pre>${e(warningText)}</pre></section>`);
  }
  if (plan.order.length > 0) {
    out.push(
      `<section><h2>Order</h2><ol class="order">${plan.order.map((w) => `<li><code>${e(w)}</code></li>`).join("")}</ol></section>`,
    );
  }
  const orphanCount = plan.orphans.kv.length + plan.orphans.workers.length + plan.orphans.queues.length;
  if (orphanCount > 0) {
    const items = [
      ...plan.orphans.workers.map((w) => `<li>Worker <code>${e(w)}</code></li>`),
      ...plan.orphans.kv.map(
        (k) => `<li>KV namespace <code>${e(k.binding ?? "KV")}</code> of <code>${e(k.worker)}</code></li>`,
      ),
      ...plan.orphans.queues.map((q) => `<li>Queue <code>${e(q)}</code></li>`),
    ];
    out.push(
      `<section class="orphans"><h2>Orphans</h2><p>Recorded in <code>bynk.deploy.lock</code> but no longer declared. This deploy leaves them in place. To delete the KV namespaces and queues, run <code>bynk deploy --env ${env} --prune</code> in a terminal.</p><ul>${items.join("")}</ul></section>`,
    );
  }
  for (const c of plan.contexts) {
    const rows: string[] = [];
    for (const k of c.kv) rows.push(row(k.action, `KV <code>${e(k.binding)}</code> → <code>${e(k.namespace)}</code>`));
    for (const q of c.queues) rows.push(row(q.action, `queue <code>${e(q.queue)}</code>`));
    for (const d of c.durableObjects) {
      rows.push(row("advisory", `Durable Object <code>${e(d.class)}</code> (${e(d.storage)}; reconciled by ${e(d.reconciledBy)})`));
    }
    for (const s of c.secrets) {
      const note = ORIGIN_NOTE[s.origin] ?? s.origin;
      rows.push(
        row(s.action, `secret <code>${e(s.name)}</code> <span class="origin">${e(note)}</span>`, s.origin === "declared" ? "required" : ""),
      );
    }
    for (const f of c.foreignServices) {
      rows.push(row("bind", `foreign Worker <code>${e(f.worker)}</code> as <code>${e(f.binding)}</code> (not created by bynk)`));
    }
    if (c.bindsTo.length > 0) {
      rows.push(row("bind", `calls ${c.bindsTo.map((w) => `<code>${e(w)}</code>`).join(", ")}`));
    }
    const incomplete = c.secretsComplete
      ? ""
      : `<p class="incomplete">This context also reads secrets the compiler cannot name, so the list above is not everything it needs. Pass them with a secrets file.</p>`;
    out.push(
      `<section class="context"><h2><span class="action">${e(c.action)}</span> <code>${e(c.worker)}</code></h2><ul class="rows">${rows.join("")}</ul>${incomplete}</section>`,
    );
  }
  const buttons: string[] = [];
  if (opts.canDeploy) {
    buttons.push(`<button class="primary" data-action="deploy">Deploy to ${env}…</button>`);
  }
  buttons.push(`<button data-action="secretsFile">Choose secrets file…</button>`);
  buttons.push(`<button data-action="refresh">Refresh plan</button>`);
  out.push(`<footer class="actions">${buttons.join("")}</footer>`);
  if (opts.canDeploy) {
    out.push(
      `<p class="note">Deploy runs <code>${e(commandLine(deployArgs(opts.target, "deploy")))}</code> in a terminal. <code>bynk</code> asks you to confirm before it creates anything or publishes a Worker.</p>`,
    );
  }
  return out.join("\n");
}

function row(action: string, body: string, cls = ""): string {
  return `<li class="${cls}"><span class="action">${escapeHtml(action)}</span> ${body}</li>`;
}

export const PLAN_CSS = `
  .env { border-bottom: 1px solid var(--vscode-panel-border); margin-bottom: 12px; }
  .env-name { color: var(--vscode-editorWarning-foreground); }
  .action { display: inline-block; min-width: 6em; font-family: var(--vscode-editor-font-family); opacity: 0.8; }
  ul.rows { list-style: none; padding-left: 0; }
  ul.rows li { margin: 2px 0; }
  li.required { color: var(--vscode-editorWarning-foreground); }
  .origin { opacity: 0.75; font-size: 0.9em; }
  .orphans, .warnings, .incomplete { border-left: 3px solid var(--vscode-editorWarning-foreground); padding-left: 8px; }
  .warnings pre { white-space: pre-wrap; }
  footer.actions { margin-top: 16px; display: flex; gap: 8px; flex-wrap: wrap; }
  button { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: none; padding: 4px 12px; cursor: pointer; }
  button.primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  .note { opacity: 0.8; }
  .readiness { border-left: 3px solid var(--vscode-testing-iconPassed, var(--vscode-charts-green)); padding-left: 8px; }
  .readiness.warnings { border-left-color: var(--vscode-editorWarning-foreground); }
  .readiness.blocked { border-left-color: var(--vscode-errorForeground); }
  button.link { background: none; color: var(--vscode-textLink-foreground); padding: 0; text-decoration: underline; }
`;
