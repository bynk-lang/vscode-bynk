// The messages the sequence-diagram page sends its host, and their checks.
// The page is untrusted, so each is shape- and size-checked before the host
// acts on it. No `vscode` import, so these are unit-tested.

import type { RevealRange } from "./webviewHost";

/** "Copy as Mermaid": put the diagram's text on the clipboard. */
export interface CopyTextMessage {
  type: "copyText";
  text: string;
}

/** Mark the source of the element under the pointer or focus; `range: null`
 *  clears the mark. */
export interface HighlightMessage {
  type: "highlight";
  uri: string;
  range: RevealRange | null;
}

/** "Save as SVG/PNG": the page made the file, the host asks where to put it.
 *  `data` is the SVG text, or the PNG's bytes as base64. */
export interface SaveFileMessage {
  type: "saveFile";
  format: "svg" | "png";
  name: string;
  data: string;
}

/** Model-diagrams slice 3: open the callee's own sequence diagram (a `ref`
 *  link's drill-down), at the handler declaration the server located. */
export interface OpenSequenceMessage {
  type: "openSequence";
  uri: string;
  range: RevealRange;
}

/** Model-diagrams slice 5: open the component view of the unit `uri` belongs
 *  to, from the map (a unit's ↗) or the sequence diagram's toolbar. `range`,
 *  when given, is revealed first, so a cursor-following view agrees. */
export interface OpenComponentMessage {
  type: "openComponent";
  uri: string;
  range?: RevealRange;
}

/** Open the project's domain model from the architecture map toolbar. */
export interface ShowDomainModelMessage {
  type: "showDomainModel";
  uri: string;
}

/** #218: open the request timing diagram of a trace, from the sequence page's
 *  trace picker. `compareId`, when given, is stacked under it. */
export interface ShowTimingMessage {
  type: "showTiming";
  id: string;
  compareId?: string;
}

/** #224: open `bynk.toml` at the `[deploy.environments.<environment>]` table, from the production note. */
export interface OpenSamplingMessage {
  type: "openSampling";
  environment: string;
}

/** Something the page could not do, to show the user. */
export interface PageErrorMessage {
  type: "error";
  message: string;
}

const MAX_COPY = 1_000_000;
/** An SVG is text; a PNG at twice size of a very large diagram can be tens of
 *  megabytes as base64. */
const MAX_SAVE = 64 * 1024 * 1024;
const MAX_NAME = 120;

function isPosition(v: unknown): boolean {
  const p = v as { line?: unknown; character?: unknown } | null | undefined;
  return Number.isInteger(p?.line) && (p?.line as number) >= 0 && Number.isInteger(p?.character) && (p?.character as number) >= 0;
}

function isRange(v: unknown): v is RevealRange {
  const r = v as { start?: unknown; end?: unknown } | null | undefined;
  return isPosition(r?.start) && isPosition(r?.end);
}

export function isCopyText(message: unknown): message is CopyTextMessage {
  const m = message as { type?: unknown; text?: unknown } | null | undefined;
  return m?.type === "copyText" && typeof m.text === "string" && m.text.length <= MAX_COPY;
}

/** A trace key is `prod:<environment>:<worker>:<id>`: each part is bounded where it is made (128, 128, 64). */
const MAX_ID = 512;

export function isShowTiming(message: unknown): message is ShowTimingMessage {
  const m = message as { type?: unknown; id?: unknown; compareId?: unknown } | null | undefined;
  if (m?.type !== "showTiming" || typeof m.id !== "string" || m.id === "" || m.id.length > MAX_ID) return false;
  return m.compareId === undefined || (typeof m.compareId === "string" && m.compareId !== "" && m.compareId.length <= MAX_ID);
}

/** An environment name as `bynk deploy --env` takes one (no leading `-`, no space or path character). */
const ENVIRONMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export function isOpenSampling(message: unknown): message is OpenSamplingMessage {
  const m = message as { type?: unknown; environment?: unknown } | null | undefined;
  return m?.type === "openSampling" && typeof m.environment === "string" && ENVIRONMENT.test(m.environment);
}

export function isHighlight(message: unknown): message is HighlightMessage {
  const m = message as { type?: unknown; uri?: unknown; range?: unknown } | null | undefined;
  return m?.type === "highlight" && typeof m.uri === "string" && (m.range === null || isRange(m.range));
}

export function isSaveFile(message: unknown): message is SaveFileMessage {
  const m = message as { type?: unknown; format?: unknown; name?: unknown; data?: unknown } | null | undefined;
  return (
    m?.type === "saveFile" &&
    (m.format === "svg" || m.format === "png") &&
    typeof m.name === "string" &&
    m.name.length <= MAX_NAME &&
    typeof m.data === "string" &&
    m.data.length > 0 &&
    m.data.length <= MAX_SAVE &&
    (m.format === "svg" ? m.data.trimStart().startsWith("<svg") : /^[A-Za-z0-9+/]+=*$/.test(m.data))
  );
}

export function isOpenSequence(message: unknown): message is OpenSequenceMessage {
  const m = message as { type?: unknown; uri?: unknown; range?: unknown } | null | undefined;
  return m?.type === "openSequence" && typeof m.uri === "string" && m.uri !== "" && isRange(m.range);
}

export function isOpenComponent(message: unknown): message is OpenComponentMessage {
  const m = message as { type?: unknown; uri?: unknown; range?: unknown } | null | undefined;
  return m?.type === "openComponent" && typeof m.uri === "string" && m.uri !== "" && (m.range === undefined || isRange(m.range));
}

export function isShowDomainModel(message: unknown): message is ShowDomainModelMessage {
  const m = message as { type?: unknown; uri?: unknown } | null | undefined;
  return m?.type === "showDomainModel" && typeof m.uri === "string" && m.uri !== "";
}

export function isPageError(message: unknown): message is PageErrorMessage {
  const m = message as { type?: unknown; message?: unknown } | null | undefined;
  return m?.type === "error" && typeof m.message === "string" && m.message.length <= 2000;
}

/** Whether a page-supplied `uri` may drive the host: only local files and
 *  the schemes of the workspace's own folders (`folderSchemes`). A URI with no
 *  scheme parses as `file`, as `vscode.Uri.parse` treats it. Every host action
 *  a page can trigger with a URI checks this first (review of #177). */
export function isAllowedScheme(uri: string, folderSchemes: readonly string[]): boolean {
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(uri)?.[1]?.toLowerCase() ?? "file";
  return scheme === "file" || folderSchemes.some((s) => s.toLowerCase() === scheme);
}

/** A safe file name stem for the save dialog: letters, digits, `.`, `_`, `-`. */
export function fileStem(name: string): string {
  return name.replace(/[^\w.-]+/g, "-").replace(/^[-.]+|-+$/g, "") || "sequence";
}
