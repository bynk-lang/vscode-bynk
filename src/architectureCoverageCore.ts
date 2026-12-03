// #217: test coverage on the architecture map — the dependency-free core.
//
// The map's model (`bynk/architectureModel`) carries the whole declaration
// range of each unit (`extents`, one per file), service and agent (`extent`)
// and handler (`handlers[].extent`) since bynk#3784 (v0.884.8 is the first
// pinned release to send them). The last coverage run's line coverage
// (`modelCoverageCore`, ADR 0514: lines of the whole run, never which test
// reached them) is projected onto those ranges with the sidebar's own
// `rangeMark`, so a handler is tested when its lines ran, and a handler with no
// executable line is left unmarked rather than called tested.
//
// Fail closed: a missing, malformed or out-of-order range, a file the run did
// not list, or a model with no extents at all says nothing; no mark is
// invented. A server older than bynk#3784 sends no extents, and the map is then
// unchanged with a note that coverage needs a newer `bynk`.
//
// Pure: no `vscode`, no DOM. `architectureMap.ts` embeds the run; the page
// (`webview/architecture.ts`) draws the result through the structure engine.

import { ids } from "./diagram/structure/architecture";
import {
  type CoverageMark,
  type ModelCoverage,
  combineMarks,
  rangeMark,
  reached,
  stateCoverage,
  type Tally,
  tallyText,
} from "./modelCoverageCore";
import type { StateMachine } from "./webview/stateTypes";
import type { ArchModel, ArchNode, Range } from "./webview/architectureTypes";

/** One file's executable lines, as the run reported them (1-based). */
export interface FileRunLines {
  ran: number[];
  missed: number[];
}

/** What the host embeds in the map's payload: the last coverage run, for the
 *  files the model's declarations are in. Client-only, never on the wire from
 *  the server. */
export interface ArchCoverage {
  /** When the run started, in ms since the epoch. */
  runAt: number;
  /** What the run measured: `the whole project`, or `the case "…"`. */
  scope: string;
  /** Some listed file changed after the run (an unsaved edit, or a newer file). */
  stale: boolean;
  /** By file URI exactly as the model spells it; a file the run did not list is
   *  absent. */
  files: Record<string, FileRunLines>;
  /** By agent IR id (`ids.agent`): its state transitions, where its state model
   *  is known (`bynk/agentStateModel`, as the sidebar uses). */
  transitions?: Record<string, Tally>;
}

/** What the page draws of the run. */
export interface ArchCoverageView {
  /** The model sends extents, so marks can be placed. `false` for a server
   *  older than bynk#3784. */
  supported: boolean;
  /** By IR id: a service, an agent, or a collapsed unit. `unmeasured` ones are
   *  left out. */
  marks: Record<string, Exclude<CoverageMark, "unmeasured">>;
  /** By IR id: the line that replaces a node's detail (`2 of 3 handlers tested`). */
  details: Record<string, string>;
  /** By unit name: the unit's collapsed summary (`3 of 5 handlers tested`). */
  unitSummaries: Record<string, string>;
  /** Every service and agent handler of the project. */
  tally: Tally;
}

/** The legend line when the server sends no extents. */
export const NEEDS_NEWER_SERVER =
  "Test coverage on this map needs a newer bynk: the language server in use does not send the source ranges it is projected onto.";

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

const isPosition = (p: unknown): boolean => {
  const o = p as { line?: unknown; character?: unknown } | null;
  return typeof p === "object" && p !== null && isCount(o?.line) && isCount(o?.character);
};

/** A range with both ends real positions, in order; anything else is ignored. */
export function validRange(range: unknown): range is Range {
  if (typeof range !== "object" || range === null) return false;
  const r = range as { start?: unknown; end?: unknown };
  if (!isPosition(r.start) || !isPosition(r.end)) return false;
  const s = r.start as Range["start"];
  const e = r.end as Range["end"];
  return e.line > s.line || (e.line === s.line && e.character >= s.character);
}

