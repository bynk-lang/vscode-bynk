// The deployment diagram's IR (#265, design section 4.1, option B): Workers as
// nodes with their contexts, bindings and triggers inside, and the service and
// queue edges between them. Identity and meaning, no coordinates; `layout.ts`
// places it. Built from the pure `DeploymentModel` by `toDiagram`; every string
// is the plan's or the project's own and reaches the page as text only.

import { ownChipKind, type Binding, type DeploymentModel, type Trigger } from "../../deploymentCore";
import { clip } from "../../deploymentDiagramCore";
import type { DeploymentOverlay } from "../../deploymentOverlayCore";
import { assetsDetail, assetsLine } from "../../workerAssetsCore";
import { sizeBadge, versionsLine } from "../../deploymentFacetsCore";

export type ChipKind = Binding["kind"];

export interface DeployChip {
  id: string;
  kind: ChipKind;
  /** The chip's one line of text. */
  text: string;
  /** The tooltip: the plan's remaining text. */
  detail: string;
  /** The accessible name: the kind and the text without the glyph, and for an R2
   *  `recreate` that the old bucket and its objects are left in place. */
  label: string;
  /** An R2 `recreate`: the one action that leaves something behind. A warning
   *  stroke, and the words and a glyph in `text`, never the stroke alone. */
  recreate?: true;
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
  /** The ledger's drift for the Worker (#266): a state, and the glyph-and-words
   *  line drawn for it. Absent without an overlay. */
  drift?: { state: string; text: string };
  /** The bundle size against the limit (#226), only when the plan reported one:
   *  `text` is `raw / limit`, `state` and `stateText` say amber or red in words too,
   *  `detail` is the tooltip. Absent, never "0" or "NaN", when there is no size. */
  size?: { text: string; state: "ok" | "near" | "over"; stateText: string; detail: string };
  /** `live v2 → target v1` from the opt-in version facet (#222). */
  versions?: string;
  /** `assets: 12 files, 40 KiB`, only when the plan reported assets (#303); `detail` is the tooltip. */
  assets?: { text: string; detail: string };
  /** A refusal names this Worker: outlined, with the word "refused". */
  refused?: boolean;
  /** Drawn from the groups and the ledger before any plan: no action to show. */
  skeleton?: boolean;
}

/** A ledger entry the manifest no longer declares (#266): a ghost beside the
 *  drawing, never connected to anything. */
export interface DeployGhost {
  id: string;
  /** `worker`, `kv`, `queue`, or the plan's list name. */
  kind: string;
  /** The ghost's text lines: what it is, then the Worker it belonged to. */
  text: string;
  detail: string;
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
  ghosts: DeployGhost[];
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
    case "r2":
      return "R2 bucket";
    case "d1":
      return "D1 database";
    case "other":
      return b.list ? b.list : "binding";
  }
}

/** A glyph for the kinds that have their own chip, so the kind is never the tint
 *  or the outline alone: the chip says the word as well. Empty for the rest. */
export function kindGlyph(kind: string): string {
  switch (ownChipKind(kind)) {
    case "r2":
      return "▣";
    case "d1":
      return "▤";
    default:
      return "";
  }
}

/** What a ghost calls its kind: R2 and D1 in words, any other the plan's list name. */
/** What an R2 `recreate` says in words: the old bucket and its objects stay. Any
 *  other action, known or not, is the plan's own text, never mapped. */
export const RECREATE_NOTE = "recreate (jurisdiction changed; old bucket kept)";

const recreates = (b: Pick<Binding, "kind" | "action">): boolean => b.kind === "r2" && b.action === "recreate";

export function ghostWord(kind: string): string {
  const own = ownChipKind(kind);
  return own ? kindWord({ kind: own }) : kind;
}

const TRIGGER_WORD: Record<Trigger["kind"], string> = {
  cron: "cron",
  route: "route",
  domain: "domain",
  workersDev: "workers.dev",
};

export const triggerWord = (k: Trigger["kind"]): string => TRIGGER_WORD[k];

