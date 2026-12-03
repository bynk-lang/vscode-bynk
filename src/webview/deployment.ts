// @webview-entry deployment
// #265: the deployment diagram's bundle entry (`out/deployment.js`). Runs in the
// webview's browser context: no `vscode` module, only `acquireVsCodeApi()`.
//
// Draws the `DeploymentPayload` the host embeds as `window.__BYNK_DEPLOYMENT__`
// with the diagram engine (`diagram/deployment/`), in the shared viewport (zoom,
// pan, minimap). Every string in the payload is the compiler's or the project's
// own and is set with `textContent`; the page never parses markup.
//
// It posts `refresh` (Refresh, Retry, Plan…), `selectEnvironment` (the dropdown),
// `reveal` (an element id, never a path), `copyText` and `saveFile` (the toolbar),
// `showVersions` (opt-in; it asks Cloudflare) and `action` (Revert… on a Worker the
// host listed as revertible: it names the action, the environment on show and the
// Worker id, never a flag) and `error`; the host checks every one. "Show secrets" is page state only: it
// filters secret chips (names, never values) from the drawing and posts nothing.
// When there is nothing to draw it says why: never a blank panel.

import { initTabOrder, wireInteraction } from "../diagram/interact";
import { DEPLOYMENT_EXPORT } from "../diagram/export";
import { deploymentMermaid } from "../diagram/deployment/mermaid";
import { canvasMeasurer, type TextMeasurer } from "../diagram/measure";
import { renderDeployment } from "../diagram/deployment/render";
import { ensureDiagramStyles } from "../diagram/style";
import { buildToolbar } from "../diagram/toolbar";
import { DiagramViewport } from "../diagram/viewport";
import { entryLine, type PlanEntry } from "../deployPlan";
import { ghostWord } from "../diagram/deployment/ir";
import { DRIFT_VIEWS, driftGlyph, driftText } from "../deploymentOverlayCore";
import { VERSIONS_BUTTON_TITLE, versionsLine } from "../deploymentFacetsCore";
import type { DeploymentNotice, DeploymentPayload } from "../deploymentDiagramCore";
import type { DeploymentUpdate } from "./deploymentTypes";

