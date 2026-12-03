// @webview-entry
// #2196: the agent state view's bundle entry (`out/state.js`). Runs in the
// webview's browser context.
//
// Renders the `AgentStatePayload` the host embeds as
// `window.__BYNK_AGENT_STATE__`: for the selected state field, its state
// machine and the handler x state table, which is the exact record (track
// §3.4). Everything links to source: table cells to their edge, handler names
// to the handler, states to the field and transitions to their write. The
// host reports the handler under the cursor as the view's `focus`; its row
// and transitions are highlighted without re-requesting the model.
//
// Model-diagrams slice 6: the machine is drawn by the diagram engine in UML
// state machine notation (`diagram/structure/stateMachine.ts`, laid out top
// to bottom by ELK), not Mermaid. It sits in the shared viewport (zoom, pan)
// with the shared toolbar: Copy as Mermaid (`state-gen.ts`, now an
// exporter), Save as SVG or PNG. Colours are CSS over `--vscode-*`, so a
// theme switch needs no redraw.

import { focusedRef, initTabOrder, restoreFocus, wireInteraction } from "../diagram/interact";
import { canvasMeasurer, type TextMeasurer } from "../diagram/measure";
import { drawStructure } from "../diagram/structure/draw";
import { layoutStructure } from "../diagram/structure/layout";
import { locsOf } from "../diagram/structure/locs";
import { toStateDiagram } from "../diagram/structure/stateMachine";
import { ensureDiagramStyles } from "../diagram/style";
import { SEQUENCE_EXPORT } from "../diagram/export";
import { buildToolbar } from "../diagram/toolbar";
import type { Drawing } from "../diagram/viewport";
import { DiagramViewport } from "../diagram/viewport";
import type { ArchLoc } from "./architectureTypes";
import { type LiveView, startLiveView, type ViewState, type VsCodeApi } from "./live";
import { applyCoverageMarks, coverageBar } from "./coverageMarks";
import { type StateCoverage, stateCoverage, tallyText } from "../modelCoverageCore";
import { cellEdges, cellText, toMermaidState, violationsFrom, writeText } from "./state-gen";
import type { AgentStatePayload, InstanceMessage, InstanceView, StateMachine } from "./stateTypes";
import type { Range, RevealMessage } from "./types";

declare function acquireVsCodeApi(): VsCodeApi;

const vscodeApi = acquireVsCodeApi();

// Kept across live updates (not across a reload): which field is shown,
// whether unchanged outcomes are drawn, and the handler under the cursor.
let selectedField: string | undefined;
let showUnchanged = false;
let effectsOpen = false;
/** #144: whether the coverage overlay is drawn (when there is coverage). */
let showCoverage = true;
let focus: string | undefined;
let current: AgentStatePayload | null = null;
let machineShown: StateMachine | undefined;
let drawing: Drawing | undefined;
/** Sources by IR id for the current drawing, refilled on each render. */
const locs = new Map<string, ArchLoc>();
/** #145: the live instance chosen, what the host last read of it, and the
 *  history step being looked at (`undefined`: the latest, i.e. now). Kept
 *  across live updates; the host maps `ref` back to a listed instance. */
let selectedRef: string | undefined;
let instance: InstanceView | undefined;
let instanceFailure: string | undefined;
let selectedStep: number | undefined;
/** The payload whose instance was last requested, so a control's re-render
 *  does not ask the host again (an update does). */
let requestedFor: AgentStatePayload | null = null;
/** The shared render queue: controls re-render through it (#2206 review). */
let live: LiveView | undefined;

function reveal(uri: string, range: Range): void {
  const message: RevealMessage = { type: "reveal", uri, range };
  vscodeApi.postMessage(message);
}

