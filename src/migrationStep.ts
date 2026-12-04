// Writing the migration step, slice 1 (#228; docs/design/migration-step.md, 4.2
// and 4.3): the pending rows of the State Migrations node and the command
// **Write Migration Step…**. The step's text is the language server's own code
// action, **Add migration from version N**: this module finds the class, asks the
// server for the action, applies the one edit it carries, puts the cursor on the
// first `_` hole and says how many there are. It runs no process, edits no lock
// and never writes a step itself; the decisions live in `migrationStepCore.ts`.

import * as vscode from "vscode";

import { requestContractDiff } from "./contractDiff";
import {
  acceptedMessage,
  CODE_ACTION_RETRY_MS,
  declaresAgent,
  explainNoStep,
  findAgentName,
  findHoles,
  hasMigrateStep,
  MIGRATE_INCOMPLETE,
  MIGRATE_SHAPE_MISMATCH,
  noStepMessage,
  pickRefusalMessage,
  pickStepAction,
  lockedShapeDocument,
  readLockedShape,
  StepTracker,
  stepFromOf,
  stateLabel,
  classifyStep,
  writtenMessage,
  type ActionInfo,
  type NoStepReason,
  type StepState,
} from "./migrationStepCore";
import { editSetAvoidsLocks } from "./renameContractCore";
import { COMPARE_PICK, readNonAdditiveData, renameInsertion, renameOffer, renamePickItems, RENAME_PICK, STEP_PICK, type RenameOffer } from "./migrationRenameCore";
import { comparable, NEEDS_NEWER, readAgentShape, shapeDocument } from "./migrationShapeCore";
import type { ViewRefresh } from "./viewRefresh";
import type { CdChange } from "./webview/contractDiffTypes";

/** What the rows and the command need from the project tree. */
export interface StepHost {
  hub: ViewRefresh;
  /** The files (as URIs) of a context unit. */
  unitFiles(root: vscode.Uri, unit: string): string[];
  /** A `.bynk` file of the project, to address the project-scoped request. */
  projectFile(root: vscode.Uri): string | undefined;
  /** Every project root the tree knows. */
  roots(): vscode.Uri[];
}

/** A class the State Migrations node shows as waiting on a step or on a build. */
export interface PendingClass {
  root: vscode.Uri;
  /** `<unit>.<Agent>`, the lock's key. */
  cls: string;
  unit: string;
  name: string;
  state: Extract<StepState, { state: "needs" | "incomplete" | "accepted" }>;
  /** The contract diff's own account of what changed ("field(s) retyped: owner"). */
  detail: string;
}

/** What each class was last seen as, per project, so "accepted" and "recorded" are
 *  announced once (4.4). Module state: one set of messages, however many views ask. */
const tracker = new StepTracker();

/** The newest read per project. Two reads can overlap (the tree's and the refresh's); a
 *  read that is no longer the newest by the time it has its answer shows its rows but
 *  does not touch the tracker, so an older answer can never move a class backwards and
 *  announce a state twice. */
const newestRead = new Map<string, number>();

/** The text of a file: the editor's if it is open (unsaved edits included), else the
 *  file's own. A file that is not open is read with `workspace.fs`, never opened: opening
 *  a document sends it to the language server, and this runs on every refresh. */
async function textOf(uri: vscode.Uri): Promise<string | undefined> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (open) return open.getText();
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
  } catch {
    return undefined;
  }
}

interface LocatedAgent {
  uri: vscode.Uri;
  text: string;
  nameStart: number;
  nameEnd: number;
}

/** The file that declares the agent, found lexically: the server's own symbols are
 *  not to be relied on while a step has holes and the file does not parse. */
async function locate(host: StepHost, root: vscode.Uri, unit: string, name: string): Promise<LocatedAgent | undefined> {
  for (const file of host.unitFiles(root, unit)) {
    const uri = vscode.Uri.parse(file);
    const text = await textOf(uri);
    if (text === undefined) continue;
    const at = findAgentName(text, name);
    if (at) return { uri, text, nameStart: at.start, nameEnd: at.end };
  }
  return undefined;
}

