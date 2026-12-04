// #223 slice 2 (docs/design/production-observability.md, 4.2, 4.4, 7 and P4): what the production
// errors look like on the editor's surfaces, as plain data. No `vscode` import, so the unit tests
// compile against it directly; `tailProblems.ts` puts it on the Problems panel, a code lens and a
// tree.
//
// Binding (P4): a Problems entry and a lens say only the exception's identifier-shaped name, a count,
// an age and the location, never the message or any frame text, because both are readable by every
// installed extension and by the Bynk language-model tool. The redacted message appears only in the
// tree, inside the extension's own UI. Event text is untrusted: it is plain text everywhere here, and
// a path from a frame is opened only when it resolves inside the workspace (7).

import * as path from "node:path";

import { isInside } from "./pathInside";
import { parseFrameLocation } from "./requestTraceCore";
import { type ErrorGroup, type ErrorGroups, formatAge, type Occurrence } from "./tailGroupsCore";

export const PROBLEM_SOURCE = "bynk production";
export const PROBLEM_CODE = "bynk.production.exception";

// -- Where a frame is: only inside the workspace --

/** `file` (as a frame names it: project-relative, or absolute from the build) as an absolute path
 *  inside `root`, or `undefined` when it is not a `.bynk` file inside it. `realpath` (injected: the
 *  caller's `fs.realpathSync`, `undefined` when the path does not exist) is checked too, so a symlink
 *  that leaves the workspace is refused. */
export function resolveFrameFile(root: string, file: string, realpath?: (p: string) => string | undefined): string | undefined {
  if (file.includes("\0") || !/\.bynk$/.test(file)) return undefined;
  const absolute = path.isAbsolute(file) || /^[A-Za-z]:[\\/]/.test(file) || file.startsWith("\\\\");
  const target = absolute ? path.resolve(file) : path.resolve(root, ...file.split(/[\\/]/).filter((p) => p !== ""));
  if (!isInside(root, target)) return undefined;
  const real = realpath?.(target);
  if (real !== undefined) {
    const realRoot = realpath?.(root) ?? root;
    if (!isInside(realRoot, real)) return undefined;
  }
  return target;
}

export interface PlacedGroup {
  group: ErrorGroup;
  /** The absolute path of the file the top frame is in. */
  file: string;
  /** 1-based, as the frame gives it. */
  line: number;
  col: number;
}

/** Split `groups` into those with a top `.bynk` frame inside their environment's root (they get a
 *  Problems entry and a lens) and the rest (tree only). */
export function placeGroups(
  groups: readonly ErrorGroup[],
  rootOf: (environment: string) => string | undefined,
  realpath?: (p: string) => string | undefined,
): { placed: PlacedGroup[]; unplaced: ErrorGroup[] } {
  const placed: PlacedGroup[] = [];
  const unplaced: ErrorGroup[] = [];
  for (const group of groups) {
    const root = rootOf(group.environment);
    const file = group.top && root ? resolveFrameFile(root, group.top.file, realpath) : undefined;
    if (group.top && file) placed.push({ group, file, line: group.top.line, col: group.top.col });
    else unplaced.push(group);
  }
  return { placed, unplaced };
}

// -- The Problems entries (P4: name, count, age, location) --

/** "14 in the last hour", or "14 earlier in this watch" once the hour has passed. */
export function countPhrase(groups: ErrorGroups, g: ErrorGroup, now: number): string {
  const hour = groups.lastHour(g, now);
  return hour > 0 ? `${hour} in the last hour` : `${g.count} earlier in this watch`;
}

export interface ProblemEntry {
  key: string;
  file: string;
  /** 1-based. */
  line: number;
  message: string;
  severity: "warning" | "information";
  /** A fixed sentence about what the line is, shown as related information. */
  related: string;
}

export const STALE_SUFFIX = "this file has changed since the watch started";

/** The entries, one per placed group. A file in `changed` (edited since the watch started, 4.4) gets
 *  Information, not Hint (VS Code does not list Hints in Problems), and says why. `builtAt` is the
 *  time the watch started, as text. */
export function buildProblems(
  groups: ErrorGroups,
  placed: readonly PlacedGroup[],
  now: number,
  changed: ReadonlySet<string>,
  builtAt: string,
): ProblemEntry[] {
  return placed.map(({ group, file, line }) => {
    const stale = changed.has(file);
    const base = `${group.name} × ${countPhrase(groups, group, now)}, last seen ${formatAge(now - group.lastSeen)} (${group.environment})`;
    return {
      key: group.id,
      file,
      line,
      message: stale ? `${base} (${STALE_SUFFIX})` : base,
      severity: stale ? "information" : "warning",
      related: `Line as of the code in your working copy when the watch started (${builtAt}); it may differ from what is deployed.`,
    };
  });
}

// -- The lens (a count over the handler) --

export interface LensInput {
  file: string;
  /** 1-based line of the exception's top frame; the caller anchors it to the enclosing handler. */
  line: number;
  environment: string;
  /** Errors in the last hour, summed over the groups at this place; the groups' total when none. */
  count: number;
  recent: boolean;
  /** The first group here, which a click reveals. */
  key: string;
}

export function lensTitle(l: Pick<LensInput, "count" | "recent" | "environment">): string {
  const n = l.count;
  return `⚠ ${n} production error${n === 1 ? "" : "s"} ${l.recent ? "in the last hour" : "earlier in this watch"} (${l.environment})`;
}