function clickable(el: Element, uri: string, range: Range): void {
  (el as HTMLElement).style.cursor = "pointer";
  el.addEventListener("click", (ev) => {
    ev.stopPropagation();
    reveal(uri, range);
  });
}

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
viewport.element.classList.add("bynk-viewport--inline");
const actionsBar = buildToolbar({
  viewport,
  post: (m) => vscodeApi.postMessage(m),
  mermaid: () => (machineShown ? toMermaidState(machineShown, { showUnchanged }).text : null),
  drawing: () =>
    drawing && current && machineShown
      ? { drawing, name: `${current.model.agent}-${machineShown.field}` }
      : null,
  fontFamily,
  exportKind: SEQUENCE_EXPORT,
});
let wired = false;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function renderEmpty(root: HTMLElement, payload: AgentStatePayload): void {
  const { model } = payload;
  const title = el("h2");
  const agent = el("a", model.agent);
  clickable(agent, payload.uri, model.range);
  title.append(agent);
  const p = el("p", undefined, "muted");
  p.append("No state machine: no ");
  p.append(el("code", "store"));
  p.append(" Cell holds an enum or sum type. What each handler does instead:");
  root.append(title, p);
  liveSection(root, payload, undefined);
  effects(root, payload);
}

/** #2198: per handler, one row per merged path — its conditions, what it
 *  writes (each write links to source), reads and calls, and what it yields. */
function effects(root: HTMLElement, payload: AgentStatePayload): void {
  const { model, uri } = payload;
  for (const h of model.effects ?? []) {
    const range = model.handlers.find((x) => x.name === h.handler)?.range;
    const section = el("div", undefined, "effects");
    section.dataset.handler = h.handler;
    const heading = el("h3");
    const link = el("a", `${h.handler}()`);
    if (range) clickable(link, uri, range);
    heading.append(link);
    section.append(heading);
    if (h.truncated) {
      section.append(el("p", "Too many paths to analyse.", "muted"));
      root.append(section);
      continue;
    }
    const t = el("table", undefined, "states effects-table");
    const head = el("tr");
    for (const c of ["When", "Writes", "Reads", "Calls", "Yields"]) head.append(el("th", c));
    t.append(el("thead"));
    t.tHead?.append(head);
    const body = el("tbody");
    for (const r of h.rows) {
      const row = el("tr");
      row.append(el("td", r.guards.length > 0 ? r.guards.join(" && ") : "always", r.guards.length > 0 ? "" : "muted"));
      const writes = el("td");
      if (r.writes.length === 0) {
        writes.textContent = "—";
        writes.classList.add("muted");
      }
      for (const w of r.writes) {
        const entry = el("div", writeText(w), "entry moves");
        clickable(entry, uri, w.range);
        writes.append(entry);
      }
      row.append(writes);
      row.append(el("td", r.reads.join(", ") || "—", r.reads.length > 0 ? "" : "muted"));
      row.append(el("td", r.calls.map((c) => `${c}()`).join(", ") || "—", r.calls.length > 0 ? "" : "muted"));
      row.append(el("td", r.outcomes.join(" | ") || "()", r.outcomes.length > 0 ? "" : "muted"));
      body.append(row);
    }
    t.append(body);
    section.append(t);
    root.append(section);
  }
}

function controls(root: HTMLElement, payload: AgentStatePayload, machine: StateMachine): void {
  const bar = el("div", undefined, "controls");
  const title = el("h2");
  const agent = el("a", payload.model.agent);
  clickable(agent, payload.uri, payload.model.range);
  title.append(agent, document.createTextNode("."));
  if (payload.model.machines.length > 1) {
    const select = el("select");
    select.id = "bynk-state-field";
    select.setAttribute("aria-label", "State field");
    for (const m of payload.model.machines) {
      const opt = el("option", m.field);
      opt.value = m.field;
      opt.selected = m.field === machine.field;
      select.append(opt);
    }
    select.addEventListener("change", () => {
      selectedField = select.value;
      live?.rerender();
    });
    title.append(select);
  } else {
    const field = el("a", machine.field);
    clickable(field, payload.uri, machine.fieldRange);
    title.append(field);
  }
  bar.append(title);

  const label = el("label");
  const box = el("input");
  box.type = "checkbox";
  box.id = "bynk-state-unchanged";
  box.checked = showUnchanged;
  box.addEventListener("change", () => {
    showUnchanged = box.checked;
    live?.rerender();
  });
  label.append(box, document.createTextNode(" Show unchanged outcomes in the diagram"));
  bar.append(label);
  root.append(bar);
  const cov = payload.coverage;
  if (cov) {
    const sc = stateCoverage(machine, cov);
    root.append(
      coverageBar(cov, [tallyText(sc.tally, "transition")], showCoverage, (on) => {
        showCoverage = on;
        live?.rerender();
      }),
    );
  }
}

