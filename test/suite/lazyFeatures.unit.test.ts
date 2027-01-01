// #326: loading a feature on first use. The rules of `lazyFeatureCore.ts`, and
// the lists a lazy feature's stub keeps against the source they stand for.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { LAZY_COMMANDS } from "../../src/lazyCommands";
import { projectRoutes, setRouteProvider, setScenarioLoader } from "../../src/routeProvider";
import { type Disposable, LazyFeature, chatUnavailableAnswer, lmToolUnavailableText, type LazyHost, type LazyStage, lazyFailureMessage } from "../../src/lazyFeatureCore";

/** A command registry like VS Code's: a second registration of an id throws. */
class Registry {
  readonly live = new Map<string, (...args: unknown[]) => unknown>();
  register(id: string, run: (...args: unknown[]) => unknown): Disposable {
    if (this.live.has(id)) throw new Error(`command '${id}' already exists`);
    this.live.set(id, run);
    return { dispose: () => void this.live.delete(id) };
  }
  call(id: string, ...args: unknown[]): unknown {
    const run = this.live.get(id);
    if (!run) throw new Error(`command '${id}' not found`);
    return run(...args);
  }
}

interface Setup {
  feature: LazyFeature;
  registry: Registry;
  log: string[];
  failures: { stage: LazyStage; error: unknown }[];
  loads: () => number;
  registers: () => number;
}

function setup(opts: {
  commands?: string[];
  load?: () => unknown | Promise<unknown>;
  /** What the real registration does, given the registry. */
  register?: (registry: Registry, log: string[]) => void;
}): Setup {
  const registry = new Registry();
  const log: string[] = [];
  const failures: { stage: LazyStage; error: unknown }[] = [];
  let loads = 0;
  let registers = 0;
  const commands = opts.commands ?? ["x.one", "x.two"];
  const host: LazyHost = {
    registerCommand: (id, run) => registry.register(id, run),
    load: () => {
      loads++;
      return opts.load ? opts.load() : {};
    },
    register: () => {
      registers++;
      if (opts.register) opts.register(registry, log);
      else for (const id of commands) registry.register(id, (...args) => `real ${id}(${args.join(",")})`);
    },
    execute: (id, args) => registry.call(id, ...args),
    fail: (stage, error) => failures.push({ stage, error }),
  };
  const feature = new LazyFeature("x", commands, host);
  feature.start();
  return { feature, registry, log, failures, loads: () => loads, registers: () => registers };
}