/** One lens input per (file, line, environment). */
export function buildLensInputs(groups: ErrorGroups, placed: readonly PlacedGroup[], now: number): LensInput[] {
  const by = new Map<string, LensInput>();
  for (const { group, file, line } of placed) {
    const id = `${file}\u0000${line}\u0000${group.environment}`;
    const hour = groups.lastHour(group, now);
    const have = by.get(id);
    if (have) {
      if (hour > 0) {
        have.count = have.recent ? have.count + hour : hour;
        have.recent = true;
      } else if (!have.recent) have.count += group.count;
    } else {
      by.set(id, { file, line, environment: group.environment, count: hour > 0 ? hour : group.count, recent: hour > 0, key: group.id });
    }
  }
  return [...by.values()];
}

// -- The tree (the only place the redacted message appears) --

export type TreeKind = "environment" | "worker" | "noframe" | "group" | "occurrence" | "frame";

export interface TreeModel {
  id: string;
  kind: TreeKind;
  label: string;
  description?: string;
  /** Plain text, never markdown. */
  tooltip?: string;
  /** One sentence for a screen reader. */
  a11y: string;
  /** Where a click opens, only for a frame inside the workspace. */
  open?: { file: string; line: number; col: number };
  children: TreeModel[];
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const minutes = (ms: number) => formatAge(ms).replace(/ ago$/, "");

function frameNode(id: string, text: string, root: string | undefined, realpath: ((p: string) => string | undefined) | undefined): TreeModel {
  const at = parseFrameLocation(text);
  const file = at && root ? resolveFrameFile(root, at.file, realpath) : undefined;
  return {
    id,
    kind: "frame",
    label: text,
    a11y: file && at ? `Frame ${text}, opens ${path.basename(file)} line ${at.line}` : `Frame ${text}`,
    ...(file && at ? { open: { file, line: at.line, col: at.col } } : {}),
    children: [],
  };
}

function occurrenceNode(g: ErrorGroup, o: Occurrence, i: number, now: number, root: string | undefined, realpath: ((p: string) => string | undefined) | undefined): TreeModel {
  const where = [o.method, o.route, o.status !== null ? String(o.status) : undefined].filter((x): x is string => !!x).join(" ");
  const label = o.message !== "" ? o.message : "(message hidden)";
  return {
    id: `${g.id}#${i}`,
    kind: "occurrence",
    label,
    description: `${where ? `${where} · ` : ""}${formatAge(now - o.at)}`,
    ...(o.nameDetail ? { tooltip: `Name as thrown: ${o.nameDetail}` } : {}),
    a11y: `${g.name} ${formatAge(now - o.at)}${where ? `, ${where}` : ""}: ${label}`,
    children: o.frames.map((f, j) => frameNode(`${g.id}#${i}.${j}`, f, root, realpath)),
  };
}

function groupNode(
  groups: ErrorGroups,
  g: ErrorGroup,
  now: number,
  rootOf: (environment: string) => string | undefined,
  realpath: ((p: string) => string | undefined) | undefined,
): TreeModel {
  const hour = groups.lastHour(g, now);
  const root = rootOf(g.environment);
  return {
    id: g.id,
    kind: "group",
    label: g.name,
    description: `${g.count} · ${formatAge(now - g.lastSeen)}`,
    tooltip: `${plural(g.count, "occurrence")} observed (${hour} in the last hour), first seen ${formatAge(now - g.firstSeen)}. Counts are observed: Cloudflare may drop messages under load.`,
    a11y: `${g.name}, ${plural(g.count, "time")}, last seen ${minutes(now - g.lastSeen)} ago, Worker ${g.worker}, ${g.environment}`,
    children: [...g.occurrences].reverse().map((o, i) => occurrenceNode(g, o, i, now, root, realpath)),
  };
}

/** The tree: environment, then Worker, then group; groups with no `.bynk` frame (or one outside the
 *  workspace) are under "No `.bynk` frame" in their Worker. */
export function buildErrorTree(
  groups: ErrorGroups,
  now: number,
  rootOf: (environment: string) => string | undefined,
  realpath?: (p: string) => string | undefined,
): TreeModel[] {
  const { placed, unplaced } = placeGroups(groups.all(), rootOf, realpath);
  const envs = new Map<string, Map<string, { framed: ErrorGroup[]; none: ErrorGroup[] }>>();
  const bucket = (g: ErrorGroup) => {
    const workers = envs.get(g.environment) ?? new Map();
    envs.set(g.environment, workers);
    const b = workers.get(g.worker) ?? { framed: [], none: [] };
    workers.set(g.worker, b);
    return b;
  };
  for (const p of placed) bucket(p.group).framed.push(p.group);
  for (const g of unplaced) bucket(g).none.push(g);
  const out: TreeModel[] = [];
  for (const [environment, workers] of [...envs].sort(([a], [b]) => a.localeCompare(b))) {
    const workerNodes: TreeModel[] = [];
    for (const [worker, { framed, none }] of [...workers].sort(([a], [b]) => a.localeCompare(b))) {
      const children = framed.map((g) => groupNode(groups, g, now, rootOf, realpath));
      if (none.length > 0) {
        children.push({
          id: `${environment}/${worker}/noframe`,
          kind: "noframe",
          label: "No `.bynk` frame",
          description: String(none.length),
          a11y: `${plural(none.length, "group")} with no .bynk frame in the workspace`,
          children: none.map((g) => groupNode(groups, g, now, rootOf, realpath)),
        });
      }
      const total = [...framed, ...none].reduce((a, g) => a + g.count, 0);
      workerNodes.push({ id: `${environment}/${worker}`, kind: "worker", label: worker, description: String(total), a11y: `Worker ${worker}, ${plural(total, "error")}`, children });
    }
    const total = workerNodes.reduce((a, w) => a + Number(w.description ?? 0), 0);
    out.push({ id: environment, kind: "environment", label: environment, description: String(total), a11y: `Environment ${environment}, ${plural(total, "error")}`, children: workerNodes });
  }
  return out;
}
