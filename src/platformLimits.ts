// #225: the platform-limits wiring. `bynk.platform.plan` chooses which column of
// the limits table applies (`platformLimitsCore.ts`); an Information diagnostic
// from source "bynk limits" marks a handler whose payload may pass a platform
// limit (`payloadHintsCore.ts`, from `bynk/wireContract`). The request timing
// diagram's CPU note (`cpuNoteCore.ts`) reads the same plan.
//
// Nothing here is guessed: a handler with no model fact behind it gets no
// diagnostic, and `bynk.platform.limitHints` turns them all off. Each hint is built on one
// model fact: a repeated call on `bynk/sequenceModel` (subrequests, with a code lens; #3791),
// the type of an agent `store` write on `bynk/agentStateModel` (#3803), and the type of a KV
// put or queue send on `bynk/architectureModel` (#3804). A server that does not provide a
// fact gets no hint from it.
//
// #333 slice 4: this is a lazy body (`out/features/platformLimits.js`). `lazyPlatformLimits` loads it when a
// Bynk document is open and the hints are on; `currentPlan` is `platformPlan.ts`, which the eager timing view reads.

import * as vscode from "vscode";

import { requestArchitectureModel } from "./architectureMap";
import { limitInfo, type LimitId } from "./platformLimitsCore";
import { currentPlan } from "./platformPlan";
import { payloadHints, type TypeTable } from "./payloadHintsCore";
import { producerHints, writesIn } from "./producerHintsCore";
import { storeHintsFor } from "./storeHintsCore";
import { requestFreeCapabilities, subrequestHints, type RangeLike } from "./subrequestHintsCore";
import type { ArchModel } from "./webview/architectureTypes";
import type { AgentStateModel } from "./webview/stateTypes";
import type { SequenceModel } from "./webview/types";
import { handlerSymbols } from "./refreshScheduler";
import type { ViewRefresh } from "./viewRefresh";
import { requestWireContract } from "./wireContract";

export const LIMITS_SOURCE = "bynk limits";

/** A subrequest code lens: its text, the handler it sits on, and where the diagram opens. */
interface LensEntry {
  range: vscode.Range;
  text: string;
  position: { line: number; character: number };
}


function hintsEnabled(): boolean {
  return vscode.workspace.getConfiguration("bynk").get<boolean>("platform.limitHints", true);
}

const DEBOUNCE_MS = 400;

