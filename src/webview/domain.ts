// @webview-entry
// #220: the domain model page's bundle entry (`out/domain.js`). Runs inside the webview's
// browser context, never the extension host. Design: docs/design/domain-model-diagram.md.
//
// The host embeds the server's `bynk/typeModel` answer (or a notice). The page reads it with
// `parseTypeModel` (bounded, validated), builds the structure IR (`structure/domain.ts`), lays it
// out with ELK (top to bottom, as a class diagram reads) and draws it with the shared engine.
//
// - Units open in place (the fold toggle, or Space on one); which are open is kept across live
//   updates. Everything starts folded, and an expansion that would draw more types than the cap
//   asks first (and asks again when a later one goes well past what was accepted).
// - Filters (#220, slice 3): by unit, boundary types only, by mark, and the neighbourhood of a type
//   (1 to 3 hops, either direction). A filtered view shows what matched, every unit open. The page
//   owns this state; it is kept across live updates and checked against each new model. The command
//   run with the cursor in a type opens on that type's neighbourhood.
// - Every element that has a source links to it through the shared interaction layer; pointing at
//   one marks its source in the editor. Save as SVG or PNG is the toolbar's.
// - Every name is the project's own text: it reaches the page only through the engine's text
//   nodes and `textContent`.

import { focusedRef, initTabOrder, restoreFocus, wireInteraction } from "../diagram/interact";
import { canvasMeasurer, type TextMeasurer } from "../diagram/measure";
import { DOMAIN_EXPORT } from "../diagram/export";
import { drawStructure } from "../diagram/structure/draw";
import { acceptedAfterFold, listOf, needsConfirmation, toDomainDiagram, visibleTypeCount, type ListType } from "../diagram/structure/domain";
import { domainMermaid } from "../diagram/structure/domainMermaid";
import { layoutStructure } from "../diagram/structure/layout";
import { locsOf } from "../diagram/structure/locs";
import { ensureDiagramStyles } from "../diagram/style";
import { buildToolbar, toolbarButton } from "../diagram/toolbar";
import { DiagramViewport, type Drawing } from "../diagram/viewport";
import {
  DIRECTIONS,
  EMPTY_VIEW,
  MARK_KINDS,
  MAX_HOPS,
  MIN_HOPS,
  filterModel,
  parseTypeModel,
  typeAt,
  viewFilter,
  viewState,
  type Direction,
  type DomainModel,
  type MarkKind,
  type ParseNotes,
  type Position,
  type ViewState,
} from "../domainModelCore";
import type { ArchLoc, ArchRevealMessage } from "./architectureTypes";
import type { DomainPayload } from "./domainTypes";
import { type LiveView, startLiveView, type VsCodeApi } from "./live";

declare function acquireVsCodeApi(): VsCodeApi;

const vscodeApi = acquireVsCodeApi();

