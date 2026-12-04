// "Copy as Mermaid" for the deployment diagram (#267, design 4.6). Pure: the model
// in, text out. Every name is the plan's or the project's own, so it is escaped
// as a quoted Mermaid string and never becomes syntax; node ids are made here
// (`w0`, `w0c1`), never taken from a name. Secret names are left out unless the
// caller asks (decision 10): a pasted diagram travels.

import type { Binding, DeploymentModel } from "../../deploymentCore";
import { assetsLine } from "../../workerAssetsCore";
import { kindWord } from "./ir";

const MAX_LABEL = 160;

/** `text` as the inside of a Mermaid `"…"` string: control characters and line
 *  breaks become a space, and every character Mermaid or its Markdown host could
 *  read as syntax becomes a numeric entity (`#35;`), `#` first. */
export function mermaidText(text: string): string {
  const flat = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
  // By code point: a UTF-16 slice could split a surrogate pair.
  const points = Array.from(flat);
  const clipped = points.length > MAX_LABEL ? `${points.slice(0, MAX_LABEL - 1).join("")}…` : flat;
  let out = "";
  for (const ch of clipped) {
    out += /["#&<>()[\]{}|\\`%;]/.test(ch) ? `#${ch.codePointAt(0)};` : ch;
  }
  return out;
}

const q = (text: string): string => `"${mermaidText(text)}"`;

function bindingLabel(b: Binding): string {
  return `${kindWord(b)}: ${b.name}${b.role ? ` (${b.role})` : ""}`;
}

export interface MermaidOptions {
  /** Draw secret names. Off unless asked: the page's own toggle does not reach here. */
  secrets?: boolean;
}

export function deploymentMermaid(model: DeploymentModel, opts: MermaidOptions = {}): string {
  const lines: string[] = ["flowchart LR"];
  const ids = new Map(model.workers.map((w, i) => [w.id, `w${i}`] as const));
  model.workers.forEach((w, i) => {
    const wid = `w${i}`;
    lines.push(`  subgraph ${wid}[${q(w.id)}]`);
    w.contexts.forEach((c, j) => lines.push(`    ${wid}c${j}[${q(c)}]`));
    w.bindings.forEach((b, j) => {
      if (b.kind === "secret" && !opts.secrets) return;
      lines.push(`    ${wid}b${j}([${q(bindingLabel(b))}])`);
    });
    if (w.facets.assets) lines.push(`    ${wid}a([${q(assetsLine(w.facets.assets))}])`);
    w.triggers.forEach((t, j) => lines.push(`    ${wid}t${j}([${q(`${t.kind}: ${t.text}`)}])`));
    lines.push("  end");
  });
  for (const e of model.edges) {
    const from = ids.get(e.from);
    const to = ids.get(e.to);
    if (!from || !to) continue;
    lines.push(e.kind === "queue" ? `  ${from} -.->|${q(e.label ? `queue ${e.label}` : "queue")}| ${to}` : `  ${from} --> ${to}`);
  }
  return `${lines.join("\n")}\n`;
}
