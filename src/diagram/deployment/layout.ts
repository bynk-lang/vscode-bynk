// Deployment-diagram layout (#265): the IR plus a text measurer → a positioned
// scene. Each Worker is one box that ELK places (its contexts, bindings and
// triggers are rows inside it, sized here from their text), and ELK's `layered`
// algorithm routes the service and queue edges between the boxes. Deterministic:
// node and edge order are the IR's (`considerModelOrder`) and the seed is fixed,
// so a re-render of the same plan does not shuffle the picture (design 4.1).
//
// Upload order is a badge on each box, not the layout order.

import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkExtendedEdge, ElkNode } from "elkjs/lib/elk-api";

import { FONT_SIZE, type TextMeasurer } from "../measure";
import type { DeployChip, DeployDiagram, DeployEdgeIR, DeployGhost, DeployNode, DeployTriggerItem } from "./ir";
import { triggerWord } from "./ir";

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlacedRow<T> {
  item: T;
  /** Absolute. */
  box: Box;
  text: string;
}

export interface PlacedWorker {
  node: DeployNode;
  box: Box;
  stereotype: string;
  /** What the next deploy does to the Worker, as text. */
  actionText: string;
  /** The upload-order badge's centre, when the plan gave an order. */
  badge?: { x: number; y: number };
  contexts: PlacedRow<{ id: string; name: string }>[];
  chips: PlacedRow<DeployChip>[];
  triggers: PlacedRow<DeployTriggerItem>[];
  /** Section titles, with where to draw them. */
  headings: { text: string; x: number; y: number }[];
  /** A note under the rows (a secret list that is not complete). */
  note?: { text: string; x: number; y: number };
}

export interface PlacedEdge {
  edge: DeployEdgeIR;
  points: { x: number; y: number }[];
  label: (Box & { text: string }) | null;
}

/** A ledger entry the manifest no longer declares, in a column beside the
 *  drawing. It has no edge and is never placed among the Workers. */
export interface PlacedGhost {
  ghost: DeployGhost;
  box: Box;
}

export interface DeployScene {
  width: number;
  height: number;
  workers: PlacedWorker[];
  edges: PlacedEdge[];
  ghosts: PlacedGhost[];
}

const M = { margin: 16, padX: 12, padY: 10, line: 16, rowH: 20, rowGap: 4, minW: 180, badge: 10, section: 14, labelPad: 6 };

export const SECRETS_NOTE = "not every secret is listed";

export function stereotypeOf(n: DeployNode): string {
  return n.group ? `«worker group» ${n.group}` : "«worker»";
}

/** What each ghost says it is. */
export const GHOST_CAPTION = "in the ledger, not in the manifest";

export function actionTextOf(n: DeployNode): string {
  if (n.skeleton) return "not planned yet";
  return n.action === "deploy" ? "+ deploy (first time)" : n.action === "redeploy" ? "redeploy" : n.action;
}

/** The text Worker boxes outlined for a refusal carry, so the outline is not colour alone. */
export const REFUSED_TEXT = "✗ refused";

/** The size line a Worker box carries: the size against the limit, with the state in
 *  words and a glyph beside the amber or red. */
export function sizeLineOf(size: NonNullable<DeployNode["size"]>): string {
  return size.state === "over" ? `✗ ${size.text} (over the limit)` : size.state === "near" ? `⚠ ${size.text} (past 80%)` : size.text;
}

/** Lines above the rows: stereotype, name, action, then the drift, the size, the
 *  versions, then a refusal. */
const headerLines = (n: DeployNode): number => 3 + (n.drift ? 1 : 0) + (n.size ? 1 : 0) + (n.assets ? 1 : 0) + (n.versions ? 1 : 0) + (n.refused ? 1 : 0);

interface Sized {
  w: number;
  h: number;
}

function rowText(c: DeployChip): string {
  return c.text;
}
const triggerText = (t: DeployTriggerItem): string => `${triggerWord(t.kind)}: ${t.text}`;

