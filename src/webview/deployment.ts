// @webview-entry deployment
// #265: the deployment diagram's bundle entry (`out/deployment.js`). Runs in the
// webview's browser context: no `vscode` module, only `acquireVsCodeApi()`.
//
// Draws the `DeploymentPayload` the host embeds as `window.__BYNK_DEPLOYMENT__`
// with the diagram engine (`diagram/deployment/`), in the shared viewport (zoom,
// pan, minimap). Every string in the payload is the compiler's or the project's
// own and is set with `textContent`; the page never parses markup.
//
// It posts only `refresh` (from the Refresh and Retry buttons) and `error`; the
// host checks both. When there is nothing to draw it says why: never a blank panel.

import { initTabOrder } from "../diagram/interact";
import { canvasMeasurer, type TextMeasurer } from "../diagram/measure";
import { renderDeployment } from "../diagram/deployment/render";
import { ensureDiagramStyles } from "../diagram/style";
import { buildToolbar } from "../diagram/toolbar";
import { DiagramViewport } from "../diagram/viewport";
import { entryLine, type PlanEntry } from "../deployPlan";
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
const toolbar = buildToolbar({
  viewport,
  post: (m) => vscodeApi.postMessage(m),
  drawing: () => drawing,
  fontFamily,
});
// Export (Save as SVG/PNG) is slice 4; this slice's toolbar is zoom only.
for (const b of Array.from(toolbar.querySelectorAll("button"))) {
  if (/^Save|Copy/.test(b.textContent ?? "")) b.remove();
}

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

function entryList(title: string, entries: readonly PlanEntry[], cls: string): HTMLElement {
  const s = el("section", undefined, `bynk-deploy-entries ${cls}`);
  s.append(el("h2", title));
  const ul = el("ul");
  for (const e of entries) ul.append(el("li", entryLine(e)));
  s.append(ul);
  return s;
}

function noticeBlock(n: DeploymentNotice, planning: boolean): HTMLElement {
  const s = el("section", undefined, `bynk-deploy-notice bynk-deploy-notice--${n.kind}`);
  s.setAttribute("role", n.kind === "refused" || n.kind === "failed" ? "alert" : "status");
  s.append(el("h2", n.title), el("p", n.text));
  if (n.kind === "cancelled" || n.kind === "failed") {
    const b = refreshButton("Retry", "bynk-deploy-retry");
    b.disabled = planning;
    s.append(b);
  }
  return s;
}

function render(root: HTMLElement, payload: DeploymentPayload, planning: boolean): void {
  ensureDiagramStyles(document);
  const page = el("div", undefined, "bynk-deploy-page");

  const bar = el("div", undefined, "bynk-diagram-actions bynk-deploy-bar");
  bar.append(el("strong", `Environment: ${payload.environment}`));
  const refresh = refreshButton("Refresh", "bynk-deploy-refresh");
  refresh.disabled = planning;
  refresh.title = "Plan again: this builds the project and runs Wrangler to measure size";
  bar.append(refresh);
  if (planning) bar.append(el("span", "Planning…", "bynk-deploy-planning"));
  page.append(bar);

  if (payload.notice) page.append(noticeBlock(payload.notice, planning));
  if (payload.refusals.length > 0) page.append(entryList("Refusals", payload.refusals, "bynk-deploy-refusals"));
  if (payload.warnings.length > 0) page.append(entryList("Warnings", payload.warnings, "bynk-deploy-warnings"));
  if (payload.stderr) {
    const s = el("section", undefined, "bynk-deploy-entries bynk-deploy-warnings bynk-deploy-stderr");
    s.append(el("h2", "What bynk printed"), el("pre", payload.stderr));
    page.append(s);
  }

  const model = payload.model;
  if (model) {
    if (model.workers.length === 0) {
      page.append(el("p", "The plan has no Workers to draw.", "bynk-deploy-empty"));
    } else {
      page.append(toolbar, viewport.element, legend(payload));
    }
  }
  root.replaceChildren(page);
  // The minimap belongs to a drawing: nothing to draw, nothing left of the last one.
  if (!model || model.workers.length === 0) viewport.minimapElement.remove();
  if (model && model.workers.length > 0) {
    document.body.appendChild(viewport.minimapElement);
    const font = fontFamily();
    void renderDeployment(model, { measure: measurerFor(font), fontFamily: font }).then(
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

function legend(p: DeploymentPayload): HTMLElement {
  const s = el("section", undefined, "bynk-deploy-legend");
  s.setAttribute("aria-label", "Legend");
  const rows: [string, string][] = [
    ["Dashed box", "a Worker that has not been deployed yet (+ deploy); a solid box is a redeploy"],
    ["Numbered badge", "upload order: dependencies first"],
    ["Solid arrow", "a service binding: the Worker calls the other"],
    ["Dashed arrow", "a queue: the producer sends to the queue the consumer reads"],
    ["Rounded rows", "triggers: crons, routes, custom domains. Routes and domains are reported only for a Worker group"],
  ];
  for (const [k, v] of rows) {
    const para = el("p", undefined, "bynk-deploy-note");
    para.append(el("strong", `${k}: `), v);
    s.append(para);
  }
  if (!p.model?.capabilities.queueRoles) {
    s.append(el("p", "No queue arrows: this bynk does not report each queue's role.", "bynk-deploy-note"));
  }
  return s;
}

function orphans(list: readonly { kind: string; name: string; worker?: string }[]): HTMLElement {
  const s = el("section", undefined, "bynk-deploy-orphans");
  s.append(el("h2", "In the ledger, not in the manifest"));
  s.append(el("p", "bynk reports these and never removes them here (no --prune).", "bynk-deploy-note"));
  const ul = el("ul");
  for (const o of list) ul.append(el("li", `${o.kind}: ${o.name}${o.worker ? ` (on ${o.worker})` : ""}`));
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
