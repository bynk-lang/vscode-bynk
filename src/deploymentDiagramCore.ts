// The pure half of Bynk: Show Deployment Diagram (#265, slice 2 of #219): what a
// plan run comes to as a page view, the guards on what the page may post, and the
// payload the host embeds. No `vscode` import and no Node import (the web bundle
// can carry it, though the web build offers no diagram).
//
// Every string in the payload is the compiler's or the project's own (names,
// `detail`, refusal text). The page reaches the DOM through text nodes only;
// nothing here builds markup.

import type { DeployPlan, PlanEntry, PlanRunOutcome } from "./deployPlan";
import { buildDeploymentModel, diagramUnavailableMessage, type DeploymentModel } from "./deploymentCore";
import type { DeploymentOverlay } from "./deploymentOverlayCore";
import type { VersionsNote } from "./deploymentFacetsCore";
import { refusalNamesOf } from "./deploymentOverlayCore";
import { validEnvironmentName } from "./deployPlan";
import { isCopyText, isSaveFile } from "./sequenceMessages";
import type { WorkerGroup } from "./workerGroups";

export type NoticeKind = "planning" | "unavailable" | "refused" | "failed" | "cancelled" | "untrusted";

/** A message the page shows in place of a drawing (or, for `refused`, above the
 *  refusals it lists). Never a blank panel. */
export interface DeploymentNotice {
  kind: NoticeKind;
  title: string;
  text: string;
}

export interface DeploymentPayload {
  environment: string;
  /** The model to draw; absent when there is nothing to draw (see `notice`). */
  model?: DeploymentModel;
  notice?: DeploymentNotice;
  /** The plan's refusals, verbatim: a banner above the drawing, or the whole
   *  view when the run was refused with no plan. */
  refusals: PlanEntry[];
  warnings: PlanEntry[];
  /** What `bynk` printed on stderr beside a plan (a Worker it could not bundle,
   *  say), trimmed and clipped: the page lists it under Warnings. */
  stderr?: string;
  /** True when `model` is a plan's drawing; absent or false otherwise (#266). */
  planned?: boolean;
  /** The "not planned yet" drawing of the groups and the ledger, kept under a
   *  notice while there is no plan to draw (planning, cancelled, failed, or
   *  refused with no plan). Never set beside `model`. */
  skeleton?: DeploymentModel;
  /** Each Worker's drift, and the Workers a refusal names. Live: a ledger change
   *  recomputes it with no plan. */
  overlay?: DeploymentOverlay;
  /** True when a source file changed after this plan started: the page says so
   *  and offers Refresh; nothing re-plans. */
  stale?: boolean;
  /** The environments the page's dropdown offers (#267): set by the host, which
   *  accepts a `selectEnvironment` only for a name in this list. */
  environments?: string[];
  /** The element ids the host can open the source of (#267). Only these are
   *  clickable or focusable on the page. */
  revealable?: string[];
  /** What a refusal names: only its `worker` and `context`, kept so the host can
   *  resolve them against whatever is drawn (a plan's Workers, or the skeleton's).
   *  Host-internal: `withOverlay` drops it, so no entry's `subject` reaches the page,
   *  only the ids of the Workers it outlines (`overlay.refused`). */
  refusalNames?: PlanEntry[];
  /** The ids of the Workers the page may ask to revert (#222): set by the host from
   *  the ledger, only for a plan's drawing. `pageAction` accepts an `action` only for
   *  one of these. */
  revertable?: string[];
  /** What the opt-in "Show versions" came to (#222); absent until it is asked for. */
  versions?: VersionsNote;
}

/** Longest text the page is handed for one entry; the rest is cut, so a hostile
 *  or runaway plan cannot make the payload unbounded. */
export const MAX_TEXT = 4000;
/** Most refusals or warnings carried; `more` says how many were dropped. */
export const MAX_ENTRIES = 50;

export const clip = (s: string, max = MAX_TEXT): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);

function boundedEntries(list: readonly PlanEntry[]): PlanEntry[] {
  return list.slice(0, MAX_ENTRIES).map((e) => ({
    code: clip(e.code, 200),
    message: clip(e.message),
    ...(e.override !== undefined ? { override: clip(e.override, 200) } : {}),
  }));
}

const entriesOf = (list: readonly PlanEntry[] | undefined): PlanEntry[] => boundedEntries(list ?? []);

export function untrustedPayload(environment: string): DeploymentPayload {
  return {
    environment,
    refusals: [],
    warnings: [],
    notice: {
      kind: "untrusted",
      title: "Trust this workspace first",
      text: "Show Deployment Diagram compiles and bundles your project, so it runs only in a trusted workspace. Nothing was run.",
    },
  };
}

