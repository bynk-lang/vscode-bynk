// #2468, #333 slice 3: the `bynk migrate status` store the Project tree, the Environments view and the
// deploy readiness check all read, so the driver runs once for the three. In the core because those
// are separate bundles and must share one instance; the sweep view and its commands (`migrationsView.ts`)
// are the deploy body's.

import * as vscode from "vscode";

import { BynkNotFoundError, runBynk } from "./cli";
import { type ClassStatus, type MigrateError, statusOutcome } from "./migrationsStatusCore";
import { Generations } from "./refreshScope";

/** A project's status: the classes, or why the driver could not report them. */
export type MigrationsState =
  | { kind: "status"; classes: ClassStatus[]; errors?: MigrateError[] }
  | { kind: "failed"; detail: string }
  | { kind: "missing" };

export class MigrationsStore implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly states = new Map<string, MigrationsState>();
  private readonly pending = new Map<string, Promise<MigrationsState>>();
  private readonly generations = new Generations();

  /** The cached state, loading it the first time. */
  get(root: vscode.Uri): Promise<MigrationsState> {
    const key = root.toString();
    const cached = this.states.get(key);
    if (cached) return Promise.resolve(cached);
    return this.refresh(root);
  }

  /** Run `bynk migrate status` again and tell the tree. */
  refresh(root: vscode.Uri): Promise<MigrationsState> {
    const key = root.toString();
    const running = this.pending.get(key);
    if (running) return running;
    // A sweep (`clear`) that lands while this runs makes its answer stale:
    // the caller still gets it, but it is neither cached nor handed to later readers.
    const generation = this.generations.current(key);
    const run: Promise<MigrationsState> = this.load(root).then((state) => {
      if (this.pending.get(key) === run) this.pending.delete(key);
      if (this.generations.isCurrent(key, generation)) {
        this.states.set(key, state);
        this.emitter.fire();
      }
      return state;
    });
    this.pending.set(key, run);
    return run;
  }

  /** Forget the cached states (of `root`, else every project's), dropping runs
   *  in flight too: the next read runs `bynk migrate status` again. */
  clear(root?: vscode.Uri): void {
    const key = root?.toString();
    this.generations.bump(key);
    if (key === undefined) {
      this.states.clear();
      this.pending.clear();
    } else {
      this.states.delete(key);
      this.pending.delete(key);
    }
  }

  /** Forget the cached states and repaint, e.g. after a sweep changed the lock. */
  invalidate(): void {
    this.clear();
    this.emitter.fire();
  }

  dispose(): void {
    this.emitter.dispose();
  }

  private async load(root: vscode.Uri): Promise<MigrationsState> {
    try {
      const result = await runBynk(["migrate", "status", "--format", "json"], root.fsPath);
      return statusOutcome(result);
    } catch (e) {
      if (e instanceof BynkNotFoundError) return { kind: "missing" };
      return { kind: "failed", detail: String(e) };
    }
  }
}

let sharedStore: MigrationsStore | undefined;

/** The one store the Project tree and the Environments view both read, so
 *  `bynk migrate status` runs once for the two. */
export function sharedMigrationsStore(): MigrationsStore {
  return (sharedStore ??= new MigrationsStore());
}
