// #2463: unit coverage for `lmRender` (src/lmRender.ts), the pure core of the
// language-model tools — each model as the compact Markdown an agent reads,
// with 1-based `path:line:col` locations, and the output cap.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import {
  capText,
  checkFailure,
  fmtLoc,
  renderArchitecture,
  renderDiagnostics,
  renderDocumentation,
  renderExplanation,
  renderSymbol,
  renderWireContract,
} from "../../src/lmRender";
import {
  bookSourceNote,
  bookSection,
  bookTier,
  bookUrl,
  firstSentence,
  pageUrl,
  renderBookSection,
  parseBook,
  renderBookSearch,
  searchBook,
} from "../../src/lmBook";
import type { ArchModel } from "../../src/webview/architectureTypes";
import type { DocModel } from "../../src/webview/docTypes";
import type { WcModel } from "../../src/webview/wireContractTypes";

/** Strip the fixtures' `file:///p/` root, as `asRelativePath` would. */
const rel = (uri: string) => uri.replace(/^file:\/\/\/p\//, "");

const range = (line: number, character: number) => ({
  start: { line, character },
  end: { line, character: character + 1 },
});

describe("lmRender", () => {
  it("formats a 0-based range as a 1-based path:line:col", () => {
    assert.strictEqual(fmtLoc("src/a.bynk", range(0, 0)), "src/a.bynk:1:1");
    assert.strictEqual(fmtLoc("src/a.bynk", range(4, 8)), "src/a.bynk:5:9");
  });

  describe("capText", () => {
    it("leaves short text alone", () => {
      assert.strictEqual(capText("one\ntwo\n", 100), "one\ntwo\n");
    });

    it("cuts long text at a line boundary and says how to narrow", () => {
      const text = Array.from({ length: 50 }, (_, i) => `line ${i}`).join("\n");
      const out = capText(text, 40, "Pass `file`.");
      assert.ok(out.startsWith("line 0\nline 1\n"), out);
      assert.ok(!out.includes("line 49"), out);
      assert.match(out, /…\(truncated: \d+ more characters\. Pass `file`\.\)$/);
    });
  });

  describe("checkFailure", () => {
    it("is silent for a clean run and for a run that reported diagnostics", () => {
      assert.strictEqual(checkFailure(0, 0, ""), undefined);
      assert.strictEqual(checkFailure(1, 3, "a.bynk:1:1: error[x]: y"), undefined);
    });

    it("never lets a failed run with nothing parsed read as clean", () => {
      const out = checkFailure(2, 0, "error: bynk.toml: expected `=`, found newline at line 3\n") ?? "";
      assert.ok(out.startsWith("`bynk check` exited with code 2 without reporting a diagnostic"), out);
      assert.ok(out.includes("did not pass"), out);
      assert.ok(out.includes("expected `=`, found newline"), out);
    });

    it("names a run stopped by a signal, and one that printed nothing", () => {
      assert.match(checkFailure(null, 0, "") ?? "", /was stopped by a signal .* It printed nothing\.\n$/);
    });

    it("keeps only the tail of long output", () => {
      const out = checkFailure(1, 0, `${"x".repeat(5_000)}END`, 100) ?? "";
      assert.ok(out.includes("…") && out.includes("END"), out);
      assert.ok(out.length < 400, `${out.length}`);
    });
  });

  it("renders an explanation with its Book link", () => {
    const out = renderExplanation({
      title: "bynk.resolve.unknown_type",
      markdown: "A type name was referenced that does not exist.\n",
      href: "https://bynk-lang.org/book/reference/types/",
    });
    assert.strictEqual(
      out,
      "# `bynk.resolve.unknown_type`\n\nA type name was referenced that does not exist.\n\n" +
        "Book: https://bynk-lang.org/book/reference/types/\n",
    );
  });

  describe("renderDiagnostics", () => {
    it("says when there is nothing", () => {
      assert.strictEqual(renderDiagnostics([], "in the workspace"), "No Bynk diagnostics in the workspace.\n");
    });

    it("lists errors before warnings, counts both, and points at the explain tool", () => {
      const out = renderDiagnostics(
        [
          { path: "src/b.bynk", line: 2, column: 1, severity: "warning", code: "bynk.given.unused_capability", message: "unused" },
          { path: "src/a.bynk", line: 3, column: 5, severity: "error", code: "bynk.resolve.unknown_type", message: "unknown type `Usr`" },
        ],
        "in the workspace",
      );
      const lines = out.split("\n");
      assert.strictEqual(lines[0], "1 error(s), 1 warning(s) in the workspace.");
      assert.strictEqual(lines[2], "- src/a.bynk:3:5 error[bynk.resolve.unknown_type]: unknown type `Usr`");
      assert.strictEqual(lines[3], "- src/b.bynk:2:1 warning[bynk.given.unused_capability]: unused");
      assert.ok(out.includes("`bynk_explain_diagnostic`"), out);
    });
  });

  it("renders documentation with each entry's kind, location and doc", () => {
    const model: DocModel = {
      unitName: "shop",
      unitKind: "context",
      unitDoc: "The shop.",
      unitLinks: [],
      unitRange: range(0, 0),
      entries: [
        { name: "Order", kind: "type", depth: 0, markdown: "```bynk\ntype Order = { id: String }\n```", links: [], documented: false, range: range(2, 5), uri: "file:///p/src/shop.bynk" },
        { name: "place", kind: "handler", depth: 1, markdown: "```bynk\non call place()\n```\n\nPlaces it. See [Order](#bynk-doc-link-0).", links: [{ kind: "entry", entry: 0 }], documented: true, range: range(6, 10), uri: "file:///p/src/shop.bynk" },
      ],
    };
    const out = renderDocumentation(model, rel);
    assert.ok(out.startsWith("# context `shop`\n\nThe shop.\n"), out);
    assert.ok(out.includes("## type `Order` (src/shop.bynk:3:6)"), out);
    assert.ok(out.includes("_(no doc comment)_"), out);
    assert.ok(out.includes("### handler `place` (src/shop.bynk:7:11)"), out);
    assert.ok(out.includes("Places it."), out);
    assert.ok(out.includes("See [Order]."), out);
    assert.ok(!out.includes("bynk-doc-link"), out);
  });

  it("renders the architecture fixture: units, members and consumes edges", () => {
    const fixture = path.resolve(__dirname, "../../../test/fixtures/architecture-model.json");
    const model = JSON.parse(fs.readFileSync(fixture, "utf8")) as ArchModel;
    const out = renderArchitecture(model, rel);
    assert.match(out, new RegExp(`^# Architecture: ${model.nodes.length} unit\\(s\\), ${model.edges.length} dependency edge\\(s\\)`));
    assert.ok(out.includes("## context `storefront` (src/storefront/web.bynk:1:9)"), out);
    assert.ok(out.includes("- service `checkout`: 2 handler(s) (src/storefront/web.bynk:6:9)"), out);
    assert.ok(out.includes("- agent `Cart`: 1 handler(s) (src/storefront/cart.bynk:3:7)"), out);
    assert.ok(out.includes("- capability `Kv` (from `bynk.cloudflare`)"), out);
    for (const e of model.edges) {
      assert.ok(out.includes(`- consumes \`${e.to}\``), `edge ${e.from} → ${e.to} in:\n${out}`);
    }
  });

  it("renders a wire contract: route, request, responses and boundary types", () => {
    const model: WcModel = {
      unit: "shop",
      service: "api",
      kind: { kind: "Http", method: "POST", path: "/orders" },
      range: range(9, 2),
      handlerLine: 9,
      envelope: { kind: "Bare", param: "body", shape: { kind: "Named", name: "NewOrder" } },
      contract: null,
      types: [
        {
          name: "NewOrder",
          codecSuffix: "NewOrder",
          provenance: { kind: "Owned" },
          body: {
            kind: "Record",
            fields: [
              { name: "qty", shape: { kind: "Named", name: "Qty" }, pathSegment: "qty", default: null },
              { name: "note", shape: { kind: "Base", base: "String", json: "String", guards: [], expected: { kind: "Json", json: "String" } }, pathSegment: "note", default: "\"\"" },
            ],
          },
          loc: { uri: "file:///p/src/shop.bynk", range: range(2, 5) },
        },
        {
          name: "Qty",
          codecSuffix: "Qty",
          provenance: { kind: "Consumed", ownerUnit: "units" },
          body: { kind: "Scalar", base: "Int", json: "Number", opaque: false, predicates: ["Positive"], baseGuards: ["Integral"], revalidation: "ViaConstructor" },
          loc: null,
        },
      ],
      instantiations: [],
      recursive: [],
      responses: [
        { status: 201, variant: "Created", origin: { kind: "DeclaredSuccess" } },
        { status: 400, variant: "BadRequest", origin: { kind: "BoundaryImplicit", why: "the body failed validation" } },
      ],
      noCrossContext: null,
    };
    const out = renderWireContract(model, "file:///p/src/shop.bynk", rel);
    assert.ok(out.startsWith("# `shop` · service `api` · POST /orders (src/shop.bynk:10:3)\n"), out);
    assert.ok(out.includes("Request: `body: NewOrder`."), out);
    assert.ok(out.includes("- 201 `Created` (declared success)"), out);
    assert.ok(out.includes("- 400 `BadRequest` (added by the boundary: the body failed validation)"), out);
    assert.ok(out.includes("- `NewOrder` (src/shop.bynk:3:6): record\n  - `qty`: Qty\n  - `note`: String = \"\""), out);
    assert.ok(out.includes("- `Qty`, from `units`: Int where Positive, sent as JSON number"), out);
  });

  describe("renderSymbol", () => {
    it("joins hovers and lists definitions", () => {
      const out = renderSymbol("src/a.bynk:3:5", ["```bynk\ntype Qty = Int\n```"], ["src/a.bynk:1"]);
      assert.strictEqual(out, "# Symbol at src/a.bynk:3:5\n\n```bynk\ntype Qty = Int\n```\n\nDefined at: src/a.bynk:1\n");
    });

    it("says when nothing is known", () => {
      assert.match(renderSymbol("src/a.bynk:1:1", [], []), /^Nothing is known at src\/a\.bynk:1:1/);
    });
  });

  describe("Book search", () => {
    const rule = "# " + "─".repeat(60);
    const page = (source: string, body: string) => `${rule}\n# Source: book/${source}\n${rule}\n\n${body}\n`;
    const bundle =
      "Bynk Book v0.406.0\n\n# Bynk — Full Documentation\n\nintro\n\n" +
      page(
        "reference/types.md",
        "# Types\n\nEvery value has a type.\n\n## Refined types\n\nA refined type adds a `where` predicate.\n\n" +
          "```bynk\n# not a heading\ntype Qty = Int where Positive\n```\n\n## Aliases\n\nA name for a type.",
      ) +
      "\n" +
      page("guides/agents/index.md", "# Agents\n\nAn agent holds state per key.\n\n## Handlers\n\nHandlers mutate state.") +
      "\n" +
      page("index.md", "# The Bynk Book\n\nWelcome.");
    const book = parseBook(bundle);

    it("maps a source page to its hosted URL", () => {
      assert.strictEqual(bookUrl("reference/types.md"), "https://bynk-lang.org/book/reference/types/");
      assert.strictEqual(bookUrl("guides/agents/index.mdx"), "https://bynk-lang.org/book/guides/agents/");
      assert.strictEqual(bookUrl("index.md"), "https://bynk-lang.org/book/");
    });

    it("splits pages into sections by heading, leaving code fences whole", () => {
      assert.strictEqual(book.version, "0.406.0");
      const trails = book.sections.map((s) => s.trail.join(" > "));
      assert.deepStrictEqual(trails, [
        "Types",
        "Types > Refined types",
        "Types > Aliases",
        "Agents",
        "Agents > Handlers",
        "The Bynk Book",
      ]);
      const refined = book.sections[1];
      assert.ok(refined.text.includes("# not a heading"), refined.text);
      assert.strictEqual(refined.url, "https://bynk-lang.org/book/reference/types/");
    });

    it("nests a skipped heading level under what is open", () => {
      const b = parseBook(page("a.md", "# A\n\ntop\n\n### C\n\nc\n\n#### E\n\ne\n\n### F\n\nf"));
      assert.deepStrictEqual(
        b.sections.map((x) => x.trail.join(" > ")),
        ["A", "A > C", "A > C > E", "A > F"],
      );
    });

    it("reads the version of a hosted Book from its description", () => {
      assert.strictEqual(parseBook("It is pre-1.0 (currently v0.406).\n").version, "0.406");
    });

    it("ranks a heading match above a body mention", () => {
      const hits = searchBook(book, "refined types");
      assert.strictEqual(hits[0].trail.join(" > "), "Types > Refined types");
    });

    it("prefers a section holding every word", () => {
      const hits = searchBook(book, "agent handlers");
      assert.strictEqual(hits[0].trail.join(" > "), "Agents > Handlers");
    });

    it("finds nothing for words the Book lacks, or an empty query", () => {
      assert.deepStrictEqual(searchBook(book, "zebra"), []);
      assert.deepStrictEqual(searchBook(book, "  "), []);
    });

    it("labels an installed-toolchain result with the Book version", () => {
      const out = renderBookSearch(book, "refined types", {
        kind: "installed",
        bookVersion: "0.406.0",
        installedVersion: "0.406.0",
      });
      assert.ok(out.startsWith('# Bynk Book: '), out);
      assert.ok(out.includes("Source: the Bynk Book v0.406.0, from the installed toolchain."), out);
      assert.ok(out.includes("**1. Types › Refined types** — https://bynk-lang.org/book/reference/types/"), out);
      assert.ok(out.includes("A refined type adds a `where` predicate."), out);
    });

    it("warns when the hosted Book may not match the installed toolchain", () => {
      const note = bookSourceNote({ kind: "hosted", bookVersion: "0.406", installedVersion: "0.390.1" });
      assert.ok(note.includes("v0.406 from https://bynk-lang.org/llms-full.txt"), note);
      assert.ok(note.includes("installed toolchain is v0.390.1"), note);
      const same = bookSourceNote({ kind: "hosted", bookVersion: "0.406", installedVersion: "0.406.2" });
      assert.ok(!same.includes("may describe features"), same);
      assert.ok(bookSourceNote({ kind: "hosted", bookVersion: undefined, installedVersion: undefined }).includes("unknown"));
    });

    it("says when nothing matches, still naming the version", () => {
      const out = renderBookSearch(book, "zebra", { kind: "installed", bookVersion: "0.406.0", installedVersion: "0.406.0" });
      assert.ok(out.startsWith('# Bynk Book: no match for "zebra"'), out);
      assert.ok(out.includes("v0.406.0"), out);
    });

    it("cuts a long section near the match and closes a cut code fence", () => {
      const long = parseBook(page("a.md", `# A\n\n## Big\n\n${"filler line\n".repeat(400)}\nneedle here\n\n\`\`\`bynk\n${"x\n".repeat(900)}\`\`\`\n`));
      const out = renderBookSearch(long, "needle", { kind: "installed", bookVersion: "0.1.0", installedVersion: "0.1.0" }, 300);
      assert.ok(out.includes("needle here"), out);
      assert.ok(out.length < 1_200, `${out.length}`);
      assert.strictEqual((out.match(/^```/gm) ?? []).length % 2, 0, out);
    });
  });

  // #299: S1's rules (bynk-lang/bynk#5001), applied to the hosted Book.
  describe("bynk_search_book: S1 (#299)", () => {
    const rule = "# " + "─".repeat(70);
    const page = (source: string, body: string) => `${rule}\n# Source: ${source}\n${rule}\n\n${body}\n`;
    const bundle =
      "Bynk Book v0.908.11\n\n" +
      page("book/guides/agents/index.md", "# Agents\n\nAn agent holds state per key. Erase it with erase.\n\n## Erasing an instance\n\nUse erase to delete the instance.\n\n### Notes\n\nA note.\n\n### Notes\n\nAnother note.") +
      page("by-example/recipes/erase.md", "# Erase an agent\n\nHere is how to erase an agent instance.") +
      page("reference/spec/agents.md", "# §7 Agents\n\nThe erase operation erases an agent instance.") +
      page("reference/diagnostics/index.md", "# Diagnostics\n\nErase diagnostics.") +
      page("reference/releases/v0-900.md", "# v0.900\n\n## Changes\n\nerase erase erase erase erase erase arrived.") +
      page("reference/agents.md", "# Agents\n\n## Erasing an instance {#erase}\n\n`self.erase()` deletes state.\n\n## Empty\n\n### Child\n\nUnder an empty heading.");
    const book = parseBook(bundle);
    const source = { kind: "installed", bookVersion: "0.908.11", installedVersion: "0.908.11" } as const;

    it("reads every tree of the bundle, with its hosted URL", () => {
      assert.strictEqual(pageUrl("reference/agents.md"), "https://bynk-lang.org/reference/agents/");
      assert.strictEqual(pageUrl("by-example/recipes/erase.md"), "https://bynk-lang.org/by-example/recipes/erase/");
      assert.strictEqual(pageUrl("book/guides/agents/index.md"), "https://bynk-lang.org/book/guides/agents/");
      assert.strictEqual(pageUrl("book/index.md"), "https://bynk-lang.org/book/");
      assert.ok(book.sections.some((x) => x.url === "https://bynk-lang.org/reference/agents/"));
    });

    it("gives each section the toolchain's id: page path, then anchor (explicit, or slugged and made unique)", () => {
      const ids = book.sections.map((x) => x.id);
      assert.ok(ids.includes("book/guides/agents#erasing-an-instance"), ids.join("\n"));
      assert.ok(ids.includes("reference/agents#erase"), "an explicit {#anchor} wins");
      assert.ok(ids.includes("book/guides/agents#notes") && ids.includes("book/guides/agents#notes-1"), ids.join("\n"));
    });

    it("weighs recipes up, the spec and diagnostics down, and leaves release notes out", () => {
      assert.strictEqual(bookTier("https://bynk-lang.org/by-example/recipes/x/"), 1.5);
      assert.strictEqual(bookTier("https://bynk-lang.org/by-example/snippets/x/"), 1);
      assert.strictEqual(bookTier("https://bynk-lang.org/reference/spec/x/"), 0.7);
      assert.strictEqual(bookTier("https://bynk-lang.org/reference/diagnostics/"), 0.7);
      assert.strictEqual(bookTier("https://bynk-lang.org/reference/releases/v0-900/"), null);
      assert.strictEqual(bookTier("https://bynk-lang.org/reference/types/"), 1);
      assert.strictEqual(bookTier("https://bynk-lang.org/elsewhere/"), 1);
      const urls = (releases: boolean) => searchBook(book, "erase", 10, releases).map((h) => h.url);
      assert.ok(!urls(false).some((u) => u.includes("/releases/")), urls(false).join("\n"));
      assert.ok(urls(true).some((u) => u.includes("/releases/")), urls(true).join("\n"));
      // The recipe wins a near-tie against the specification, which restates it.
      const ranked = searchBook(book, "erase an agent instance", 10).map((h) => h.url);
      assert.ok(ranked.indexOf("https://bynk-lang.org/by-example/recipes/erase/") < ranked.indexOf("https://bynk-lang.org/reference/spec/agents/"), ranked.join("\n"));
    });

    it("lists titles as heading, id in backticks and first sentence, then fetches one by that id", () => {
      const titles = renderBookSearch(book, "erase instance", source, undefined, { detail: "titles" });
      assert.match(titles, /^# Bynk Book: \d+ title\(s\) for "erase instance"/);
      const line = titles.split("\n").find((l) => l.includes("`reference/agents#erase`"));
      assert.ok(line, titles);
      assert.ok(line.includes("Agents › Erasing an instance — `reference/agents#erase` — `self.erase()` deletes state."), line);
      assert.ok(titles.includes("Fetch one with `section`"), titles);
      const id = /`([^`]+#[^`]+)`/.exec(line)![1];
      const fetched = renderBookSection(book, id, source);
      assert.ok(fetched.startsWith("# Bynk Book: Agents › Erasing an instance\n\nreference/agents#erase\n\n"), fetched);
      assert.ok(fetched.includes("https://bynk-lang.org/reference/agents/") && fetched.includes("`self.erase()` deletes state."), fetched);
    });

    it("fetches a section with the headings under it, and stops at the next heading of its depth", () => {
      const parts = bookSection(book, "book/guides/agents#erasing-an-instance")!;
      assert.deepStrictEqual(parts.map((x) => x.id), [
        "book/guides/agents#erasing-an-instance",
        "book/guides/agents#notes",
        "book/guides/agents#notes-1",
      ]);
      const text = renderBookSection(book, "book/guides/agents#erasing-an-instance", source);
      assert.ok(text.includes("### Notes\n\nA note.") && text.includes("Another note."), text);
    });

    it("resolves a heading with no text of its own, leading with it", () => {
      const parts = bookSection(book, "reference/agents#empty")!;
      assert.deepStrictEqual(parts.map((x) => x.id), ["reference/agents#empty", "reference/agents#child"]);
    });

    it("refuses an unknown id, pointing at a titles search", () => {
      assert.strictEqual(bookSection(book, "reference/agents#nope"), undefined);
      assert.throws(() => renderBookSection(book, "reference/agents#nope", source), /No section `reference\/agents#nope`.*detail: "titles"/);
    });

    it("says release notes are left out when nothing matches, unless they were asked for", () => {
      assert.ok(renderBookSearch(book, "zebra", source).includes("Release notes are left out unless you ask for them (`releases`)."));
      assert.ok(!renderBookSearch(book, "zebra", source, undefined, { releases: true }).includes("Release notes"));
    });

    it("takes a first sentence of prose, skipping fences and tables, cut at 140 characters", () => {
      assert.strictEqual(firstSentence("```bynk\ncode\n```"), "(code example)");
      assert.strictEqual(firstSentence("| a | b |\n\nFirst one. Second."), "First one.");
      assert.ok(firstSentence("word ".repeat(100)).endsWith("…"));
      assert.strictEqual([...firstSentence("x".repeat(300))].length, 141);
    });
  });
});
