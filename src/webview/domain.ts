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
//   asks first.
// - Every element that has a source links to it through the shared interaction layer; pointing at
//   one marks its source in the editor. Save as SVG or PNG is the toolbar's.
// - Every name is the project's own text: it reaches the page only through the engine's text
//   nodes and `textContent`.

import { focusedRef, initTabOrder, restoreFocus, wireInteraction } from "../diagram/interact";
import { canvasMeasurer, type TextMeasurer } from "../diagram/measure";
import { DOMAIN_EXPORT } from "../diagram/export";
import { drawStructure } from "../diagram/structure/draw";
import { acceptedAfterFold, needsConfirmation, toDomainDiagram, visibleTypeCount } from "../diagram/structure/domain";
import { layoutStructure } from "../diagram/structure/layout";
import { locsOf } from "../diagram/structure/locs";
import { ensureDiagramStyles } from "../diagram/style";
import { buildToolbar } from "../diagram/toolbar";
import { DiagramViewport, type Drawing } from "../diagram/viewport";
import { parseTypeModel, type DomainModel, type ParseNotes } from "../domainModelCore";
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
let drawing: Drawing | undefined;
/** Which units the reader opened (names that no longer exist match nothing). */
const expanded = new Set<string>();
/** How many types the reader accepted drawing past the cap (0: none yet). */
let accepted = 0;
/** An expansion held back by the cap, waiting for the reader. */
let pending: string | undefined;
/** Sources by IR id for the current drawing, refilled on each render. */
const locs = new Map<string, ArchLoc>();

const above = document.createElement("div");
const viewport = new DiagramViewport(document);
const actionsBar = buildToolbar({
  viewport,
  post,
  // Mermaid for this diagram is a later slice (design 4.4): no `mermaid` option, so no button.
  drawing: () => (drawing ? { drawing, name: "domain model" } : null),
  fontFamily,
  exportKind: DOMAIN_EXPORT,
});
let wired = false;

function reveal(loc: ArchLoc): void {
  const message: ArchRevealMessage = { type: "reveal", uri: loc.uri, range: loc.range };
  post(message);
}

function toggleFold(id: string): void {
  if (!id.startsWith("u:") || !model) return;
  const unit = id.slice(2);
  if (expanded.has(unit)) {
    expanded.delete(unit);
    pending = undefined;
    // Folded back to a size that needs no asking: the next big opening asks again.
    accepted = acceptedAfterFold(visibleTypeCount(model, expanded), accepted);
  } else {
    const next = new Set(expanded).add(unit);
    if (needsConfirmation(visibleTypeCount(model, next), accepted)) {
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
function noteLines(notes: ParseNotes, shown: number): string[] {
  const out: string[] = [];
  if (notes.truncated > 0) out.push(`Showing the first ${shown} types; ${notes.truncated} more were not read.`);
  if (notes.skipped > 0) out.push(`${notes.skipped} entries of the server's answer were not types and were left out.`);
  if (notes.duplicates > 0) out.push(`${notes.duplicates} repeated declarations were left out.`);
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
  return box;
}

/** Replace the diagram with a message. The minimap lives on the body, not in the root, so it goes
 *  too (the next drawing puts it back). */
function showMessage(root: HTMLElement, text: string, className?: string): void {
  drawing = undefined;
  viewport.minimapElement.remove();
  root.replaceChildren(paragraph(text, className));
}

function showBanner(root: HTMLElement, text: string): void {
  model = undefined;
  showMessage(root, text, "bynk-notice");
}

async function render(root: HTMLElement, next: DomainPayload | null): Promise<void> {
  if (!next) {
    showBanner(root, "No domain model for this project.");
    return;
  }
  if (next.kind === "notice") {
    showBanner(root, next.message);
    return;
  }
  const parsed = parseTypeModel(next.answer);
  if (!parsed.ok) {
    showBanner(root, `The server's type model could not be read: ${parsed.error}.`);
    return;
  }
  model = parsed.model;
  if (model.types.size === 0) {
    showMessage(root, "This project declares no types.");
    return;
  }
  ensureDiagramStyles(document);
  const keep = focusedRef(viewport.element);
  const font = fontFamily();

  above.replaceChildren(...noteLines(parsed.notes, model.types.size).map((line) => paragraph(line, "bynk-notice")));
  if (pending && model) {
    const unit = pending;
    const count = visibleTypeCount(model, new Set(expanded).add(unit));
    above.append(
      paragraph(`Opening ${unit} would draw ${count} types, which is slow to lay out and hard to read.`, "bynk-notice"),
      button(`Draw ${count} types`, () => {
        accepted = count;
        expanded.add(unit);
        pending = undefined;
        live?.rerender();
      }),
      button("Cancel", () => {
        pending = undefined;
        live?.rerender();
      }),
    );
  }
  above.append(legend());

  let diagram;
  try {
    diagram = toDomainDiagram(model, { expanded });
    const scene = await layoutStructure(diagram, measurerFor(font), { direction: "DOWN" });
    drawing = drawStructure(scene, { title: "Domain model", fontFamily: font });
  } catch (err) {
    drawing = undefined;
    root.textContent = `Failed to render diagram: ${String(err)}`;
    return;
  }
  locs.clear();
  for (const [id, loc] of locsOf(diagram)) locs.set(id, loc);

  if (above.parentElement !== root || actionsBar.parentElement !== root || viewport.element.parentElement !== root) {
    root.replaceChildren(above, actionsBar, viewport.element);
    document.body.appendChild(viewport.minimapElement);
  }
  if (!wired) {
    wired = true;
    wireInteraction<ArchLoc>(viewport.element, locs, {
      reveal,
      toggleFold,
      hover: (loc) => post({ type: "highlight", uri: loc?.uri ?? "", range: loc?.range ?? null }),
    });
  }
  viewport.show(drawing);
  initTabOrder(viewport.element);
  restoreFocus(viewport.element, keep);
}

live = startLiveView<DomainPayload>(vscodeApi, "__BYNK_DOMAIN_MODEL__", render);
