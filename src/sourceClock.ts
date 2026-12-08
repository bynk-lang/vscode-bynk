// #333 slice 3: when a source last changed, counted from activation. "Ready to deploy?" calls a test run
// stale if a source was saved after the run started, and it must say so on the first check of a session even
// though the deploy body loads late, so this is the shell's: `lazyDeploy` makes one when the extension starts
// and the body reads it. `vscode`-free (it takes the hub's event), so a unit test can drive it.

export interface SourceChanges {
  onDidChangeSource(listener: () => void): { dispose(): void };
}

export class SourceClock {
  private at = 0;
  private readonly sub: { dispose(): void };

  constructor(hub: SourceChanges, private readonly now: () => number = Date.now) {
    this.sub = hub.onDidChangeSource(() => {
      this.at = this.now();
    });
  }

  /** When a source last changed this session (`Date.now()`), or 0 when none has. */
  get lastChange(): number {
    return this.at;
  }

  dispose(): void {
    this.sub.dispose();
  }
}