/** #144: the machine's coverage, when there is a run and the overlay is on. */
function coverageOf(payload: AgentStatePayload, machine: StateMachine): StateCoverage | undefined {
  return payload.coverage && showCoverage ? stateCoverage(machine, payload.coverage) : undefined;
}

/** The machine, drawn by the engine into the shared viewport. */
async function diagram(
  root: HTMLElement,
  payload: AgentStatePayload,
  machine: StateMachine,
  keep: string | null,
): Promise<void> {
  ensureDiagramStyles(document);
  const font = fontFamily();
  const structure = toStateDiagram(machine, { uri: payload.uri, showUnchanged, current: currentState(machine) });
  try {
    const scene = await layoutStructure(structure, measurerFor(font), { direction: "DOWN" });
    drawing = drawStructure(scene, { title: `States of ${payload.model.agent}.${machine.field}`, fontFamily: font });
  } catch (err) {
    drawing = undefined;
    root.append(el("div", `Failed to render diagram: ${String(err)}`, "diagram"));
    return;
  }
  machineShown = machine;
  locs.clear();
  for (const [id, loc] of locsOf(structure)) locs.set(id, loc);
  root.append(actionsBar, viewport.element);
  if (!viewport.minimapElement.isConnected) document.body.appendChild(viewport.minimapElement);
  if (!wired) {
    wired = true;
    wireInteraction<ArchLoc>(viewport.element, locs, {
      reveal: (loc) => reveal(loc.uri, loc.range),
      hover: (loc) => vscodeApi.postMessage({ type: "highlight", uri: loc?.uri ?? "", range: loc?.range ?? null }),
    });
  }
  viewport.show(drawing);
  const cov = coverageOf(payload, machine);
  if (cov) {
    // #144: untested transitions and states, on the engine's elements.
    const marks: Record<string, "covered" | "partial" | "uncovered" | "unmeasured"> = { ...cov.transitions };
    for (const [s, v] of Object.entries(cov.states)) if (v === "untested") marks[`state:${s}`] = "uncovered";
    applyCoverageMarks(viewport.element, marks);
  }
  initTabOrder(viewport.element);
  restoreFocus(viewport.element, keep);
}

/** #145: the state to mark on the diagram: the chosen history step's, else
 *  the instance's stored state now. */
function currentState(machine: StateMachine): string | null {
  if (!instance?.exists || !instance.readable) return null;
  if (selectedStep !== undefined) return instance.history[selectedStep]?.states[machine.field]?.to ?? null;
  return instance.states[machine.field] ?? null;
}

function requestInstance(): void {
  if (selectedRef === undefined) return;
  vscodeApi.postMessage({ type: "inspectInstance", ref: selectedRef });
}

/** #145: Live instances — the agent's instances on the running dev server,
 *  one instance's stored state in Bynk's terms, its schema version against
 *  the class's, and its recent transitions, which can be stepped through. The
 *  diagram marks the state the instance (or the chosen step) is in. */
