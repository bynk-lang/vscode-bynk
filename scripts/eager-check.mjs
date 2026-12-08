// The eager-module allowlist check (#333, `docs/design/bundle-architecture.md` section 4).
//
// `scripts/build.mjs` writes `.bundle-meta/extension.json`: every input of `out/extension.js`
// with its minified bytes. `scripts/eager-modules.json` lists the `src/` modules allowed in that
// core, each with an allowance in KiB and a reason. A size budget lets a raise through by editing
// one number; this makes a new eager module a line a reviewer has to read.
//
// Pure, so `eager-modules.test.mjs` can drive it with a bundle built on the spot.

const kib = (bytes) => (bytes / 1024).toFixed(1);

/**
 * The problems with the core's modules, as messages that say what to do. Empty when it passes.
 *
 * @param {{ modules: Record<string, number> }} meta  the core's inputs with their bytes
 * @param {Record<string, { kib: number, reason: string }>} allow  `scripts/eager-modules.json`
 * @param {number} budgetBytes  the `extension.js` budget the allowances must fit in
 * @returns {string[]}
 */
export function checkEagerModules(meta, allow, budgetBytes) {
  const problems = [];
  for (const [file, bytes] of Object.entries(meta.modules).filter(([f]) => f.startsWith("src/"))) {
    const entry = allow[file];
    if (!entry) {
      problems.push(
        `new eager module ${file} (${kib(bytes)} KiB): put it behind \`lazyFeature\` (src/lazyFeatures.ts, scripts/lazy-features.mjs), or add it to scripts/eager-modules.json with the reason it must load at activation.`,
      );
    } else if (bytes > entry.kib * 1024) {
      problems.push(
        `${file} is ${kib(bytes)} KiB, over its allowance of ${entry.kib} KiB in scripts/eager-modules.json: move the new code behind \`lazyFeature\`, or raise the allowance in the PR with the reason.`,
      );
    }
  }
  for (const [file, entry] of Object.entries(allow)) {
    if (typeof entry?.kib !== "number" || !(entry.kib > 0) || typeof entry.reason !== "string" || entry.reason.trim() === "") {
      problems.push(`scripts/eager-modules.json: ${file} needs a positive \`kib\` and a \`reason\`.`);
    }
  }
  // A loose upper bound: the budget also covers the packages (about 430 KiB) and the wrapper, which the
  // allowances do not count, so this only catches a runaway list. It is tightened when slice 11 resets
  // the budgets (this slice changes no budget number).
  const total = Object.values(allow).reduce((sum, e) => sum + (Number(e?.kib) || 0), 0);
  if (total * 1024 > budgetBytes) {
    problems.push(
      `the allowances in scripts/eager-modules.json add up to ${total} KiB, over the extension.js budget of ${(budgetBytes / 1024).toFixed(0)} KiB (a loose upper bound until the budgets are reset in slice 11, as packages count against the budget too): lower an allowance as a module shrinks or leaves the core, and remove the entries of modules that went lazy.`,
    );
  }
  return problems;
}

/** Listed modules the core no longer holds: not an error, but the list should shrink with them. */
export function staleEagerEntries(meta, allow) {
  return Object.keys(allow).filter((file) => !(file in meta.modules));
}

/**
 * The `src/` modules a web bundle holds outside `src/web/`: the ones the web build shares with the
 * desktop. `lazyFeature.ts` must not be one of them, since a browser has no `out/features/` to load.
 */
export function checkWebShared(meta, listed) {
  const shared = Object.keys(meta.modules).filter((f) => f.startsWith("src/") && !f.startsWith("src/web/"));
  const problems = [];
  for (const file of shared) {
    if (/^src\/lazyFeature(?:Core|s)?\.ts$/.test(file)) {
      problems.push(`${file} is in the web bundle: it \`require\`s out/features/, which a browser has no filesystem for. A module the web build shares must not import \`lazyFeature\`.`);
    } else if (!listed.includes(file)) {
      problems.push(`${file} is new in the web bundle (shared with the desktop): add it to WEB_SHARED_MODULES in scripts/check-bundle.mjs if it is meant to be, or stop src/web/ reaching it.`);
    }
  }
  return problems;
}
