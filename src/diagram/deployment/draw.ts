// Draw a laid-out deployment scene as SVG in UML deployment notation (#265): a
// Worker is an «execution environment» node, its contexts and bindings are
// nested boxes, a service binding is a solid arrow and a queue a dashed one.
// Every string is set with `textContent` (the engine's `svg.ts`): a name from
// the plan is text, never markup. Each element that stands for something
// carries `data-bynk-ref` and an accessible name; one the host can open the source of
// is focusable and opens it (#267); the rest are inert.

import { px, svg, svgText, svgTitle } from "../svg";
import type { Drawing } from "../viewport";
import { ownChipKind } from "../../deploymentCore";
import { GHOST_CAPTION, REFUSED_TEXT, sizeLineOf, type DeployScene, type PlacedEdge, type PlacedGhost, type PlacedWorker } from "./layout";

export interface DeployDrawOptions {
  title: string;
  fontFamily: string;
  /** Ids of the elements the host can open the source of (#267): only these are
   *  focusable and clickable; every other element is inert. */
  revealable?: ReadonlySet<string>;
}

const MARKER = "bynk-deploy-arrow";

export function drawDeployment(scene: DeployScene, opts: DeployDrawOptions): Drawing {
  const head = svg("svg", { class: "bynk-diagram bynk-deploy", width: scene.width, height: 0, viewBox: `0 0 ${scene.width} 0` });
  const body = svg("svg", {
    class: "bynk-diagram bynk-deploy",
    width: scene.width,
    height: scene.height,
    viewBox: `0 0 ${scene.width} ${scene.height}`,
    role: "group",
    "aria-label": opts.title,
  });
  body.style.fontFamily = opts.fontFamily;
  const defs = svg("defs", {}, body);
  const m = svg(
    "marker",
    { id: MARKER, viewBox: "0 0 10 10", refX: 9.5, refY: 5, markerWidth: 10, markerHeight: 10, markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" },
    defs,
  );
  svg("path", { d: "M0,0 L10,5 L0,10", class: "bynk-head-open" }, m);

  const edgesG = svg("g", { class: "bynk-dedges" }, body);
  const nodesG = svg("g", { class: "bynk-dnodes" }, body);
  const names = new Map(scene.workers.map((w) => [w.node.id, w.node.id] as const));
  for (const w of scene.workers) drawWorker(w, nodesG, opts.revealable ?? NONE);
  for (const g of scene.ghosts) drawGhost(g, nodesG);
  for (const e of scene.edges) drawEdge(e, names, edgesG);
  return { head, body, width: scene.width, headHeight: 0, bodyHeight: scene.height };
}

export function describeWorker(w: PlacedWorker): string {
  const n = w.node;
  const order = n.order !== undefined ? `, uploaded ${ordinal(n.order)}` : "";
  const drift = n.drift ? `, ${n.drift.text}` : "";
  const refused = n.refused ? ", refused by the plan" : "";
  const size = n.size ? `, bundle ${n.size.text}, ${n.size.stateText}` : "";
  const assets = n.assets ? `, ${n.assets.text}` : "";
  const versions = n.versions ? `, ${n.versions}` : "";
  const group = n.group ? `, Worker group ${n.group}` : "";
  return `Worker ${n.id}${group}, ${w.actionText}${drift}${size}${assets}${versions}${refused}${order}, ${n.contexts.length} context${n.contexts.length === 1 ? "" : "s"}`;
}

const ordinal = (n: number): string => `no. ${n}`;

const NONE: ReadonlySet<string> = new Set();

/** The attributes that make an element open its source: focusable, a button, and
 *  named so. An element the host cannot open gets none of them. */
function openable(id: string, revealable: ReadonlySet<string>, label: string): Record<string, string> {
  return revealable.has(id) ? { "data-bynk-focusable": "true", tabindex: "-1", role: "button", "aria-label": `${label}, open source` } : {};
}

function drawWorker(w: PlacedWorker, parent: Element, revealable: ReadonlySet<string>): void {
  const { x, y, w: bw, h } = w.box;
  const n = w.node;
  const g = svg(
    "g",
    {
      class: [
        "bynk-dnode",
        `bynk-dnode--${n.action === "deploy" || n.skeleton ? "new" : "existing"}`,
        ...(n.drift ? [`bynk-ddrift--${n.drift.state}`] : []),
        ...(n.refused ? ["bynk-dnode--refused"] : []),
        ...(n.skeleton ? ["bynk-dnode--skeleton"] : []),
      ].join(" "),
      "data-bynk-ref": n.id,
      role: "group",
      "aria-label": describeWorker(w),
    },
    parent,
  );
  svg("rect", { class: "bynk-dnode-box", x: px(x), y: px(y), width: px(bw), height: px(h), rx: 4 }, g);
  const tx = x + 12;
  svgText(w.stereotype, { class: "bynk-stereotype", x: px(tx), y: px(y + 22) }, g);
  svgText(n.id, { class: "bynk-name", x: px(tx), y: px(y + 38) }, g);
  svgText(w.actionText, { class: "bynk-stereotype bynk-daction", x: px(tx), y: px(y + 54) }, g);
  // The drift and a refusal are text beside the tint and outline: never colour alone.
  let line = y + 70;
  if (n.drift) {
    svgText(n.drift.text, { class: `bynk-stereotype bynk-ddrift-text bynk-ddrift-text--${n.drift.state}`, x: px(tx), y: px(line) }, g);
    line += 16;
  }
  if (n.size) {
    // Amber and red are never alone: the line says "past 80%" or "over the limit" too.
    const sg = svg("g", { class: `bynk-dsize bynk-dsize--${n.size.state}`, "aria-label": `Bundle size ${n.size.text}, ${n.size.stateText}` }, g);
    svgText(sizeLineOf(n.size), { class: `bynk-stereotype bynk-dsize-text bynk-dsize-text--${n.size.state}`, x: px(tx), y: px(line) }, sg);
    svgTitle(n.size.detail, sg);
    line += 16;
  }
  if (n.assets) {
    const ag = svg("g", { class: "bynk-dassets", "aria-label": n.assets.text }, g);
    svgText(n.assets.text, { class: "bynk-stereotype bynk-dassets-text", x: px(tx), y: px(line) }, ag);
    svgTitle(n.assets.detail, ag);
    line += 16;
  }
  if (n.versions) {
    svgText(n.versions, { class: "bynk-stereotype bynk-dversions-text", x: px(tx), y: px(line) }, g);
    line += 16;
  }
  if (n.refused) svgText(REFUSED_TEXT, { class: "bynk-stereotype bynk-drefused-text", x: px(tx), y: px(line) }, g);
  if (w.badge) {
    const b = svg("g", { class: "bynk-dbadge", "aria-label": `upload order ${n.order}` }, g);
    svg("circle", { class: "bynk-dbadge-dot", cx: px(w.badge.x), cy: px(w.badge.y), r: 10 }, b);
    svgText(String(n.order), { class: "bynk-dbadge-text", x: px(w.badge.x), y: px(w.badge.y + 4), "text-anchor": "middle" }, b);
    svgTitle(`Upload order ${n.order}: dependencies first`, b);
  }
  for (const hd of w.headings) svgText(hd.text, { class: "bynk-dsection", x: px(hd.x), y: px(hd.y) }, g);
  for (const r of w.contexts) {
    const c = svg("g", { class: "bynk-dcontext", "data-bynk-ref": r.item.id, role: "img", "aria-label": `Context ${r.item.name}`, ...openable(r.item.id, revealable, `Context ${r.item.name}`) }, g);
    svg("rect", { class: "bynk-dcontext-box", x: px(r.box.x), y: px(r.box.y), width: px(r.box.w), height: r.box.h, rx: 3 }, c);
    svgText(r.text, { class: "bynk-dcontext-text", x: px(r.box.x + 8), y: px(r.box.y + 14) }, c);
  }
  for (const r of w.chips) {
    const c = svg(
      "g",
      { class: `bynk-dchip bynk-dchip--${r.item.kind}${r.item.recreate ? " bynk-dchip--recreate" : ""}`, "data-bynk-ref": r.item.id, role: "img", "aria-label": r.item.label, ...openable(r.item.id, revealable, r.item.label) },
      g,
    );
    svg("rect", { class: "bynk-dchip-box", x: px(r.box.x), y: px(r.box.y), width: px(r.box.w), height: r.box.h, rx: 3 }, c);
    svgText(r.text, { class: "bynk-dchip-text", x: px(r.box.x + 8), y: px(r.box.y + 14) }, c);
    if (r.item.detail) svgTitle(r.item.detail, c);
  }
  for (const r of w.triggers) {
    const c = svg("g", { class: `bynk-dtrigger bynk-dtrigger--${r.item.kind}`, "data-bynk-ref": r.item.id, role: "img", "aria-label": `Trigger ${r.text}`, ...openable(r.item.id, revealable, `Trigger ${r.text}`) }, g);
    svg("rect", { class: "bynk-dtrigger-box", x: px(r.box.x), y: px(r.box.y), width: px(r.box.w), height: r.box.h, rx: 10 }, c);
    svgText(r.text, { class: "bynk-dchip-text", x: px(r.box.x + 10), y: px(r.box.y + 14) }, c);
  }
  if (w.note) svgText(w.note.text, { class: "bynk-dnote", x: px(w.note.x), y: px(w.note.y) }, g);
}

function drawEdge(e: PlacedEdge, names: ReadonlyMap<string, string>, parent: Element): void {
  const { edge } = e;
  const what =
    edge.kind === "queue"
      ? `${names.get(edge.from) ?? edge.from} sends to queue ${edge.label}, which ${names.get(edge.to) ?? edge.to} consumes`
      : `${names.get(edge.from) ?? edge.from} calls ${names.get(edge.to) ?? edge.to} through a service binding`;
  const g = svg("g", { class: `bynk-dedge bynk-dedge--${edge.kind}`, "data-bynk-ref": edge.id, role: "img", "aria-label": what }, parent);
  const d = e.points.map((p, i) => `${i === 0 ? "M" : "L"}${px(p.x)},${px(p.y)}`).join(" ");
  svg("path", { class: "bynk-dedge-line", d, "marker-end": `url(#${MARKER})` }, g);
  if (e.label) {
    svg("rect", { class: "bynk-dedge-label-bg", x: px(e.label.x), y: px(e.label.y), width: px(e.label.w), height: px(e.label.h) }, g);
    svgText(e.label.text, { class: "bynk-detail", x: px(e.label.x + e.label.w / 2), y: px(e.label.y + e.label.h - 6), "text-anchor": "middle" }, g);
  }
  svgTitle(what, g);
}

function drawGhost(p: PlacedGhost, parent: Element): void {
  const { x, y, w, h } = p.box;
  const what = `${p.ghost.text}, ${GHOST_CAPTION}`;
  const g = svg("g", { class: `bynk-dghost${ownChipKind(p.ghost.kind) ? ` bynk-dghost--${ownChipKind(p.ghost.kind)}` : ""}`, "data-bynk-ref": p.ghost.id, role: "img", "aria-label": what }, parent);
  svg("rect", { class: "bynk-dghost-box", x: px(x), y: px(y), width: px(w), height: px(h), rx: 4 }, g);
  svgText(GHOST_CAPTION, { class: "bynk-stereotype bynk-dghost-caption", x: px(x + 12), y: px(y + 18) }, g);
  svgText(p.ghost.text, { class: "bynk-name bynk-dghost-text", x: px(x + 12), y: px(y + 34) }, g);
  svgTitle(p.ghost.detail ? `${what}: ${p.ghost.detail}` : what, g);
}
