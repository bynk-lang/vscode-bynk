// `bynk/typeModel` on the wasm server (#327, question 9), the pure part: what the worker
// answers from the module's `bynk_type_model_project`. No `vscode`, no LSP packages, no wasm
// import, so the unit tests compile it directly.
//
// The module answers the same model `bynk-lsp` does, but names each file by its
// project-relative path; the page wants the editor's own URIs (a click opens the file). The
// worker puts them back from the client's file table. A path the table does not have is not
// guessed at: its location is dropped, so the type is drawn without a place to open.

import { typeModelPayload, WEB_NEEDS_NEWER_BYNK } from "../domainModelCore";
import type { DomainPayload } from "../webview/domainTypes";
import type { WasmOutcome } from "./wasmCall";

/** The LSP error code for a request the server does not have (`MethodNotFound`). */
export const METHOD_NOT_FOUND = -32601;

export type TypeModelOutcome =
  /** The module has no type-model export: an older compiler than this extension needs. */
  | { kind: "unsupported" }
  /** The export exists and the call failed (a trap, a throw, an unreadable reply). */
  | { kind: "failed" }
  | { kind: "model"; model: unknown };

/** The LSP error code the worker uses for a document outside every project (an implementation-defined
 *  server error code, `-32099`..`-32000`). */
export const NO_PROJECT = -32001;

/** What the panel says for a file outside every project: no saving or refreshing will draw one. */
export const WEB_NEEDS_PROJECT = "Show Domain Model on the web needs a project: a workspace folder with a `bynk.toml`.";

/** Whether a client error is a request error with this code. */
const hasCode = (error: unknown, code: number): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;

/** Whether a client error is the server saying it has no `bynk/typeModel`. */
export function isMethodNotFound(error: unknown): boolean {
  return hasCode(error, METHOD_NOT_FOUND);
}

/** Whether a client error is the worker saying the document is in no project. */
export function isNoProject(error: unknown): boolean {
  return hasCode(error, NO_PROJECT);
}

/** Ask the module for the project's type model. `available` is whether the module exports the
 *  function; when it does not, nothing is called and the answer is `unsupported`, never an
 *  empty model. */
export async function askTypeModel(input: {
  available: boolean;
  call: () => Promise<WasmOutcome<unknown>>;
  uris: ReadonlyMap<string, string>;
}): Promise<TypeModelOutcome> {
  if (!input.available) return { kind: "unsupported" };
  const outcome = await input.call();
  if (!outcome.ok) return { kind: "failed" };
  return { kind: "model", model: withUris(outcome.value, input.uris) };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `model` with every location's project-relative `uri` replaced by the client's URI for that
 *  path. A location whose path is unknown is removed. Other values are left as they are. */
export function withUris(model: unknown, uris: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(model)) return model.map((item) => withUris(item, uris));
  if (!isObj(model)) return model;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(model)) {
    if (isObj(value) && typeof value.uri === "string") {
      const uri = uris.get(value.uri);
      if (uri !== undefined) out[key] = { ...(withUris(value, uris) as Record<string, unknown>), uri };
      continue;
    }
    out[key] = withUris(value, uris);
  }
  return out;
}

/** What the panel shows for one ask of the wasm server. `schemes` are the workspace folders' URI
 *  schemes, which a click on a type may open besides `file:` (the web's files are `vscode-vfs:`,
 *  say). A server with no `bynk/typeModel` is a notice, always: there is no good drawing to keep.
 *  Everything else is `typeModelPayload`'s: a failed ask is a notice for the explicit command and a
 *  thrown error on a live refresh, which keeps the last good drawing. */
export async function webTypeModelPayload(ask: {
  fresh: boolean;
  schemes: readonly string[];
  load(): Promise<unknown>;
}): Promise<DomainPayload | null> {
  let unsupported = false;
  let noProject = false;
  const payload = await typeModelPayload({
    capable: true,
    fresh: ask.fresh,
    load: async () => {
      try {
        return await ask.load();
      } catch (e) {
        if (isNoProject(e)) noProject = true;
        else if (isMethodNotFound(e)) unsupported = true;
        else throw e;
        return null;
      }
    },
  });
  if (unsupported) return { kind: "notice", message: WEB_NEEDS_NEWER_BYNK };
  if (noProject) return { kind: "notice", message: WEB_NEEDS_PROJECT };
  // No Show Impact on the web: the Impact view is desktop-only, so the page offers none.
  return payload && payload.kind === "answer" ? { ...payload, schemes: [...ask.schemes], impact: false } : payload;
}
