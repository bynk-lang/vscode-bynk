// Does the pinned release's wasm module serve `bynk/typeModel`? (#327, question 9.) The web
// build's language server (src/web/server.ts) is not `bynk-lsp`: it answers requests by calling
// the `bynk_*` functions the module exports, so a request is servable on the web only if the
// module has a function for it. Report-only (exit 0 either way): re-run it after a pin bump. Since v0.909.1 the module exports `bynk_type_model_project` and the web build serves Show Domain Model from it (#327).
//
//   node scripts/fetch-web-assets.mjs && node scripts/check-wasm-type-model.mjs

import fs from "node:fs";
import path from "node:path";
import { root } from "./release-assets.mjs";

const wasm = path.join(root, "wasm");
const exported = [...fs.readFileSync(path.join(wasm, "bynk_wasm.js"), "utf8").matchAll(/^export function (\w+)/gm)].map((m) => m[1]);
const binary = fs.readFileSync(path.join(wasm, "bynk_wasm_bg.wasm")).toString("latin1");
const mentions = /type_?model|typeModel/i.test(binary);
console.log(`exports: ${exported.join(", ")}`);
console.log(`a type-model export: ${exported.some((n) => /type_?model/i.test(n))}`);
console.log(`'typeModel' anywhere in the module: ${mentions}`);