function hasParseError(uri: vscode.Uri): boolean {
  return vscode.languages.getDiagnostics(uri).some((d) => {
    const code = typeof d.code === "object" ? String(d.code.value) : String(d.code ?? "");
    return d.severity === vscode.DiagnosticSeverity.Error && code.startsWith("bynk.parse.");
  });
}

async function readLock(root: vscode.Uri): Promise<string | undefined> {
  try {
    return new TextDecoder().decode(await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "bynk.schema.lock")));
  } catch {
    return undefined;
  }
}

/** The classes of the project at `root` that wait on a step or on a build: the
 *  compiler's own `bynk/contractDiff` agent rows, each read together with the agent's
 *  file (a parse error, a step that exists) and the lock's version. It also keeps the
 *  last state of every class it has seen, and announces the two events a user waits
 *  on, once each: the step accepted (the row turned `compatible`, carried by a step)
 *  and the step recorded (the lock moved past the version the step was written from).
 *  Goes through the hub's cache under the same key as the Contract Diff view, so it
 *  adds no request of its own beyond the one the cache makes for a refresh. No client,
 *  no answer or a failed request is no rows and no announcement: unknown is never
 *  guessed. */
export async function pendingClasses(host: StepHost, root: vscode.Uri, fresh = false): Promise<PendingClass[]> {
  const client = host.hub.getClient();
  const file = host.projectFile(root);
  if (!client || !file) return [];
  // Numbered when the read starts, so "newest" means newest asked, not newest answered.
  const rootKey = root.toString();
  const seq = (newestRead.get(rootKey) ?? 0) + 1;
  newestRead.set(rootKey, seq);
  let changes: CdChange[];
  try {
    const model = await requestContractDiff(client, host.hub, file, fresh);
    if (!model) return [];
    changes = model.changes.filter((c) => c.kind === "agent");
  } catch {
    return [];
  }
  const lockText = await readLock(root);
  const prefix = `${rootKey}|`;
  const out: PendingClass[] = [];
  const evaluated: { key: string; cls: string; unit: string; name: string; state: StepState; detail: string }[] = [];

  const read = async (unit: string, name: string, row: CdChange | undefined, stepFrom: number | undefined): Promise<StepState> => {
    const cls = `${unit}.${name}`;
    const located = await locate(host, root, unit, name);
    const text = located?.text;
    const lock = readLockedShape(lockText, cls);
    const lockVersion = lock.state === "ok" ? lock.version : undefined;
    const from = row?.lockedVersion ?? stepFrom;
    return classifyStep({
      row: row ? { class: row.class, lockedVersion: row.lockedVersion, detail: row.detail, hasLoc: row.loc !== null } : undefined,
      parseError: located ? hasParseError(located.uri) : false,
      declaresClass: text !== undefined && declaresAgent(text, name),
      hasStep: text !== undefined && from !== undefined && hasMigrateStep(text, from),
      lockVersion,
      stepFrom,
    });
  };

  for (const c of changes) {
    const key = `${prefix}${c.unit}.${c.name}`;
    evaluated.push({ key, cls: `${c.unit}.${c.name}`, unit: c.unit, name: c.name, state: await read(c.unit, c.name, c, stepFromOf(tracker.last(key))), detail: c.detail });
  }
  // A class that was waiting and has no row now: the lock may have moved past its step.
  for (const key of tracker.keys().filter((k) => k.startsWith(prefix))) {
    const cls = key.slice(prefix.length);
    if (evaluated.some((e) => e.key === key)) continue;
    const stepFrom = stepFromOf(tracker.last(key));
    const dot = cls.lastIndexOf(".");
    if (stepFrom === undefined || dot < 1) continue;
    const unit = cls.slice(0, dot);
    const name = cls.slice(dot + 1);
    evaluated.push({ key, cls, unit, name, state: await read(unit, name, undefined, stepFrom), detail: "" });
  }
  const current = newestRead.get(rootKey) === seq;
  for (const e of evaluated) {
    const message = current ? tracker.update(e.key, e.cls, e.state) : undefined;
    if (message) void vscode.window.showInformationMessage(`Bynk: ${message}`);
    if (e.state.state === "needs" || e.state.state === "incomplete" || e.state.state === "accepted") {
      out.push({ root, cls: e.cls, unit: e.unit, name: e.name, state: e.state, detail: e.detail });
    }
  }
  return out;
}

