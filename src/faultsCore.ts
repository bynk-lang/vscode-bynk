// bynk-lang/bynk#5771: what the Faults view and its code lenses say, from `bynk faults --format json`.
// No `vscode` import, so the unit tests compile against it directly. `faults.ts` does the wiring.
//
// A fault's text comes from what a deployed Worker threw, so anyone who can send it a request may have
// written part of it: `clean` takes out what could reorder or hide a label, every label is shown as plain
// text, and a link is opened only when it is on the project's own copy of Bynk Faults.

import { formatAge } from "./tailGroupsCore";

export interface FaultPlace {
  file: string;
  line: number;
  fn: string;
}

export interface Fault {
  id: number;
  url: string;
  worker: string;
  /** `shop.api GET /orders/:id`, or empty when it isn't known. */
  handler: string;
  kind: string;
  place?: FaultPlace;
  sightings: number;
  lastSeen: string;
  builtFrom?: string;
}

export interface FaultList {
  site: string;
  faults: Fault[];
  /** There may be others: only the latest are listed. */
  more: boolean;
  workers: { name: string; lastHeard: string }[];
  troubles: { detail: string; latest: string }[];
}

/** The `[faults] url` of a `bynk.toml`, without a trailing slash, when it is one `bynk` accepts: `https` and a
 *  host, or `http` for this machine. The read key is kept and sent for this address only. */
export function faultsUrl(toml: string): string | undefined {
  let inTable = false;
  for (const raw of toml.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inTable = /^\[\s*faults\s*\]\s*(#.*)?$/.test(line);
      continue;
    }
    const m = inTable ? /^url\s*=\s*(?:"([^"\\]*)"|'([^']*)')\s*(#.*)?$/.exec(line) : null;
    if (!m) continue;
    const url = (m[1] ?? m[2]).replace(/\/$/, "");
    return /^(https:\/\/[A-Za-z0-9.:-]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(url) ? url : undefined;
  }
  return undefined;
}

/** `text` with each control character, and each that changes the direction of text, as a space. */
export function clean(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ");
}

const str = (v: unknown): string => (typeof v === "string" ? clean(v) : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(rec) : []);

function parsePlace(v: unknown): FaultPlace | undefined {
  const p = rec(v);
  const place = { file: str(p.file), line: num(p.line), fn: str(p.fn) };
  return place.file !== "" && Number.isInteger(place.line) && place.line >= 1 ? place : undefined;
}

/** The answer of `bynk faults --format json`; throws when it isn't a list of faults. */
export function parseFaults(text: string): FaultList {
  const doc = rec(JSON.parse(text));
  if (!Array.isArray(doc.faults)) throw new Error("the answer holds no `faults`");
  return {
    site: str(doc.site),
    faults: arr(doc.faults).map((f) => ({
      id: num(f.id),
      url: str(f.url),
      worker: str(f.worker),
      handler: `${str(f.context)} ${str(f.handler)}`.trim(),
      kind: str(f.kind) || "Fault",
      place: parsePlace(f.place),
      sightings: num(f.sightings),
      lastSeen: str(f.lastSeen),
      builtFrom: str(f.builtFrom) || undefined,
    })),
    more: doc.more === true,
    workers: arr(doc.workers).map((w) => ({ name: str(w.name), lastHeard: str(w.lastHeard) })),
    troubles: arr(doc.troubles).map((t) => ({ detail: str(t.detail), latest: str(t.latest) })),
  };
}

/** How long before `now` a time was, or the time itself when it isn't one. */
export function ago(at: string, now: number): string {
  const then = Date.parse(at);
  return Number.isNaN(then) ? at : formatAge(Math.max(0, now - then));
}

const times = (n: number): string => (n === 1 ? "once" : `${n} times`);

/** A row of the view. `fault` rows open their line; `note` rows only say something. */
export interface FaultNode {
  kind: "fault" | "trouble" | "note" | "setKey" | "heard";
  label: string;
  description?: string;
  tooltip?: string;
  fault?: Fault;
}