function liveSection(root: HTMLElement, payload: AgentStatePayload, machine: StateMachine | undefined): void {
  const box = el("section", undefined, "live");
  box.setAttribute("aria-label", "Live instances");
  const heading = el("h3", "Live instances");
  box.append(heading);
  const data = payload.live;
  if (!data) {
    box.append(el("p", "Start the dev server (Bynk: Start Dev Server) to inspect the running instances of this agent.", "muted"));
    root.append(box);
    return;
  }
  for (const problem of data.problems) box.append(el("p", `⚠ ${problem}`, "muted"));
  if (data.instances.length === 0) {
    box.append(el("p", "No instance of this agent has been addressed in this dev session yet. One is listed once a handler addresses it.", "muted"));
    root.append(box);
    return;
  }
  if (selectedRef === undefined || !data.instances.some((i) => i.ref === selectedRef)) {
    selectedRef = undefined;
    instance = undefined;
    instanceFailure = undefined;
    selectedStep = undefined;
  }
  const row = el("div", undefined, "row");
  const label = el("label", "Instance ");
  const select = el("select");
  select.setAttribute("aria-label", "Live instance");
  const none = el("option", "Choose an instance…");
  none.value = "";
  select.append(none);
  for (const i of data.instances) {
    const opt = el("option", i.context ? `${i.key} (${i.context})` : i.key);
    opt.value = i.ref;
    opt.selected = i.ref === selectedRef;
    select.append(opt);
  }
  select.addEventListener("change", () => {
    selectedRef = select.value === "" ? undefined : select.value;
    instance = undefined;
    instanceFailure = undefined;
    selectedStep = undefined;
    requestInstance();
    live?.rerender();
  });
  label.append(select);
  const refresh = el("button", "Refresh");
  refresh.addEventListener("click", () => {
    vscodeApi.postMessage({ type: "refresh" });
    requestInstance(); // the listing may be unchanged while the instance moved on
  });
  row.append(label, refresh);
  box.append(row);

  if (instanceFailure) box.append(el("p", `⚠ ${instanceFailure}`, "muted"));
  if (selectedRef !== undefined && instance) instanceBody(box, machine, instance);
  else if (selectedRef !== undefined && !instanceFailure) box.append(el("p", "Reading the instance…", "muted"));
  root.append(box);
}

function instanceBody(box: HTMLElement, machine: StateMachine | undefined, view: InstanceView): void {
  if (!view.exists) {
    box.append(el("p", "This instance has no stored state yet.", "muted"));
    return;
  }
  if (!view.readable) {
    box.append(el("p", `This build cannot read the stored record: ${view.fault}.`, "muted"));
    return;
  }
  const schema = el("p", view.schema.text);
  if (view.schema.behind) {
    schema.append(document.createTextNode(" — "));
    const link = el("a", "State Migrations");
    link.addEventListener("click", () => vscodeApi.postMessage({ type: "showMigrations" }));
    schema.append(link);
  }
  box.append(schema);

  const now = machine ? currentState(machine) : null;
  const t = el("table");
  for (const c of view.cells) {
    const tr = el("tr");
    tr.append(el("th", c.name), el("td", c.text, machine && c.name === machine.field ? "state-now" : ""));
    t.append(tr);
  }
  for (const c of view.collections) {
    const tr = el("tr");
    const size = c.size === null ? "size unknown" : `${c.size} ${c.size === 1 ? "entry" : "entries"}`;
    tr.append(el("th", c.name), el("td", `${c.kind || "collection"}, ${size}`, "muted"));
    t.append(tr);
  }
  box.append(t);
  if (machine && now) {
    box.append(el("p", `${machine.field} is ${now}${selectedStep !== undefined ? ` after step ${selectedStep + 1}` : ""}; it is marked on the diagram.`, "muted"));
  }

  const h = el("h3", `History (${view.history.length})`);
  h.style.marginTop = "0.8em";
  box.append(h);
  if (view.history.length === 0) {
    box.append(el("p", "Nothing has been committed to this instance in this build.", "muted"));
    return;
  }
  const nav = el("div", undefined, "row");
  const back = el("button", "◀ Back");
  const fwd = el("button", "Forward ▶");
  const latest = el("button", "Latest");
  back.disabled = selectedStep === 0;
  fwd.disabled = selectedStep === undefined;
  latest.disabled = selectedStep === undefined;
  const last = view.history.length - 1;
  back.addEventListener("click", () => {
    selectedStep = Math.max(0, (selectedStep ?? last + 1) - 1);
    live?.rerender();
  });
  fwd.addEventListener("click", () => {
    selectedStep = selectedStep === undefined || selectedStep >= last ? undefined : selectedStep + 1;
    live?.rerender();
  });
  latest.addEventListener("click", () => {
    selectedStep = undefined;
    live?.rerender();
  });
  nav.append(back, fwd, latest);
  box.append(nav);
  const ht = el("table");
  view.history.forEach((step, i) => {
    const tr = el("tr", undefined, "step");
    tr.classList.toggle("selected", i === selectedStep);
    tr.tabIndex = 0;
    const move = machine ? step.states[machine.field] : undefined;
    const arrow = move && (move.from || move.to) ? `${move.from ?? "—"} → ${move.to ?? "—"}` : "";
    const what = [
      ...step.changes.map((c) => `${c.cell}: ${c.before === undefined ? "" : `${c.before} → `}${c.after}`),
      ...step.sizes.map((z) => `${z.field}: ${z.before ?? "?"} → ${z.after ?? "?"} entries`),
    ].join("; ");
    tr.append(
      el("td", String(i + 1)),
      el("td", step.at > 0 ? new Date(step.at).toLocaleTimeString() : "", "muted"),
      el("td", step.handler === null ? "migration" : `${step.handler}()`),
      el("td", arrow),
      el("td", what, "muted"),
    );
    const choose = (): void => {
      selectedStep = i === selectedStep ? undefined : i;
      live?.rerender();
    };
    tr.addEventListener("click", choose);
    tr.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        choose();
      }
    });
    ht.append(tr);
  });
  box.append(ht);
  box.append(el("p", "A transition a handler or an invariant refuses is never committed, so it has no step here.", "muted"));
}