const LINE = 160;

export interface DiagramOptions {
  /** Draw secret chips (names only; the plan has no values). Default true (decision 9). */
  secrets?: boolean;
}

export function toDiagram(model: DeploymentModel, overlay?: DeploymentOverlay, opts: DiagramOptions = {}): DeployDiagram {
  const showSecrets = opts.secrets !== false;
  const drift = new Map((overlay?.workers ?? []).map((o) => [o.id, o] as const));
  const refused = new Set(overlay?.refused ?? []);
  const nodes = model.workers.map((w): DeployNode => {
    const badge = sizeBadge(w.facets.size, undefined, w.facets.sizeTrend);
    const versions = w.facets.versions;
    const assets = w.facets.assets;
    return {
    id: w.id,
    ...(badge ? { size: { text: clip(badge.text, LINE), state: badge.state, stateText: badge.stateText, detail: clip(badge.tooltip.join("\n")) } } : {}),
    ...(assets ? { assets: { text: clip(assetsLine(assets), LINE), detail: clip(assetsDetail(assets)) } } : {}),
    ...(versions ? { versions: clip(versionsLine(versions), LINE) } : {}),
    ...(w.uploadOrder !== undefined ? { order: w.uploadOrder } : {}),
    action: w.action,
    ...(w.group ? { group: w.group.key } : {}),
    contexts: w.contexts.map((name, i) => ({ id: `${w.id}#c${i}`, name })),
    // Ids use the binding's place in the model, so hiding secrets moves no other id.
    chips: w.bindings.flatMap((b, i): DeployChip[] => (b.kind === "secret" && !showSecrets ? [] : [{
      id: `${w.id}#b${i}`,
      kind: b.kind,
      label: clip(
        `${kindWord(b)} binding: ${b.name}${b.role ? ` (${b.role})` : ""}${b.action ? ` · ${recreates(b) ? `${RECREATE_NOTE}. The old bucket and its objects are left in place` : b.action}` : ""}`,
        LINE,
      ),
      ...(recreates(b) ? { recreate: true as const } : {}),
      text: clip(
        `${recreates(b) ? "⚠ " : ""}${kindGlyph(b.kind) ? `${kindGlyph(b.kind)} ` : ""}${kindWord(b)}: ${b.name}${b.role ? ` (${b.role})` : ""}${b.action ? ` · ${recreates(b) ? RECREATE_NOTE : b.action}` : ""}`,
        LINE,
      ),
      detail: clip([b.origin ? `origin ${b.origin}` : "", b.detail].filter((x) => x !== "").join("; ")),
    }])),
    triggers: w.triggers.map((t, i): DeployTriggerItem => ({ id: `${w.id}#t${i}`, kind: t.kind, text: clip(t.text, LINE) })),
    secretsIncomplete: !w.secretsComplete,
    ...(drift.has(w.id) ? { drift: { state: drift.get(w.id)?.drift ?? "unknown", text: clip(drift.get(w.id)?.text ?? "", LINE) } } : {}),
    ...(refused.has(w.id) ? { refused: true } : {}),
    ...(model.source === "skeleton" ? { skeleton: true } : {}),
    };
  });
  const ids = new Set(nodes.map((n) => n.id));
  const edges = model.edges
    .filter((e) => ids.has(e.from) && ids.has(e.to))
    .map((e, i): DeployEdgeIR => ({ id: `e${i}:${e.from}>${e.to}`, from: e.from, to: e.to, kind: e.kind, label: clip(e.label, LINE) }));
  const ghosts = model.orphans.map((o, i): DeployGhost => ({
    id: `ghost${i}`,
    kind: o.kind,
    text: clip(`${kindGlyph(o.kind) ? `${kindGlyph(o.kind)} ` : ""}${ghostWord(o.kind)}: ${o.name}${o.worker ? ` (on ${o.worker})` : ""}`, LINE),
    detail: clip(o.detail),
  }));
  return { environment: model.environment, nodes, edges, ghosts };
}
