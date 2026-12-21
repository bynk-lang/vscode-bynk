// Reading `bynk/sequenceModel`: what every consumer of the wire shape needs to get right, in one place.

import type { AltBlock, Message, SequenceModel } from "./types";

/** The messages a block's branch holds itself, by index in `model.messages`. The server lists a
 *  nested block's messages in every branch around it too (a branch's `messageIds` run from its first
 *  message to its last), so drawing `messageIds` as they are draws those calls once per level. */
export function ownMessageIds(model: SequenceModel, block: AltBlock, branch: number): number[] {
  const nested = new Set<number>();
  for (const child of model.blocks) {
    if (child.parent !== block.id || child.parentBranch !== branch) continue;
    for (const b of child.branches) for (const id of b.messageIds) nested.add(id);
  }
  return (block.branches[branch]?.messageIds ?? []).filter((id) => !nested.has(id) && model.messages[id] !== undefined);
}

/** Whether two URIs name the same file: the server and VS Code escape some characters differently. */
export function sameFile(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return decodeURIComponent(a) === decodeURIComponent(b);
  } catch {
    return false;
  }
}

/** Whether a message's or block's ranges are in the handler's file `uri`. Inside a helper
 *  function's body they are in the helper's, which `source` names (bynk-lang/bynk#4768). */
export function inHandlerFile(of: Pick<Message | AltBlock, "source">, uri: string): boolean {
  return typeof of.source !== "string" || sameFile(of.source, uri);
}
