// `bynk_get_architecture`'s `context` and `event` inputs (bynk-lang/bynk#3605),
// as the MCP tool takes them: `context` (a unit name) lists each of that unit's
// handlers' capability uses; `event` (`Pinged` or `owner.Pinged`) lists every
// emitter and subscriber of that event. The language server sends the whole
// model; the expansion is rendered here (`lmRender.ts`). No `vscode` import.

import type { ArchExpand } from "./lmArchitectureInput";
import type { ArchEvent, ArchModel } from "./webview/architectureTypes";

/** Whether `e` is the event `want` names: `Pinged` or `owner.Pinged`. */
export function eventMatches(e: Pick<ArchEvent, "owner" | "name">, want: string): boolean {
  return want === e.name || want === `${e.owner}.${e.name}`;
}

export const ARCH_NEEDS_NEWER =
  "Using `context` or `event` needs a newer bynk: this language server's architecture model carries no " +
  "capability uses or events. Point `bynk.executablePath` at a newer binary, or update the one on your `PATH`.\n";

/**
 * Why the call cannot be answered, or `undefined` when it can. A server whose
 * model lacks `uses` (for `context`) or `events` (for `event`) would ignore the
 * input and answer the plain summary, so it is refused instead (fail closed).
 * A name the project does not have is refused with the names it has, as the
 * MCP tool does. A plain call is never refused here.
 */
export function architectureRefusal(model: ArchModel, expand: ArchExpand): string | undefined {
  if (expand.context !== undefined) {
    const target = model.nodes.find((n) => n.name === expand.context);
    if (!target) {
      if (model.nodes.some((n) => n.uses === undefined)) return ARCH_NEEDS_NEWER;
      const names = model.nodes.map((n) => n.name).sort();
      return `No context or adapter named \`${expand.context}\`. Known: ${names.join(", ")}.\n`;
    }
    if (target.uses === undefined) return ARCH_NEEDS_NEWER;
  }
  if (expand.event !== undefined) {
    if (model.events === undefined) return ARCH_NEEDS_NEWER;
    const want = expand.event;
    if (!model.events.some((e) => eventMatches(e, want))) {
      const names = model.events.map((e) => `${e.owner}.${e.name}`).sort();
      return `No event named \`${want}\`. Known: ${names.length ? names.join(", ") : "none"}.\n`;
    }
  }
  return undefined;
}