function table(root: HTMLElement, payload: AgentStatePayload, machine: StateMachine): void {
  const cov = coverageOf(payload, machine);
  const t = el("table", undefined, "states");
  const head = el("tr");
  head.append(el("th", "Handler \\ state"));
  for (const s of machine.states) {
    const th = el("th", s);
    if (!machine.reachable.includes(s)) {
      th.classList.add("unreachable");
      th.title = "Unreachable from the initial state";
    }
    if (s === machine.initial) th.title = "Initial state";
    if (cov?.states[s] === "untested") {
      th.classList.add("bynk-cov-uncovered-entry");
      th.title = "No tested transition enters this state";
      th.append(document.createTextNode(" ✗"));
    }
    head.append(th);
  }
  t.append(el("thead"));
  t.tHead?.append(head);
  const body = el("tbody");
  for (const h of payload.model.handlers) {
    const row = el("tr");
    row.dataset.handler = h.name;
    const name = el("th");
    const link = el("a", `${h.name}()`);
    clickable(link, payload.uri, h.range);
    name.append(link);
    row.append(name);
    const truncated = machine.truncated.includes(h.name);
    for (const s of machine.states) {
      const cell = el("td");
      if (truncated) {
        cell.textContent = "too many paths";
        cell.classList.add("muted");
      } else {
        const edges = cellEdges(machine, h.name, s);
        if (edges.length === 0) {
          cell.textContent = "—";
          cell.classList.add("muted");
          cell.title = "No path of this handler starts in this state";
        }
        for (const e of edges) {
          const entry = el("div", cellText(e), "entry");
          if (e.to.kind !== "Unchanged") entry.classList.add("moves");
          const notes = e.guards.map((g) => `when ${g}`);
          // #2197: never colour alone — a marker and the transition's name.
          const vs = violationsFrom(e, s);
          if (vs.length > 0) {
            const known = vs.some((v) => v.certainty === "Known");
            entry.classList.add(known ? "flag-known" : "flag-possible");
            entry.append(document.createTextNode(` ⚠ ${vs.map((v) => v.transition).join(", ")}`));
            for (const v of vs) {
              const verb = v.certainty === "Known" ? "violates" : "may violate";
              notes.push(`${verb} ${v.transition} (to ${v.targets.join(" | ")}) at commit`);
            }
          }
          const mark = cov?.edges[machine.edges.indexOf(e)];
          if (mark === "uncovered" && e.to.kind !== "Unchanged") {
            entry.classList.add("bynk-cov-uncovered-entry");
            entry.append(document.createTextNode(" ✗ not tested"));
            notes.push("Not tested: none of this path's lines ran in the last coverage run");
          } else if (mark === "partial") {
            notes.push("Partly tested: some of this path's lines ran");
          }
          if (notes.length > 0) entry.title = notes.join("\n");
          clickable(entry, payload.uri, e.range);
          cell.append(entry);
        }
      }
      row.append(cell);
    }
    body.append(row);
  }
  t.append(body);
  root.append(t);
}

