// Web extension smoke tests (#2102), run in a browser VS Code by
// @vscode/test-web against test/fixtures/web. They exercise the real path:
// the `browser` entry, the worker, and the bynk-wasm module it fetches.

import * as vscode from "vscode";

const EXT_ID = "bynk-lang.bynk-vscode";

/**
 * Create (or delete) a file the way the Explorer does, through a workspace
 * edit, so the file-operation events fire. The test host's filesystem doesn't
 * report writes to file watchers.
 */
async function createFile(uri: vscode.Uri, text: string): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.createFile(uri, { overwrite: true, contents: new TextEncoder().encode(text) });
  if (!(await vscode.workspace.applyEdit(edit))) throw new Error(`creating ${uri.toString()}`);
}

async function deleteFile(uri: vscode.Uri): Promise<void> {
  const edit = new vscode.WorkspaceEdit();
  edit.deleteFile(uri, { ignoreIfNotExists: true, recursive: true });
  await vscode.workspace.applyEdit(edit);
}

// No Node `assert` in a browser bundle.
function ok(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

function fixture(rel: string): vscode.Uri {
  const folder = vscode.workspace.workspaceFolders?.[0];
  ok(folder, "the fixture folder is open");
  return vscode.Uri.joinPath(folder.uri, rel);
}

async function open(rel: string): Promise<vscode.TextDocument> {
  const doc = await vscode.workspace.openTextDocument(fixture(rel));
  await vscode.window.showTextDocument(doc);
  return doc;
}

/** Wait until `pred` holds for the document's diagnostics, or time out. */
async function diagnosticsFor(
  uri: vscode.Uri,
  pred: (d: vscode.Diagnostic[]) => boolean,
  timeoutMs = 45_000,
): Promise<vscode.Diagnostic[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const diags = vscode.languages.getDiagnostics(uri);
    if (pred(diags)) return diags;
    if (Date.now() > deadline) {
      throw new Error(
        `timed out waiting for diagnostics on ${uri.toString()}; last: ${JSON.stringify(
          diags.map((d) => [d.code, d.message]),
        )}`,
      );
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** The position just after the last occurrence of `needle` in `doc`. */
function positionOf(doc: vscode.TextDocument, needle: string, delta = 0): vscode.Position {
  const at = doc.getText().lastIndexOf(needle);
  ok(at >= 0, `fixture contains ${needle}`);
  return doc.positionAt(at + delta);
}

describe("Bynk web extension", () => {
  before(async () => {
    const ext = vscode.extensions.getExtension(EXT_ID);
    ok(ext, `${EXT_ID} is installed`);
    await ext.activate();
  });

  it("registers only the web commands", async () => {
    const commands = await vscode.commands.getCommands(true);
    ok(commands.includes("bynk.showServerOutput"), "bynk.showServerOutput is registered");
    ok(commands.includes("bynk.showDomainModel"), "bynk.showDomainModel is registered (#327)");
    for (const nodeOnly of ["bynk.runTests", "bynk.debugTests", "bynk.downloadServer"]) {
      ok(!commands.includes(nodeOnly), `${nodeOnly} is not registered on the web`);
    }
  });

  it("answers Show Domain Model from the wasm module's type model (#327)", async () => {
    const uri = fixture("src/commerce/orders.bynk").toString();
    const payload = (await vscode.commands.executeCommand("bynk._domainModelPayload", uri)) as
      | { kind: string; message?: string; answer?: { types?: { id: string; loc?: { uri: string } }[] }; schemes?: string[] }
      | null;
    ok(payload?.kind === "answer", `the module answers: ${JSON.stringify(payload)}`);
    const types = payload.answer?.types ?? [];
    ok(types.length > 0, "the project's declared types come back");
    // A click opens the file, so a location is the editor's own URI for it, not a project path.
    const located = types.find((t) => t.loc);
    ok(located?.loc?.uri.startsWith(`${vscode.Uri.parse(uri).scheme}:`), `a location is a workspace URI: ${located?.loc?.uri}`);
    ok((payload as { impact?: boolean }).impact === false, "no Show Impact on the web");
    ok(payload.schemes?.includes(vscode.Uri.parse(uri).scheme), "the page may open the workspace's scheme");
  });

  it("says nothing to draw for a file outside every project (#327)", async () => {
    const payload = (await vscode.commands.executeCommand("bynk._domainModelPayload", "untitled:Untitled-1")) as { kind: string; message?: string } | null;
    ok(payload?.kind === "notice" && /needs a project/.test(payload.message ?? ""), `a notice that says a project is needed: ${JSON.stringify(payload)}`);
  });

  it("reports a project file's errors without opening it (slice 2)", async () => {
    // test/fixtures/web has a bynk.toml, so it is loaded as a project and every
    // file is analysed, open or not.
    const diags = await diagnosticsFor(fixture("src/app/broken.bynk"), (d) => d.length > 0);
    ok(
      diags.some((d) => d.severity === vscode.DiagnosticSeverity.Error && d.source === "bynk"),
      `a bynk error is reported: ${JSON.stringify(diags.map((d) => d.code))}`,
    );
    // The span lands on the offending expression, not at 0:0.
    const span = diags[0].range;
    ok(span.start.line > 0, `the diagnostic is positioned: ${JSON.stringify(span)}`);
  });

  it("analyses for cloudflare, as bynk-lsp does", async () => {
    // A `consumes bynk.cloudflare` unit draws `bynk.target.vendor_required`
    // under the playground's `browser` platform. The KV unit is clean, so "no
    // diagnostics" alone can't tell a pass from an analysis that hasn't run:
    // wait for the same project analysis to report broken.bynk first. (A type
    // error in the KV unit itself would not do: it stops the analysis before
    // the platform lock that reports `vendor_required`.)
    const doc = await open("src/kv/index.bynk");
    await diagnosticsFor(fixture("src/app/broken.bynk"), (d) => d.length > 0);
    const diags = vscode.languages.getDiagnostics(doc.uri);
    ok(diags.length === 0, `no diagnostics on the KV unit: ${JSON.stringify(diags.map((d) => d.code))}`);
  });

  it("resolves `uses` across the project's files (slice 2)", async () => {
    // web.bynk uses app.text (text.bynk). Its own deliberate type error shows
    // the analysis ran.
    const doc = await open("src/app/web.bynk");
    const diags = await diagnosticsFor(doc.uri, (d) => d.length > 0);
    ok(
      !diags.some((d) => String(d.code).startsWith("bynk.resolve.") || d.code === "bynk.uses.unknown_commons"),
      `app.text resolves: ${JSON.stringify(diags.map((d) => d.code))}`,
    );
    ok(
      diags.some((d) => d.code === "bynk.types.return_mismatch"),
      `the file's own type error is reported: ${JSON.stringify(diags.map((d) => d.code))}`,
    );
    // `greeting(42)` misuses text.bynk's `greeting`, which only checks when
    // app.text is loaded: single-file mode hides it as an unresolved name.
    const misuse = positionOf(doc, "greeting(42)").line;
    ok(
      diags.some((d) => d.range.start.line === misuse),
      `the cross-file misuse is reported: ${JSON.stringify(diags.map((d) => [d.code, d.range.start.line]))}`,
    );
  });

  it("loads an adapter's binding module with the project (slice 2)", async () => {
    // idempotency.bynk names `binding "./idempotency.binding.ts"`; unloaded, it
    // draws `bynk.adapter.no_binding` ("could not be read").
    const doc = await open("src/idempotency.bynk");
    await diagnosticsFor(fixture("src/app/broken.bynk"), (d) => d.length > 0);
    const diags = vscode.languages.getDiagnostics(doc.uri);
    ok(diags.length === 0, `no diagnostics on the adapter: ${JSON.stringify(diags.map((d) => d.message))}`);
  });

  it("re-reads binding modules when an adapter's binding changes (slice 2)", async () => {
    const doc = await open("src/idempotency.bynk");
    const original = doc.getText();
    const replaceAll = async (text: string) => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
      ok(await vscode.workspace.applyEdit(edit), "the edit applies");
    };
    const noBinding = (d: vscode.Diagnostic[]) => d.some((x) => x.code === "bynk.adapter.no_binding");
    const moved = fixture("src/idem2.binding.ts");
    try {
      // Typed, not saved: a binding the project doesn't have yet.
      await replaceAll(original.replace("./idempotency.binding.ts", "./idem2.binding.ts"));
      await diagnosticsFor(doc.uri, noBinding);
      // Creating that module is picked up, and the adapter checks clean.
      const binding = await vscode.workspace.fs.readFile(fixture("src/idempotency.binding.ts"));
      await createFile(moved, new TextDecoder().decode(binding));
      await diagnosticsFor(doc.uri, (d) => !noBinding(d));
      // Deleting it brings the error back.
      await deleteFile(moved);
      await diagnosticsFor(doc.uri, noBinding);
    } finally {
      await replaceAll(original);
      await deleteFile(moved);
    }
    await diagnosticsFor(doc.uri, (d) => !noBinding(d));
  });

  it("keeps a new file under a skipped directory out of the project (slice 2)", async () => {
    // Inside the `src` include, so only the walk's skip rule keeps it out.
    const skipped = fixture("src/target/gen.bynk");
    const fresh = fixture("src/app/fresh.bynk");
    try {
      // Written first: if the watcher event were applied, it would be analysed
      // by the time the second file's diagnostics land.
      await createFile(skipped, "this is not bynk\n");
      await createFile(
        fresh,
        'context app.fresh\n\nservice f {\n  on call() -> Effect[Int] {\n    "not an int"\n  }\n}\n',
      );
      await diagnosticsFor(fresh, (d) => d.length > 0);
      const diags = vscode.languages.getDiagnostics(skipped);
      ok(diags.length === 0, `src/target/gen.bynk is not analysed: ${JSON.stringify(diags.map((d) => d.code))}`);
    } finally {
      await deleteFile(fresh);
      await deleteFile(skipped);
    }
  });

  it("drops a deleted folder's files and walks a renamed one (slice 2)", async () => {
    const broken = (unit: string) =>
      `context ${unit}\n\nservice f {\n  on call() -> Effect[Int] {\n    "not an int"\n  }\n}\n`;
    const folder = fixture("src/extra");
    const moved = fixture("src/moved");
    const inFolder = fixture("src/extra/one.bynk");
    const inMoved = fixture("src/moved/one.bynk");
    try {
      await createFile(inFolder, broken("extra.one"));
      await diagnosticsFor(inFolder, (d) => d.length > 0);
      // Rename the folder: the old file's errors go, the new one's arrive.
      const edit = new vscode.WorkspaceEdit();
      edit.renameFile(folder, moved);
      ok(await vscode.workspace.applyEdit(edit), "the folder renames");
      await diagnosticsFor(inMoved, (d) => d.length > 0);
      await diagnosticsFor(inFolder, (d) => d.length === 0);
      // Delete the folder: its file's errors go.
      const del = new vscode.WorkspaceEdit();
      del.deleteFile(moved, { recursive: true });
      ok(await vscode.workspace.applyEdit(del), "the folder deletes");
      ok(!(await vscode.workspace.fs.stat(moved).then(() => true, () => false)), "the folder is gone");
      await diagnosticsFor(inMoved, (d) => d.length === 0);
    } finally {
      await deleteFile(folder);
      await deleteFile(moved);
    }
  });

  it("hovers a name from another file of the project (slice 2)", async () => {
    const doc = await open("src/app/web.bynk");
    // `subject` has type `Subject`, declared in text.bynk.
    const pos = positionOf(doc, "greeting(subject)", "greeting(".length + 1);
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      doc.uri,
      pos,
    );
    const text = hovers
      .flatMap((h) => h.contents)
      .map((c) => (typeof c === "string" ? c : c.value))
      .join("\n");
    ok(text.includes("Subject"), `hover shows the other file's type: ${text}`);
  });

  it("hides the single-file cascade outside a project (DECISION B)", async () => {
    // An untitled document is in no project, so it is analysed on its own.
    const web = await vscode.workspace.openTextDocument(fixture("src/app/web.bynk"));
    const doc = await vscode.workspace.openTextDocument({ language: "bynk", content: web.getText() });
    const diags = await diagnosticsFor(doc.uri, (d) => d.length > 0);
    ok(
      !diags.some((d) => String(d.code).startsWith("bynk.resolve.") || d.code === "bynk.uses.unknown_commons"),
      `no cross-unit noise: ${JSON.stringify(diags.map((d) => d.code))}`,
    );
    ok(
      diags.some((d) => d.code === "bynk.types.return_mismatch"),
      `the file's own type error is kept: ${JSON.stringify(diags.map((d) => d.code))}`,
    );
  });

  it("resolves a sibling `consumes` across the project (slice 2)", async () => {
    // commerce/orders.bynk consumes commerce.payment, in another file of the
    // project; slice 1 hid the single-file errors, the project resolves it.
    const doc = await open("src/commerce/orders.bynk");
    const diags = await diagnosticsFor(doc.uri, (d) => d.length > 0);
    ok(
      !diags.some((d) => /^bynk\.(consumes|resolve)\./.test(String(d.code))),
      `no cross-context noise: ${JSON.stringify(diags.map((d) => d.code))}`,
    );
    ok(
      diags.some((d) => d.code === "bynk.types.return_mismatch"),
      `the file's own type error is kept: ${JSON.stringify(diags.map((d) => d.code))}`,
    );
  });

  it("hovers an expression's type", async () => {
    const doc = await open("src/app/demo.bynk");
    // The tail `now` (after the multi-byte `é` earlier in the file).
    const pos = positionOf(doc, "now", 1);
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      doc.uri,
      pos,
    );
    const text = hovers
      .flatMap((h) => h.contents)
      .map((c) => (typeof c === "string" ? c : c.value))
      .join("\n");
    ok(text.includes("Instant"), `hover shows the type: ${text}`);
  });

  it("completes capability methods", async () => {
    const doc = await open("src/app/demo.bynk");
    const pos = positionOf(doc, "Clock.", "Clock.".length);
    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      "vscode.executeCompletionItemProvider",
      doc.uri,
      pos,
    );
    const labels = list.items.map((i) => (typeof i.label === "string" ? i.label : i.label.label));
    ok(labels.includes("now"), `completion offers Clock.now: ${JSON.stringify(labels.slice(0, 20))}`);
  });
  it("opens a .bynknb as a notebook, but offers no way to run it (#151)", async () => {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri;
    ok(root, "a workspace folder is open");
    const uri = vscode.Uri.joinPath(root, "tour.bynknb");
    await createFile(uri, JSON.stringify({ version: 1, cells: [{ kind: "markdown", source: ["# Hi"] }, { kind: "code", source: ["1 + 1"] }] }));
    try {
      const doc = await vscode.workspace.openNotebookDocument(uri);
      ok(doc.notebookType === "bynk-notebook", `opened as ${doc.notebookType}`);
      ok(doc.cellCount === 2 && doc.cellAt(1).document.getText() === "1 + 1", "both cells are read");
      const commands = await vscode.commands.getCommands(true);
      ok(!commands.includes("bynk.notebook.new"), "running needs the desktop CLI, so its commands are not here");
    } finally {
      await deleteFile(uri);
    }
  });
  // #10: `bynk_search_book` on the web, from the hosted Book. `fetch` is stubbed: CI makes no
  // live request. The tool keeps the Book for the session, so the failure case runs first (a
  // failure is not kept) and the answers after it share one fetch.
  describe("bynk_search_book (#10)", () => {
    const rule = "# " + "\u2500".repeat(70);
    const page = (source: string, body: string) => `${rule}\n# Source: ${source}\n${rule}\n\n${body}\n`;
    const BOOK =
      "Bynk Book v0.909.1\n\n" +
      page("reference/agents.md", "# Agents\n\n## Erasing an instance {#erase}\n\n`self.erase()` deletes the state of one agent instance.");
    const realFetch = globalThis.fetch;
    const requested: string[] = [];
    // The extension host's `fetch` is shared with the editor's own code: the built-in file system
    // provider for the mounted folder reads it with `fetch(new Request(".../mount/src/commerce?stat"))`
    // whenever a stat is pending, so a stub that took every call saw those too (and failed the
    // "once" count, depending on timing). A stub answers only the hosted Book; anything else goes through.
    const HOSTED = "https://bynk-lang.org/llms-full.txt";
    const stubBook = (answer: () => Promise<Response>): void => {
      globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url !== HOSTED) return realFetch(input, init);
        requested.push(url);
        return answer();
      }) as typeof fetch;
    };

    const invoke = async (input: object): Promise<string> => {
      const result = await vscode.lm.invokeTool("bynk_search_book", { input, toolInvocationToken: undefined });
      return result.content.map((p) => (p instanceof vscode.LanguageModelTextPart ? p.value : "")).join("");
    };

    afterEach(() => {
      globalThis.fetch = realFetch;
      requested.length = 0;
    });

    it("is registered and listed on the web", () => {
      // `when` hides the other tools from the model without unlisting them, so what keeps the
      // desktop-only tools off the web is the manifest (web-manifest.unit.test.ts).
      const names = vscode.lm.tools.map((t) => t.name);
      ok(names.includes("bynk_search_book"), `bynk_search_book is listed: ${names.join(",")}`);
    });

    it("fails closed when the hosted Book cannot be reached, and does not keep the failure", async () => {
      stubBook(async () => {
        throw new TypeError("Failed to fetch");
      });
      let message = "";
      try {
        await invoke({ query: "erase" });
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      ok(/Could not reach the hosted Book/.test(message), `an error that says so, not an empty answer: ${message}`);
    });

    it("refuses a bad input with its own error, even when the Book cannot be reached", async () => {
      stubBook(async () => {
        throw new TypeError("Failed to fetch");
      });
      let message = "";
      try {
        await invoke({ query: "a", section: "b#c" });
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      ok(/not both/.test(message), `the input's own error: ${message}`);
      ok(requested.length === 0, "nothing was fetched");
    });

    it("answers a query from the hosted Book, once for the session", async () => {
      stubBook(async () => new Response(BOOK, { status: 200 }));
      const text = await invoke({ query: "erase" });
      ok(text.includes("Erasing an instance"), `the section is found: ${text}`);
      ok(text.includes("follows the latest bynk, not the version you run"), `says which Book it is: ${text}`);
      ok(text.includes("v0.909.1"), `names the Book version: ${text}`);
      await invoke({ query: "agent" });
      ok(requested.length === 1 && requested[0] === HOSTED, `one fetch of the one URL: ${requested.join(",")}`);
    });

    it("lists titles, then fetches the section by its id", async () => {
      const titles = await invoke({ query: "erase", detail: "titles" });
      const id = /`(reference\/agents#erase)`/.exec(titles)?.[1];
      ok(id, `a titles line names its section id: ${titles}`);
      const section = await invoke({ section: id });
      ok(section.includes("self.erase()"), `the section's text: ${section}`);
      let refused = "";
      try {
        await invoke({ section: "reference/agents#nope" });
      } catch (e) {
        refused = e instanceof Error ? e.message : String(e);
      }
      ok(/No section `reference\/agents#nope`/.test(refused), `an unknown id is refused: ${refused}`);
    });
  });
});
