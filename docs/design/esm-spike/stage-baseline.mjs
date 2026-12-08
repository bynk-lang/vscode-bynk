// The baseline for the host run: today's CommonJS build (`npm run build`'s `out/`), staged the same way as
// `build-esm.mjs` stages the ESM one, so the two differ in nothing but the bundles.
//   node docs/design/esm-spike/stage-baseline.mjs --stage <dir>
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const i = process.argv.indexOf("--stage");
if (i < 0 || !process.argv[i + 1]) throw new Error("--stage <dir> is required");
const stage = path.resolve(process.argv[i + 1]);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
delete pkg.scripts;
writeFileSync(path.join(stage, "package.json"), JSON.stringify(pkg, null, 2));
for (const f of ["README.md", "LICENSE-MIT", "LICENSE-APACHE", "language-configuration.json"]) if (existsSync(path.join(root, f))) cpSync(path.join(root, f), path.join(stage, f));
for (const d of ["assets", "snippets", "syntaxes", "themes", "walkthroughs", "out"]) if (existsSync(path.join(root, d))) cpSync(path.join(root, d), path.join(stage, d), { recursive: true });
console.log(`staged the CommonJS build -> ${stage}`);
