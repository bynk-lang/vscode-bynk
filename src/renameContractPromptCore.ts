// Contract-aware rename, slice 1 (#227; docs/design/contract-aware-rename.md,
// 4.4): the words of the modal and of the message after the edit, the
// 1.5 s classification budget, and the read of `bynk/typeModel`'s answer. Pure:
// no `vscode` import and no Node import, so it is unit-tested and the web bundle
// could carry it.

import type { FieldPosition, RenameContext, ReplacesOffer, TypeModelAnswer } from "./renameContractCore";

/** The user's answer to the modal. `cancel` is Cancel, Esc and a dismissed
 *  dialog alike: nothing is applied. */
export type RenameChoice = "replaces" | "anyway" | "cancel";

export interface ModalItem {
  title: string;
  choice: RenameChoice;
  /** Esc and the close button activate this item. */
  isCloseAffordance?: boolean;
}

export interface ModalSpec {
  message: string;
  /** Plain text, one line per thing: a modal's detail is not Markdown. */
  detail: string;
  /** In button order; the first is the one Enter activates. */
  items: ModalItem[];
}

export const REPLACES_TITLE = "Rename with replaces";
export const ANYWAY_TITLE = "Rename anyway";
export const CANCEL_TITLE = "Cancel";
export const SHOW_CONTRACT_DIFF = "Show Contract Diff";

/** Design Q11: the classification (declaration scan, lock read, at most one
 *  `typeModel` request) gets this long before the rename goes ahead plain. */
export const CLASSIFY_BUDGET_MS = 1500;

function describe(ctx: Exclude<RenameContext, { kind: "plain" } | { kind: "unknown" }>): string {
  if (ctx.kind === "agentClass") {
    return `${ctx.name} is an agent class that bynk.schema.lock records.`;
  }
  const w = ctx.where;
  const parts: string[] = [];
  if (w.includes("store") && w.includes("locked")) parts.push(`stored by the locked agent ${ctx.owner}`);
  else if (w.includes("store")) parts.push(`stored by an agent (type ${ctx.owner})`);
  if (w.includes("event")) parts.push(`a field of the locked event ${ctx.owner}`);
  if (w.includes("wire")) parts.push(`on the wire (type ${ctx.owner})`);
  if (w.includes("locked") && !w.includes("event") && !w.includes("store")) {
    parts.push(`in a locked contract (type ${ctx.owner})`);
  }
  const head = `${ctx.name} is ${parts.join(" and ") || `in a contract (${ctx.owner})`}.`;
  // A record field: name the locked entries that carry the record (#4981), so the
  // user sees what the rename reaches. At most five; the rest are counted.
  const carriers = ctx.carriers ?? [];
  if (carriers.length === 0) return head;
  const shown = carriers.slice(0, 5).map((c) => `- ${c.kind} ${c.entry}, at ${c.path}${c.recorded ? "" : " (not recorded in the lock)"}`);
  const more = carriers.length > 5 ? [`- and ${carriers.length - 5} more`] : [];
  return [head, "Carried by:", ...shown, ...more].join("\n");
}

function breaks(ctx: Exclude<RenameContext, { kind: "plain" } | { kind: "unknown" }>): string[] {
  if (ctx.kind === "agentClass") {
    return [
      `State: stored ${ctx.name} records keep the old name, so the build refuses the change as a removal plus an addition (bynk.agent.class_conflict).`,
    ];
  }
  const out: string[] = [];
  const w: FieldPosition[] = ctx.where;
  if (w.includes("store") && w.includes("locked")) {
    out.push(
      "State: stored records keep the old name; the build refuses the change as a removal plus an addition (bynk.agent.non_additive_state_change).",
    );
  }
  if (w.includes("event")) {
    out.push("Lock: bynk.schema.lock records the old name; the change is not additive (bynk.event.non_additive_schema_change).");
  }
  if (w.includes("wire")) {
    out.push("Callers: clients that send or read the old name stop matching, and the service contract changes.");
  }
  if (out.length === 0) out.push("Lock: this is part of a contract the language server tracks, and the rename changes it.");
  return out;
}

/** The modal for a contract-aware rename, or `undefined` for `plain` and
 *  `unknown` (those raise no modal). `offer` says whether **Rename with
 *  `replaces`** can be written; when it cannot, the detail says why in one line
 *  and the first item is an explicit Cancel, so the key Enter presses is the safe
 *  one (design Q3). */
export function modalSpec(ctx: RenameContext, offer: ReplacesOffer, newName: string): ModalSpec | undefined {
  if (ctx.kind !== "agentClass" && ctx.kind !== "field") return undefined;
  const oldName = ctx.name;
  const lines = [describe(ctx), "", "Without replaces this breaks:", ...breaks(ctx).map((b) => `- ${b}`)];
  if (offer.ok) {
    lines.push("", `Rename with replaces writes "replaces ${oldName}" so stored state, locked history and old names are read under the new name.`);
    if (ctx.kind === "field" && ctx.storeDecl) {
      lines.push(
        `Stored records keep their value under ${oldName}; keep the clause while any stored version in bynk.schema.lock holds that name (bynk.field.replaces_needed), and delete it once bynk.field.replaces_settled says so.`,
      );
    }
  } else {
    lines.push("", `Rename with replaces is not offered: ${offer.reason}`);
  }
  const items: ModalItem[] = offer.ok
    ? [
        { title: REPLACES_TITLE, choice: "replaces" },
        { title: ANYWAY_TITLE, choice: "anyway" },
        // VS Code adds a Cancel button of its own to a modal that has none marked
        // as the close affordance.
      ]
    : [
        { title: CANCEL_TITLE, choice: "cancel", isCloseAffordance: true },
        { title: ANYWAY_TITLE, choice: "anyway" },
      ];
  return { message: `Rename "${oldName}" to "${newName}"?`, detail: lines.join("\n"), items };
}

