// The baseline for the host run: today's CommonJS build (`npm run build`'s `out/`), staged the same way as
// `build-esm.mjs` stages the ESM one, so the two differ in nothing but the bundles.
//   node docs/design/esm-spike/stage-baseline.mjs --stage <dir>
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
// Refuse a stage that is, contains or lies inside the repository: it is deleted and rewritten.
function checkedStage(value, root) {
  if (!value || value.startsWith("--")) throw new Error("--stage <dir> is required: a scratch folder outside the repository");
  const dir = path.resolve(value);
  const down = path.relative(root, dir); // dir relative to the repo
  const up = path.relative(dir, root); // the repo relative to dir
  const within = (r) => r === "" || (!r.startsWith("..") && !path.isAbsolute(r));
  if (within(down) || within(up)) throw new Error(`--stage ${dir} is the repository, inside it or above it; use a scratch folder elsewhere`);
  return dir;
}
const i = process.argv.indexOf("--stage");
const stage = checkedStage(i < 0 ? undefined : process.argv[i + 1], root);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
delete pkg.scripts;
writeFileSync(path.join(stage, "package.json"), JSON.stringify(pkg, null, 2));
for (const f of ["README.md", "LICENSE-MIT", "LICENSE-APACHE", "language-configuration.json"]) if (existsSync(path.join(root, f))) cpSync(path.join(root, f), path.join(stage, f));
for (const d of ["assets", "snippets", "syntaxes", "themes", "walkthroughs", "out"]) if (existsSync(path.join(root, d))) cpSync(path.join(root, d), path.join(stage, d), { recursive: true });
console.log(`staged the CommonJS build -> ${stage}`);
