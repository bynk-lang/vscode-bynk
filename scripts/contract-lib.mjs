// Pure checks of the extension against the compiler's published editor
// contract (`bynk-editor-contract-<tag>.json`, a release asset). They replace
// the Rust drift guards that read this directory from the compiler's tests
// (`textmate_keywords`, `legend_drift`, `scaffolds_compile`), which only work
// while the extension lives in the compiler's repository. No I/O here: see
// check-contract.mjs for fetching, and contract-lib.test.mjs for the tests.
import { isDeepStrictEqual } from "node:util";


/** Whether `word` occurs as a whole word (alphanumeric/`_` boundaries) in `text`. */
export function wholeWordPresent(text, word) {
  const isWord = (c) => c !== undefined && /[\p{L}\p{N}_]/u.test(c);
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    if (!isWord(text[at - 1]) && !isWord(text[at + word.length])) return true;
  }
  return false;
}

/**
 * The pattern text of a TextMate grammar: every `match` / `begin` / `end` /
 * `while` regex, and nothing else. Searching the raw JSON would count a word
 * that is only a key (`match`) or part of a scope name (`keyword.control.if`).
 */
export function grammarPatterns(grammar) {
  const out = [];
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node === null || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node)) {
      if (["match", "begin", "end", "while"].includes(key) && typeof value === "string") out.push(value);
      else walk(value);
    }
  };
  walk(grammar);
  // `\b` in a regex is a boundary, not a letter: without this, `\bself\b` would
  // read as `bselfb` and the word would look glued to its neighbours.
  return out.join("\n").replaceAll("\\b", " ");
}

/**
 * Reserved keywords the TextMate grammar's patterns leave dark. The converse is
 * not asserted: the grammar may highlight contextual words that are not reserved.
 */
export function missingKeywords(contract, grammar) {
  const patterns = grammarPatterns(grammar);
  return contract.reservedKeywords.filter((w) => !wholeWordPresent(patterns, w));
}

/** The release target triple of a host, or undefined when none is published
 *  (mirrors `targetTriple` in src/server.ts; `.exe` for the raw Windows binary). */
export function releaseTarget(platform, arch) {
  switch (`${platform}-${arch}`) {
    case "win32-x64": return "x86_64-pc-windows-msvc.exe";
    case "darwin-arm64": return "aarch64-apple-darwin";
    case "darwin-x64": return "x86_64-apple-darwin";
    case "linux-x64": return "x86_64-unknown-linux-gnu";
    case "linux-arm64": return "aarch64-unknown-linux-gnu";
    default: return undefined;
  }
}

/** A release's SHA256SUMS text as `{ name: hash }` (`sha256sum` output: hash, two spaces, name). */
export function parseSums(text) {
  const table = {};
  for (const line of text.split("\n")) {
    const m = /^([0-9a-f]{64})\s+(\S+)$/.exec(line.trim());
    if (m) table[m[2]] = m[1];
  }
  return table;
}

/** The `id` of every entry in `contributes.<key>` of package.json. */
function declaredIds(pkg, key) {
  const entries = pkg?.contributes?.[key];
  if (!Array.isArray(entries)) throw new Error(`contributes.${key} is not an array`);
  return entries.map((e) => e.id);
}

/**
 * Differences between the custom semantic-token entries the server emits and
 * those package.json declares, as sets. An empty result means they agree. A
 * custom entry the extension lacks renders with no colour; one it declares that
 * the server no longer emits is stale.
 */
export function legendMismatches(contract, pkg) {
  const out = [];
  for (const [key, custom] of [
    ["semanticTokenTypes", "customTypes"],
    ["semanticTokenModifiers", "customModifiers"],
  ]) {
    const want = new Set(contract.semanticTokens[custom]);
    const have = new Set(declaredIds(pkg, key));
    for (const id of want) if (!have.has(id)) out.push(`${key}: the server emits \`${id}\` but package.json does not declare it`);
    for (const id of have) if (!want.has(id)) out.push(`${key}: package.json declares \`${id}\` but the server does not emit it`);
  }
  return out;
}

// -- language-model tool inputs -------------------------------------------------
// The contract pins the inputs of the tools `bynk mcp` and the VS Code
// language-model tools share (`languageModelTools`, from bynk-lang/bynk#5001), so
// the schema in package.json stays in step with the toolchain's.

/**
 * The tools whose `inputSchema` this repository holds to the contract. The
 * contract lists every shared tool, but only these are checked so far: the
 * others are not yet held to it, and a nightly run should not turn red over a
 * field this change did not touch.
 */
export const CHECKED_TOOLS = ["bynk_search_book"];

/**
 * Differences between the contract's input for each of `CHECKED_TOOLS` and the
 * `inputSchema` package.json declares: the property names, each one's `type`
 * and `enum`, and which are required. A contract without `languageModelTools`
 * (a release before bynk-lang/bynk#5001) checks nothing, and the result says
 * `null`. The contract's `oneOf` ("exactly one of these fields") cannot be said
 * in an `inputSchema`; the tool's own validation enforces it.
 */