function post(message: unknown): void {
  vscodeApi.postMessage(message);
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

// -- Page state, kept across live updates (not across a reload). --

let live: LiveView | undefined;
let model: DomainModel | undefined;
/** The model the diagram is built from: `model`, or what the filters keep of it. */
let shown: DomainModel | undefined;
let drawing: Drawing | undefined;
/** Which units the reader opened (names that no longer exist match nothing). */
const expanded = new Set<string>();
/** How many types the reader accepted drawing past the cap (0: none yet). */
let accepted = 0;
/** An expansion held back by the cap, waiting for the reader. */
let pending: string | undefined;
/** The filters, checked against each new model (`viewState`). */
let view: ViewState = { ...EMPTY_VIEW };
/** The last cursor hint applied (each explicit command's is new). */
let appliedCursor = 0;
/** What the page says about a filter it had to drop. */
let filterNote: string | undefined;
/** The units whose types the current drawing shows, for the Mermaid copy to say the same. */
let visibleUnits: ReadonlySet<string> = new Set();
/** The list view (a nested text rendering of the same model) in place of the drawing. */
let listMode = false;
/** Sources by IR id for the current drawing, refilled on each render. */
const locs = new Map<string, ArchLoc>();
/** Whether the host has Show Impact (the web build has not): the controls for it are not drawn. */
let impactOn = true;

const above = document.createElement("div");
const empty = document.createElement("p");
const viewport = new DiagramViewport(document);
const actionsBar = buildToolbar({
  viewport,
  post,
  // The types the drawing shows, as a `classDiagram` (an escaper of its own: `domainMermaid.ts`).
  mermaid: () => (shown ? domainMermaid(shown, (unit) => visibleUnits.has(unit)) : null),
  drawing: () => (drawing ? { drawing, name: "domain model" } : null),
  fontFamily,
  exportKind: DOMAIN_EXPORT,
});
let wired = false;

function reveal(loc: ArchLoc): void {
  const message: ArchRevealMessage = { type: "reveal", uri: loc.uri, range: loc.range };
  post(message);
}

const filtersActive = (v: ViewState): boolean => v.focus !== null || v.boundaryOnly || v.marks.length > 0 || v.units !== null;

/** Ask the host for Show Impact (#146) on the type declared at `loc`. */
function showImpact(loc: ArchLoc): void {
  if (!impactOn) return;
  const start: Position = loc.range.start;
  post({ type: "showImpact", uri: loc.uri, position: { line: start.line, character: start.character } });
}

function toggleFold(id: string): void {
  if (!id.startsWith("u:") || !shown) return;
  const unit = id.slice(2);
  if (expanded.has(unit)) {
    expanded.delete(unit);
    pending = undefined;
    // Folded back to a size that needs no asking: the next big opening asks again.
    accepted = acceptedAfterFold(visibleTypeCount(shown, expanded), accepted);
  } else {
    const next = new Set(expanded).add(unit);
    if (needsConfirmation(visibleTypeCount(shown, next), accepted)) {
      // Ask first: this many boxes is slow to lay out and hard to read.
      pending = unit;
    } else {
      expanded.add(unit);
      pending = undefined;
    }
  }
  live?.rerender();
}

function paragraph(text: string, className?: string): HTMLParagraphElement {
  const p = document.createElement("p");
  if (className) p.className = className;
  p.textContent = text;
  return p;
}

function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

/** What the answer left out, in words (never silently). */
function noteLines(notes: ParseNotes, shownTypes: number): string[] {
  const out: string[] = [];
  if (notes.truncated > 0) out.push(`Showing the first ${shownTypes} types; ${notes.truncated} more were not read.`);
  if (notes.skipped > 0) out.push(`${notes.skipped} entries of the server's answer were not types and were left out.`);
  if (notes.duplicates > 0) out.push(`${notes.duplicates} repeated declarations were left out.`);
  if (notes.omitted) out.push(`${notes.omitted} ${notes.omitted === 1 ? "type was" : "types were"} left out by the server, which could not place ${notes.omitted === 1 ? "its declaration" : "their declarations"}.`);
  if (notes.droppedReferences > 0) out.push(`${notes.droppedReferences} references beyond the limit on one type were not read.`);
  return out;
}

const LEGEND: [string, string][] = [
  ["wire", "reaches a service handler or an event, directly or through what it contains"],
  ["locked", "reached from an event or agent recorded in bynk.schema.lock"],
  ["stored", "held in an agent's store field"],
];

function legend(): HTMLElement {
  const box = document.createElement("div");
  box.className = "bynk-legend";
  box.setAttribute("role", "note");
  box.append(paragraph("Boundary marks, under a type's name (a heavier outline also marks them): changing a marked type has consequences."));
  const list = document.createElement("ul");
  for (const [word, meaning] of LEGEND) {
    const li = document.createElement("li");
    li.textContent = `${word}: ${meaning}`;
    list.append(li);
  }
  box.append(list);
  box.append(
    paragraph(
      impactOn
        ? "With a type selected, press F to show only its neighbourhood (Escape leaves it) or I to show its impact; or use the ↗ on its box."
        : "With a type selected, press F to show only its neighbourhood (Escape leaves it).",
    ),
  );
  return box;
}

/** Replace the diagram with a message. The minimap lives on the body, not in the root, so it goes
 *  too (the next drawing puts it back). */
function showMessage(root: HTMLElement, text: string, className?: string): void {
  drawing = undefined;
  selectedType = undefined;
  viewport.minimapElement.remove();
  root.replaceChildren(paragraph(text, className));
}

function showBanner(root: HTMLElement, text: string): void {
  model = undefined;
  shown = undefined;
  showMessage(root, text, "bynk-notice");
}

// -- The filters --

const filtersBar = document.createElement("div");
filtersBar.className = "bynk-diagram-actions bynk-filters";
filtersBar.setAttribute("role", "group");
filtersBar.setAttribute("aria-label", "Filters");

function change(next: Partial<ViewState>): void {
  view = { ...view, ...next };
  filterNote = undefined;
  // A fold the reader was asked about is about a view they have just left.
  pending = undefined;
  live?.rerender();
}

const boundaryButton = toolbarButton("Boundary types only", "Show only the types at a boundary: wire, locked or stored", "bynk-filter-boundary", () => change({ boundaryOnly: !view.boundaryOnly }));
const markButtons = new Map<MarkKind, HTMLButtonElement>(
  MARK_KINDS.map((kind) => [
    kind,
    toolbarButton(kind, `Show only the types marked ${kind}`, `bynk-filter-${kind}`, () =>
      change({ marks: view.marks.includes(kind) ? view.marks.filter((k) => k !== kind) : MARK_KINDS.filter((k) => k === kind || view.marks.includes(k)) }),
    ),
  ]),
);
const unitsBox = document.createElement("details");
unitsBox.id = "bynk-filter-units";
const unitsSummary = document.createElement("summary");
unitsBox.append(unitsSummary);
const unitsList = document.createElement("div");
unitsBox.append(unitsList);

function labelled(text: string, control: HTMLElement): HTMLLabelElement {
  const l = document.createElement("label");
  l.append(`${text} `, control);
  return l;
}
function option(text: string, value: string): HTMLOptionElement {
  const o = document.createElement("option");
  o.textContent = text;
  o.value = value;
  return o;
}
const hopsSelect = document.createElement("select");
hopsSelect.id = "bynk-focus-hops";
for (let n = MIN_HOPS; n <= MAX_HOPS; n++) hopsSelect.append(option(`${n} ${n === 1 ? "hop" : "hops"}`, String(n)));
const directionSelect = document.createElement("select");
directionSelect.id = "bynk-focus-direction";
const DIRECTION_WORDS: Record<Direction, string> = { both: "mentions and mentioned by", refs: "mentions", referencedBy: "mentioned by" };
for (const d of DIRECTIONS) directionSelect.append(option(DIRECTION_WORDS[d], d));
const focusLabel = document.createElement("span");
focusLabel.id = "bynk-focus-label";
const showAll = toolbarButton("Show all", "Leave the neighbourhood and show every type", "bynk-focus-clear", () => change({ focus: null }));
const focusRow = document.createElement("span");
focusRow.className = "bynk-focus-row";
focusRow.append(focusLabel, labelled("Within", hopsSelect), directionSelect, showAll);
hopsSelect.addEventListener("change", () => view.focus && change({ focus: { ...view.focus, hops: Number(hopsSelect.value) } }));
directionSelect.addEventListener("change", () => view.focus && change({ focus: { ...view.focus, direction: directionSelect.value as Direction } }));
const focusButton = toolbarButton("Focus on selected type", "Show only the neighbourhood of the selected type (F)", "bynk-focus-selected", () => focusSelected());
const impactButton = toolbarButton("Show impact of selected type", "Show everything that depends on the selected type (I)", "bynk-impact-selected", () => impactSelected());
const listButton = toolbarButton("Show as list", "Show the same types as nested text, in place of the drawing", "bynk-list-toggle", () => {
  listMode = !listMode;
  live?.rerender();
});
filtersBar.append(boundaryButton, ...markButtons.values(), unitsBox, focusButton, impactButton, listButton, focusRow);

/** The type a diagram element belongs to: a box, or one of its compartment lines. */
function typeOfRef(ref: string | null): string | undefined {
  if (!ref) return undefined;
  if (ref.startsWith("t:")) return ref.slice(2);
  if (ref.startsWith("i:")) return ref.slice(2, ref.lastIndexOf("/"));
  return undefined;
}

/** The type whose box (or compartment line) last had focus. A button in the bar takes focus from the box
 *  when it is pressed, so the box cannot be asked for at that moment: it is remembered as it is focused. */
let selectedType: string | undefined;

function focusSelected(): void {
  const id = selectedType;
  if (id && model?.types.has(id)) change({ focus: { id, hops: view.focus?.hops ?? MIN_HOPS, direction: view.focus?.direction ?? "both" } });
}

/** Show Impact for the type the selected element belongs to. */
function impactSelected(): void {
  const id = selectedType;
  const loc = id ? model?.types.get(id)?.loc : undefined;
  if (loc) showImpact(loc);
}

function syncFilters(m: DomainModel): void {
  listButton.setAttribute("aria-pressed", String(listMode));
  boundaryButton.setAttribute("aria-pressed", String(view.boundaryOnly));
  for (const [kind, b] of markButtons) b.setAttribute("aria-pressed", String(view.marks.includes(kind)));
  const chosen = view.units;
  unitsSummary.textContent = chosen === null ? "Units: all" : `Units: ${chosen.length} of ${m.units.length}`;
  unitsList.replaceChildren(
    ...m.units.map((unit) => {
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = chosen === null || chosen.includes(unit);
      box.addEventListener("change", () => {
        const now = new Set(chosen ?? m.units);
        if (box.checked) now.add(unit);
        else now.delete(unit);
        const list = m.units.filter((u) => now.has(u));
        change({ units: list.length === m.units.length ? null : list });
      });
      const row = document.createElement("div");
      const label = document.createElement("label");
      label.append(box, ` ${unit}`);
      row.append(label);
      return row;
    }),
  );
  const focus = view.focus;
  focusRow.hidden = focus === null;
  if (focus) {
    focusLabel.textContent = `Neighbourhood of ${m.types.get(focus.id)?.name ?? focus.id}:`;
    hopsSelect.value = String(focus.hops);
    directionSelect.value = focus.direction;
  }
}

// -- The list view --

function listItem(type: ListType): HTMLLIElement {
  const li = document.createElement("li");
  const head = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = type.name;
  head.append(name, ` (${type.kind})${type.marks.length > 0 ? `, ${type.marks.join(", ")}` : ""}`);
  li.append(head);
  if (type.lines.length > 0) {
    const lines = document.createElement("ul");
    for (const text of type.lines) {
      const row = document.createElement("li");
      row.textContent = text;
      lines.append(row);
    }
    li.append(lines);
  }
  if (type.mentions.length > 0) li.append(paragraph(`Mentions: ${type.mentions.join(", ")}.`));
  if (type.loc) {
    const loc = type.loc;
    const open = button("Open declaration", () => reveal(loc));
    open.setAttribute("aria-label", `Open the declaration of ${type.name}`);
    li.append(open);
    if (impactOn) {
      const impact = button("Show impact", () => showImpact(loc));
      impact.setAttribute("aria-label", `Show the impact of ${type.name}`);
      li.append(impact);
    }
  }
  return li;
}

/** The model as headings and lists, for a reader who cannot use the drawing (and a project too big to
 *  draw). Every name goes in as text. */
function listView(m: DomainModel): HTMLElement {
  const box = document.createElement("div");
  box.className = "bynk-list";
  box.setAttribute("role", "region");
  box.setAttribute("aria-label", "Domain model as a list");
  for (const unit of listOf(m)) {
    if (unit.types.length === 0) continue;
    const section = document.createElement("section");
    const title = document.createElement("h3");
    title.textContent = `${unit.unit}: ${unit.types.length} ${unit.types.length === 1 ? "type" : "types"}`;
    const list = document.createElement("ul");
    for (const type of unit.types) list.append(listItem(type));
    section.append(title, list);
    box.append(section);
  }
  return box;
}

// -- Drawing --

async function render(root: HTMLElement, next: DomainPayload | null): Promise<void> {
  if (!next) {
    showBanner(root, "No domain model for this project.");
    return;
  }
  if (next.kind === "notice") {
    showBanner(root, next.message);
    return;
  }
  impactOn = next.impact !== false;
  impactButton.hidden = !impactOn;
  const parsed = parseTypeModel(next.answer, next.schemes);
  if (!parsed.ok) {
    showBanner(root, `The server's type model could not be read: ${parsed.error}.`);
    return;
  }
  model = parsed.model;
  if (model.types.size === 0) {
    shown = model;
    showMessage(root, "This project declares no types.");
    return;
  }

  // The filters, checked against this model: a unit or type that is gone is dropped, said once.
  const before = view;
  view = viewState(view, model);
  if (before.focus && !view.focus) filterNote = "The type you focused on is no longer declared, so every type is shown.";
  // The command's cursor, once: the type under it opens as its neighbourhood.
  if (next.at && next.at.seq !== appliedCursor) {
    appliedCursor = next.at.seq;
    const id = typeAt(model, next.at.uri, { line: next.at.line, character: next.at.character });
    // On a type: its neighbourhood, with the other filters cleared (they could hide the very type the
    // reader asked about). Outside every type: the diagram is left whole, so any earlier focus goes.
    view = id ? { ...EMPTY_VIEW, focus: { id, hops: MIN_HOPS, direction: "both" } } : { ...view, focus: null };
    pending = undefined;
    filterNote = undefined;
  }

  ensureDiagramStyles(document);
  const keep = focusedRef(viewport.element);
  const font = fontFamily();
  const active = filtersActive(view);
  const filtered = active ? filterModel(model, viewFilter(view)) : model;
  // A filtered view shows what matched, every unit open, unless that is more than the reader has
  // agreed to see: then the units stay closed and the page asks.
  const askFiltered = !listMode && active && needsConfirmation(filtered.types.size, accepted);
  const open = active && !askFiltered;
  shown = filtered;
  visibleUnits = new Set(open ? filtered.units : expanded);

  above.replaceChildren(...noteLines(parsed.notes, model.types.size).map((line) => paragraph(line, "bynk-notice")));
  if (filterNote) above.append(paragraph(filterNote, "bynk-notice"));
  if (askFiltered) {
    const count = filtered.types.size;
    above.append(
      paragraph(`${count} types match, which is slow to lay out and hard to read. Narrow the filters, or draw them all.`, "bynk-notice"),
      button(`Draw ${count} types`, () => {
        accepted = count;
        live?.rerender();
      }),
      button("Show as list", () => {
        listMode = true;
        live?.rerender();
      }),
    );
  } else if (pending && !active && !listMode) {
    const unit = pending;
    const count = visibleTypeCount(filtered, new Set(expanded).add(unit));
    above.append(
      paragraph(`Opening ${unit} would draw ${count} types, which is slow to lay out and hard to read.`, "bynk-notice"),
      button(`Draw ${count} types`, () => {
        accepted = count;
        expanded.add(unit);
        pending = undefined;
        live?.rerender();
      }),
      button("Show as list", () => {
        pending = undefined;
        listMode = true;
        live?.rerender();
      }),
      button("Cancel", () => {
        pending = undefined;
        live?.rerender();
      }),
    );
  }
  above.append(legend());
  syncFilters(model);

  if (filtered.types.size === 0) {
    // Nothing matches: keep the filters so they can be changed, in place of the diagram.
    drawing = undefined;
    selectedType = undefined;
    viewport.minimapElement.remove();
    empty.textContent = "No types match the filters.";
    root.replaceChildren(above, filtersBar, empty);
    return;
  }

  if (listMode) {
    // The same types as nested text: no layout, so it costs nothing however large the project.
    drawing = undefined;
    selectedType = undefined;
    viewport.minimapElement.remove();
    root.replaceChildren(above, filtersBar, listView(filtered));
    return;
  }

  let diagram;
  try {
    diagram = toDomainDiagram(filtered, { expanded, fixedOpen: open, impact: impactOn });
    const scene = await layoutStructure(diagram, measurerFor(font), { direction: "DOWN" });
    drawing = drawStructure(scene, { title: "Domain model", fontFamily: font });
  } catch (err) {
    drawing = undefined;
    root.textContent = `Failed to render diagram: ${String(err)}`;
    return;
  }
  locs.clear();
  for (const [id, loc] of locsOf(diagram)) locs.set(id, loc);

  if (above.parentElement !== root || filtersBar.parentElement !== root || actionsBar.parentElement !== root || viewport.element.parentElement !== root) {
    root.replaceChildren(above, filtersBar, actionsBar, viewport.element);
    document.body.appendChild(viewport.minimapElement);
  }
  if (!wired) {
    wired = true;
    wireInteraction<ArchLoc>(viewport.element, locs, {
      reveal,
      toggleFold,
      // A box's ↗ link: Show Impact for it.
      open: (ref) => {
        const id = typeOfRef(ref.replace(/\.open$/, ""));
        const loc = id ? model?.types.get(id)?.loc : undefined;
        if (loc) showImpact(loc);
      },
      hover: (loc) => post({ type: "highlight", uri: loc?.uri ?? "", range: loc?.range ?? null }),
    });
    // Remember which type has focus (a unit, or nothing, clears it): see `selectedType`.
    viewport.element.addEventListener("focusin", (e) => {
      selectedType = typeOfRef((e.target as Element | null)?.getAttribute?.("data-bynk-ref") ?? null);
    });
    // F: the neighbourhood of the selected type; I: its impact; Escape: leave the neighbourhood.
    viewport.element.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.key === "f" || e.key === "F") && typeOfRef(focusedRef(viewport.element))) {
        e.preventDefault();
        focusSelected();
      } else if (impactOn && (e.key === "i" || e.key === "I") && typeOfRef(focusedRef(viewport.element))) {
        e.preventDefault();
        impactSelected();
      } else if (e.key === "Escape" && view.focus) {
        e.preventDefault();
        change({ focus: null });
      }
    });
  }
  viewport.show(drawing);
  initTabOrder(viewport.element);
  restoreFocus(viewport.element, keep);
  // A redraw that no longer has the remembered type's box forgets it.
  if (selectedType && !locs.has(`t:${selectedType}`)) selectedType = undefined;
}

live = startLiveView<DomainPayload>(vscodeApi, "__BYNK_DOMAIN_MODEL__", render);