/** Look at every project's classes, so a state change is announced even while the
 *  State Migrations node is collapsed. Run on each refresh the hub fires (a save, a
 *  change to `bynk.schema.lock`): the contract diff it reads is the cached one. */
export async function trackSteps(host: StepHost): Promise<void> {
  for (const root of host.roots()) await pendingClasses(host, root);
}

/** The tree row's words for a pending class (one wording, so label, tooltip and the
 *  screen-reader sentence cannot drift). */
export function pendingLabel(p: PendingClass): string {
  return stateLabel(p.state) ?? "";
}

function actionInfo(item: vscode.CodeAction | vscode.Command): ActionInfo {
  // A bare Command has a string `command`; a CodeAction has a Command object or none.
  if (typeof (item as vscode.Command).command === "string") {
    return { title: item.title, hasEdit: false, hasCommand: true, editUris: [] };
  }
  const a = item as vscode.CodeAction;
  return {
    title: a.title,
    kind: a.kind?.value,
    hasEdit: a.edit !== undefined,
    hasCommand: a.command !== undefined,
    editUris: a.edit ? [...a.edit.entries()].map(([u]) => u.toString()) : [],
  };
}

const sameDocument = (a: string, b: string): boolean => vscode.Uri.parse(a).toString() === vscode.Uri.parse(b).toString();

function stepErrors(uri: vscode.Uri): string[] {
  return vscode.languages
    .getDiagnostics(uri)
    .filter((d) => {
      const code = typeof d.code === "object" ? String(d.code.value) : String(d.code ?? "");
      return code === MIGRATE_INCOMPLETE || code === MIGRATE_SHAPE_MISMATCH;
    })
    .map((d) => d.message.split("\n")[0]);
}

/** The server's quick fixes at `range`. A request that fails, or answers with no action
 *  at all, is made once more after a short wait: the first request after the server
 *  starts can fail, and an early click should not be told the server did not answer.
 *  A list that has actions but not the step is an answer, and is not retried. */
async function requestActions(uri: vscode.Uri, range: vscode.Range): Promise<{ items: (vscode.CodeAction | vscode.Command)[] | undefined; requestFailed: boolean }> {
  let items: (vscode.CodeAction | vscode.Command)[] | undefined;
  let requestFailed = false;
  for (let round = 0; round < 2; round++) {
    try {
      items = await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>(
        "vscode.executeCodeActionProvider",
        uri,
        range,
        vscode.CodeActionKind.QuickFix.value,
        16,
      );
      requestFailed = false;
    } catch {
      items = undefined;
      requestFailed = true;
    }
    if (!requestFailed && items && items.length > 0) break;
    if (round === 0) await new Promise((resolve) => setTimeout(resolve, CODE_ACTION_RETRY_MS));
  }
  return { items, requestFailed };
}

type Attempt = { kind: "applied"; from: number } | { kind: "stopped"; message: string } | { kind: "oldServer" } | { kind: "retry" };

/** One round: ask the server for the code actions on the agent's name, pick its
 *  step, apply the one edit. A refused apply (`false`: the edit is versioned and the
 *  file moved) is `retry`; the caller asks again from the top, never re-basing the
 *  old edit onto the new text. */
