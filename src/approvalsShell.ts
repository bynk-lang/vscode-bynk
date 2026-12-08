// #333 slice 4: what stays eager of the npm requirement approvals (#2473). The Project view's badge
// reads `ApprovalState`, and the `dev` and deploy bodies report driver output to it, all before any
// review exists; so the state is the shell's: a count that is 0 until the body has read a listing, an
// event, and `noteDriverOutput`, which loads the body only when the output reports an unapproved
// requirement. The review panel, the listing and the Problems entries are the body's
// (`approveRequirements.ts`, `out/features/approvals.js`), which hands its count back through `setPending`.
//
// This module imports the body for its types only.

import * as vscode from "vscode";

import { reportsUnapproved } from "./approvalsShellCore";

/** What the editor shows pending requirements through. */
export interface ApprovalState {
  /** Fires when the pending count may have changed. */
  readonly onDidChange: vscode.Event<void>;
  /** The number of packages awaiting approval, per the last listing. */
  pendingCount(): number;
  /** A `bynk check`/`dev`/`deploy` run printed `output` in `cwd`: when it reports
   *  an unapproved requirement, read the driver's listing and surface it. */
  noteDriverOutput(cwd: string, output: string): void;
}

/** What the shell asks of the loaded body. */
export interface ApprovalsBody {
  /** Read the driver's listing in `cwd`, publish it, and notify once per pending set. */
  noteDriverOutput(cwd: string): Promise<void>;
  /** A `bynkc` task failed: ask the driver in the project root. */
  noteDriverFailure(): Promise<void>;
}

export class ApprovalsShell implements ApprovalState, vscode.Disposable {
  private count = 0;
  private readonly changed = new vscode.EventEmitter<void>();
  private body: ApprovalsBody | undefined;
  readonly onDidChange = this.changed.event;

  /** `ensure` loads the body and resolves to whether it is loaded now. */
  constructor(private readonly ensure: () => Promise<boolean>) {}

  pendingCount(): number {
    return this.count;
  }

  /** The body's registration hands itself over; until then there is nothing pending. */
  bind(body: ApprovalsBody): void {
    this.body = body;
  }

  /** The body read a listing: the badge follows. */
  setPending(count: number): void {
    this.count = count;
    this.changed.fire();
  }

  noteDriverOutput(cwd: string, output: string): void {
    if (reportsUnapproved(output)) void this.ensure().then(async (ok) => void (ok && (await this.body?.noteDriverOutput(cwd))));
  }

  /** A failed `bynkc` task prints to a terminal this cannot read; its failure is the cue to ask the driver
   *  (the listing is a local read of the lock), which is the body's. */
  noteDriverFailure(): void {
    void this.ensure().then(async (ok) => void (ok && (await this.body?.noteDriverFailure())));
  }

  dispose(): void {
    this.changed.dispose();
  }
}

/** The shell: the failed-task cue, which loads the body only for a `bynkc` task that failed. */
export function registerApprovalsShell(context: vscode.ExtensionContext, ensure: () => Promise<boolean>): ApprovalsShell {
  const shell = new ApprovalsShell(ensure);
  context.subscriptions.push(
    shell,
    vscode.tasks.onDidEndTaskProcess((e) => {
      if (e.execution.task.definition.type === "bynkc" && e.exitCode !== undefined && e.exitCode !== 0) shell.noteDriverFailure();
    }),
  );
  return shell;
}
