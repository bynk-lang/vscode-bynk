// The deployment diagram's IR (#265, design section 4.1, option B): Workers as
// nodes with their contexts, bindings and triggers inside, and the service and
// queue edges between them. Identity and meaning, no coordinates; `layout.ts`
// places it. Built from the pure `DeploymentModel` by `toDiagram`; every string
// is the plan's or the project's own and reaches the page as text only.

import type { Binding, DeploymentModel, Trigger } from "../../deploymentCore";
import { clip } from "../../deploymentDiagramCore";

export type ChipKind = Binding["kind"];

export interface DeployChip {
  id: string;
  kind: ChipKind;
  /** The chip's one line of text. */
  text: string;
  /** The tooltip: the plan's remaining text. */
  detail: string;
}

export interface DeployTriggerItem {
  id: string;
  kind: Trigger["kind"];
  text: string;
}

export interface DeployNode {
  /** The deployed Worker name: stable across a re-plan. */
  id: string;
  /** 1-based upload order, drawn as a numbered badge. */
  order?: number;
  /** `deploy` (new) or `redeploy`. */
  action: string;
  /** A `[deploy.workers.<key>]` group's key. */
  group?: string;
  contexts: { id: string; name: string }[];
  chips: DeployChip[];
  triggers: DeployTriggerItem[];
  /** True when the plan could not name every secret the Worker reads. */
  secretsIncomplete: boolean;
}

export interface DeployEdgeIR {
  id: string;
  from: string;
  to: string;
  kind: "service" | "queue";
  label: string;
}

export interface DeployDiagram {
  environment: string;
  nodes: DeployNode[];
  edges: DeployEdgeIR[];
}

/** What a chip's prefix says: the binding kind in words. An unknown kind shows
 *  the plan's own list name (`r2`, `d1`, …) as a generic chip. */
export function kindWord(b: Pick<Binding, "kind" | "list">): string {
  switch (b.kind) {
    case "kv":
      return "KV";
    case "do":
      return "Durable Object";
    case "queue":
      return "Queue";
    case "secret":
      return "Secret";
    case "service":
      return "Service";
    case "foreign":
      return "Foreign service";
    case "other":
      return b.list ? b.list : "binding";
  }
}

const TRIGGER_WORD: Record<Trigger["kind"], string> = {
  cron: "cron",
  route: "route",
  domain: "domain",
  workersDev: "workers.dev",
};

export const triggerWord = (k: Trigger["kind"]): string => TRIGGER_WORD[k];

const LINE = 160;

export function toDiagram(model: DeploymentModel): DeployDiagram {
  const nodes = model.workers.map((w): DeployNode => ({
    id: w.id,
    ...(w.uploadOrder !== undefined ? { order: w.uploadOrder } : {}),
    action: w.action,
    ...(w.group ? { group: w.group.key } : {}),
    contexts: w.contexts.map((name, i) => ({ id: `${w.id}#c${i}`, name })),
    chips: w.bindings.map((b, i): DeployChip => ({
      id: `${w.id}#b${i}`,
      kind: b.kind,
      text: clip(
        `${kindWord(b)}: ${b.name}${b.role ? ` (${b.role})` : ""}${b.action ? ` · ${b.action}` : ""}`,
        LINE,
      ),
      detail: clip([b.origin ? `origin ${b.origin}` : "", b.detail].filter((x) => x !== "").join("; ")),
    })),
    triggers: w.triggers.map((t, i): DeployTriggerItem => ({ id: `${w.id}#t${i}`, kind: t.kind, text: clip(t.text, LINE) })),
    secretsIncomplete: !w.secretsComplete,
  }));
  const ids = new Set(nodes.map((n) => n.id));
  const edges = model.edges
    .filter((e) => ids.has(e.from) && ids.has(e.to))
    .map((e, i): DeployEdgeIR => ({ id: `e${i}:${e.from}>${e.to}`, from: e.from, to: e.to, kind: e.kind, label: clip(e.label, LINE) }));
  return { environment: model.environment, nodes, edges };
}