export function planningPayload(environment: string): DeploymentPayload {
  return {
    environment,
    refusals: [],
    warnings: [],
    notice: {
      kind: "planning",
      title: "Planning…",
      text: "bynk builds the project and, where Wrangler is installed, bundles each Worker to measure it. This can take a while.",
    },
  };
}

export function cancelledPayload(environment: string): DeploymentPayload {
  return {
    environment,
    refusals: [],
    warnings: [],
    notice: { kind: "cancelled", title: "The plan was cancelled", text: "No plan was made. Refresh to plan again; anything drawn here comes from bynk.toml and bynk.deploy.lock only." },
  };
}

/** The run did not finish: `bynk` could not be started, or the run threw. */
export function failedPayload(environment: string, text: string, missing = false): DeploymentPayload {
  return {
    environment,
    refusals: [],
    warnings: [],
    notice: {
      kind: "failed",
      title: missing ? "bynk could not be run" : "The plan could not be made",
      // A missing bynk's own message already says how to install or point at one.
      text: clip(text),
    },
  };
}

/** What a plan run comes to, as the page's view. `found` is the `bynk` version
 *  when the caller knows it (it is not asked for: no spawn only for that). */
export function payloadForOutcome(
  outcome: PlanRunOutcome,
  environment: string,
  groups: readonly WorkerGroup[] = [],
  found?: string,
  /** The run's stderr, shown beside a drawn plan. */
  stderr?: string,
): DeploymentPayload {
  switch (outcome.kind) {
    case "cancelled":
      return cancelledPayload(environment);
    case "failed": {
      const refusals = entriesOf(outcome.refusals);
      if (refusals.length > 0) {
        const names = refusalNamesOf(outcome.refusals ?? []);
        return {
          environment,
          refusals,
          ...(names.length > 0 ? { refusalNames: names } : {}),
          warnings: entriesOf(outcome.warnings),
          notice: {
            kind: "refused",
            title: "bynk refused this deploy plan",
            text: "There is no plan to draw. Each refusal is the compiler's own text.",
          },
        };
      }
      return failedPayload(environment, outcome.detail.trim() || "bynk printed nothing. Check the bynk toolchain with Bynk: Doctor.");
    }
    case "plan":
    case "plan-refused": {
      const plan: DeployPlan = outcome.plan;
      const notes = clip((stderr ?? (outcome.kind === "plan" ? outcome.warnings : "")).trim());
      const withNotes = notes ? { stderr: notes } : {};
      const full = buildDeploymentModel(plan, groups);
      // The page is handed no entry's `subject`: only the Worker ids it names, and
      // the entries without it (a plan's refusals and warnings are bounded here).
      const names = refusalNamesOf(full.refusals);
      const model: DeploymentModel = { ...full, refusals: entriesOf(full.refusals), warnings: entriesOf(full.warnings) };
      const unavailable = diagramUnavailableMessage(model.capabilities, found);
      if (unavailable) {
        // An older bynk: nothing partial is drawn, and a refusal it carried is still shown.
        return {
          environment: model.environment || environment,
          refusals: entriesOf(model.refusals),
          warnings: entriesOf(model.warnings),
          ...withNotes,
          notice: { kind: "unavailable", title: "This bynk is too old to draw the deployment", text: unavailable },
        };
      }
      return {
        environment: model.environment || environment,
        model,
        refusals: model.refusals,
        warnings: model.warnings,
        ...(names.length > 0 ? { refusalNames: names } : {}),
        ...withNotes,
        ...(outcome.kind === "plan-refused"
          ? {
              notice: {
                kind: "refused" as const,
                title: "bynk refused this deploy plan",
                text: "The plan is drawn as the compiler printed it, but a deploy would be refused.",
              },
            }
          : {}),
      };
    }
  }
}

// ---- Messages from the page: default deny -----------------------------------

/** What the host does for a message from the page. */
export type PageAction =
  | { kind: "refresh" }
  | { kind: "pageError"; text: string }
  | { kind: "selectEnvironment"; name: string }
  | { kind: "reveal"; id: string }
  /** "Other…": the host asks with its own picker; the page names nothing. */
  | { kind: "pickEnvironment" }
  /** "Revert…" on a Worker (#222): the host starts `bynk.revert`, which dry-runs and
   *  confirms. `action` is from the closed list; `worker` is one the host sent. */
  | { kind: "action"; action: PageActionName; environment: string; worker: string }
  /** "Show versions": the host asks Cloudflare (through `bynk revert --dry-run`). */
  | { kind: "showVersions" }
  /** `copyText` or `saveFile`, already checked by the shared guards; the host
   *  hands it to the shared handlers (the clipboard, the Save dialog). */
  | { kind: "shared" };

