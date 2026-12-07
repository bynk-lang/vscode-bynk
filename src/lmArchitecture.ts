// `bynk_get_architecture`'s `context` and `event` (#344): the model's capability
// uses and events, summarised and expanded as `bynk mcp` does. A bundle of its own
// (`out/features/lmArchitecture.js`, see `scripts/server-bundles.mjs`), required by
// `lmTools.ts` only when the tool runs with `context` or `event`, so a plain call
// does not load it. No `vscode` import.

import { architectureRefusal, eventMatches } from "./lmArchitectureCore";
import { renderArchitecture, type RelPath } from "./lmRender";
import type { ArchExpand } from "./lmArchitectureInput";
import type { ArchEvent, ArchLoc, ArchMember, ArchModel } from "./webview/architectureTypes";

/** The answer for a call with `context` or `event`: a refusal (unknown name, or a
 *  server whose model lacks uses or events), or the summary with that one expanded. */
export function answerArchitecture(model: ArchModel, rel: RelPath, expand: ArchExpand): string {
  const refusal = architectureRefusal(model, expand);
  if (refusal) return refusal;
  const events = model.events ?? [];
  return renderArchitecture(model, rel, {
    headerSuffix: `, ${events.length} event(s)`,
    afterNode: (node, at) => archUses(node.uses ?? [], at, expand.context === node.name),
    tail: (at) => archEvents(events, at, expand.event),
  });
}

const handlerLabel = (m: ArchMember) => `${m.container}.${m.handler}`;

const DELIVERY: Record<string, string> = { all: "all", pattern: "pattern", schema: "schema", patternSchema: "pattern + schema" };

function archUses(handlers: NonNullable<ArchModel["nodes"][number]["uses"]>, at: (l: ArchLoc) => string, expanded: boolean): string[] {
  const active = handlers.filter((h) => h.uses.length > 0);
  const names = new Set<string>();
  const stubbed = new Set<string>();
  for (const h of active) {
    for (const u of h.uses) {
      names.add(u.capability);
      if (u.stubbedIn.length > 0) stubbed.add(u.capability);
    }
  }
  if (names.size === 0) return [];
  const list = (s: Set<string>) => [...s].sort().map((n) => `\`${n}\``).join(", ");
  const stub = stubbed.size > 0 ? `; stubbed: ${list(stubbed)}` : "";
  const out = [`- uses ${names.size}: ${list(names)} across ${active.length} handler(s)${stub}`];
  if (!expanded) return out;
  for (const h of active) {
    out.push(`  - \`${handlerLabel(h.member)}\` (${at(h.member.loc)})`);
    for (const u of h.uses) {
      const from = u.from ? ` from \`${u.from}\`` : "";
      const inherited = u.inherited ? ", from the service's default_given" : "";
      out.push(`    - \`${u.capability}\`${from} (${at(u.loc)}${inherited})`);
      for (const s of u.stubbedIn) out.push(`      - stubbed in \`${s.suite}\` (${at(s.loc)})`);
    }
  }
  return out;
}

function archEvents(events: ArchEvent[], at: (l: ArchLoc) => string, want: string | undefined): string[] {
  if (events.length === 0) return [];
  const out = ["## events"];
  const units = (ms: ArchMember[]) =>
    [...new Set(ms.map((m) => m.unit))].sort().map((u) => `\`${u}\``).join(", ");
  const sorted = [...events].sort((a, b) => a.owner.localeCompare(b.owner) || a.name.localeCompare(b.name));
  for (const e of sorted) {
    out.push(
      `- event \`${e.owner}.${e.name}\`: ${e.emitters.length} emitter(s) [${units(e.emitters.map((x) => x.member))}], ` +
        `${e.subscribers.length} subscriber(s) [${units(e.subscribers.map((x) => x.member))}] (${at(e.loc)})`,
    );
    if (want !== undefined && eventMatches(e, want)) {
      for (const x of e.emitters) out.push(`  - emitted by \`${handlerLabel(x.member)}\` in \`${x.member.unit}\` (${at(x.loc)})`);
      for (const x of e.subscribers) {
        const d = DELIVERY[x.delivery] ?? x.delivery;
        out.push(`  - subscribed by \`${handlerLabel(x.member)}\` in \`${x.member.unit}\`, delivery ${d} (${at(x.loc)})`);
      }
    }
  }
  out.push("");
  return out;
}
