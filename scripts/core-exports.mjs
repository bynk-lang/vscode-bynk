// Named exports of the shared core (#333, slice 1; `docs/design/bundle-architecture.md` section 2.2).
//
// The core (`out/extension.js`) holds one instance of every `src/` module a lazy feature shares with it,
// and a feature takes its instance from `__bynkCore`. Exporting each module whole (`import * as`) keeps
// every export of it in the core, used or not. This module works out, at build time, which names the
// features take from each shared module, so the core's entry can export only those and the rest can be
// tree-shaken.
//
// The probe builds a feature as ESM with the shared modules left external: esbuild then prints each
// import of one as an `import { a, b } from "bynk-core:<file>"` statement, which `parseSharedImports`
// reads. Pure apart from `probeFeatureImports`, so `core-exports.test.mjs` can drive it.
import * as esbuild from "esbuild";

/** The marker the probe puts on an external shared module's path. */
export const PROBE_PREFIX = "bynk-core:";

const IDENT = "[\\w$]+";

/**
 * The names a piece of ESM output takes from the shared modules (those under `PROBE_PREFIX`).
 *
 * @param {string} text  esbuild's ESM output for a feature, with the shared modules external
 * @returns {Map<string, { names: Set<string>, whole: boolean }>}  per shared file: the names imported,
 *   and `whole` when the feature uses the module as a namespace (`import * as`, `export *`, a dynamic
 *   `import()` or a `require`), which needs every export
 * @throws on a default import, and on any use of a shared module this does not recognise (fail closed)
 */
export function parseSharedImports(text) {
  const used = new Map();
  const entry = (file) => {
    let e = used.get(file);
    if (!e) used.set(file, (e = { names: new Set(), whole: false }));
    return e;
  };
  const quoted = `"${PROBE_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^"]+)"`;
  let recognised = 0;
  const seen = (m) => {
    recognised++;
    return m;
  };

  // import … from "bynk-core:file"
  for (const m of text.matchAll(new RegExp(`\\bimport\\s+([^;"]*?)\\s*from\\s*${quoted}`, "g"))) {
    seen(m);
    const [, clause, file] = m;
    const e = entry(file);
    let rest = clause.trim();
    const ns = new RegExp(`\\*\\s+as\\s+${IDENT}`).exec(rest);
    if (ns) {
      e.whole = true;
      rest = rest.replace(ns[0], "");
    }
    const braces = /\{([^}]*)\}/.exec(rest);
    if (braces) {
      for (const part of braces[1].split(",")) {
        const name = part.trim().split(/\s+as\s+/)[0].trim();
        if (name === "default") throw new Error(defaultMessage(file));
        if (name) e.names.add(name);
      }
      rest = rest.replace(braces[0], "");
    }
    if (rest.replace(/[,\s]/g, "") !== "") throw new Error(defaultMessage(file));
  }
  // import "bynk-core:file" (a bare import: only the module's side effects, which the core already runs)
  for (const m of text.matchAll(new RegExp(`\\bimport\\s*${quoted}`, "g"))) {
    seen(m);
    entry(m[1]);
  }
  // export { a, b as c } from "bynk-core:file"
  for (const m of text.matchAll(new RegExp(`\\bexport\\s*\\{([^}]*)\\}\\s*from\\s*${quoted}`, "g"))) {
    seen(m);
    const e = entry(m[2]);
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+as\s+/)[0].trim();
      if (name === "default") throw new Error(defaultMessage(m[2]));
      if (name) e.names.add(name);
    }
  }
  // export * from "bynk-core:file" / export * as ns from "bynk-core:file": the whole module
  for (const m of text.matchAll(new RegExp(`\\bexport\\s*\\*\\s*(?:as\\s+${IDENT}\\s*)?from\\s*${quoted}`, "g"))) {
    seen(m);
    entry(m[1]).whole = true;
  }
  // import("bynk-core:file") and require("bynk-core:file") / __require("bynk-core:file"): the whole module
  for (const m of text.matchAll(new RegExp(`(?:\\bimport|\\brequire|__require)\\s*\\(\\s*${quoted}\\s*\\)`, "g"))) {
    seen(m);
    entry(m[1]).whole = true;
  }

  const total = [...text.matchAll(new RegExp(quoted, "g"))].length;
  if (total !== recognised) {
    throw new Error(
      `the build found ${total - recognised} use(s) of a module shared with the core that it cannot read as an import (scripts/core-exports.mjs): ` +
        "use a plain `import { name } from` of the shared module, or teach the probe the form.",
    );
  }
  return used;
}

function defaultMessage(file) {
  return `a lazy feature takes the default export of the shared module ${file}: the core exports a shared module's named exports only, so import a name (\`import { x } from\`), not the default.`;
}

/**
 * The names each shared module must export, over every feature.
 *
 * @param {Iterable<Map<string, { names: Set<string>, whole: boolean }>>} perFeature
 * @returns {Map<string, { names: Set<string>, whole: boolean }>}
 */
