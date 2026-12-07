// `bynk_get_architecture`'s `context` and `event` inputs (#344), read in the main bundle to
// decide whether the expansion (`lmArchitecture.ts`, loaded on demand) is needed. No `vscode` import.

/** `bynk_get_architecture`'s `context` and `event` (#344). */
export interface ArchExpand {
  context?: string;
  event?: string;
}

/** The inputs, trimmed; an empty or non-string value counts as not given. */
export function archExpand(input: { context?: unknown; event?: unknown }): ArchExpand {
  const pick = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
  return { context: pick(input.context), event: pick(input.event) };
}