async function attempt(host: StepHost, root: vscode.Uri, located: LocatedAgent, cls: string, expectedFrom: number | undefined): Promise<Attempt> {
  // The command is about to ask the server about this file, so opening it here is fine.
  const doc = await vscode.workspace.openTextDocument(located.uri);
  const range = new vscode.Range(doc.positionAt(located.nameStart), doc.positionAt(located.nameEnd));
  const { items, requestFailed } = await requestActions(located.uri, range);
  const list = items ?? [];
  const pick = pickStepAction(list.map(actionInfo), located.uri.toString(), expectedFrom, sameDocument);
  if (!pick.ok) {
    if (pick.reason !== "no-action") return { kind: "stopped", message: pickRefusalMessage(pick.reason) };
    const lock = readLockedShape(await readLock(root), cls);
    const text = located.text;
    const lockVersion = lock.state === "ok" ? lock.version : undefined;
    const reason: NoStepReason = explainNoStep({
      serverVersion: host.hub.getClient()?.initializeResult?.serverInfo?.version,
      parseError: hasParseError(located.uri),
      lockRecords: lock.state === "ok" ? true : lock.state === "unrecorded" ? false : undefined,
      cls,
      stepFrom: lockVersion !== undefined && hasMigrateStep(text, lockVersion) ? lockVersion : undefined,
      stepErrors: stepErrors(located.uri),
      requestFailed,
    });
    // A server older than the action cannot write the step: the author is shown the
    // locked shape instead (4.8), never a step the extension made up (4.6).
    if (reason.why === "old-server") return { kind: "oldServer" };
    return { kind: "stopped", message: noStepMessage(reason) };
  }
  const chosen = list[pick.index] as vscode.CodeAction;
  const applied = await vscode.workspace.applyEdit(chosen.edit!);
  return applied ? { kind: "applied", from: pick.from } : { kind: "retry" };
}

/** The scheme of the read-only document that lists what the lock recorded for a class.
 *  The document's text travels in the URI's query, so the provider holds no state and any
 *  copy of this module can open a document the registered provider serves. */
export const LOCKED_SHAPE_SCHEME = "bynk-locked-shape";

/** Serve the locked-shape documents (4.8). Registered once with the project tree. */
export function registerLockedShapeProvider(): vscode.Disposable {
  return vscode.workspace.registerTextDocumentContentProvider(LOCKED_SHAPE_SCHEME, {
    provideTextDocumentContent: (uri) => uri.query,
  });
}

/** For a server without the step action (older than v0.872.0): say so, and open one
 *  read-only document, `<Agent> as version N stored it`, with the compiler's own list of
 *  what changed above the shape the lock recorded. It does not diff against the source:
 *  the lock records a record or sum with its names erased, so a textual comparison
 *  would report differences that are not there. Reads the lock; edits nothing. */
async function showLockedShape(root: vscode.Uri, cls: string, changed: string): Promise<void> {
  const shape = readLockedShape(await readLock(root), cls);
  if (shape.state !== "ok") {
    // Nothing recorded to show: the message says why, and that the server is too old.
    const why = shape.state === "unrecorded" ? noStepMessage({ why: "unrecorded", cls }) : noStepMessage({ why: "old-server" });
    void vscode.window.showInformationMessage(`Bynk: ${why}`);
    return;
  }
  const uri = vscode.Uri.from({ scheme: LOCKED_SHAPE_SCHEME, path: `/${cls} as version ${shape.version} stored it.txt`, query: lockedShapeDocument(cls, shape, changed) });
  void vscode.window.showInformationMessage(`Bynk: ${noStepMessage({ why: "old-server" })} The shape the lock recorded is shown instead.`);
  await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: true, preserveFocus: false });
}

let channel: vscode.OutputChannel | undefined;
/** The output channel's line: what the user cannot act on goes here, not into a message. */
function log(line: string): void {
  (channel ??= vscode.window.createOutputChannel("Bynk Migration Step")).appendLine(line);
}

/** How long a command waits for the server's diagnostics on a file it has just opened
 *  (the server publishes for open documents), at most. */
const DIAGNOSTICS_WAIT_MS = 1500;

/** The agent's document, opened (the server is sent a file only when it is open), and
 *  the compiler's data on the class's diagnostic, waiting briefly for the diagnostics to
 *  arrive when none is there yet. `undefined` when the server sends none. */