describe("LazyFeature (#326)", () => {
  it("registers a proxy per command and loads nothing until one is used", () => {
    const s = setup({});
    assert.deepStrictEqual([...s.registry.live.keys()], ["x.one", "x.two"]);
    assert.strictEqual(s.loads(), 0);
    assert.strictEqual(s.feature.isLoaded, false);
  });

  it("loads on the first call, replays it, and returns the replayed command's result", async () => {
    const s = setup({});
    assert.strictEqual(await s.registry.call("x.one", "a", 2), "real x.one(a,2)");
    assert.strictEqual(s.loads(), 1);
    assert.strictEqual(s.registers(), 1);
    assert.strictEqual(s.feature.isLoaded, true);
    // The proxies are gone: the next call reaches the real command directly.
    assert.strictEqual(s.registry.call("x.two"), "real x.two()");
    assert.strictEqual(s.loads(), 1);
  });

  it("returns an object result as it came (a command whose caller reads the value)", async () => {
    const diff = { added: ["a"] };
    const s = setup({ register: (r) => void ["x.one", "x.two"].forEach((id) => r.register(id, () => diff)) });
    assert.strictEqual(await s.registry.call("x.one"), diff);
  });

  it("loads once however many triggers arrive while it loads", async () => {
    let release: (v: unknown) => void = () => undefined;
    const s = setup({ load: () => new Promise((resolve) => (release = resolve)) });
    const first = s.registry.call("x.one", 1) as Promise<unknown>;
    const second = s.registry.call("x.two", 2) as Promise<unknown>;
    const third = s.feature.ensureLoaded();
    release({});
    assert.deepStrictEqual(await Promise.all([first, second, third]), ["real x.one(1)", "real x.two(2)", true]);
    assert.strictEqual(s.loads(), 1);
    assert.strictEqual(s.registers(), 1);
  });

  it("disposes the proxies before the real registration runs, so no id clashes", async () => {
    const seen: string[][] = [];
    const s = setup({ register: (r) => { seen.push([...r.live.keys()]); r.register("x.one", () => "ok"); r.register("x.two", () => "ok"); } });
    await s.feature.ensureLoaded();
    assert.deepStrictEqual(seen, [[]]);
    assert.deepStrictEqual(s.failures, []);
  });

  it("keeps the proxies when the bundle cannot be loaded, reports it, and retries on the next trigger", async () => {
    let broken = true;
    const s = setup({ load: () => { if (broken) throw new Error("Cannot find module 'out/features/x.js'"); return {}; } });
    assert.strictEqual(await s.registry.call("x.one"), undefined);
    assert.strictEqual(s.failures.length, 1);
    assert.strictEqual(s.failures[0].stage, "load");
    assert.match(String((s.failures[0].error as Error).message), /Cannot find module/);
    assert.deepStrictEqual([...s.registry.live.keys()], ["x.one", "x.two"], "the proxies stay");
    assert.strictEqual(s.feature.isLoaded, false);
    broken = false;
    assert.strictEqual(await s.registry.call("x.two", 7), "real x.two(7)");
    assert.strictEqual(s.loads(), 2);
    assert.strictEqual(s.failures.length, 1);
  });

  it("reports an asynchronous load failure the same way", async () => {
    const s = setup({ load: () => Promise.reject(new Error("disk")) });
    assert.strictEqual(await s.feature.ensureLoaded(), false);
    assert.strictEqual(s.failures[0].stage, "load");
  });

  it("puts the proxies back for ids a failed registration did not reach, and reports every later trigger", async () => {
    const s = setup({
      register: (r) => {
        r.register("x.one", () => "real one");
        throw new Error("boom");
      },
    });
    assert.strictEqual(await s.registry.call("x.two"), undefined);
    assert.strictEqual(s.failures.length, 1);
    assert.strictEqual(s.failures[0].stage, "register");
    // x.one is the real one; x.two is a proxy again, not "command not found".
    assert.strictEqual(s.registry.call("x.one"), "real one");
    assert.ok(s.registry.live.has("x.two"));
    // Not registered a second time (it would clash with x.one), and not silent.
    assert.strictEqual(await s.registry.call("x.two"), undefined);
    assert.strictEqual(s.registers(), 1);
    assert.strictEqual(s.failures.length, 2);
    assert.strictEqual(s.feature.isLoaded, false);
  });

  it("start's disposable removes the proxies still in place", () => {
    const registry = new Registry();
    const feature = new LazyFeature("x", ["x.one"], {
      registerCommand: (id, run) => registry.register(id, run),
      load: () => ({}),
      register: () => undefined,
      execute: () => undefined,
      fail: () => undefined,
    });
    feature.start().dispose();
    assert.strictEqual(registry.live.size, 0);
  });
});

describe("lazyFailureMessage (#326)", () => {
  it("names the feature, the reason and what to do", () => {
    const m = lazyFailureMessage("notebook", "load", new Error("Cannot find module"));
    assert.match(m, /could not load the notebook feature: Cannot find module/);
    assert.match(m, /Reload the window, or reinstall/);
    assert.match(lazyFailureMessage("notebook", "register", "oops"), /could not start the notebook feature: oops/);
  });
});

