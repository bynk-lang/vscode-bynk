// #267 (slice 4 of #219): the page's messages and their guards, the reveal table,
// the remembered environment, the Mermaid export, the SVG export and the page's
// interaction (click, keyboard order, the secrets toggle, the dropdown).

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { parseDeployPlan } from "../../src/deployPlan";
import { buildDeploymentModel, type DeploymentModel } from "../../src/deploymentCore";
import { knownFrom, pageAction, type DeploymentPayload, type KnownToPage } from "../../src/deploymentDiagramCore";
import { bindingId, chooseEnvironment, contextId, environmentChoices, pageMayAct, revealTable, triggerId } from "../../src/deploymentRevealCore";
import { deploymentMermaid, mermaidText } from "../../src/diagram/deployment/mermaid";
import { toDiagram } from "../../src/diagram/deployment/ir";
import { drawDeployment } from "../../src/diagram/deployment/draw";
import { layoutDeployment } from "../../src/diagram/deployment/layout";
import {
  ARCHITECTURE_EXPORT,
  COMPONENT_EXPORT,
  DEPLOYMENT_EXPORT,
  exportSvg,
  SEQUENCE_EXPORT,
  STATE_EXPORT,
  TIMING_EXPORT,
} from "../../src/diagram/export";
import { fixedMeasurer } from "../../src/diagram/measure";
import { DIAGRAM_CSS } from "../../src/diagram/style";
import type { ArchModel } from "../../src/webview/architectureTypes";
import { HOSTILE, setupDom } from "./domHarness";

const FIX = path.resolve(__dirname, "../../../test/fixtures");
const FULL = fs.readFileSync(path.join(FIX, "deploy-plan-v0884.json"), "utf8");
const modelOf = (): DeploymentModel => buildDeploymentModel(parseDeployPlan(FULL));
const range = { start: { line: 1, character: 0 }, end: { line: 1, character: 5 } };
const loc = (file: string) => ({ uri: `file:///w/${file}.bynk`, range });
const node = (name: string, extra: Partial<ArchModel["nodes"][number]> = {}): ArchModel["nodes"][number] => ({
  name,
  kind: "context" as never,
  loc: loc(name),
  capabilities: [],
  providers: [],
  services: [],
  agents: [],
  ...extra,
});
const known = (revealable: string[] = ["core-staging#c0"]): KnownToPage => ({
  environments: ["default", "staging"],
  revealable: new Set(revealable),
});