async function dataOf(uri: vscode.Uri, cls: string): Promise<ReturnType<typeof readNonAdditiveData>> {
  await vscode.workspace.openTextDocument(uri);
  const now = diagnosticData(uri, cls);
  if (now) return now;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, DIAGNOSTICS_WAIT_MS);
    const sub = vscode.languages.onDidChangeDiagnostics((e) => {
      if (e.uris.some((u) => u.toString() === uri.toString()) && diagnosticData(uri, cls)) done();
    });
    function done(): void {
      clearTimeout(timer);
      sub.dispose();
      resolve();
    }
  });
  return diagnosticData(uri, cls);
}

/** The compiler's `data` on the class's `non_additive_state_change` diagnostic
 *  (bynk-lang/bynk#4983), read strictly; `undefined` for a server that sends none. */
function diagnosticData(uri: vscode.Uri, cls: string): ReturnType<typeof readNonAdditiveData> {
  for (const d of vscode.languages.getDiagnostics(uri)) {
    const code = typeof d.code === "object" ? String(d.code.value) : String(d.code ?? "");
    if (code !== "bynk.agent.non_additive_state_change") continue;
    const data = readNonAdditiveData((d as vscode.Diagnostic & { data?: unknown }).data);
    if (data?.agent === cls) return data;
  }
  return undefined;
}

/** A flag of the server's `experimental` capabilities (`fieldReplaces`, `agentShape`). */
function advertises(host: StepHost, flag: "fieldReplaces" | "agentShape"): boolean {
  const experimental = host.hub.getClient()?.initializeResult?.capabilities?.experimental as Record<string, unknown> | undefined;
  return experimental?.[flag] === true;
}
const fieldReplacesFlag = (host: StepHost): boolean | undefined => (advertises(host, "fieldReplaces") ? true : undefined);

type RenameResult = "applied" | "step" | "compare" | "stopped";

/** **Rename with replaces**, offered before the step when the compiler's data names one
 *  rename (Q7(a)). A quick pick leads with the cheaper fix; Escape does nothing. The edit
 *  is one insertion in the agent's file, made by the rename work's own scan; it names no
 *  lock. Any refusal along the way is the step alone, as before. */
async function offerRename(host: StepHost, root: vscode.Uri, located: LocatedAgent, cls: string, unit: string, name: string): Promise<RenameResult> {
  const offer: RenameOffer = renameOffer(await dataOf(located.uri, cls), cls, fieldReplacesFlag(host), host.hub.getClient()?.initializeResult?.serverInfo?.version);
  if (!offer.ok) return "step";
  // Offered only when it can be written now (no clause already there, a place the scan is
  // sure of): otherwise the step alone, as before. The check is made again before the edit.
  const first = await vscode.workspace.openTextDocument(located.uri);
  if (!renameInsertion(first.getText(), offer, name).ok) return "step";
  const picked = await vscode.window.showQuickPick(renamePickItems(offer.from, offer.to, advertises(host, "agentShape")), {
    title: `"${offer.to}" looks like "${offer.from}" renamed`,
    placeHolder: "Keep the stored data with a replaces clause, or write a migration step",
  });
  if (!picked) return "stopped";
  if (picked.label === STEP_PICK) return "step";
  if (picked.label === COMPARE_PICK) return "compare";
  if (picked.label !== RENAME_PICK) return "stopped";
  let at = located;
  for (let round = 0; round < 2; round++) {
    const doc = await vscode.workspace.openTextDocument(at.uri);
    const insertion = renameInsertion(doc.getText(), offer, name);
    if (!insertion.ok) {
      void vscode.window.showInformationMessage(`Bynk: could not write \`replaces ${offer.from}\`: ${insertion.reason} Write the step instead, or add the clause by hand.`);
      return "stopped";
    }
    const edit = new vscode.WorkspaceEdit();
    edit.insert(at.uri, doc.positionAt(insertion.offset), insertion.text, { label: `Keep stored data: replaces ${offer.from}`, needsConfirmation: false });
    if (!editSetAvoidsLocks([...edit.entries()].map(([u]) => u.toString()))) {
      void vscode.window.showErrorMessage("Bynk: the edit would change a lock file, so nothing was applied.");
      return "stopped";
    }
    if (await vscode.workspace.applyEdit(edit)) {
      void vscode.window.showInformationMessage(`Bynk: added \`replaces ${offer.from}\` to \`${offer.to}\`. The stored data is kept; no step is needed.`);
      return "applied";
    }
    const again = round === 0 ? await locate(host, root, unit, name) : undefined;
    if (!again) break;
    at = again;
  }
  void vscode.window.showWarningMessage(`Bynk: ${noStepMessage({ why: "file-changed" })}`);
  return "stopped";
}

