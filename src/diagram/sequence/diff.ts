// A handler's sequence diagram before and after: which of its elements the other revision does
// not have. Marked on the IR, before layout, so each marked label carries its sign (+ − ~) and a
// diff never relies on colour alone; the drawn elements take the class the other diagrams'
// marks use (`bynk-diff-*`). Each revision keeps its own drawing, so nothing is a ghost.

import { type DiffMark, MARK_SIGN } from "../../webview/diffMarks";
import type { SequenceModel } from "../../webview/types";
import { toSequenceDiagram } from "./adapter";
import type { SequenceDiagram, SequenceEvent } from "./ir";
import { renderDiagram, type RenderOptions, type SequenceRender } from "./render";

/** One element that can be marked. `is` says exactly what it is, `like` loosely: elements that
 *  match only loosely are the same step, changed. */
interface Token {
  id: string;
  is: string;
  like: string;
  sign(s: string): void;
}

function tokensOf(d: SequenceDiagram): Token[] {
  const out: Token[] = [];
  const name = (i: number): string => d.lifelines[i]?.name.replace(/\[.*/, "") ?? "";
  const walk = (events: SequenceEvent[]): void => {
    for (const e of events) {
      if (e.type === "message") {
        // A reply with no label belongs to its call, which is marked.
        if (e.label === "") continue;
        const path = `${e.arrow} ${name(e.from)}>${name(e.to)} `;
        const text = e.source ?? e.label;
        out.push({ id: e.ref.id, is: path + text, like: path + text.replace(/\(.*/, ""), sign: (s) => (e.label = `${s} ${e.label}`) });
      } else if (e.type === "note") {
        if (e.tone !== "empty") out.push({ id: e.ref.id, is: `${e.tone} ${e.text}`, like: `${e.tone} ${e.text.replace(/\(.*/, "")}`, sign: (s) => (e.text = `${s} ${e.text}`) });
      } else {
        for (const op of e.operands) {
          if (op.guard) out.push({ id: op.ref.id, is: `${e.operator} ${op.guard}`, like: "", sign: (s) => (op.guard = `${s} ${op.guard}`) });
          walk(op.events);
        }
      }
    }
  };
  walk(d.events);
  return out;
}

/** The tokens of `a` and `b` outside their longest common subsequence. */
function unmatched(a: readonly Token[], b: readonly Token[]): [Token[], Token[]] {
  const w = b.length + 1;
  const len = new Uint32Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      len[i * w + j] = a[i].is === b[j].is ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    }
  }
  const out: [Token[], Token[]] = [[], []];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i].is === b[j].is) {
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && len[(i + 1) * w + j] >= len[i * w + j + 1])) out[0].push(a[i++]);
    else out[1].push(b[j++]);
  }
  return out;
}

/** Mark what differs in two diagrams of one handler, on both: each element's mark by IR id. */
export function markSequences(before: SequenceDiagram, after: SequenceDiagram): Record<"before" | "after", Map<string, DiffMark>> {
  const marks = { before: new Map<string, DiffMark>(), after: new Map<string, DiffMark>() };
  const [gone, fresh] = unmatched(tokensOf(before), tokensOf(after));
  const set = (side: "before" | "after", t: Token, mark: DiffMark): void => {
    marks[side].set(t.id, mark);
    t.sign(MARK_SIGN[mark]);
  };
  for (const t of fresh) {
    const k = t.like === "" ? -1 : gone.findIndex((g) => g.like === t.like);
    if (k >= 0) set("before", gone.splice(k, 1)[0], "changed");
    set("after", t, k >= 0 ? "changed" : "added");
  }
  for (const t of gone) set("before", t, "removed");
  return marks;
}

/** Draw one side of a compared handler. A fragment that would start folded over a marked element
 *  starts open, unless `overrides` says otherwise. */
export function renderSequenceDiff(
  models: { before: SequenceModel; after: SequenceModel },
  side: "before" | "after",
  opts: RenderOptions,
): SequenceRender {
  const diagrams = { before: toSequenceDiagram(models.before), after: toSequenceDiagram(models.after) };
  const marks = markSequences(diagrams.before, diagrams.after)[side];
  const overrides = new Map(opts.overrides);
  let render = renderDiagram(diagrams[side], { ...opts, overrides });
  for (;;) {
    const shut = [...marks.keys()].map((id) => render.hidden.get(id)).filter((id): id is string => id !== undefined && !overrides.has(id));
    if (shut.length === 0) break;
    for (const id of shut) overrides.set(id, false);
    render = renderDiagram(diagrams[side], { ...opts, overrides });
  }
  for (const el of render.drawing.body.querySelectorAll("[data-bynk-ref]")) {
    const mark = marks.get(el.getAttribute("data-bynk-ref") ?? "");
    if (mark) el.classList.add(`bynk-diff-${mark}`);
  }
  return render;
}