describe("pageAction: the messages slice 4 adds (#267)", () => {
  it("selectEnvironment accepts only a valid name the host listed", () => {
    assert.deepStrictEqual(pageAction({ type: "selectEnvironment", name: "staging" }, known()), { kind: "selectEnvironment", name: "staging" });
    for (const name of ["production", "--yes", "-x", "", " staging", "stag ing", "staging\n--yes", "x".repeat(300), 5, null, undefined, {}, ["staging"]]) {
      assert.strictEqual(pageAction({ type: "selectEnvironment", name }, known()), undefined, JSON.stringify(name));
    }
    assert.strictEqual(pageAction({ type: "selectEnvironment", name: "staging" }), undefined, "no list held: nothing is accepted");
  });

  it("a listed name that is not a valid environment name is still refused", () => {
    const k: KnownToPage = { environments: ["--yes", "ok"], revealable: new Set() };
    assert.strictEqual(pageAction({ type: "selectEnvironment", name: "--yes" }, k), undefined);
    assert.deepStrictEqual(pageAction({ type: "selectEnvironment", name: "ok" }, k), { kind: "selectEnvironment", name: "ok" });
  });

  it("reveal accepts only an id the host sent, and ignores any location on it", () => {
    assert.deepStrictEqual(pageAction({ type: "reveal", id: "core-staging#c0" }, known()), { kind: "reveal", id: "core-staging#c0" });
    const withPath = pageAction({ type: "reveal", id: "core-staging#c0", uri: "file:///etc/passwd", range, path: "/etc/passwd" }, known());
    assert.deepStrictEqual(withPath, { kind: "reveal", id: "core-staging#c0" }, "the action carries the id and nothing else");
    for (const id of ["core-staging#c9", "core-staging#b0", "", "x".repeat(300), "file:///etc/passwd", "command:workbench.action.reloadWindow", 5, null, undefined, {}, ["core-staging#c0"]]) {
      assert.strictEqual(pageAction({ type: "reveal", id }, known()), undefined, JSON.stringify(id));
    }
    assert.strictEqual(pageAction({ type: "reveal", uri: "file:///etc/passwd", range }, known()), undefined, "a path from the page is not an id");
    assert.strictEqual(pageAction({ type: "reveal", id: "core-staging#c0" }, { environments: [], revealable: new Set() }), undefined, "an inert id");
    assert.strictEqual(pageAction({ type: "reveal", id: "core-staging#c0" }), undefined);
  });

  it("copyText and saveFile pass the shared guards or are dropped", () => {
    assert.deepStrictEqual(pageAction({ type: "copyText", text: "flowchart LR" }), { kind: "shared" });
    assert.strictEqual(pageAction({ type: "copyText", text: "x".repeat(1_000_001) }), undefined);
    assert.strictEqual(pageAction({ type: "copyText", text: 5 }), undefined);
    assert.deepStrictEqual(pageAction({ type: "saveFile", format: "svg", name: "d", data: "<svg/>" }), { kind: "shared" });
    assert.deepStrictEqual(pageAction({ type: "saveFile", format: "png", name: "d", data: "aGk=" }), { kind: "shared" });
    for (const m of [
      { type: "saveFile", format: "svg", name: "d", data: "<html>" },
      { type: "saveFile", format: "png", name: "d", data: "not base64!" },
      { type: "saveFile", format: "exe", name: "d", data: "<svg/>" },
      { type: "saveFile", format: "svg", name: "x".repeat(500), data: "<svg/>" },
      { type: "saveFile", format: "svg", name: "d", data: "" },
      { type: "saveFile", format: "svg", name: 5, data: "<svg/>" },
    ]) {
      assert.strictEqual(pageAction(m), undefined, JSON.stringify(m));
    }
  });

  it("pickEnvironment takes no payload: any field on it is ignored, and the host does the asking", () => {
    assert.deepStrictEqual(pageAction({ type: "pickEnvironment" }), { kind: "pickEnvironment" });
    assert.deepStrictEqual(pageAction({ type: "pickEnvironment", name: "--yes", environment: "prod", uri: "file:///etc/passwd" }), { kind: "pickEnvironment" });
    assert.strictEqual(pageAction({ type: "PickEnvironment" }), undefined);
  });

  it("the host acts on a request that runs something only when trusted, with a target, on a local folder", () => {
    assert.strictEqual(pageMayAct({ trusted: true, hasTarget: true, local: true }), true);
    assert.strictEqual(pageMayAct({ trusted: false, hasTarget: true, local: true }), false, "untrusted");
    assert.strictEqual(pageMayAct({ trusted: true, hasTarget: false, local: true }), false, "no target");
    assert.strictEqual(pageMayAct({ trusted: true, hasTarget: true, local: false }), false, "a virtual folder");
  });

  it("still drops what is not for this page: highlight, openComponent, action", () => {
    for (const m of [
      { type: "highlight", uri: "file:///w/a.bynk", range: null },
      { type: "openComponent", uri: "file:///w/a.bynk" },
      { type: "openSequence", uri: "file:///w/a.bynk", range },
      { type: "action", action: "revert", environment: "staging", worker: "core" },
      { type: "showSecrets", on: true },
    ]) {
      assert.strictEqual(pageAction(m, known()), undefined, JSON.stringify(m));
    }
  });
});