/** **Write Migration Step…** for one class (4.2). Returns whether a step was written. */
export async function writeStep(host: StepHost, root: vscode.Uri, cls: string): Promise<boolean> {
  const dot = cls.lastIndexOf(".");
  const unit = cls.slice(0, dot);
  const name = cls.slice(dot + 1);
  const located = dot > 0 ? await locate(host, root, unit, name) : undefined;
  if (!located) {
    void vscode.window.showWarningMessage(`Bynk: could not find the agent \`${cls}\` in the project's sources.`);
    return false;
  }
  const pending = (await pendingClasses(host, root)).find((p) => p.cls === cls);
  if (pending?.state.state === "accepted") {
    // Nothing to write: the check accepts the step, and only a build records it.
    void vscode.window.showInformationMessage(`Bynk: ${acceptedMessage(cls, pending.state.from)}`);
    return false;
  }
  const renamed = await offerRename(host, root, located, cls, unit, name);
  if (renamed === "compare") {
    await compareShape(host, root, cls);
    return false;
  }
  if (renamed !== "step") return false;
  const expectedFrom = pending?.state.from;
  let result: Attempt = { kind: "retry" };
  for (let round = 0; round < 2 && result.kind === "retry"; round++) {
    // Re-locate each round: the file moved, so the name's offsets may have too.
    const again = round === 0 ? located : await locate(host, root, unit, name);
    if (!again) break;
    result = await attempt(host, root, again, cls, expectedFrom);
  }
  if (result.kind === "retry") {
    void vscode.window.showWarningMessage(`Bynk: ${noStepMessage({ why: "file-changed" })}`);
    return false;
  }
  if (result.kind === "stopped") {
    void vscode.window.showInformationMessage(`Bynk: ${result.message}`);
    return false;
  }
  if (result.kind === "oldServer") {
    await showLockedShape(root, cls, pending?.detail ?? "");
    return false;
  }
  const doc = await vscode.workspace.openTextDocument(located.uri);
  const holes = findHoles(doc.getText(), result.from);
  const at = holes.first !== undefined ? doc.positionAt(holes.first) : holes.header !== undefined ? doc.positionAt(holes.header) : undefined;
  const editor = await vscode.window.showTextDocument(doc, {
    preserveFocus: false,
    ...(at ? { selection: holes.first !== undefined ? new vscode.Range(at, at.translate(0, 1)) : new vscode.Range(at, at) } : {}),
  });
  if (at) editor.revealRange(new vscode.Range(at, at), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  void vscode.window.showInformationMessage(holes.count > 0 ? `Bynk: ${writtenMessage(holes.count)}` : "Bynk: Step written.");
  return true;
}

/** How long the shape request may take before the command gives up. */
const SHAPE_BUDGET_MS = 15_000;

/** **Compare Stored Shape…** (4.8): the shape the lock recorded beside the shape the
 *  source declares, in the built-in diff editor, so its keyboard navigation and accessible
 *  diff viewer come with it. Both shapes are the compiler's (`bynk/agentShape`); nothing is
 *  derived here. The diagnostic's data heads both documents. A server that does not answer
 *  the request, or a diagnostic with no data, is told plainly and nothing is opened. */
export async function compareShape(host: StepHost, root: vscode.Uri, cls: string): Promise<boolean> {
  const dot = cls.lastIndexOf(".");
  const unit = cls.slice(0, dot);
  const name = cls.slice(dot + 1);
  const located = dot > 0 ? await locate(host, root, unit, name) : undefined;
  if (!located) {
    void vscode.window.showWarningMessage(`Bynk: could not find the agent \`${cls}\` in the project's sources.`);
    return false;
  }
  const client = host.hub.getClient();
  if (!client) {
    void vscode.window.showInformationMessage("Bynk: the language server isn't running, so the shapes can't be compared.");
    return false;
  }
  if (!advertises(host, "agentShape")) {
    void vscode.window.showInformationMessage(`Bynk: ${NEEDS_NEWER}`);
    return false;
  }
  const data = await dataOf(located.uri, cls);
  if (!data) {
    void vscode.window.showInformationMessage(`Bynk: ${hasParseError(located.uri) ? "The file has syntax errors, so the server cannot compare the shapes. Fix them first." : NEEDS_NEWER}`);
    return false;
  }
  let raw: unknown;
  // The request is cancelled when the budget runs out (or on any exit), so a slow server
  // is not left working for an answer nobody will read.
  const cancel = new vscode.CancellationTokenSource();
  const timer = setTimeout(() => cancel.cancel(), SHAPE_BUDGET_MS);
  try {
    raw = await client.sendRequest<unknown>("bynk/agentShape", { textDocument: { uri: located.uri.toString() }, agent: cls }, cancel.token);
  } catch (e) {
    log(`[compare] bynk/agentShape failed for ${cls}: ${String(e)}`);
    void vscode.window.showInformationMessage("Bynk: The language server did not answer, so no shapes are shown.");
    return false;
  } finally {
    clearTimeout(timer);
    cancel.cancel();
    cancel.dispose();
  }
  const c = comparable(readAgentShape(raw), cls);
  if (!c.ok) {
    void vscode.window.showInformationMessage(`Bynk: ${c.reason}`);
    return false;
  }
  const doc = (side: "locked" | "declared", fields: typeof c.locked, label: string) =>
    vscode.Uri.from({ scheme: LOCKED_SHAPE_SCHEME, path: `/${cls}/${label}.txt`, query: shapeDocument(side, cls, c.version, fields, data) });
  await vscode.commands.executeCommand(
    "vscode.diff",
    doc("locked", c.locked, `stored as version ${c.version}`),
    doc("declared", c.declared, "declared now"),
    `${cls}: stored shape (version ${c.version}) against declared shape`,
  );
  return true;
}

/** Which class a command is about: a pending-row node, a root and a class, or nothing (the
 *  Command Palette: the one pending class, or a quick pick when there are several). */
async function chooseClass(host: StepHost, arg: unknown, cls: unknown, title: string): Promise<{ root: vscode.Uri; cls: string } | undefined> {
  if (arg instanceof vscode.Uri && typeof cls === "string") return { root: arg, cls };
  const node = arg as { type?: string; root?: vscode.Uri; cls?: string } | undefined;
  if (node?.type === "migrationPending" && node.root && node.cls) return { root: node.root, cls: node.cls };
  const all: PendingClass[] = [];
  for (const root of host.roots()) all.push(...(await pendingClasses(host, root)).filter((p) => p.state.state !== "accepted"));
  if (all.length === 0) {
    void vscode.window.showInformationMessage("Bynk: no agent class needs a migration step.");
    return undefined;
  }
  if (all.length === 1) return { root: all[0].root, cls: all[0].cls };
  const chosen = await vscode.window.showQuickPick(
    all.map((p) => ({ label: p.cls, description: pendingLabel(p), p })),
    { title, placeHolder: "Choose an agent class" },
  );
  return chosen ? { root: chosen.p.root, cls: chosen.p.cls } : undefined;
}

export async function runWriteStep(host: StepHost, arg?: unknown, cls?: unknown): Promise<boolean> {
  const at = await chooseClass(host, arg, cls, "Write Migration Step for…");
  return at ? writeStep(host, at.root, at.cls) : false;
}

/** The entry of **Compare Stored Shape…**: the same ways of naming a class as the step. */
export async function runCompareShape(host: StepHost, arg?: unknown, cls?: unknown): Promise<boolean> {
  const at = await chooseClass(host, arg, cls, "Compare Stored Shape for…");
  return at ? compareShape(host, at.root, at.cls) : false;
}