export function mergeUsage(perFeature) {
  const all = new Map();
  for (const used of perFeature) {
    for (const [file, { names, whole }] of used) {
      const e = all.get(file) ?? { names: new Set(), whole: false };
      for (const n of names) e.names.add(n);
      e.whole ||= whole;
      all.set(file, e);
    }
  }
  return all;
}

/**
 * The messages for a feature that takes a name the core does not export (empty when it is fine).
 * A feature that did this would fail when first used, not at build time.
 *
 * @param {string} feature  the feature's name, for the message
 * @param {Map<string, { names: Set<string>, whole: boolean }>} used  what the feature takes
 * @param {Map<string, { names: Set<string>, whole: boolean }>} exported  what the core exports
 * @returns {string[]}
 */
export function missingFromCore(feature, used, exported) {
  const problems = [];
  for (const [file, { names, whole }] of used) {
    const have = exported.get(file);
    if (!have) {
      if (names.size > 0 || whole) problems.push(`lazy feature ${feature} takes ${file} from the core, but the core does not export it.`);
      continue;
    }
    if (have.whole) continue;
    const missing = [...names].filter((n) => !have.names.has(n));
    if (whole) missing.push("* (the whole module)");
    if (missing.length > 0) {
      problems.push(
        `lazy feature ${feature} takes ${missing.map((n) => `\`${n}\``).join(", ")} from ${file}, which the core does not export (the core exports only the names the features were found to use). ` +
          "The feature changed after the build began: restart the build (`npm run build`, or stop and restart `--watch`).",
      );
    }
  }
  return problems;
}

/**
 * The text of the core's entry: `extension.ts`, plus `__bynkCore`, the shared modules by path. A module the
 * features use by name exports those names only (as getters, so a binding the module reassigns stays live,
 * as it is through `import *`); one they use as a namespace is exported whole.
 *
 * @param {string[]} shared  the shared modules, sorted
 * @param {Map<string, { names: Set<string>, whole: boolean }>} usage
 * @param {{ name: string, id: string }[]} [pkgs]  packages the features take from the core by name (`corePackages` in `server-bundles.mjs`)
 */
export function coreEntrySource(shared, usage, pkgs = []) {
  const lines = ['export * from "./src/extension.ts";'];
  const members = [];
  shared.forEach((file, i) => {
    const u = usage.get(file);
    if (!u) return; // no feature imports it: the core holds only what its own code needs
    const spec = JSON.stringify("./" + file);
    if (u.whole) {
      lines.push(`import * as m${i} from ${spec};`);
      members.push(`${JSON.stringify(file)}: m${i}`);
      return;
    }
    const names = [...u.names].sort();
    if (names.length === 0) {
      lines.push(`import ${spec};`); // taken for its side effects only
      members.push(`${JSON.stringify(file)}: {}`);
      return;
    }
    lines.push(`import { ${names.map((n, j) => `${n} as m${i}_${j}`).join(", ")} } from ${spec};`);
    members.push(`${JSON.stringify(file)}: { ${names.map((n, j) => `get ${JSON.stringify(n)}() { return m${i}_${j}; }`).join(", ")} }`);
  });
  lines.push(`export const __bynkCore = { ${members.join(", ")} };`);
  for (const { name, id } of pkgs) lines.push(`import * as ${id} from ${JSON.stringify(name)};`);
  lines.push(`export const __bynkPackages = { ${pkgs.map(({ name, id }) => `${JSON.stringify(name)}: ${id}`).join(", ")} };`);
  return lines.join("\n");
}

/**
 * Build a feature as ESM with the shared modules external and read what it takes from them.
 *
 * @param {object} options  the feature's esbuild options (entry, conditions, absWorkingDir …)
 * @param {string[]} shared  the shared modules (`src/x.ts`)
 * @param {(path: string) => string} rel  a resolved file's path relative to the repository
 */
export async function probeFeatureImports(options, shared, rel) {
  const set = new Set(shared);
  const plugin = {
    name: "bynk-probe-shared",
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        if (args.pluginData?.probe || args.kind === "entry-point" || args.namespace !== "file") return undefined;
        const resolved = await build.resolve(args.path, { importer: args.importer, namespace: args.namespace, resolveDir: args.resolveDir, kind: args.kind, pluginData: { probe: true } });
        if (resolved.errors.length > 0 || !set.has(rel(resolved.path))) return resolved.errors.length > 0 ? resolved : undefined;
        return { path: PROBE_PREFIX + rel(resolved.path), external: true };
      });
    },
  };
  const result = await esbuild.build({
    ...options,
    format: "esm",
    minify: false,
    sourcemap: false,
    write: false,
    metafile: false,
    logLevel: "silent",
    external: [...(options.external ?? []), "vscode"],
    plugins: [plugin],
  });
  return parseSharedImports(result.outputFiles[0].text);
}