/** A `{ uri, range }` extent, or `undefined` when it is absent or malformed. */
function locOf(extent: unknown): { uri: string; range: Range } | undefined {
  if (typeof extent !== "object" || extent === null) return undefined;
  const e = extent as { uri?: unknown; range?: unknown };
  return typeof e.uri === "string" && validRange(e.range) ? { uri: e.uri, range: e.range } : undefined;
}

const list = <T>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);

/** Every file URI whose lines the projection reads: the host asks the run for
 *  these. */
export function coverageUris(model: ArchModel): string[] {
  const uris = new Set<string>();
  for (const n of list(model.nodes)) {
    for (const x of list(n?.extents)) locOf(x) && uris.add(locOf(x)!.uri);
    for (const m of [...list(n?.services), ...list(n?.agents)]) {
      const e = locOf(m?.extent);
      if (e) uris.add(e.uri);
      for (const h of list(m?.handlers)) {
        const he = locOf(h?.extent);
        if (he) uris.add(he.uri);
      }
    }
  }
  return [...uris];
}

/** Whether the model carries any extent (a server with bynk#3784). */
export function hasExtents(model: ArchModel): boolean {
  return coverageUris(model).length > 0;
}

/** The run's lines for a file as the sidebar's `ModelCoverage`. */
function fileCoverage(cov: ArchCoverage, uri: string): ModelCoverage | undefined {
  const f = Object.prototype.hasOwnProperty.call(cov.files, uri) ? cov.files[uri] : undefined;
  if (!f || !Array.isArray(f.ran) || !Array.isArray(f.missed)) return undefined;
  return {
    runAt: cov.runAt,
    scope: cov.scope,
    stale: cov.stale,
    ran: f.ran.filter(isCount),
    missed: f.missed.filter(isCount),
  };
}

/** The mark of an extent against the run; `unmeasured` for anything missing. */
function extentMark(cov: ArchCoverage, extent: unknown): CoverageMark {
  const loc = locOf(extent);
  if (!loc) return "unmeasured";
  const file = fileCoverage(cov, loc.uri);
  return file ? rangeMark(file, loc.range) : "unmeasured";
}

function tallyOf(marks: readonly CoverageMark[], total = marks.length): Tally {
  return {
    tested: marks.filter(reached).length,
    total: Math.max(total, marks.length),
    // A handler the server dropped (it could not be located) is counted and
    // said not to be measured.
    unmeasured: marks.filter((m) => m === "unmeasured").length + Math.max(0, total - marks.length),
  };
}

function addTally(a: Tally, b: Tally): Tally {
  return { tested: a.tested + b.tested, total: a.total + b.total, unmeasured: a.unmeasured + b.unmeasured };
}

/** A sound `Tally` from embedded data, or `undefined`. */
function validTally(t: unknown): Tally | undefined {
  if (typeof t !== "object" || t === null) return undefined;
  const { tested, total, unmeasured } = t as Record<string, unknown>;
  if (!isCount(tested) || !isCount(total) || !isCount(unmeasured)) return undefined;
  return tested <= total && unmeasured <= total ? { tested, total, unmeasured } : undefined;
}

/** An agent's transitions across its state fields, from the state model the
 *  host fetched for it (the same projection as the sidebar's). `undefined` when
 *  the run did not list the agent's file. */
export function transitionTally(cov: ArchCoverage, uri: string, machines: readonly StateMachine[]): Tally | undefined {
  const file = fileCoverage(cov, uri);
  if (!file) return undefined;
  return machines.reduce((t, m) => addTally(t, stateCoverage(m, file).tally), { tested: 0, total: 0, unmeasured: 0 });
}

interface Member {
  id: string;
  marks: CoverageMark[];
  handlerTotal: number;
  /** The member's own mark, from its handlers; its extent when it lists none. */
  mark: CoverageMark;
  /** Whether its handlers are known, so a count can be said. */
  counted: boolean;
  /** An agent's transitions, when its state model is known and measured. */
  moves?: Tally;
}