/** A Worker's box size from its text. */
export function workerSize(n: DeployNode, measure: TextMeasurer): Sized {
  const widths = [
    measure.width(stereotypeOf(n), "small"),
    measure.width(n.id, "name") + (n.order !== undefined ? 2 * M.badge + 8 : 0),
    measure.width(actionTextOf(n), "small"),
    ...(n.drift ? [measure.width(n.drift.text, "small")] : []),
    ...(n.size ? [measure.width(sizeLineOf(n.size), "small")] : []),
    ...(n.assets ? [measure.width(n.assets.text, "small")] : []),
    ...(n.versions ? [measure.width(n.versions, "small")] : []),
    ...(n.refused ? [measure.width(REFUSED_TEXT, "small")] : []),
    ...n.contexts.map((c) => measure.width(c.name, "label") + 16),
    ...n.chips.map((c) => measure.width(rowText(c), "small") + 16),
    ...n.triggers.map((t) => measure.width(triggerText(t), "small") + 16),
    ...(n.secretsIncomplete ? [measure.width(SECRETS_NOTE, "small")] : []),
  ];
  let h = M.padY + headerLines(n) * M.line;
  const section = (count: number): void => {
    if (count > 0) h += M.section + count * (M.rowH + M.rowGap);
  };
  section(n.contexts.length);
  section(n.chips.length);
  section(n.triggers.length);
  if (n.secretsIncomplete) h += M.line + 4;
  return { w: Math.max(M.minW, Math.ceil(Math.max(...widths)) + 2 * M.padX), h: h + M.padY };
}

/** The rows inside a placed box, absolute. */
function arrange(n: DeployNode, box: Box): PlacedWorker {
  const x = box.x + M.padX;
  const w = box.w - 2 * M.padX;
  let y = box.y + M.padY + headerLines(n) * M.line;
  const headings: PlacedWorker["headings"] = [];
  const rows = <T extends { id: string }>(items: T[], title: string, text: (i: T) => string): PlacedRow<T>[] => {
    if (items.length === 0) return [];
    headings.push({ text: title, x, y: y + 10 });
    y += M.section;
    return items.map((item) => {
      const r = { item, box: { x, y, w, h: M.rowH }, text: text(item) };
      y += M.rowH + M.rowGap;
      return r;
    });
  };
  const contexts = rows(n.contexts, n.contexts.length === 1 ? "context" : "contexts", (c) => c.name);
  const chips = rows(n.chips, "bindings", rowText);
  const triggers = rows(n.triggers, "triggers", triggerText);
  const placed: PlacedWorker = {
    node: n,
    box,
    stereotype: stereotypeOf(n),
    actionText: actionTextOf(n),
    contexts,
    chips,
    triggers,
    headings,
  };
  if (n.order !== undefined) placed.badge = { x: box.x + box.w - M.padX - M.badge, y: box.y + M.padY + M.line + 4 };
  if (n.secretsIncomplete) placed.note = { text: SECRETS_NOTE, x, y: y + 10 };
  return placed;
}

const GHOST_GAP = 48;

/** Stack the ghosts in a column to the right of the drawing, outside ELK: they
 *  have no edges, so nothing places them among the Workers. `left` is the
 *  drawing's width (0 when there is no Worker, so the column starts at the margin). */
export function placeGhosts(ghosts: readonly DeployGhost[], left: number, measure: TextMeasurer): PlacedGhost[] {
  if (ghosts.length === 0) return [];
  const x = left > 0 ? left + GHOST_GAP : M.margin;
  const w = Math.ceil(Math.max(measure.width(GHOST_CAPTION, "small"), ...ghosts.map((g) => measure.width(g.text, "label")))) + 2 * M.padX;
  let y = M.margin;
  return ghosts.map((ghost) => {
    const box = { x, y, w, h: 2 * M.line + M.padY };
    y += box.h + M.rowGap * 3;
    return { ghost, box };
  });
}

