// #10: `bynk_search_book` in the web extension. A thin adapter over `lmBookWebCore.ts`
// (the fetch, the session cache and the answer) and the same input validation the desktop
// tool uses. The Book is read from the hosted `llms-full.txt` only, with the web `fetch`.

import * as vscode from "vscode";

import { type BookSearchInput, bookSearchRequest } from "../bookSearchCore";
import { BookSession, answerBook, loadHostedBook } from "../lmBookWebCore";
import { capText } from "../lmRender";
import { maxChars, textResult } from "../lmToolsCore";

class WebSearchBookTool implements vscode.LanguageModelTool<BookSearchInput> {
  private readonly session = new BookSession((cancel) => loadHostedBook((url, init) => fetch(url, init), cancel));

  prepareInvocation(options: vscode.LanguageModelToolInvocationPrepareOptions<BookSearchInput>) {
    const { query, section } = options.input;
    return {
      invocationMessage: typeof section === "string" && section.trim()
        ? `Reading the Bynk Book section \`${section.trim()}\``
        : `Searching the Bynk Book for \`${query ?? ""}\``,
    };
  }

  async invoke(
    options: vscode.LanguageModelToolInvocationOptions<BookSearchInput>,
    token: vscode.CancellationToken,
  ) {
    // Validate before any fetch, as the desktop tool does: a bad input gets its own error,
    // offline too, and never costs a download.
    const req = bookSearchRequest(options.input);
    const abort = new AbortController();
    const sub = token.onCancellationRequested(() => abort.abort());
    try {
      const loaded = await this.session.get(abort.signal);
      return textResult(capText(answerBook(req, loaded), maxChars(options)));
    } finally {
      sub.dispose();
    }
  }
}

/** Register `bynk_search_book` for vscode.dev and github.dev. */
export function registerWebBookTool(context: vscode.ExtensionContext): void {
  context.subscriptions.push(vscode.lm.registerTool("bynk_search_book", new WebSearchBookTool()));
}