export function toolSchemaMismatches(contract, pkg, names = CHECKED_TOOLS) {
  const tools = contract.languageModelTools;
  if (tools === undefined) return null;
  const declared = pkg?.contributes?.languageModelTools ?? [];
  const out = [];
  for (const name of names) {
    const want = tools[name];
    if (!want) continue;
    const have = declared.find((t) => t.name === name)?.inputSchema;
    if (!have) {
      out.push(`languageModelTools: the toolchain's \`${name}\` is not declared in package.json`);
      continue;
    }
    const wantProps = want.properties ?? {};
    const haveProps = have.properties ?? {};
    for (const field of Object.keys(wantProps)) {
      if (!(field in haveProps)) {
        out.push(`${name}: the toolchain takes \`${field}\` but package.json's inputSchema does not declare it`);
        continue;
      }
      for (const key of ["type", "enum"]) {
        if (JSON.stringify(wantProps[field][key]) !== JSON.stringify(haveProps[field][key])) {
          out.push(`${name}.${field}: \`${key}\` is ${JSON.stringify(haveProps[field][key])} in package.json, ${JSON.stringify(wantProps[field][key])} in the toolchain`);
        }
      }
    }
    for (const field of Object.keys(haveProps)) {
      if (!(field in wantProps)) out.push(`${name}: package.json declares \`${field}\` but the toolchain does not take it`);
    }
    const wantReq = JSON.stringify([...(want.required ?? [])].sort());
    const haveReq = JSON.stringify([...(have.required ?? [])].sort());
    if (wantReq !== haveReq) out.push(`${name}: required is ${haveReq} in package.json, ${wantReq} in the toolchain`);
  }
  return out;
}

// -- wire values ---------------------------------------------------------------
// The contract lists the values the server puts on the wire for the closed sets the
// extension types by hand (`lspWire`). A value the extension's type lacks is a new
// state it would handle by accident, so the next new class fails this check.

/** The string literals of `export type <name> = "a" | "b";` in TypeScript `source`, or `null`. */
export function unionLiterals(source, name) {
  const m = new RegExp(`export type ${name}\\s*=\\s*((?:\\s*\\|?\\s*"[^"]+")+)\\s*;`).exec(source);
  return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : null;
}

/** The `lspWire` lists the extension types by hand: contract key, and the TypeScript type that mirrors it. */
export const WIRE_TYPES = [
  { key: "changeClass", type: "CdClass", file: "src/webview/contractDiffTypes.ts" },
  { key: "serviceStatus", type: "CdServiceStatus", file: "src/webview/contractDiffTypes.ts" },
];

/**
 * Differences between `lspWire.contractDiff.<key>` and the values the extension types
 * (`declared`, from {@link unionLiterals}; `type` names the type in messages). `null` when
 * the contract predates `lspWire` (nothing to check). A contract that has the section but no
 * such list, or a type that cannot be read, is a failure, not a skip.
 */
export function wireMismatches(contract, key, type, declared) {
  if (!contract.lspWire) return null;
  const want = contract.lspWire.contractDiff?.[key];
  if (!Array.isArray(want)) return [`the contract has no \`lspWire.contractDiff.${key}\``];
  if (declared === null) return [`could not read \`${type}\` in the extension's sources`];
  const out = [];
  for (const v of want) if (!declared.includes(v)) out.push(`lspWire.contractDiff.${key}: the server sends \`${v}\` but \`${type}\` lacks it`);
  for (const v of declared) if (!want.includes(v)) out.push(`lspWire.contractDiff.${key}: \`${type}\` has \`${v}\` but the server does not send it`);
  return out;
}

// -- goldens ------------------------------------------------------------------
// The contract carries the compiler's golden `bynk doctor --json` and
// `bynk status --json` outputs, which this repository keeps fixture copies of.

/** Which fixture copy answers to which `contract.goldens` key. */
export const GOLDEN_FIXTURES = {
  doctor: "test/fixtures/doctor.golden.json",
  migrateStatus: "test/fixtures/migrate-status.json",
};

/**
 * Golden outputs that changed shape keep one fixture per shape, and a contract
 * is compared with the fixture of its own shape, exactly: the check is not
 * loosened, it is told which copy applies. `migrateStatus` gained `pending` (per
 * class) and `errors` in bynk-lang/bynk#5010; `bynkServerVersion`'s contract
 * still has the old shape, the nightly run against bynk main has the new one.
 */
export const GOLDEN_SHAPES = {
  migrateStatus: {
    /** Whether `golden` is the shape with `pending` / `errors`. */
    isNewer: (golden) =>
      golden !== null &&
      typeof golden === "object" &&
      ("errors" in golden || (Array.isArray(golden.classes) && golden.classes.some((c) => c && typeof c === "object" && "pending" in c))),
    newerFixture: "test/fixtures/migrate-status.pending.json",
  },
};

/** The fixture file answering to each `contract.goldens` key, for that contract's shape. */
export function goldenFixtureFiles(contract) {
  const files = { ...GOLDEN_FIXTURES };
  for (const [key, shape] of Object.entries(GOLDEN_SHAPES)) {
    if (contract?.goldens && key in contract.goldens && shape.isNewer(contract.goldens[key])) files[key] = shape.newerFixture;
  }
  return files;
}