/** The message shown once the edit has been applied, or `undefined` for a
 *  cancelled rename. Both end with the **Show Contract Diff** button. No Undo is
 *  offered or mentioned (design Q12). */
export function afterMessage(choice: RenameChoice, oldName: string, newName: string): string | undefined {
  if (choice === "replaces") return `Renamed ${oldName} to ${newName} with replaces. Show Contract Diff to confirm it is compatible.`;
  if (choice === "anyway") return `Renamed ${oldName} to ${newName}. This may be breaking against the lock. Show Contract Diff to see.`;
  return undefined;
}

/** The text a class insertion adds after the new name: `agent Basket replaces Cart`. */
export function replacesClause(oldName: string): string {
  return ` replaces ${oldName}`;
}

/** What a budgeted wait came to. */
export type Budgeted<T> = { ok: true; value: T } | { ok: false; reason: "timeout" | "failed" };

/** Wait for `work` for at most `ms`. A rejection or a timeout is "we cannot
 *  tell", never an exception: the caller falls through to the plain rename. */
export async function withBudget<T>(work: Promise<T>, ms: number): Promise<Budgeted<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Budgeted<T>>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, reason: "timeout" }), ms);
  });
  try {
    return await Promise.race([work.then((value): Budgeted<T> => ({ ok: true, value }), (): Budgeted<T> => ({ ok: false, reason: "failed" })), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** The shape of `bynk/typeModel` the classifier reads (`type_model_request.rs`
 *  at v0.884.8: `types[]` with `unit`, `name`, `boundary`). */
export interface TypeModelWire {
  types?: { unit?: string; name?: string; boundary?: { wire?: boolean; locked?: string; store?: string[] } }[];
}

/** The owning type's boundary from a `bynk/typeModel` answer, as the classifier
 *  wants it. A reply that does not name the type (or is not the shape above) is
 *  `failed`: unknown, so the rename stays plain. */
export function boundaryOf(model: unknown, unit: string | undefined, typeName: string): TypeModelAnswer {
  const types = (model as TypeModelWire | null | undefined)?.types;
  if (!Array.isArray(types)) return { status: "failed" };
  const t = types.find((x) => x?.name === typeName && (unit === undefined || x.unit === unit));
  const b = t?.boundary;
  if (!t || !b || typeof b.wire !== "boolean" || !Array.isArray(b.store)) return { status: "failed" };
  const store = b.store.filter((s): s is string => typeof s === "string");
  const locked = b.locked === "event" || b.locked === "agent" ? b.locked : undefined;
  return { status: "ok", boundary: { wire: b.wire, ...(locked ? { locked } : {}), store } };
}

/** Whether the document text shows the rename as applied: the declaration reads
 *  the new name (with ` replaces Old` when the clause was chosen) and no longer
 *  the old one. Ordinary typing in the file, a discarded preview or another edit
 *  does not satisfy it, so the message after the edit is not shown for a rename
 *  that did not happen. `kind` is the declaration's: an agent class, or a field
 *  (`name:` at the start of a line, after an optional `store`). */
export function renameShowsApplied(
  text: string,
  kind: "agent" | "field",
  choice: RenameChoice,
  oldName: string,
  newName: string,
): boolean {
  const esc = (n: string) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (kind === "agent") {
    const clause = choice === "replaces" ? `\\s+replaces\\s+${esc(oldName)}\\b` : "";
    const has = new RegExp(`(?:^|[\\s;}])agent\\s+${esc(newName)}${clause}(?=\\s*\\{|\\s+replaces\\b)`, "m").test(text);
    const hadOld = new RegExp(`(?:^|[\\s;}])agent\\s+${esc(oldName)}\\b`, "m").test(text);
    return has && !hadOld;
  }
  // A field starts a line, or follows `{` or `,` in a one-line record, as the
  // insertion accepts (`{ road: String replaces street }`).
  const start = "(?:^|[{,])[ \\t]*(?:store[ \\t]+)?";
  const decl = (n: string) => new RegExp(`${start}${esc(n)}[ \\t]*:`, "m").test(text);
  // A field whose clause was chosen must carry it on the same line as the new name.
  const withClause = new RegExp(`${start}${esc(newName)}[ \\t]*:[^\\n]*\\breplaces[ \\t]+${esc(oldName)}\\b`, "m");
  if (choice === "replaces" && !withClause.test(text)) return false;
  return decl(newName) && !decl(oldName);
}
