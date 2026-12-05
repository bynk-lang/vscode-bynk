// "Copy as Mermaid" for the domain model (#220, slice 4; design 4.4): the visible types as a
// `classDiagram`. Pure: the model in, text out.
//
// Mermaid's class syntax is not the flowchart syntax the deployment exporter targets, so this has its own
// escaper (`classText`). What it is built on was checked against Mermaid 11.4.1's parser (see
// test/suite/domainMermaid.unit.test.ts for how to repeat it):
//   - a class is `class c0["label"] { … }`, its id generated and never taken from a name;
//   - the block holds ONE annotation line (`<<record · wire · locked: event>>`: Mermaid shows only the
//     first), then one member per line;
//   - a `namespace` takes an identifier, not a label, so a unit would show as `n0`: the unit is the front
//     of each class's label (`shop.orders.Order`) instead, and there are no namespaces;
//   - `A --> B : field: 0..*` is an edge with a field target; older models have no label.
// A member line may not end a block (`}`), start another (`{`), open an HTML tag (`<`), be read as a generic
// (`~`), carry a visibility mark or classifier (a leading `+ - #`, a trailing `*` or `$`), or be a comment
// (`%%`); a label or annotation may not hold `"`. Each is replaced by a look-alike that has no meaning to Mermaid.

import { clip, marksOf, type DomainModel, type DomainType } from "../../domainModelCore";
import { declarationLines, MAX_LINES } from "./domain";

const MAX_TEXT = 160;

const LOOKALIKE: Record<string, string> = {
  "{": "｛",
  "}": "｝",
  "<": "‹",
  ">": "›",
  "~": "～",
  "*": "∗",
  $: "＄",
  "%": "％",
};

/** `text` as the inside of a class's label, annotation or member line: control characters and line
 *  breaks become a space, every character Mermaid reads as syntax becomes a look-alike, a leading
 *  visibility mark gets a zero-width space before it (Mermaid trims whitespace, not that), and the text
 *  is clipped by code point. A quoted string (`quoted`: a label, an annotation) also loses `"`. */
export function classText(text: string, quoted = false): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  const safe = Array.from(clip(flat, MAX_TEXT), (ch) => (quoted && ch === '"' ? "″" : (LOOKALIKE[ch] ?? ch))).join("");
  return /^[+\-#]/.test(safe) ? `\u200b${safe}` : safe;
}

const KIND_WORD: Record<DomainType["kind"], string> = { record: "record", sum: "sum", refined: "refined", alias: "alias", opaque: "opaque", other: "type" };

/** The visible types of `model` as Mermaid text. `isOpen` says which units' types are drawn, so the copy
 *  and the picture agree (a folded unit's types are not in it). */
export function domainMermaid(model: DomainModel, isOpen: (unit: string) => boolean): string {
  const visible = [...model.types.values()].filter((t) => isOpen(t.unit));
  if (visible.length === 0) {
    return 'classDiagram\n  class c0["No types are open: open a unit, or filter, then copy again"]\n';
  }
  const ids = new Map(visible.map((t, i) => [t.id, `c${i}`] as const));
  const out: string[] = ["classDiagram"];
  for (const type of visible) {
    const id = ids.get(type.id) as string;
    const annotation = [type.event ? "event" : type.kind === "other" ? (type.rawKind ?? KIND_WORD.other) : KIND_WORD[type.kind], ...marksOf(type).map((m) => m.text)].join(" · ");
    const all = declarationLines(type);
    const members = all.slice(0, MAX_LINES).map((line) => classText(line));
    const more = all.length - members.length + type.moreMembers;
    if (more > 0) members.push(`… and ${more} more`);
    out.push(`  class ${id}["${classText(type.id, true)}"] {`, `    <<${classText(annotation, true)}>>`, ...members.map((m) => `    ${m}`), "  }");
  }
  for (const edge of model.edges) {
    const from = ids.get(edge.from);
    const to = ids.get(edge.to);
    if (from && to && edge.from !== edge.to) {
      const label = edge.label ? ` : ${classText(edge.label).replace(/:/g, "\u2236")}` : "";
      out.push(`  ${from} --> ${to}${label}`);
    }
  }
  return `${out.join("\n")}\n`;
}
