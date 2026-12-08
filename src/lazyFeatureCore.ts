// #326: load a rarely used feature on first use. The `vscode`-free core of
// `lazyFeature.ts`.
//
// A lazy feature keeps its `package.json` contributions and its commands'
// ids eager: `start` registers a proxy for each command id, and the first call
// of any proxy (or any other trigger, such as a document of the feature's
// language opening) loads the feature's bundle, runs the feature's own
// registration once, and replays the command that asked for it.
//
// The rules, each with a test:
//  - one load, however many triggers arrive while it runs (one in-flight promise);
//  - the proxies are disposed after the bundle has loaded and before the real
//    registration runs, so a command id is never registered twice;
//  - a call returns what the replayed command returned;
//  - if the bundle cannot be loaded the proxies stay, the failure is reported,
//    and the next trigger tries again;
//  - if the real registration throws part-way, the proxies are put back where
//    their ids are free, the failure is reported, and the feature stays failed
//    (a second registration would clash with what the first one did register),
//    so every later trigger reports it again instead of doing nothing.

export interface Disposable {
  dispose(): void;
}

/** What `LazyFeature` needs from its surroundings; `lazyFeature.ts` supplies the VS Code ones. */
export interface LazyHost {
  /** Register `run` as the command `id`. May throw if the id is taken. */
  registerCommand(id: string, run: (...args: unknown[]) => unknown): Disposable;
  /** Load the feature's code. Throws (or rejects) when it cannot. */
  load(): unknown | Promise<unknown>;
  /** Run the feature's own registration, which registers the real commands. */
  register(loaded: unknown): void;
  /** Run the command `id` again, now that the real one is registered. */
  execute(id: string, args: unknown[]): unknown;
  /** Tell the user. `stage` is where it went wrong. */
  fail(stage: LazyStage, error: unknown): void;
}

export type LazyStage = "load" | "register";

export class LazyFeature {
  private proxies = new Map<string, Disposable>();
  private loaded = false;
  private broken = false;
  private inflight: Promise<boolean> | undefined;

  constructor(
    readonly name: string,
    private readonly commands: readonly string[],
    private readonly host: LazyHost,
  ) {}

  /** True once the feature's own registration has run. */
  get isLoaded(): boolean {
    return this.loaded;
  }

  /** Register the proxies. Disposing what comes back removes whichever are still in place. */
  start(): Disposable {
    for (const id of this.commands) this.addProxy(id);
    return { dispose: () => this.disposeProxies() };
  }

  /** Load the feature if it is not loaded. Resolves to whether it is loaded now. */
  ensureLoaded(): Promise<boolean> {
    if (this.loaded) return Promise.resolve(true);
    if (this.broken) {
      this.host.fail("register", new Error("the feature failed to start earlier in this session"));
      return Promise.resolve(false);
    }
    this.inflight ??= this.loadOnce().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async loadOnce(): Promise<boolean> {
    let loaded: unknown;
    try {
      loaded = await this.host.load();
    } catch (error) {
      // The proxies are still in place, so the next trigger retries.
      this.host.fail("load", error);
      return false;
    }
    this.disposeProxies();
    try {
      this.host.register(loaded);
    } catch (error) {
      this.broken = true;
      this.restoreProxies();
      this.host.fail("register", error);
      return false;
    }
    this.loaded = true;
    return true;
  }

  private addProxy(id: string): void {
    const proxy = this.host.registerCommand(id, async (...args: unknown[]) => {
      if (!(await this.ensureLoaded())) return undefined;
      return this.host.execute(id, args);
    });
    this.proxies.set(id, proxy);
  }

  private disposeProxies(): void {
    for (const proxy of this.proxies.values()) proxy.dispose();
    this.proxies.clear();
  }

  /** After a registration that threw part-way: put back a proxy for each id the
   *  registration did not get to, so the user sees the failure and not "command
   *  not found". An id the registration did register stays as it registered it. */
  private restoreProxies(): void {
    for (const id of this.commands) {
      try {
        this.addProxy(id);
      } catch {
        // taken: the real command is live
      }
    }
  }
}

const STAGE_TEXT: Record<LazyStage, string> = {
  load: "could not load",
  register: "could not start",
};

/** The message for a failure to load or start a feature; it names what to do next. */
export function lazyFailureMessage(feature: string, stage: LazyStage, error: unknown): string {
  const reason = error instanceof Error ? error.message : String(error);
  const next = stage === "load" ? "Reload the window, or reinstall the extension, and try again." : "Reload the window to try again.";
  return `Bynk: ${STAGE_TEXT[stage]} the ${feature} feature: ${reason}. ${next}`;
}

/** What the chat answers when its handler's bundle could not be loaded (the error message says why). */
export function chatUnavailableAnswer(): { markdown: string; errorDetails: { message: string } } {
  const message = "Bynk: the chat participant could not be loaded; see the error message.";
  return { markdown: `${message}\n`, errorDetails: { message } };
}

/** What a language model tool answers when its body could not be loaded (the error message says why). */
export function lmToolUnavailableText(tool: string): string {
  return `The Bynk tool \`${tool}\` could not be loaded; see the error message in VS Code. Reload the window to try again.\n`;
}
