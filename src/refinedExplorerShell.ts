// The eager part of the refined-type explorer (#2470; #333, slice 5): the client capability that has the server
// offer a "Try values…" link on a refined type's hover, and the hover middleware that lets that one link run its
// command. The command, the panel and the candidate checks are the `refinedExplorer` body (`refinedExplorer.ts`),
// which loads when the command first runs, so a hover does not load it.

import * as vscode from "vscode";
import type { StaticFeature } from "vscode-languageclient/node";

/** The command id; the hover link names it (`EXPLORE_COMMAND`). */
export const EXPLORE_COMMAND = "bynk.exploreRefinedType";

/** The client capability that tells the server this client runs
 *  `bynk.exploreRefinedType`, so a refined type's hover may link to it. */
export function refinedExplorerClientFeature(): StaticFeature {
  return {
    fillClientCapabilities(capabilities) {
      capabilities.experimental = {
        ...(capabilities.experimental as Record<string, unknown> | undefined),
        refinedTypeExplorerCommand: true,
      };
    },
    initialize() {},
    getState: () => ({ kind: "static" }),
    clear() {},
  };
}

/** `provideHover` middleware: let the "Try values…" link run its one command. */
export function trustExplorerLink(hover: vscode.Hover | null | undefined): vscode.Hover | null | undefined {
  for (const c of hover?.contents ?? []) {
    if (c instanceof vscode.MarkdownString && c.value.includes(`command:${EXPLORE_COMMAND}?`)) {
      c.isTrusted = { enabledCommands: [EXPLORE_COMMAND] };
    }
  }
  return hover;
}