describe("the lazy features' stubs match their source (#326)", () => {
  const root = path.resolve(__dirname, "../../..");
  const read = (file: string): string => fs.readFileSync(path.join(root, file), "utf8");
  /** The modules whose `register…` registers each feature's commands. */
  const SOURCES: Record<keyof typeof LAZY_COMMANDS, string[]> = {
    approvals: ["src/approveRequirements.ts"],
    chatParticipant: ["src/chatParticipant.ts"],
    deploy: ["src/deployBody.ts", "src/deploy.ts", "src/environmentsView.ts", "src/migrationsView.ts", "src/workerSizesMeasure.ts"],
    debug: ["src/debug.ts"],
    dependencies: ["src/dependencies.ts"],
    devServer: ["src/devServer.ts"],
    doctor: ["src/doctor.ts"],
    edgeCases: ["src/edgeCases.ts"],
    // The command's id is a constant in the shell, which also holds the document provider.
    emittedOutput: ["src/emittedOutput.ts", "src/emittedOutputShell.ts"],
    faults: ["src/faults.ts"],
    fileDecorations: ["src/fileDecorations.ts"],
    lmTools: ["src/lmTools.ts"],
    renameContract: ["src/renameContract.ts"],
    livePanels: ["src/sendRequest.ts", "src/agentStateView.ts"],
    modelDiff: ["src/modelDiff.ts"],
    openapi: ["src/openapi.ts"],
    platformLimits: ["src/platformLimits.ts"],
    productionWatch: ["src/tailHub.ts"],
    refinedExplorer: ["src/refinedExplorer.ts", "src/refinedExplorerShell.ts"],
    projectTree: ["src/projectTree.ts"],
    queryImpact: ["src/queryView.ts", "src/impactView.ts"],
    revert: ["src/revert.ts"],
    deploymentDiagram: ["src/deploymentDiagram.ts"],
    notebook: ["src/notebook.ts", "src/notebookPromote.ts"],
    scenario: ["src/scenario.ts"],
    testing: ["src/testingBody.ts"],
  };
  /** The ids a module registers: a string literal, or a constant of the module's own naming one. */
  const registered = (files: string[]): string[] =>
    files
      .flatMap((f) => {
        const text = read(f);
        return [...text.matchAll(/(?:registerLocalCommand|registerCommand)\(\s*(?:"([^"]+)"|([A-Z_]+)\b)/g)].map((m) => {
          if (m[1]) return m[1];
          // The constant may live in the feature's eager shell (`refinedExplorerShell.ts`).
          const constant = [text, ...files.map(read)].map((t) => new RegExp(`const ${m[2]} = "([^"]+)"`).exec(t)).find(Boolean);
          assert.ok(constant, `${m[2]} is a constant in ${f}`);
          return constant[1];
        });
      })
      .sort();

  for (const [name, files] of Object.entries(SOURCES)) {
    it(`${name}: a proxy for exactly the commands its registration registers`, () => {
      assert.deepStrictEqual([...LAZY_COMMANDS[name as keyof typeof LAZY_COMMANDS]].sort(), registered(files));
    });
  }

  it("every public lazy command is a contributed command, so its title and menus stay eager", () => {
    const manifest = JSON.parse(read("package.json")) as { contributes: { commands: { command: string }[] } };
    const contributed = new Set(manifest.contributes.commands.map((c) => c.command));
    // Registered for another feature's use (a diagram's link, the status bar item), never contributed: they were not before the split.
    const internal = new Set(["bynk.production.openSampling", "bynk.production.menu", "bynk.runTestCase", "bynk.debugTestCase", "bynk.logLines"]);
    for (const id of Object.values(LAZY_COMMANDS).flat()) {
      if (id.startsWith("bynk._")) continue;
      if (internal.has(id)) assert.ok(!contributed.has(id), `${id} is contributed now: drop it from the internal list`);
      else assert.ok(contributed.has(id), `${id} is not in package.json`);
    }
  });

  it("the build's feature list is the stubs' list, and each entry is the module that registers", () => {
    const text = read("scripts/lazy-features.mjs");
    const entries = [...text.matchAll(/name:\s*"([^"]+)",\s*entry:\s*"([^"]+)"/g)].map((m) => ({ name: m[1], entry: m[2] }));
    assert.deepStrictEqual(entries.map((f) => f.name).sort(), Object.keys(LAZY_COMMANDS).sort());
    // An entry registers the feature itself, or is a thin module that calls the registrations (`livePanelsBody.ts`).
    const THIN_ENTRIES: Record<string, string> = { livePanels: "src/livePanelsBody.ts", queryImpact: "src/queryImpactBody.ts" };
    for (const f of entries) {
      assert.ok(SOURCES[f.name as keyof typeof SOURCES].includes(f.entry) || THIN_ENTRIES[f.name] === f.entry, `${f.entry} registers ${f.name}`);
    }
  });
});

describe("projectRoutes loads the scenario feature first (#326)", () => {
  const root = {} as never;
  const set = { routes: [], handlers: [], complete: true };

  afterEach(() => {
    setRouteProvider(undefined);
    setScenarioLoader(undefined);
  });

  it("asks the loader when nothing has installed a provider, then uses the provider it installed", async () => {
    let loads = 0;
    setScenarioLoader(async () => {
      loads++;
      setRouteProvider(async () => set);
      return true;
    });
    assert.strictEqual(await projectRoutes(root), set);
    assert.strictEqual(await projectRoutes(root), set);
    assert.strictEqual(loads, 1, "the provider is there after the first load");
  });

  it("is incomplete, not wrong, when the feature cannot load", async () => {
    setScenarioLoader(async () => false);
    assert.deepStrictEqual(await projectRoutes(root), { routes: [], handlers: [], complete: false });
  });
});

describe("the chat participant's failure answer (#326)", () => {
  it("says in the chat that it could not load, and sets the error details the chat shows", () => {
    const answer = chatUnavailableAnswer();
    assert.match(answer.markdown, /could not be loaded/);
    assert.ok(answer.markdown.endsWith("\n"));
    assert.strictEqual(answer.errorDetails.message, answer.markdown.trim());
  });
});

describe("a language model tool whose body could not load (#333, slice 7)", () => {
  it("answers with a result that names the tool and says what to do, in text an agent can relay", () => {
    const text = lmToolUnavailableText("bynk_check");
    assert.match(text, /`bynk_check` could not be loaded/);
    assert.match(text, /error message in VS Code/);
    assert.match(text, /Reload the window/);
  });
});