interface VsCodeApi {
  postMessage(message: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;
const vscodeApi = acquireVsCodeApi();

function fontFamily(): string {
  const value = getComputedStyle(document.body).getPropertyValue("--vscode-font-family").trim();
  return value || "sans-serif";
}

let measurer: { font: string; measure: TextMeasurer } | undefined;
function measurerFor(font: string): TextMeasurer {
  if (measurer?.font !== font) measurer = { font, measure: canvasMeasurer(font) };
  return measurer.measure;
}

const viewport = new DiagramViewport(document);
let drawing: { drawing: import("../diagram/viewport").Drawing; name: string } | null = null;
/** What is drawn now, for the Mermaid copy. */
let current: DeploymentPayload | undefined;
/** Page state only (decision 9: on by default). Never sent to the host. */
let showSecrets = true;
let planningNow = false;
/** The elements the host can open, as id → id: `wireInteraction` reads it at event time. */
const openable = new Map<string, string>();
const toolbar = buildToolbar({
  viewport,
  post: (m) => vscodeApi.postMessage(m),
  // The Mermaid copy leaves secret names out whatever the toggle says (decision 10).
  mermaid: () => {
    const m = current?.model ?? current?.skeleton;
    return m ? deploymentMermaid(m) : null;
  },
  drawing: () => drawing,
  fontFamily,
  exportKind: DEPLOYMENT_EXPORT,
});
wireInteraction(viewport.element, openable, {
  reveal: (id) => vscodeApi.postMessage({ type: "reveal", id }),
});

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function refreshButton(label: string, id: string): HTMLButtonElement {
  const b = el("button", label);
  b.id = id;
  b.addEventListener("click", () => vscodeApi.postMessage({ type: "refresh" }));
  return b;
}

/** The dropdown's "Other…" entry. Not an environment name: `validEnvironmentName` refuses a
 *  leading `\u0000`, and the page never posts it as one. */
const OTHER = "\u0000other";

/** The environment dropdown, when the host listed environments; else the name alone.
 *  A pick posts the name only: the host checks it against its own list. */
function environmentControl(payload: DeploymentPayload, planning: boolean): HTMLElement {
  const wrap = el("label", undefined, "bynk-deploy-env");
  wrap.append(el("strong", "Environment: "));
  const names = payload.environments ?? [];
  if (names.length === 0) {
    wrap.append(payload.environment);
    return wrap;
  }
  const select = el("select");
  select.id = "bynk-deploy-environment";
  select.disabled = planning;
  for (const n of names) {
    const o = el("option", n);
    o.value = n;
    o.selected = n === payload.environment;
    select.append(o);
  }
  // "Other…" asks the host to open its own picker; the page names no environment.
  const other = el("option", "Other…");
  other.value = OTHER;
  select.append(other);
  select.addEventListener("change", () => {
    if (select.value === OTHER) {
      select.value = payload.environment;
      vscodeApi.postMessage({ type: "pickEnvironment" });
    } else if (select.value !== payload.environment) {
      vscodeApi.postMessage({ type: "selectEnvironment", name: select.value });
    }
  });
  wrap.append(select);
  return wrap;
}

function secretsToggle(): HTMLElement {
  const wrap = el("label", undefined, "bynk-deploy-secrets");
  const box = el("input");
  box.type = "checkbox";
  box.id = "bynk-deploy-show-secrets";
  box.checked = showSecrets;
  box.addEventListener("change", () => {
    showSecrets = box.checked;
    const root = document.getElementById("root");
    if (current && root) render(root, current, planningNow);
  });
  wrap.append(box, " Show secrets");
  wrap.title = "Secret names only: the plan carries no values. Exports draw what is shown; the Mermaid copy never includes secrets.";
  return wrap;
}

function entryList(title: string, entries: readonly PlanEntry[], cls: string): HTMLElement {
  const s = el("section", undefined, `bynk-deploy-entries ${cls}`);
  s.append(el("h2", title));
  const ul = el("ul");
  for (const e of entries) ul.append(el("li", entryLine(e)));
  s.append(ul);
  return s;
}

function noticeBlock(n: DeploymentNotice, planning: boolean, hasSkeleton: boolean): HTMLElement {
  const s = el("section", undefined, `bynk-deploy-notice bynk-deploy-notice--${n.kind}`);
  s.setAttribute("role", n.kind === "refused" || n.kind === "failed" ? "alert" : "status");
  s.append(el("h2", n.title), el("p", n.text));
  // Under a skeleton the "Plan…" button is the way to try again: not two buttons.
  if ((n.kind === "cancelled" || n.kind === "failed") && !hasSkeleton) {
    const b = refreshButton("Retry", "bynk-deploy-retry");
    b.disabled = planning;
    s.append(b);
  }
  return s;
}

function render(root: HTMLElement, payload: DeploymentPayload, planning: boolean): void {
  ensureDiagramStyles(document);
  current = payload;
  planningNow = planning;
  openable.clear();
  for (const id of payload.revealable ?? []) openable.set(id, id);
  const page = el("div", undefined, "bynk-deploy-page");

  const bar = el("div", undefined, "bynk-diagram-actions bynk-deploy-bar");
  bar.append(environmentControl(payload, planning));
  const refresh = refreshButton("Refresh", "bynk-deploy-refresh");
  refresh.disabled = planning;
  refresh.title = "Plan again: this builds the project and runs Wrangler to measure size";
  bar.append(refresh);
  if (payload.model && payload.planned) {
    const v = el("button", payload.versions?.kind === "running" ? "Asking Cloudflare…" : "Show versions");
    v.id = "bynk-deploy-show-versions";
    v.title = VERSIONS_BUTTON_TITLE;
    v.disabled = planning || payload.versions?.kind === "running";
    v.addEventListener("click", () => vscodeApi.postMessage({ type: "showVersions" }));
    bar.append(v);
  }
  bar.append(secretsToggle());
  if (planning) bar.append(el("span", "Planning…", "bynk-deploy-planning"));
  page.append(bar);

  if (payload.notice) page.append(noticeBlock(payload.notice, planning, payload.skeleton !== undefined));
  if (payload.skeleton) page.append(skeletonBlock(planning));
  if (payload.stale && payload.planned) page.append(staleBlock(planning));
  if (payload.versions && payload.model) {
    const v = el("section", undefined, `bynk-deploy-notice bynk-deploy-versions bynk-deploy-versions--${payload.versions.kind}`);
    v.setAttribute("role", payload.versions.kind === "failed" || payload.versions.kind === "credentials" ? "alert" : "status");
    v.append(el("h2", "Versions"), el("p", payload.versions.text));
    page.append(v);
  }
  if (payload.refusals.length > 0) page.append(entryList("Refusals", payload.refusals, "bynk-deploy-refusals"));
  if (payload.warnings.length > 0) page.append(entryList("Warnings", payload.warnings, "bynk-deploy-warnings"));
  if (payload.stderr) {
    const s = el("section", undefined, "bynk-deploy-entries bynk-deploy-warnings bynk-deploy-stderr");
    s.append(el("h2", "What bynk printed"), el("pre", payload.stderr));
    page.append(s);
  }

  const model = payload.model ?? payload.skeleton;
  if (model) {
    if (model.workers.length === 0) {
      page.append(
        el(
          "p",
          payload.model ? "The plan has no Workers to draw." : "Nothing is declared in bynk.toml or recorded in bynk.deploy.lock to draw yet.",
          "bynk-deploy-empty",
        ),
      );
    } else {
      page.append(toolbar, viewport.element);
      const revert = revertSection(payload, planning);
      if (revert) page.append(revert);
      page.append(legend(payload));
    }
  }
  root.replaceChildren(page);
  // The minimap belongs to a drawing: nothing to draw, nothing left of the last one.
  if (!model || model.workers.length === 0) viewport.minimapElement.remove();
  if (model && model.workers.length > 0) {
    document.body.appendChild(viewport.minimapElement);
    const font = fontFamily();
    void renderDeployment(
      model,
      { measure: measurerFor(font), fontFamily: font, revealable: new Set(openable.keys()) },
      payload.overlay,
      { secrets: showSecrets },
    ).then(
      (r) => {
        drawing = { drawing: r.drawing, name: `deployment-${payload.environment}` };
        viewport.show(r.drawing);
        initTabOrder(viewport.element);
        if (model.orphans.length > 0) page.append(orphans(model.orphans));
      },
      (err) => {
        root.append(el("p", `Failed to render diagram: ${String(err)}`, "bynk-deploy-error"));
        vscodeApi.postMessage({ type: "error", message: `render failed: ${String(err)}` });
      },
    );
  }
}

/** "Revert…" for each Worker the host listed (the ledger records it). The button posts the
 *  action, the environment on show and the Worker id: the host checks all three, then runs
 *  the same dry-run-then-confirm revert as the Environments view. */
function revertSection(p: DeploymentPayload, planning: boolean): HTMLElement | undefined {
  const model = p.model;
  const ids = new Set(p.revertable ?? []);
  if (!model || ids.size === 0) return undefined;
  const s = el("section", undefined, "bynk-deploy-actions");
  s.append(el("h2", "Revert"));
  s.append(el("p", "Goes back to the previous deployment. bynk checks first and asks you to confirm; nothing changes before that.", "bynk-deploy-note"));
  const ul = el("ul");
  for (const w of model.workers) {
    if (!ids.has(w.id)) continue;
    const li = el("li");
    li.append(el("strong", w.id), w.facets.versions ? ` ${versionsLine(w.facets.versions)} ` : " ");
    const b = el("button", "Revert…");
    b.title = `Check, then confirm, a revert of ${w.id} in ${p.environment}`;
    b.disabled = planning;
    b.addEventListener("click", () => vscodeApi.postMessage({ type: "action", action: "revert", environment: p.environment, worker: w.id }));
    li.append(b);
    ul.append(li);
  }
  s.append(ul);
  return s;
}

/** Before a plan: the groups and the ledger, drawn. Running nothing: the button is
 *  the only thing that plans, and it posts the same `refresh` the Refresh button does. */
function skeletonBlock(planning: boolean): HTMLElement {
  const s = el("section", undefined, "bynk-deploy-notice bynk-deploy-skeleton");
  s.setAttribute("role", "status");
  s.append(
    el("h2", planning ? "Not planned yet — planning…" : "Not planned yet"),
    el(
      "p",
      "Drawn from bynk.toml's Worker groups and bynk.deploy.lock only: no bindings, triggers or actions until a plan runs. A plan builds the project and may run Wrangler to measure size.",
    ),
  );
  const b = refreshButton("Plan…", "bynk-deploy-plan");
  b.disabled = planning;
  s.append(b);
  return s;
}

/** A source file changed after this plan started. Nothing re-plans by itself. */
function staleBlock(planning: boolean): HTMLElement {
  const s = el("section", undefined, "bynk-deploy-notice bynk-deploy-stale");
  s.setAttribute("role", "status");
  s.append(el("h2", "This plan is out of date"), el("p", "The project has changed since this plan: Refresh to plan again."));
  const b = refreshButton("Refresh", "bynk-deploy-stale-refresh");
  b.disabled = planning;
  s.append(b);
  return s;
}

const DRIFT_MEANING: Record<(typeof DRIFT_VIEWS)[number], string> = {
  "in-sync": "what is live matches the working tree (tint and words, never colour alone)",
  compatible: "the working tree changed a contract; callers of the live one still work",
  breaking: "the working tree changed a contract; callers of the live one would break",
  changed: "a contract differs from what is live (no verdict: an older ledger or language server)",
  added: "a service the working tree has and the live Worker does not",
  removed: "a live service the working tree no longer has",
  "not-deployed": "bynk.deploy.lock records no successful push of this Worker",
  unknown: "the language server could not say: the diagram still draws from what it has",
};

function legend(p: DeploymentPayload): HTMLElement {
  const s = el("section", undefined, "bynk-deploy-legend");
  s.setAttribute("aria-label", "Legend");
  const rows: [string, string][] = [
    ["Dashed box", "a Worker that has not been deployed yet (+ deploy); a solid box is a redeploy"],
    ["Numbered badge", "upload order: dependencies first"],
    ["Solid arrow", "a service binding: the Worker calls the other"],
    ["Dashed arrow", "a queue: the producer sends to the queue the consumer reads"],
    ["▣ R2 bucket", "a bucket the Worker binds, with what the next deploy does (create, reuse, or ⚠ recreate, tinted amber: a changed jurisdiction makes a new bucket and leaves the old one and its objects where they are)"],
    ["▤ D1 database", "a database the Worker binds, with create or reuse; its migrations are in the tooltip (the plan cannot say which are unapplied)"],
    ["Rounded rows", "triggers: crons, routes, custom domains. Routes and domains are reported only for a Worker group"],
    ["Dashed, faded box", "in the ledger, not in the manifest: reported only, never connected, never removed here (no --prune)"],
    ["Size line", "the uncompressed bundle against the Worker size limit; ⚠ past 80%, ✗ over the limit (the compressed size is not limited, and is in the tooltip). Absent when bynk reported no size"],
    ["Versions line", "live and rollback-target versions: only after Show versions, which asks Cloudflare"],
    ["Red outline, \"refused\"", "a Worker a refusal names; the refusals above are the compiler's own text"],
    ...DRIFT_VIEWS.map((d): [string, string] => [`${driftGlyph(d)} ${driftText(d)}`, DRIFT_MEANING[d]]),
  ];
  for (const [k, v] of rows) {
    const para = el("p", undefined, "bynk-deploy-note");
    para.append(el("strong", `${k}: `), v);
    s.append(para);
  }
  if (p.model && !p.model.capabilities.queueRoles) {
    s.append(el("p", "No queue arrows: this bynk does not report each queue's role.", "bynk-deploy-note"));
  }
  return s;
}

function orphans(list: readonly { kind: string; name: string; worker?: string }[]): HTMLElement {
  const s = el("section", undefined, "bynk-deploy-orphans");
  s.append(el("h2", "In the ledger, not in the manifest"));
  s.append(el("p", "bynk reports these and never removes them here (no --prune).", "bynk-deploy-note"));
  const ul = el("ul");
  for (const o of list) ul.append(el("li", `${ghostWord(o.kind)}: ${o.name}${o.worker ? ` (on ${o.worker})` : ""}`));
  s.append(ul);
  return s;
}

window.addEventListener("message", (event: MessageEvent<DeploymentUpdate>) => {
  const m = event.data;
  const root = document.getElementById("root");
  if (m?.type === "deployment" && m.payload && root) render(root, m.payload, m.planning === true);
});

const root = document.getElementById("root");
const initial = (window as unknown as { __BYNK_DEPLOYMENT__?: DeploymentUpdate }).__BYNK_DEPLOYMENT__;
if (root) {
  if (initial?.payload) render(root, initial.payload, initial.planning === true);
  else root.textContent = "No deployment to show.";
}