const ROOT_OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.spacing.nodeNode": "32",
  "elk.layered.spacing.nodeNodeBetweenLayers": "72",
  "elk.spacing.edgeLabel": "4",
  "elk.edgeLabels.placement": "CENTER",
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
  "elk.randomSeed": "1",
  "elk.padding": `[top=${M.margin},left=${M.margin},bottom=${M.margin},right=${M.margin}]`,
};

let elk: InstanceType<typeof ELK> | undefined;

/** Lay out `diagram`. Async: ELK answers with a promise. */
export async function layoutDeployment(diagram: DeployDiagram, measure: TextMeasurer): Promise<DeployScene> {
  elk ??= new ELK();
  const ids = new Set(diagram.nodes.map((n) => n.id));
  // ELK refuses an edge to an element it does not have, and a self-loop adds nothing.
  const drawable = diagram.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
  const sizes = new Map(diagram.nodes.map((n) => [n.id, workerSize(n, measure)] as const));
  const edges: ElkExtendedEdge[] = drawable.map((e) => ({
    id: e.id,
    sources: [e.from],
    targets: [e.to],
    labels: e.label
      ? [{ text: e.label, width: measure.width(e.label, "small") + 2 * M.labelPad, height: FONT_SIZE.small + 2 * M.labelPad }]
      : [],
  }));
  const graph: ElkNode = {
    id: "root",
    layoutOptions: ROOT_OPTIONS,
    children: diagram.nodes.map((n) => ({ id: n.id, width: sizes.get(n.id)?.w ?? M.minW, height: sizes.get(n.id)?.h ?? 40 })),
    edges,
  };
  const out = await elk.layout(graph);

  const byId = new Map(diagram.nodes.map((n) => [n.id, n] as const));
  const workers: PlacedWorker[] = [];
  for (const c of out.children ?? []) {
    const node = byId.get(c.id);
    if (node) workers.push(arrange(node, { x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? 0, h: c.height ?? 0 }));
  }
  // Keep the IR's order, whatever order ELK reports.
  const order = new Map(diagram.nodes.map((n, i) => [n.id, i] as const));
  workers.sort((a, b) => (order.get(a.node.id) ?? 0) - (order.get(b.node.id) ?? 0));

  const edgeById = new Map(drawable.map((e) => [e.id, e] as const));
  const placed: PlacedEdge[] = [];
  for (const e of (out.edges ?? []) as ElkExtendedEdge[]) {
    const edge = edgeById.get(e.id);
    if (!edge) continue;
    const points: { x: number; y: number }[] = [];
    for (const s of e.sections ?? []) {
      points.push({ x: s.startPoint.x, y: s.startPoint.y });
      for (const b of s.bendPoints ?? []) points.push({ x: b.x, y: b.y });
      points.push({ x: s.endPoint.x, y: s.endPoint.y });
    }
    const l = e.labels?.[0];
    placed.push({
      edge,
      points,
      label: edge.label && l ? { text: edge.label, x: l.x ?? 0, y: l.y ?? 0, w: l.width ?? 0, h: l.height ?? 0 } : null,
    });
  }
  const eorder = new Map(diagram.edges.map((e, i) => [e.id, i] as const));
  placed.sort((a, b) => (eorder.get(a.edge.id) ?? 0) - (eorder.get(b.edge.id) ?? 0));

  const ghosts = placeGhosts(diagram.ghosts, Math.ceil(out.width ?? 0), measure);
  const right = Math.max(Math.ceil(out.width ?? 0), ...ghosts.map((g) => g.box.x + g.box.w + M.margin));
  const bottom = Math.max(Math.ceil(out.height ?? 0), ...ghosts.map((g) => g.box.y + g.box.h + M.margin));
  return { width: right, height: bottom, workers, edges: placed, ghosts };
}
