// #333 slice 4: what stays eager of the dev server (#2094). VS Code asks for the `bynk` task type at
// activation (a `tasks.json` entry, `preLaunchTask`), and other features read the session's state: the
// scenario runner and Send Request pick the URL a request goes to, the Test Explorer stops a session
// before a debug run, and the agent state view lists live instances. All of that is answered here, with
// no session and no body: nothing runs, nothing is served.
//
// The body (`devServer.ts`, `out/features/devServer.js`) holds the controller, the session, the status
// bar item, the dev logs and the commands. It fills in `bindDevServer` when it loads; until then every
// read says "not running". This module imports the body for its types only.

import * as vscode from "vscode";

import { toTerminalText } from "./cliCore";
import type { DevState } from "./devEvents";
import { allowLocalWork, isAllVirtual } from "./virtualWorkspace";

export const TASK_TYPE = "bynk";

/** The `bynk` task definition (package.json `taskDefinitions`). */
export interface BynkTaskDefinition extends vscode.TaskDefinition {
  command: "dev";
  contexts?: string[];
  basePort?: number;
}

/** What the shell asks of the loaded body. */
export interface DevServerBody {
  /** Whether a `bynk dev` session is running. */
  running(): boolean;
  /** The running session's state, `undefined` when none runs. */
  state(): DevState | undefined;
  /** The project the running session serves, `undefined` when none runs. */
  root(): vscode.Uri | undefined;
  /** Stop the running session, resolving once it has exited. */
  stop(): Promise<void>;
  /** The pseudoterminal for a `bynk: dev` task. */
  createSession(definition: BynkTaskDefinition): Promise<vscode.Pseudoterminal>;
}

let body: DevServerBody | undefined;
let ensure: (() => Promise<boolean>) | undefined;
let execution: vscode.TaskExecution | undefined;

const stateChanged = new vscode.EventEmitter<void>();

/** Fires on every change to the dev session's state. */
export const onDidChangeDevServer = stateChanged.event;

/** The body's registration hands itself over (and the shell forgets it when the window closes). */
export function bindDevServer(next: DevServerBody): vscode.Disposable {
  body = next;
  return { dispose: () => (body = undefined) };
}

/** The body reports a change to the session's state. */
export function fireDevServerChanged(): void {
  stateChanged.fire();
}

/** #67: the running session's state (its contexts' URLs), for the Send
 *  Request panel; `undefined` when no session runs. */
export function devServerState(): DevState | undefined {
  return body?.running() ? body.state() : undefined;
}

/** #145: the project the running session serves, where `bynk dev inspect`
 *  finds its `.bynk/dev/session.json`; `undefined` when no session runs. */
export function devServerRoot(): vscode.Uri | undefined {
  return body?.running() ? body.root() : undefined;
}

/** Whether a `bynk dev` session is running (for DECISION C in debug.ts). */
export function devServerRunning(): boolean {
  return body?.running() ?? false;
}

/** Stop the running `bynk dev` session, resolving once it has exited. */
export async function stopDevServer(): Promise<void> {
  await body?.stop();
}

/** The `bynk: dev` task execution VS Code reported, which the body terminates to stop a session. */
export function devExecution(): vscode.TaskExecution | undefined {
  return execution;
}

function isDevTask(task: vscode.Task): boolean {
  return task.definition.type === TASK_TYPE && task.definition.command === "dev";
}

/** A pseudoterminal that prints one message and ends, for a task that cannot run. */
export function messageTerminal(message: string): vscode.Pseudoterminal {
  const write = new vscode.EventEmitter<string>();
  const close = new vscode.EventEmitter<number>();
  return {
    onDidWrite: write.event,
    onDidClose: close.event,
    open: () => {
      write.fire(toTerminalText(`${message}\n`));
      close.fire(1);
    },
    close: () => undefined,
  };
}

/** The `bynk: dev` task for a definition. Built from the same definition object `resolveTask` is handed,
 *  as VS Code requires. Running it loads the body, which owns the session. */
export function devTask(definition: BynkTaskDefinition): vscode.Task {
  const task = new vscode.Task(
    definition,
    vscode.TaskScope.Workspace,
    "dev",
    "bynk",
    new vscode.CustomExecution(async (resolved) => {
      if (!ensure || !(await ensure()) || !body) {
        return messageTerminal("Bynk: the dev server could not be loaded; see the error message.");
      }
      return body.createSession(resolved as BynkTaskDefinition);
    }),
    ["$bynk-dev"],
  );
  task.isBackground = true;
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated };
  return task;
}

/** Register the task provider and the execution tracking. `load` loads the body (`lazyDevServer`). */
export function registerDevServerShell(context: vscode.ExtensionContext, load: () => Promise<boolean>): void {
  ensure = load;
  context.subscriptions.push(
    stateChanged,
    { dispose: () => ((ensure = undefined), (execution = undefined)) },
    vscode.tasks.registerTaskProvider(TASK_TYPE, {
      provideTasks: () => (!isAllVirtual() ? [devTask({ type: TASK_TYPE, command: "dev" })] : []),
      resolveTask: (task) =>
        task.definition.type === TASK_TYPE &&
        task.definition.command === "dev" &&
        allowLocalWork(typeof task.scope === "object" ? task.scope.uri : undefined)
          ? devTask(task.definition as BynkTaskDefinition)
          : undefined,
    }),
    vscode.tasks.onDidStartTask((e) => {
      if (isDevTask(e.execution.task)) execution = e.execution;
    }),
    vscode.tasks.onDidEndTask((e) => {
      if (e.execution === execution) execution = undefined;
    }),
  );
}