/** #2197: the overlay's legend, and the `transition`s it could not evaluate. */
function legend(root: HTMLElement, payload: AgentStatePayload, machine: StateMachine): void {
  const notEvaluated = machine.notEvaluated ?? [];
  const flagged = machine.edges.some((e) => (e.violations ?? []).length > 0);
  if (!flagged && notEvaluated.length === 0) return;
  const box = el("div", undefined, "legend");
  if (flagged) {
    const known = el("span", "⚠ red", "flag-known");
    const possible = el("span", "⚠ amber", "flag-possible");
    const p = el("p");
    p.append(
      known,
      document.createTextNode(": a `transition` refuses this at commit (InvariantViolation). "),
      possible,
      document.createTextNode(": a computed write may land on a state it refuses."),
    );
    box.append(p);
  }
  if (notEvaluated.length > 0) {
    const p = el("p", "Not evaluated (outside what the view can check): ", "muted");
    notEvaluated.forEach((n, i) => {
      if (i > 0) p.append(document.createTextNode(", "));
      const link = el("a", n.name);
      clickable(link, payload.uri, n.range);
      p.append(link);
    });
    box.append(p);
  }
  root.append(box);
}

/** A drawn transition's handlers (`data-bynk-tags`, a JSON array). */
function tagsOf(el: Element): string[] {
  try {
    const tags: unknown = JSON.parse(el.getAttribute("data-bynk-tags") ?? "[]");
    return Array.isArray(tags) ? tags.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

function applyFocus(root: HTMLElement): void {
  for (const row of root.querySelectorAll<HTMLElement>("tr[data-handler], .effects[data-handler]")) {
    row.classList.toggle("focus", row.dataset.handler === focus);
  }
  // The handler's transitions in the machine.
  for (const edge of viewport.element.querySelectorAll("[data-bynk-tags]")) {
    edge.classList.toggle("bynk-current", focus !== undefined && tagsOf(edge).includes(focus));
  }
}

async function renderPayload(root: HTMLElement, payload: AgentStatePayload | null): Promise<void> {
  current = payload;
  // Before the page is cleared, while the viewport is still attached.
  const keep = focusedRef(viewport.element);
  root.textContent = "";
  machineShown = undefined;
  drawing = undefined;
  if (!payload) {
    root.textContent = "No agent at the cursor.";
    return;
  }
  if (requestedFor !== payload) {
    requestedFor = payload;
    requestInstance(); // a fresh payload: the instance may have moved on
  }
  const machines = payload.model.machines;
  if (machines.length === 0) {
    renderEmpty(root, payload);
    applyFocus(root);
    return;
  }
  const machine = machines.find((m) => m.field === selectedField) ?? machines[0];
  selectedField = machine.field;

  controls(root, payload, machine);
  liveSection(root, payload, machine);
  await diagram(root, payload, machine, keep);
  legend(root, payload, machine);
  table(root, payload, machine);
  // #2198: the per-handler effects, collapsed below the machine.
  if ((payload.model.effects ?? []).length > 0) {
    const details = el("details", undefined, "effects-details");
    details.open = effectsOpen;
    details.addEventListener("toggle", () => {
      effectsOpen = details.open;
    });
    details.append(el("summary", "Effects: what each handler writes, reads and calls"));
    effects(details, payload);
    root.append(details);
  }
  applyFocus(root);
}

// #145: the host's answer for the chosen instance. Ignored when the page has
// moved to another instance or agent since asking.
window.addEventListener("message", (ev: MessageEvent<InstanceMessage>) => {
  const m = ev.data;
  if (m?.type !== "instance" || m.ref !== selectedRef || m.agent !== current?.model.agent) return;
  if ("failure" in m) {
    instance = undefined;
    instanceFailure = m.failure;
  } else {
    instance = m.inspection;
    instanceFailure = undefined;
  }
  live?.rerender();
});

live = startLiveView<AgentStatePayload>(vscodeApi, "__BYNK_AGENT_STATE__", renderPayload, (view: ViewState) => {
  focus = view.focus;
  const root = document.getElementById("root");
  if (root) applyFocus(root);
});