describe("what the page may name is what the host sent (#267)", () => {
  const sent = (extra: Partial<DeploymentPayload>): DeploymentPayload => ({ environment: "staging", refusals: [], warnings: [], ...extra });

  it("with no ledger the dropdown offers default and the one on show, and both are accepted", () => {
    const environments = environmentChoices([], "staging");
    assert.deepStrictEqual(environments, ["default", "staging"]);
    const k = knownFrom(sent({ environments }));
    assert.deepStrictEqual(pageAction({ type: "selectEnvironment", name: "default" }, k), { kind: "selectEnvironment", name: "default" });
    assert.deepStrictEqual(pageAction({ type: "selectEnvironment", name: "staging" }, k), { kind: "selectEnvironment", name: "staging" });
    assert.strictEqual(pageAction({ type: "selectEnvironment", name: "production" }, k), undefined);
  });

  it("nothing sent means nothing accepted", () => {
    const k = knownFrom(undefined);
    assert.strictEqual(pageAction({ type: "selectEnvironment", name: "default" }, k), undefined);
    assert.strictEqual(pageAction({ type: "reveal", id: "a#c0" }, k), undefined);
    assert.strictEqual(pageAction({ type: "selectEnvironment", name: "default" }, knownFrom(sent({}))), undefined);
  });

  it("an id maps to the context of the model actually sent, whatever order another model had", () => {
    const plan = modelOf();
    const w = plan.workers[0];
    const skeleton: DeploymentModel = { ...plan, source: "skeleton", workers: [{ ...w, contexts: [...w.contexts].reverse() }, ...plan.workers.slice(1)] };
    const arch: ArchModel = { nodes: w.contexts.map((c) => node(c)), edges: [] };
    const fromPlan = revealTable(plan, arch).get(contextId(w.id, 0));
    const fromSkeleton = revealTable(skeleton, arch).get(contextId(w.id, 0));
    assert.deepStrictEqual(fromPlan, loc(w.contexts[0]));
    assert.deepStrictEqual(fromSkeleton, loc(w.contexts[w.contexts.length - 1]), "the skeleton's #c0 is the skeleton's own first context");
    assert.notDeepStrictEqual(fromPlan, fromSkeleton);
    assert.strictEqual(revealTable(skeleton, null).size, 0, "no architecture model: nothing to open");
  });
});

describe("revealTable (#267)", () => {
  it("opens a context, a Durable Object binding with one agent, and a cron with one cron service", () => {
    const model = modelOf();
    const w = model.workers[0];
    const doIdx = w.bindings.findIndex((b) => b.kind === "do");
    const cronIdx = w.triggers.findIndex((t) => t.kind === "cron");
    const agentName = doIdx >= 0 ? w.bindings[doIdx].name : "Agent";
    const arch: ArchModel = {
      nodes: [
        node(w.contexts[0], {
          agents: [{ name: agentName, handlerCount: 1, loc: loc("agent") }],
          services: [{ name: "tick", handlerCount: 1, loc: loc("tick"), protocol: "cron" }],
        }),
      ],
      edges: [],
    };
    const t = revealTable(model, arch);
    assert.deepStrictEqual(t.get(contextId(w.id, 0)), loc(w.contexts[0]));
    if (doIdx >= 0) assert.deepStrictEqual(t.get(bindingId(w.id, doIdx)), loc("agent"));
    if (cronIdx >= 0) assert.deepStrictEqual(t.get(triggerId(w.id, cronIdx)), loc("tick"));
    // KV, queues, secrets, services, routes: no declaration to open, so inert.
    for (const [i, b] of w.bindings.entries()) {
      if (b.kind !== "do") assert.ok(!t.has(bindingId(w.id, i)), `${b.kind} ${b.name} is inert`);
    }
    for (const [i, tr] of w.triggers.entries()) {
      if (tr.kind !== "cron") assert.ok(!t.has(triggerId(w.id, i)), `${tr.kind} is inert`);
    }
  });

  it("an ambiguous or missing declaration is inert; no model means nothing is openable", () => {
    const model = modelOf();
    const w = model.workers[0];
    const two = node(w.contexts[0], {
      services: [
        { name: "a", handlerCount: 1, loc: loc("a"), protocol: "cron" },
        { name: "b", handlerCount: 1, loc: loc("b"), protocol: "cron" },
      ],
    });
    const t = revealTable(model, { nodes: [two], edges: [] });
    assert.ok(t.has(contextId(w.id, 0)));
    for (const [i, tr] of w.triggers.entries()) assert.ok(!t.has(triggerId(w.id, i)), `ambiguous cron ${tr.kind}`);
    assert.strictEqual(revealTable(model, null).size, 0);
    assert.strictEqual(revealTable(model, undefined).size, 0);
    assert.strictEqual(revealTable(model, { nodes: [], edges: [] }).size, 0, "a context the model lacks is inert");
    assert.strictEqual(revealTable(model, { nodes: "x" } as never).size, 0, "a malformed answer is inert");
  });
});