export function registerPlatformLimits(context: vscode.ExtensionContext, hub: ViewRefresh, output: vscode.LogOutputChannel): void {
  const collection = vscode.languages.createDiagnosticCollection(LIMITS_SOURCE);
  /** The subrequest lenses of each analysed document: one per marked traversal, on its handler. */
  const lenses = new Map<string, LensEntry[]>();
  const lensChanged = new vscode.EventEmitter<void>();
  /** The last document version and plan a document was analysed at. */
  const done = new Map<string, string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  const analyse = async (doc: vscode.TextDocument): Promise<void> => {
    if (doc.languageId !== "bynk") return;
    const key = doc.uri.toString();
    if (!hintsEnabled()) {
      collection.delete(doc.uri);
      lenses.delete(key);
      lensChanged.fire();
      done.delete(key);
      return;
    }
    const plan = currentPlan();
    const stamp = `${doc.version}:${plan}`;
    if (done.get(key) === stamp) return;
    const client = await hub.whenClient(0);
    if (!client) return;
    const diagnostics: vscode.Diagnostic[] = [];
    const found: LensEntry[] = [];
    let symbols;
    try {
      symbols = handlerSymbols(await hub.documentSymbols(doc));
    } catch (err) {
      output.warn(`bynk limits: no symbols for ${doc.uri.fsPath}: ${String(err)}`);
      return;
    }
    // The server may not have analysed the project yet: no handlers is not an answer
    // to keep, so it is not stamped; the next round (`onDidCommitRound`) asks again.
    if (symbols.length === 0) return;
    const skip = (what: string, err: unknown): void => output.debug(`bynk limits: no ${what} for ${doc.uri.fsPath}: ${String(err)}`);
    const add = (range: vscode.Range, message: string, limit: LimitId): void => {
      const d = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Information);
      d.source = LIMITS_SOURCE;
      d.code = { value: `limits.${limit}`, target: vscode.Uri.parse(limitInfo(limit).source) };
      diagnostics.push(d);
    };
    const lspRange = (r: RangeLike): vscode.Range => new vscode.Range(r.start.line, r.start.character, r.end.line, r.end.character);
    // Each model is asked for once and only where it can answer; one the server cannot answer
    // (or does not provide) skips only its own hints.
    let arch: ArchModel | null = null;
    try {
      arch = await requestArchitectureModel(client, hub, key);
    } catch (err) {
      skip("architecture model", err);
    }
    const sameUri = (u: string): string => vscode.Uri.parse(u).toString();
    const statesDone = new Set<string>();
    for (const h of symbols) {
      const start = h.symbol.selectionRange.start;
      const handlerRange = new vscode.Range(start.line, start.character, h.symbol.selectionRange.end.line, h.symbol.selectionRange.end.character);
      const position = { line: start.line, character: start.character };
      let table: TypeTable | undefined;
      try {
        const payload = await requestWireContract(client, { uri: key, position });
        if (payload) {
          table = payload.model;
          for (const hint of payloadHints(payload.model, plan)) add(handlerRange, hint.message, hint.limit);
        }
      } catch (err) {
        skip(`wire contract of ${h.owner}.${h.symbol.name}`, err);
      }
      // Subrequests (#3791): the calls the server marks as repeated.
      try {
        const seq = await client.sendRequest<SequenceModel | null>("bynk/sequenceModel", { textDocument: { uri: key }, position });
        const requestFree = requestFreeCapabilities(arch, key, h.symbol.range, sameUri);
        for (const hint of seq ? subrequestHints(seq.messages ?? [], seq.participants ?? [], plan, requestFree) : []) {
          add(handlerRange, hint.message, "subrequests");
          found.push({ range: handlerRange, text: hint.lens, position });
        }
      } catch (err) {
        skip(`sequence model of ${h.owner}.${h.symbol.name}`, err);
      }
      // KV puts and queue sends (#3804): the handler's own writes, at the write.
      const inHandler = writesIn(arch, key, h.symbol.range, sameUri);
      for (const hint of producerHints(inHandler, plan, table)) add(lspRange(hint.loc.range), hint.message, hint.limit);
      // Agent `store` writes (#3803): once per agent, from any one of its handlers.
      if (statesDone.has(h.owner)) continue;
      statesDone.add(h.owner);
      try {
        const state = await client.sendRequest<AgentStateModel | null>("bynk/agentStateModel", { textDocument: { uri: key }, position });
        if (state) {
          for (const hint of storeHintsFor(state, plan)) add(lspRange(hint.range), hint.message, "durableObjectValue");
        }
      } catch (err) {
        // A service's handler is not an agent's: the server answers nothing for it.
        skip(`state model of ${h.owner}`, err);
      }
    }
    // A newer edit has superseded this analysis.
    if (doc.version !== vscode.workspace.textDocuments.find((d) => d.uri.toString() === key)?.version) return;
    collection.set(doc.uri, diagnostics);
    lenses.set(key, found);
    lensChanged.fire();
    done.set(key, stamp);
  };

  const schedule = (doc: vscode.TextDocument): void => {
    const key = doc.uri.toString();
    const pending = timers.get(key);
    if (pending) clearTimeout(pending);
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        void analyse(doc);
      }, DEBOUNCE_MS),
    );
  };
  const all = (): void => {
    for (const doc of vscode.workspace.textDocuments) schedule(doc);
  };

  context.subscriptions.push(
    collection,
    lensChanged,
    vscode.languages.registerCodeLensProvider(
      { language: "bynk" },
      {
        onDidChangeCodeLenses: lensChanged.event,
        provideCodeLenses: (doc) =>
          hintsEnabled()
            ? (lenses.get(doc.uri.toString()) ?? []).map(
                (l) =>
                  new vscode.CodeLens(l.range, {
                    title: `$(info) ${l.text}`,
                    tooltip: "Show the sequence diagram: the repeated calls sit in a loop fragment",
                    command: "bynk.showSequenceDiagram",
                    arguments: [doc.uri.toString(), l.position],
                  }),
              )
            : [],
      },
    ),
    { dispose: () => timers.forEach((t) => clearTimeout(t)) },
    vscode.workspace.onDidOpenTextDocument(schedule),
    vscode.workspace.onDidCloseTextDocument((doc) => {
      collection.delete(doc.uri);
      lenses.delete(doc.uri.toString());
      done.delete(doc.uri.toString());
    }),
    // The model is answered from the server's last committed round, so what was
    // analysed at a document version can change without it: a refresh, or a round
    // committed later (another file's edit, or the first analysis), asks again.
    hub.onDidRefresh(() => {
      done.clear();
      all();
    }),
    hub.onDidCommitRound(() => {
      done.clear();
      all();
    }),
    hub.onDidStartClient(() => {
      done.clear();
      all();
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("bynk.platform")) all();
    }),
  );
  all();
}
