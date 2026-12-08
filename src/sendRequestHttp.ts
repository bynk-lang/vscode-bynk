// #333 slice 4: the HTTP half of Send Request that the request scenarios share (`scenario.ts` sends
// requests the same way), with no `vscode` import and no state: how long a request may take, how much of a
// response is read, and how a failure is worded. Both bodies bundle it (`out/features/livePanels.js` and
// `out/features/scenario.js`); a copy of this is the same code, never two stores.

import { groupHolding, workerKey, type WorkerGroup } from "./contextNames";

/** How long a request may take before it is abandoned: before the response
 *  starts, an error; while its body is still arriving (a stream), what came. */
export const TIMEOUT_MS = 30_000;
/** The most of a response body the panel shows. */
export const MAX_BODY_BYTES = 1024 * 1024;

/** Read at most `MAX_BODY_BYTES` of the body, then stop (and cancel the
 *  stream): a large download is not held whole, and a stream that never ends
 *  yields what came before the request was aborted. */
export async function readBody(res: Response, aborted: () => boolean): Promise<{ bytes: Uint8Array; cut: boolean }> {
  const reader = res.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(0), cut: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size > MAX_BODY_BYTES) {
        cut = true;
        break;
      }
    }
  } catch (e) {
    if (!aborted()) throw e;
  } finally {
    void reader.cancel().catch(() => undefined);
  }
  const bytes = new Uint8Array(Math.min(size, MAX_BODY_BYTES));
  let at = 0;
  for (const c of chunks) {
    const part = c.subarray(0, bytes.length - at);
    bytes.set(part, at);
    at += part.length;
    if (at === bytes.length) break;
  }
  return { bytes, cut };
}


export function targetProblem(
  unit: string,
  kind: "stopped" | "starting" | "notServed",
  groups?: readonly WorkerGroup[],
): string {
  switch (kind) {
    case "stopped":
      return "The dev server isn't running. Start it (Bynk: Start Dev Server) and send again.";
    case "starting":
      return "The dev server is still starting. Send again once it's ready.";
    case "notServed":
      return groupHolding(unit, groups)
        ? `The dev server isn't serving ${unit}, which is in the Worker group \`${workerKey(unit, groups)}\` and runs with it. Restart it with that context.`
        : `The dev server isn't serving ${unit}. Restart it with that context.`;
  }
}

export function isTextual(contentType: string | null): boolean {
  if (!contentType) return true;
  return /^text\/|json|xml|javascript|x-www-form-urlencoded/i.test(contentType);
}

/** Why `fetch` rejected. Node's fetch hides the reason in `cause`: a socket
 *  error (`ECONNREFUSED`) means the server was not reached, but undici's own
 *  codes (`UND_ERR_*`), or none, mean the request itself was refused before
 *  anything was sent. */
export function fetchFailure(url: string, e: unknown): string {
  const cause = (e as { cause?: { code?: unknown; message?: unknown } } | undefined)?.cause;
  const code = typeof cause?.code === "string" ? cause.code : undefined;
  if (code && !code.startsWith("UND_ERR_")) return `Could not reach ${url}: ${code}`;
  const detail = typeof cause?.message === "string" ? cause.message : e instanceof Error ? e.message : String(e);
  return `The request couldn't be sent as written: ${detail}`;
}
