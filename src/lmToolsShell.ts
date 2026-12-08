// #2463, #333 slice 7: the Bynk language-model tools VS Code is told about at activation. `vscode.lm.registerTool`
// has to run for every tool a contributed `languageModelTools` entry names, so the registrations stay in the
// core; what a tool does (`lmTools.ts`, the body) loads on the first `invoke`. `prepareInvocation` is a single
// line of the tool's own input, so the shell answers it with no body.
//
// A body that cannot load makes the tool answer with a result that says so, once per call; the user sees the
// error message `lazyFeature` raises for it. Nothing about the tools changes otherwise: all are read-only, and
// run with no confirmation (DECISION A in `lmTools.ts`).

import * as vscode from "vscode";

import type { BookSearchInput } from "./bookSearchCore";
import { lmToolUnavailableText } from "./lazyFeatureCore";
import { textResult } from "./lmToolsCore";

/** The tool names this shell registers: the desktop-only ones. (`lmToolsCore.ts` registers the rest, which the
 *  web extension has too.) */
export const LAZY_LM_TOOLS = [
  "bynk_explain_diagnostic",
  "bynk_get_documentation",
  "bynk_get_architecture",
  "bynk_get_wire_contract",
  "bynk_check",
  "bynk_search_book",
] as const;

export type LmToolName = (typeof LAZY_LM_TOOLS)[number];

/** What the body gives the shell: a tool's `invoke` for each name. */
export type LmToolBodies = Record<LmToolName, Pick<vscode.LanguageModelTool<any>, "invoke">>;

/** The invocation message each tool shows while it runs, from its input alone. */
const PREPARE: Record<LmToolName, (input: any) => string> = {
  bynk_explain_diagnostic: (input: { code: string }) => `Explaining \`${input.code}\``,
  bynk_get_documentation: (input: { file: string }) => `Reading Bynk documentation for ${input.file}`,
  bynk_get_architecture: () => "Reading the Bynk project's architecture",
  bynk_get_wire_contract: (input: { file: string; line: number }) => `Reading the wire contract at ${input.file}:${input.line}`,
  bynk_check: () => "Running `bynk check`",
  bynk_search_book: (input: BookSearchInput) => {
    const { query, section } = input;
    return typeof section === "string" && section.trim()
      ? `Reading the Bynk Book section \`${section.trim()}\``
      : `Searching the Bynk Book for \`${query ?? ""}\``;
  },
};

/** What a tool answers when its body could not be loaded. */
export function lmToolUnavailable(name: string): vscode.LanguageModelToolResult {
  return textResult(lmToolUnavailableText(name));
}

class LazyLmTool implements vscode.LanguageModelTool<any> {
  constructor(
    private readonly name: LmToolName,
    private readonly body: () => Promise<LmToolBodies | undefined>,
  ) {}

  prepareInvocation(options: vscode.LanguageModelToolInvocationPrepareOptions<any>) {
    return { invocationMessage: PREPARE[this.name](options.input) };
  }

  async invoke(options: vscode.LanguageModelToolInvocationOptions<any>, token: vscode.CancellationToken) {
    const tools = await this.body();
    if (!tools) return lmToolUnavailable(this.name);
    return tools[this.name].invoke(options, token);
  }
}

/** Register every desktop tool. `body` loads the body (once, however many tools ask) and gives its tools, or
 *  `undefined` when it could not. */
export function registerLmToolsShell(context: vscode.ExtensionContext, body: () => Promise<LmToolBodies | undefined>): void {
  for (const name of LAZY_LM_TOOLS) context.subscriptions.push(vscode.lm.registerTool(name, new LazyLmTool(name, body)));
}
