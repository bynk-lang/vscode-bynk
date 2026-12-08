// A guard for `scripts/build.mjs` (#333, slice 3): a module that holds state of its own and is bundled into two
// lazy bodies gives each body its own store, so what one writes the other never reads (a test run recorded by
// the testing body, read by the deploy body's readiness check). The core holds one instance of a shared module;
// a module only bodies import must be listed in `coreKeeps` (`scripts/lazy-features.mjs`) to get that.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** Module-level state: a `let`, or a `const` holding an empty collection, an emitter or another class instance. A
 *  table built from a literal (`new Set(["a"])`) or typed `Readonly…` is a constant. A heuristic, so it errs towards
 *  flagging; `statelessCopies` is the reviewed exceptions. */
const LET = /^let\s/m;
const INSTANCE = /^(?:export\s+)?const\s+\w+\s*(?::\s*([^=]+?))?\s*=\s*new\s+((?:\w+\.)*[A-Z]\w*)\s*(?:<[^(]*>)?\s*\(([^)]?)/gm;
const isState = (text) => {
  if (LET.test(text)) return true;
  for (const [, type, cls, firstArg] of text.matchAll(INSTANCE)) {
    if (type && /^Readonly/.test(type.trim())) continue;
    if (/^(?:Map|Set|WeakMap|WeakSet)$/.test(cls) && firstArg !== "" && firstArg !== undefined && firstArg !== ")") continue;
    return true;
  }
  return false;
};

/** Modules that match `STATE` and are bundled into several bodies on purpose: each use is private to its body. */
export const statelessCopies = new Set();

/** The file's text, or undefined when it cannot be read (a virtual module). */
const read = (file) => {
  try {
    return readFileSync(`${root}${file}`, "utf8");
  } catch {
    return undefined;
  }
};

/**
 * @param {Map<string, Set<string>>} features  per body, its input files
 * @param {Set<string>} core  the core's input files
 * @returns {string[]}  one message per module with module-level state that two or more bodies bundle
 */
export function duplicatedState(features, core, source = read) {
  const holders = new Map();
  for (const [name, files] of features) {
    for (const file of files) {
      if (!file.startsWith("src/") || core.has(file)) continue;
      holders.set(file, [...(holders.get(file) ?? []), name]);
    }
  }
  const problems = [];
  for (const [file, bodies] of holders) {
    if (bodies.length < 2 || statelessCopies.has(file)) continue;
    const text = source(file);
    if (text !== undefined && isState(text)) {
      problems.push(
        `${file} holds state of its own and is bundled into ${bodies.join(", ")}: each would have its own copy. ` +
          "Add it to `coreKeeps` in scripts/lazy-features.mjs (and say why in scripts/eager-modules.json), or to `statelessCopies` in scripts/duplicated-state.mjs if each body's copy is meant to be private.",
      );
    }
  }
  return problems;
}