/** The rows for a list: trouble first, because the list may then be missing a fault. */
export function faultNodes(list: FaultList, now: number): FaultNode[] {
  const nodes: FaultNode[] = list.troubles.map((t) => ({
    kind: "trouble",
    label: `Bynk Faults itself had trouble ${ago(t.latest, now)}`,
    description: t.detail,
    tooltip: t.detail,
  }));
  for (const f of list.faults) {
    const where = f.place ? `${f.place.file}:${f.place.line}` : f.worker;
    nodes.push({
      kind: "fault",
      label: f.kind,
      description: `${times(f.sightings)}, ${ago(f.lastSeen, now)} · ${where}`,
      tooltip: [
        `${f.kind}${f.handler ? ` in ${f.handler}` : ""}`,
        `Worker ${f.worker}, seen ${times(f.sightings)}, latest ${ago(f.lastSeen, now)}`,
        f.place ? `${where} ${f.place.fn}`.trim() : "No .bynk line is known for it",
        ...(f.builtFrom ? [`Built from ${f.builtFrom}: the line may differ from your copy`] : []),
      ].join("\n"),
      fault: f,
    });
  }
  const none = list.workers.length === 0;
  if (list.faults.length === 0) {
    nodes.push({ kind: "note", label: none ? "No Worker has been heard from yet" : "No open faults" });
  } else if (list.more) {
    nodes.push({ kind: "note", label: "There may be more: these are the latest" });
  }
  if (!none) {
    const heard = list.workers.map((w) => `${w.name} ${ago(w.lastHeard, now)}`);
    nodes.push({ kind: "heard", label: "Heard from", description: heard.join(", "), tooltip: heard.join("\n") });
  }
  return nodes;
}

/** A code lens: what it says, over which 1-based line, and the faults it stands for. */
export interface FaultLens {
  line: number;
  title: string;
  fault: Fault;
}

/** The lenses of a file, by its path in the project with `/` separators: one for each line with a fault. */
export function faultLenses(list: FaultList, file: string, now: number): FaultLens[] {
  const byLine = new Map<number, Fault[]>();
  for (const f of list.faults) {
    if (f.place?.file === file) byLine.set(f.place.line, [...(byLine.get(f.place.line) ?? []), f]);
  }
  return [...byLine].map(([line, faults]) => {
    // The list is latest first.
    const [f, ...rest] = faults;
    const others = rest.length > 0 ? `, and ${rest.length} more here` : "";
    return { line, title: `$(warning) ${iconFree(f.kind)} ${times(f.sightings)}, latest ${ago(f.lastSeen, now)}${others}`, fault: f };
  });
}

/** A lens title draws `$(name)` as an icon, so a fault's own text must not hold one. */
const iconFree = (text: string): string => text.replace(/\$\(/g, "$ (");

/** Whether `url` is a page of the copy of Bynk Faults at `origin`. */
export function isFaultPage(url: string, origin: string): boolean {
  return url.startsWith(`${origin}/faults/`);
}

/** What to show when `bynk faults` failed, from what it wrote to standard error. */
export function failureText(stderr: string): { text: string; key: boolean } {
  if (/unrecognized subcommand/.test(stderr)) {
    return { text: "This `bynk` has no `faults` command: it came after 1.5.1. Update the toolchain.", key: false };
  }
  // The command's own advice is for a terminal; the view keeps a key itself.
  const unset = /^bynk: error: set `BYNK_FAULTS_KEY` to the read key of ([^\s;]+)/.exec(stderr);
  if (unset) return { text: `No read key yet for ${clean(unset[1])}`, key: true };
  const text = clean(stderr.replace(/^bynk: error: /, "").trim()) || "`bynk faults` failed and said nothing";
  return { text, key: /BYNK_FAULTS_KEY/.test(stderr) };
}