/**
 * What differs between the contract's goldens and `fixtures` (key -> parsed
 * fixture). `null` when the contract predates the section (an older pinned
 * release): nothing can be checked, and the caller should say so. Compared as
 * parsed JSON, so formatting and key order don't matter.
 */
export function goldenMismatches(contract, fixtures) {
  if (!contract.goldens) return null;
  const out = [];
  const files = goldenFixtureFiles(contract);
  for (const key of Object.keys(GOLDEN_FIXTURES)) {
    if (!(key in contract.goldens)) out.push(`the contract has no \`goldens.${key}\``);
    else if (!isDeepStrictEqual(contract.goldens[key], fixtures[key]))
      out.push(
        `${files[key]} differs from the compiler's golden \`${key}\` output.\n` +
          "  Refresh the fixture from the contract's `goldens`, and update whatever reads the new shape.",
      );
  }
  return out;
}

// -- snippets -----------------------------------------------------------------
// A port of bynk-lsp/tests/support/mod.rs: strip VS Code tab-stop syntax to a
// compilable skeleton, then wrap it in the minimal source it needs to parse.

/** What a bare placeholder (`$0`, `${1}`) becomes, given what surrounds it. */
function bareFill(outSoFar, after, exprBlock) {
  const prev = outSoFar.trimEnd().slice(-1);
  const next = after.trimStart().slice(0, 1);
  if (prev === "(" && next === ")") return "";
  if (exprBlock[exprBlock.length - 1] === true && next === "}") return "()";
  return "";
}

/**
 * `${N:default}` → `default`; `${N|a,b|}` → `a`; a bare `$N` / `${N}` → `()` if
 * it is the last thing before a `}` in an expression block (a body after `->`),
 * and empty otherwise.
 */
export function stripSnippetPlaceholders(body) {
  let out = "";
  let boundary = 0;
  const exprBlock = [];
  let i = 0;
  while (i < body.length) {
    const rest = body.slice(i);
    if (rest.startsWith("${")) {
      const end = rest.slice(2).indexOf("}");
      if (end !== -1) {
        const spec = rest.slice(2, 2 + end);
        const consumed = 2 + end + 1;
        const colon = spec.indexOf(":");
        const bar = spec.indexOf("|");
        if (colon !== -1) {
          out += spec.slice(colon + 1);
        } else if (bar !== -1) {
          const choices = spec.slice(bar + 1);
          const close = choices.lastIndexOf("|");
          out += (close === -1 ? choices : choices.slice(0, close)).split(",")[0];
        } else {
          out += bareFill(out, body.slice(i + consumed), exprBlock);
        }
        i += consumed;
        continue;
      }
    }
    if (rest.startsWith("$")) {
      const digits = /^\d+/.exec(rest.slice(1));
      if (digits) {
        out += bareFill(out, rest.slice(1 + digits[0].length), exprBlock);
        i += 1 + digits[0].length;
        continue;
      }
    }
    const ch = rest[0];
    if (ch === "{") {
      exprBlock.push(out.slice(boundary).includes("->"));
      out += ch;
      boundary = out.length;
    } else if (ch === "}") {
      exprBlock.pop();
      out += ch;
      boundary = out.length;
    } else {
      out += ch;
    }
    i += 1;
  }
  return out;
}

/** How the scaffold named `name` (its key in snippets/bynk.json) must be wrapped to parse. */
function classify(name) {
  if (["context", "commons", "adapter", "suite", "suite as", "suite consumes", "suite as consumes"].includes(name)) return "unit";
  if (["property", "case", "case as", "stub"].includes(name)) return "suite";
  if (name === "advance Clock by") return "case";
  if (name === "uses" || name === "consumes") return "header";
  if (name === "match") return "expr";
  if (name.startsWith("on ")) return "handler";
  if (name.startsWith("service") && name !== "service") return "handler";
  return "item";
}

/** The minimal source a stripped scaffold body parses in. */
export function wrapForParse(name, body) {
  switch (classify(name)) {
    case "unit": return body;
    case "item": return `context Scaffold\n\n${body}\n`;
    case "handler": return `context Scaffold\n\nservice Scaffold {\n${body}\n}\n`;
    case "suite": return `suite Scaffold {\n${body}\n}\n`;
    case "case": return `suite Scaffold {\ncase "t" {\n${body}\n}\n}\n`;
    case "header": return `context Scaffold\n${body}\n`;
    case "expr": return `context Scaffold\n\nfn scaffold() -> Unit {\n${body}\n}\n`;
  }
}

/** The `[name, source]` skeleton of every snippet in a parsed snippets/bynk.json. */
export function snippetSkeletons(snippets) {
  const entries = Object.entries(snippets);
  if (entries.length === 0) throw new Error("snippets/bynk.json has no snippets");
  return entries.map(([name, entry]) => {
    if (!Array.isArray(entry.body)) throw new Error(`${name}: body is not an array`);
    return [name, wrapForParse(name, stripSnippetPlaceholders(entry.body.join("\n")))];
  });
}