/** What the host last sent: the only things `selectEnvironment` and `reveal` may name. */
export interface KnownToPage {
  environments: readonly string[];
  revealable: ReadonlySet<string>;
  /** The environment on show: an `action` may name only this one. */
  environment?: string;
  /** The Workers the last payload said may be reverted. */
  revertable?: ReadonlySet<string>;
}

/** The actions the page may ask for: a closed list (`promote` joins it with #222's
 *  second part, not before). */
export const PAGE_ACTIONS = ["revert"] as const;
export type PageActionName = (typeof PAGE_ACTIONS)[number];

/** What the page may name, taken from exactly the payload the host sent it: the
 *  dropdown's list and the ids it can open. Nothing sent, nothing accepted. */
export function knownFrom(sent: DeploymentPayload | undefined): KnownToPage {
  return {
    environments: sent?.environments ?? [],
    revealable: new Set(sent?.revealable ?? []),
    environment: sent?.environment,
    revertable: new Set(sent?.revertable ?? []),
  };
}

const MAX_ID = 256;

/** The one place that says what the page may ask for: `refresh` (no payload; any
 *  field is ignored), `error` (logged, truncated, never acted on), `copyText` and
 *  `saveFile` (the shared guards; a save goes through the Save dialog, so the page
 *  names no path), `selectEnvironment` (a valid name the host listed), `pickEnvironment` (no payload; any
 *  field is ignored) and `reveal`
 *  (an element id the host can open; a `uri` or `range` on it is ignored). Anything
 *  else, and either of the last two without `known`, is dropped. */
export function pageAction(message: unknown, known?: KnownToPage): PageAction | undefined {
  if (typeof message !== "object" || message === null || Array.isArray(message)) return undefined;
  const m = message as { type?: unknown; message?: unknown; name?: unknown; id?: unknown; action?: unknown; environment?: unknown; worker?: unknown };
  if (m.type === "refresh") return { kind: "refresh" };
  if (m.type === "error" && typeof m.message === "string") {
    return { kind: "pageError", text: pageErrorLine(m.message) };
  }
  if (m.type === "copyText") return isCopyText(message) ? { kind: "shared" } : undefined;
  if (m.type === "saveFile") return isSaveFile(message) ? { kind: "shared" } : undefined;
  if (m.type === "pickEnvironment") return { kind: "pickEnvironment" };
  if (m.type === "selectEnvironment") {
    if (!known || typeof m.name !== "string" || m.name.length > MAX_ID) return undefined;
    if (!validEnvironmentName(m.name) || !known.environments.includes(m.name)) return undefined;
    return { kind: "selectEnvironment", name: m.name };
  }
  if (m.type === "showVersions") return { kind: "showVersions" };
  if (m.type === "action") {
    // Closed list, then everything checked against what the host last sent: the
    // environment on show, and a Worker its ledger records. Anything else is dropped.
    if (!known || typeof m.action !== "string" || typeof m.environment !== "string" || typeof m.worker !== "string") return undefined;
    const action = PAGE_ACTIONS.find((a) => a === m.action);
    if (!action) return undefined;
    if (m.environment.length > MAX_ID || m.worker.length === 0 || m.worker.length > MAX_ID) return undefined;
    if (!validEnvironmentName(m.environment) || m.environment !== known.environment) return undefined;
    if (!known.revertable?.has(m.worker)) return undefined;
    return { kind: "action", action, environment: m.environment, worker: m.worker };
  }
  if (m.type === "reveal") {
    if (!known || typeof m.id !== "string" || m.id.length === 0 || m.id.length > MAX_ID) return undefined;
    return known.revealable.has(m.id) ? { kind: "reveal", id: m.id } : undefined;
  }
  return undefined;
}

/** A page's error text as one short line for the output channel. */
export function pageErrorLine(text: string): string {
  const oneLine = text.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return oneLine.length <= 300 ? oneLine : `${oneLine.slice(0, 299)}…`;
}

/** Decides whether a `refresh` may start a plan now, so one never starts while
 *  another runs and an untrusted workspace never starts one. */
export class RefreshGate {
  private running = false;
  /** Start `fn` when allowed; `"busy"` or `"untrusted"` says why not. */
  async run(trusted: () => boolean, fn: () => Promise<void>): Promise<"ran" | "busy" | "untrusted"> {
    if (!trusted()) return "untrusted";
    if (this.running) return "busy";
    this.running = true;
    try {
      await fn();
    } finally {
      this.running = false;
    }
    return "ran";
  }
  get busy(): boolean {
    return this.running;
  }
}
