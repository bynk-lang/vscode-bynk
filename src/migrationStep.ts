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
  readLockedShape,
  stateLabel,
  classifyStep,
  writtenMessage,
  type ActionInfo,
  type NoStepReason,
  type StepState,
} from "./migrationStepCore";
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

/** A class the State Migrations node shows as waiting on a step. */
export interface PendingClass {
  root: vscode.Uri;
  /** `<unit>.<Agent>`, the lock's key. */
  cls: string;
  unit: string;
  name: string;
  state: Extract<StepState, { state: "needs" | "incomplete" }>;
}

async function textDocument(uri: vscode.Uri): Promise<vscode.TextDocument | undefined> {
  const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
  if (open) return open;
  try {
    return await vscode.workspace.openTextDocument(uri);
  } catch {
    return undefined;
  }
}

interface LocatedAgent {
  uri: vscode.Uri;
  doc: vscode.TextDocument;
  nameStart: number;
  nameEnd: number;
}

/** The file that declares the agent, found lexically: the server's own symbols are
 *  not to be relied on while a step has holes and the file does not parse. */
async function locate(host: StepHost, root: vscode.Uri, unit: string, name: string): Promise<LocatedAgent | undefined> {
  for (const file of host.unitFiles(root, unit)) {
    const uri = vscode.Uri.parse(file);
    const doc = await textDocument(uri);
    if (!doc) continue;
    const at = findAgentName(doc.getText(), name);
    if (at) return { uri, doc, nameStart: at.start, nameEnd: at.end };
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

/** The pending classes of the project at `root`: the compiler's own `bynk/contractDiff`
 *  agent rows, each read together with the agent's file (a parse error, a step that
 *  exists) and the lock's version. Goes through the hub's cache under the same key as
 *  the Contract Diff view, so the tree adds no request of its own beyond the one the
 *  cache makes for a refresh. No client, no answer or a failed request is no rows:
 *  unknown is never guessed. */
export async function pendingClasses(host: StepHost, root: vscode.Uri, fresh = false): Promise<PendingClass[]> {
  const client = host.hub.getClient();
  const file = host.projectFile(root);
  if (!client || !file) return [];
  let changes: CdChange[];
  try {
    const model = await requestContractDiff(client, host.hub, file, fresh);
    changes = (model?.changes ?? []).filter((c) => c.kind === "agent");
  } catch {
    return [];
  }
  if (changes.length === 0) return [];
  const lockText = await readLock(root);
  const out: PendingClass[] = [];
  for (const c of changes) {
    const cls = `${c.unit}.${c.name}`;
    const located = await locate(host, root, c.unit, c.name);
    const text = located?.doc.getText();
    const lock = readLockedShape(lockText, cls);
    const state = classifyStep({
      row: { class: c.class, lockedVersion: c.lockedVersion, detail: c.detail, hasLoc: c.loc !== null },
      parseError: located ? hasParseError(located.uri) : false,
      declaresClass: text !== undefined && declaresAgent(text, c.name),
      hasStep: text !== undefined && hasMigrateStep(text, c.lockedVersion),
      lockVersion: lock.state === "ok" ? lock.version : undefined,
    });
    if (state.state === "needs" || state.state === "incomplete") out.push({ root, cls, unit: c.unit, name: c.name, state });
  }
  return out;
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

type Attempt = { kind: "applied"; from: number } | { kind: "stopped"; message: string } | { kind: "retry" };

/** One round: ask the server for the code actions on the agent's name, pick its
 *  step, apply the one edit. A refused apply (`false`: the edit is versioned and the
 *  file moved) is `retry`; the caller asks again from the top, never re-basing the
 *  old edit onto the new text. */
async function attempt(host: StepHost, root: vscode.Uri, located: LocatedAgent, cls: string, expectedFrom: number | undefined): Promise<Attempt> {
  const range = new vscode.Range(located.doc.positionAt(located.nameStart), located.doc.positionAt(located.nameEnd));
  let items: (vscode.CodeAction | vscode.Command)[] | undefined;
  let requestFailed = false;
  try {
    items = await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[]>(
      "vscode.executeCodeActionProvider",
      located.uri,
      range,
      vscode.CodeActionKind.QuickFix.value,
      16,
    );
  } catch {
    requestFailed = true;
  }
  const list = items ?? [];
  const pick = pickStepAction(list.map(actionInfo), located.uri.toString(), expectedFrom, sameDocument);
  if (!pick.ok) {
    if (pick.reason !== "no-action") return { kind: "stopped", message: pickRefusalMessage(pick.reason) };
    const lock = readLockedShape(await readLock(root), cls);
    const text = located.doc.getText();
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
    return { kind: "stopped", message: noStepMessage(reason) };
  }
  const chosen = list[pick.index] as vscode.CodeAction;
  const applied = await vscode.workspace.applyEdit(chosen.edit!);
  return applied ? { kind: "applied", from: pick.from } : { kind: "retry" };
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

/** The command's entry: a pending-row node, a root and a class, or nothing (the
 *  Command Palette: the one pending class, or a quick pick when there are several). */
export async function runWriteStep(host: StepHost, arg?: unknown, cls?: unknown): Promise<boolean> {
  if (arg instanceof vscode.Uri && typeof cls === "string") return writeStep(host, arg, cls);
  const node = arg as { type?: string; root?: vscode.Uri; cls?: string } | undefined;
  if (node?.type === "migrationPending" && node.root && node.cls) return writeStep(host, node.root, node.cls);
  const all: PendingClass[] = [];
  for (const root of host.roots()) all.push(...(await pendingClasses(host, root)));
  if (all.length === 0) {
    void vscode.window.showInformationMessage("Bynk: no agent class needs a migration step.");
    return false;
  }
  if (all.length === 1) return writeStep(host, all[0].root, all[0].cls);
  const chosen = await vscode.window.showQuickPick(
    all.map((p) => ({ label: p.cls, description: pendingLabel(p), p })),
    { title: "Write Migration Step for…", placeHolder: "Choose an agent class" },
  );
  return chosen ? writeStep(host, chosen.p.root, chosen.p.cls) : false;
}