describe("the remembered environment (#267)", () => {
  it("uses a stored name that is still listed; asks when none is stored", () => {
    const listed = environmentChoices(["staging", "production"]);
    assert.deepStrictEqual(listed, ["default", "staging", "production"]);
    assert.deepStrictEqual(chooseEnvironment("staging", listed), { kind: "use", name: "staging" });
    assert.deepStrictEqual(chooseEnvironment(undefined, listed), { kind: "pick" });
  });

  it("a valid stored name that is no longer listed asks; only a stored non-name falls back to default", () => {
    const listed = environmentChoices(["staging"]);
    for (const stored of ["gone", "qa"]) assert.deepStrictEqual(chooseEnvironment(stored, listed), { kind: "pick" }, stored);
    for (const stored of ["--yes", "", " x", 5, null, {}, ["staging"]]) {
      assert.deepStrictEqual(chooseEnvironment(stored, listed), { kind: "use", name: "default" }, JSON.stringify(stored));
    }
  });

  it("the dropdown always names what is drawn, and drops invalid names", () => {
    assert.deepStrictEqual(environmentChoices([], "qa"), ["default", "qa"]);
    assert.deepStrictEqual(environmentChoices(["a", "--yes", "a b"], "a"), ["default", "a"]);
  });
});

describe("Mermaid labels for R2 and D1 (#269)", () => {
  it("reads as words, escaped like every other label", () => {
    const plan = parseDeployPlan(
      JSON.stringify({
        environment: "e",
        contexts: [{
          worker: "w", action: "deploy", contexts: ["a"], triggers: { crons: [], routes: [], custom_domains: [], queue_consumers: [] },
          r2: [{ binding: 'R2_"X"]', action: "create", bucket: "b" }],
          d1: [{ binding: "D1_X|Y", action: "reuse", database: "d" }],
        }],
      }),
    );
    const text = deploymentMermaid(buildDeploymentModel(plan));
    assert.ok(text.includes(`R2 bucket: R2_${mermaidText('"X"]')}`), text);
    assert.ok(text.includes(`D1 database: D1_X${mermaidText("|")}Y`), text);
    assert.ok(!text.includes('R2_"X"]'));
  });
});