/** The mark a count of tested elements stands for: none, all of the measured,
 *  or some. */
function tallyMark(t: Tally): CoverageMark {
  if (t.tested === 0) return "uncovered";
  return t.tested >= t.total - t.unmeasured ? "covered" : "partial";
}

function memberOf(
  cov: ArchCoverage,
  id: string,
  m: { handlerCount?: unknown; extent?: unknown; handlers?: unknown },
): Member {
  const handlers = list(m.handlers as Array<{ extent?: unknown }> | undefined);
  const marks = handlers.map((h) => extentMark(cov, h?.extent));
  const counted = handlers.length > 0;
  const total = isCount(m.handlerCount) ? m.handlerCount : handlers.length;
  return {
    id,
    marks,
    handlerTotal: counted ? Math.max(total, handlers.length) : 0,
    counted,
    mark: counted ? combineMarks(marks) : extentMark(cov, m.extent),
  };
}

/** The member's marks as a count, `2 of 3 handlers tested`. */
const handlerText = (m: Member): string => tallyText(tallyOf(m.marks, m.handlerTotal), "handler");

function unitMembers(cov: ArchCoverage, n: ArchNode): Member[] {
  return [
    ...list(n.services).map((s) => memberOf(cov, ids.service(n.name, s.name), s)),
    ...list(n.agents).map((a) => memberOf(cov, ids.agent(n.name, a.name), a)),
  ];
}

/** Project a coverage run onto the architecture model. `supported` is `false`
 *  when the model carries no extent, and nothing is marked. */
export function projectArchitectureCoverage(model: ArchModel, cov: ArchCoverage): ArchCoverageView {
  const view: ArchCoverageView = {
    supported: hasExtents(model),
    marks: {},
    details: {},
    unitSummaries: {},
    tally: { tested: 0, total: 0, unmeasured: 0 },
  };
  if (!view.supported) return view;
  const keep = (id: string, mark: CoverageMark): void => {
    if (mark !== "unmeasured") view.marks[id] = mark;
  };
  for (const n of list(model.nodes)) {
    const members = unitMembers(cov, n);
    // An agent with a known state model says its transitions instead, and its
    // mark follows them, so the outline and the text describe the same thing.
    for (const m of members) {
      const moves = validTally(cov.transitions && Object.prototype.hasOwnProperty.call(cov.transitions, m.id) ? cov.transitions[m.id] : undefined);
      if (moves && moves.total > 0 && moves.unmeasured < moves.total) {
        m.moves = moves;
        m.mark = tallyMark(moves);
      }
    }
    let unit = { tested: 0, total: 0, unmeasured: 0 };
    for (const m of members) {
      keep(m.id, m.mark);
      if (m.moves) view.details[m.id] = tallyText(m.moves, "transition");
      if (!m.counted) continue;
      const handlers = tallyOf(m.marks, m.handlerTotal);
      unit = addTally(unit, handlers);
      // A measured member says its count; one with nothing measured is left
      // as drawn.
      if (!m.moves && handlers.unmeasured < handlers.total) view.details[m.id] = tallyText(handlers, "handler");
    }
    if (unit.total > 0 && unit.unmeasured < unit.total) {
      view.unitSummaries[n.name] = tallyText(unit, "handler");
      keep(ids.unit(n.name), combineMarks(members.map((m) => m.mark)));
    }
    view.tally = addTally(view.tally, unit);
  }
  return view;
}

/** The wording line for the page's legend: what the counts are, and what is
 *  not said. Empty when there is nothing measured. */
export function countLines(view: ArchCoverageView): string[] {
  return view.tally.total > 0 && view.tally.unmeasured < view.tally.total ? [tallyText(view.tally, "handler")] : [];
}

/** A `ModelCoverage` for the shared legend wording (`coverageNote`): only its
 *  run, scope and staleness are read. */
export function noteCoverage(cov: ArchCoverage): ModelCoverage {
  return { runAt: cov.runAt, scope: cov.scope, stale: cov.stale, ran: [], missed: [] };
}