describe("Copy as Mermaid (#267)", () => {
  it("is a flowchart with a subgraph per Worker, and no secrets by default", () => {
    const text = deploymentMermaid(modelOf());
    assert.ok(text.startsWith("flowchart LR\n"));
    assert.strictEqual((text.match(/^ {2}subgraph w\d+\[/gm) ?? []).length, modelOf().workers.length);
    assert.strictEqual((text.match(/^ {2}end$/gm) ?? []).length, modelOf().workers.length);
    const model = modelOf();
    const secrets = model.workers.flatMap((w) => w.bindings.filter((b) => b.kind === "secret").map((b) => b.name));
    assert.ok(secrets.length > 0, "the fixture has secrets");
    for (const s of secrets) assert.ok(!text.includes(mermaidText(s)), `${s} is absent`);
    assert.ok(!/Secret:/.test(text));
    const withSecrets = deploymentMermaid(model, { secrets: true });
    for (const s of secrets) assert.ok(withSecrets.includes(mermaidText(s)), `${s} is present when asked`);
  });

  it("matches the golden for the fixture", () => {
    assert.strictEqual(deploymentMermaid(modelOf()), fs.readFileSync(path.join(FIX, "deployment-diagram.mmd"), "utf8"));
  });

  it("escapes hostile names so no label can end its string or start a statement", () => {
    const names = ['"]; click x call alert(1)', "a|b", "line1\nline2\r\nend", "%% comment", "x:::cls", "<img src=x onerror=alert(1)>", "`tick`", "a\\b", HOSTILE];
    const model = modelOf();
    names.forEach((n, i) => {
      const w = model.workers[i % model.workers.length];
      w.id = `${n}${i}`;
      w.contexts[0] = n;
      if (w.bindings[0]) w.bindings[0].name = n;
      if (w.triggers[0]) w.triggers[0].text = n;
    });
    model.edges.forEach((e) => (e.label = names[0]));
    const text = deploymentMermaid(model, { secrets: true });
    const label = String.raw`"[^"\[\](){}|<>&\`\\]*"`;
    const allowed = [
      /^flowchart LR$/,
      new RegExp(String.raw`^ {2}subgraph w\d+\[${label}\]$`),
      /^ {2}end$/,
      new RegExp(String.raw`^ {4}w\d+[cbt]\d+(\[${label}\]|\(\[${label}\]\))$`),
      /^ {2}w\d+ --> w\d+$/,
      new RegExp(String.raw`^ {2}w\d+ -\.->\|${label}\| w\d+$`),
    ];
    for (const line of text.trimEnd().split("\n")) {
      assert.ok(allowed.some((re) => re.test(line)), `line is not strict Mermaid: ${JSON.stringify(line)}`);
    }
    assert.ok(!text.includes("<img"), "markup is encoded");
    assert.ok(!/\bclick\b.*\(/.test(text), "no click directive");
  });

  it("pins a queue edge, with a hostile label, and clips by code point", () => {
    const m = modelOf();
    m.edges = [{ from: m.workers[0].id, to: m.workers[1].id, kind: "queue", label: 'q"|x' }, { from: m.workers[0].id, to: m.workers[1].id, kind: "service", label: "" }];
    const lines = deploymentMermaid(m).split("\n");
    assert.ok(lines.includes('  w0 -.->|"queue q#34;#124;x"| w1'), "the queue edge, label escaped");
    assert.ok(lines.includes("  w0 --> w1"));
    const long = mermaidText("😀".repeat(400));
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(long), "no lone surrogate");
    assert.ok(Array.from(long).length <= 160);
  });

  it("an empty or unrelated edge draws nothing odd", () => {
    const m = modelOf();
    m.edges.push({ from: "nope", to: "nada", kind: "service", label: "" });
    assert.ok(!deploymentMermaid(m).includes("nope"));
  });
});

describe("SVG export (#267)", () => {
  const style = {
    css: DIAGRAM_CSS,
    lookup: (name: string) => (name === "--vscode-editor-background" ? "#112233" : "#abcdef"),
    fontFamily: "sans-serif",
  };
  let dom: ReturnType<typeof setupDom>;
  beforeEach(() => {
    dom = setupDom();
  });
  afterEach(() => dom.dispose());

  it("is standalone, with resolved theme colours and the deployment class", async () => {
    const scene = await layoutDeployment(toDiagram(modelOf()), fixedMeasurer());
    const drawing = drawDeployment(scene, { title: "t", fontFamily: "sans-serif" });
    const svg = exportSvg(drawing, style, DEPLOYMENT_EXPORT);
    assert.ok(svg.startsWith("<svg"));
    assert.match(svg, /class="bynk-diagram bynk-deploy"/);
    assert.match(svg, /data-drawing="deployment"/);
    assert.ok(!svg.includes("bynk-seq"));
    assert.strictEqual(svg.split('xmlns="http://www.w3.org/2000/svg"').length - 1, 1, "the namespace is declared once, on the root: the file opens on its own");
    assert.ok(!svg.includes("var("), "every theme variable is resolved");
    assert.ok(svg.includes("#112233"), "the editor background is painted");
    // The export parses back as XML: a round trip.
    const parsed = new dom.window.DOMParser().parseFromString(svg, "image/svg+xml");
    assert.strictEqual(parsed.getElementsByTagName("parsererror").length, 0, parsed.documentElement.textContent ?? "");
    assert.strictEqual(parsed.documentElement.getAttribute("class"), "bynk-diagram bynk-deploy");
    assert.strictEqual(parsed.querySelectorAll(".bynk-dnode").length, scene.workers.length);
  });

  it("takes its class from the caller: the sequence diagram's stays its own", async () => {
    const scene = await layoutDeployment(toDiagram(modelOf()), fixedMeasurer());
    const drawing = drawDeployment(scene, { title: "t", fontFamily: "sans-serif" });
    const svg = exportSvg(drawing, style, SEQUENCE_EXPORT);
    assert.match(svg, /class="bynk-diagram bynk-seq"/);
    assert.match(svg, /data-drawing="sequence"/);
    assert.strictEqual(svg.split('xmlns="http://www.w3.org/2000/svg"').length - 1, 1, "the sequence export declares the namespace too, once");
    assert.ok(/^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(svg), "on the root element");
  });

  it("gives each diagram page its own class and drawing type, never the sequence diagram's (#280)", async () => {
    const scene = await layoutDeployment(toDiagram(modelOf()), fixedMeasurer());
    const drawing = drawDeployment(scene, { title: "t", fontFamily: "sans-serif" });
    const cases: [string, typeof SEQUENCE_EXPORT, string, string][] = [
      ["architecture", ARCHITECTURE_EXPORT, "bynk-diagram bynk-struct", "architecture"],
      ["component", COMPONENT_EXPORT, "bynk-diagram bynk-struct", "component"],
      ["state", STATE_EXPORT, "bynk-diagram bynk-struct", "state"],
      ["timing", TIMING_EXPORT, "bynk-diagram bynk-timing", "timing"],
    ];
    for (const [name, kind, cls, type] of cases) {
      const svg = exportSvg(drawing, style, kind);
      assert.match(svg, new RegExp(`^<svg[^>]* class="${cls}"`), name);
      assert.ok(svg.includes(`data-drawing="${type}"`), name);
      assert.ok(!svg.includes("bynk-seq"), `${name} export carries no sequence class`);
      assert.ok(!svg.includes('data-drawing="sequence"'), name);
    }
    // Negative control: the sequence diagram keeps its own kind.
    const seq = exportSvg(drawing, style, SEQUENCE_EXPORT);
    assert.match(seq, /^<svg[^>]* class="bynk-diagram bynk-seq"/);
    assert.ok(seq.includes('data-drawing="sequence"'));
  });
});

describe("the page: click, keyboard, secrets, environment (#267)", () => {
  const until = async (cond: () => boolean, what: string): Promise<void> => {
    for (let i = 0; i < 300; i++) {
      if (cond()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  const payload = (extra: Partial<DeploymentPayload> = {}): DeploymentPayload => {
    const model = modelOf();
    return {
      environment: "staging",
      model,
      refusals: [],
      warnings: [],
      environments: ["default", "staging"],
      revealable: [contextId(model.workers[0].id, 0), contextId(model.workers[0].id, 1), contextId(model.workers[1].id, 0)],
      ...extra,
    };
  };
  const open = async (p: DeploymentPayload) => {
    const page = setupDom({ __BYNK_DEPLOYMENT__: { type: "deployment", payload: p, planning: false } });
    page.load("deployment");
    await until(() => page.root.querySelector(".bynk-dnode") !== null, "the drawing");
    return page;
  };

  it("only the elements the host listed are focusable, in document order; the rest are inert", async () => {
    const p = payload();
    const page = await open(p);
    try {
      const focusable = Array.from(page.root.querySelectorAll("[data-bynk-focusable]")).map((e) => e.getAttribute("data-bynk-ref"));
      assert.deepStrictEqual(focusable, p.revealable, "Worker by Worker, contexts in manifest order");
      assert.strictEqual(page.root.querySelectorAll('[data-bynk-focusable][tabindex="0"]').length, 1, "one stop in the tab order");
      for (const e of Array.from(page.root.querySelectorAll(".bynk-dchip, .bynk-dtrigger"))) {
        assert.ok(!e.hasAttribute("data-bynk-focusable") && !e.hasAttribute("tabindex"), "an element without a declaration is inert");
      }
      // The controls come first, in tab order: environment, Refresh, Show secrets, the toolbar, the diagram.
      const order = Array.from(page.root.querySelectorAll("select, button, input, [data-bynk-focusable]")).map(
        (e) => e.id || e.getAttribute("data-bynk-ref") || e.tagName,
      );
      assert.deepStrictEqual(order.slice(0, 3), ["bynk-deploy-environment", "bynk-deploy-refresh", "bynk-deploy-show-secrets"]);
      assert.ok(order.indexOf("bynk-save-svg") > 2 && order.indexOf("bynk-save-svg") < order.indexOf(p.revealable![0]));
    } finally {
      page.dispose();
    }
  });

  it("a click or Enter posts an id, never a path; an inert element posts nothing", async () => {
    const p = payload();
    const page = await open(p);
    try {
      const reveals = () => page.posted.filter((m) => (m as { type: string }).type === "reveal");
      const ctx = page.root.querySelector<SVGElement>(`[data-bynk-ref="${p.revealable![0]}"]`)!;
      ctx.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }));
      assert.deepStrictEqual(reveals(), [{ type: "reveal", id: p.revealable![0] }]);
      const next = page.root.querySelector<SVGElement>(`[data-bynk-ref="${p.revealable![1]}"]`)!;
      next.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      assert.deepStrictEqual(reveals().at(-1), { type: "reveal", id: p.revealable![1] });
      const before = reveals().length;
      page.root.querySelector(".bynk-dchip")!.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }));
      assert.strictEqual(reveals().length, before, "an inert chip posts nothing");
      for (const m of reveals()) assert.deepStrictEqual(Object.keys(m as object).sort(), ["id", "type"]);
    } finally {
      page.dispose();
    }
  });

  it("Other… posts a payload-free pickEnvironment and keeps the shown environment selected", async () => {
    const page = await open(payload());
    try {
      const select = page.root.querySelector<HTMLSelectElement>("#bynk-deploy-environment")!;
      const other = Array.from(select.options).find((o) => o.text === "Other…")!;
      assert.ok(other, "an Other… entry");
      select.value = other.value;
      select.dispatchEvent(new page.window.Event("change", { bubbles: true }));
      assert.deepStrictEqual(page.posted.filter((m) => (m as { type: string }).type === "pickEnvironment"), [{ type: "pickEnvironment" }]);
      assert.strictEqual(page.posted.filter((m) => (m as { type: string }).type === "selectEnvironment").length, 0);
      assert.strictEqual(select.value, "staging");
    } finally {
      page.dispose();
    }
  });

  it("Show secrets is page state only: names come and go, nothing is posted", async () => {
    const page = await open(payload());
    try {
      const secrets = () => page.root.querySelectorAll(".bynk-dchip--secret").length;
      assert.ok(secrets() > 0, "on by default");
      const posted = page.posted.length;
      const box = page.root.querySelector<HTMLInputElement>("#bynk-deploy-show-secrets")!;
      assert.ok(box.checked);
      box.checked = false;
      box.dispatchEvent(new page.window.Event("change", { bubbles: true }));
      await until(() => secrets() === 0, "the secrets to go");
      assert.strictEqual(page.posted.length, posted, "the toggle posts nothing");
    } finally {
      page.dispose();
    }
  });

  it("the dropdown posts only the name it picked, and only on a change", async () => {
    const page = await open(payload());
    try {
      const select = page.root.querySelector<HTMLSelectElement>("#bynk-deploy-environment")!;
      assert.strictEqual(select.value, "staging");
      select.value = "default";
      select.dispatchEvent(new page.window.Event("change", { bubbles: true }));
      assert.deepStrictEqual(page.posted.filter((m) => (m as { type: string }).type === "selectEnvironment"), [{ type: "selectEnvironment", name: "default" }]);
    } finally {
      page.dispose();
    }
  });

  it("Copy as Mermaid posts the text without secrets; Save posts through the shared message", async () => {
    const page = await open(payload());
    try {
      page.root.querySelector<HTMLButtonElement>("#bynk-copy-mermaid")!.click();
      const copy = page.posted.find((m) => (m as { type: string }).type === "copyText") as { text: string };
      assert.ok(copy.text.startsWith("flowchart LR"));
      assert.ok(!/Secret:/.test(copy.text));
      assert.strictEqual(pageAction(copy)?.kind, "shared");
      assert.ok(page.root.querySelector("#bynk-save-svg") && page.root.querySelector("#bynk-save-png"));
    } finally {
      page.dispose();
    }
  });
});
