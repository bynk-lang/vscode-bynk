import * as vscode from "vscode";
import * as state from "./state.mjs";
import { writeFileSync } from "node:fs";
export async function activate(){ state.set(5); const lazy = await import("./lazy.mjs"); const lazy2 = await import("./lazy.mjs"); writeFileSync(process.env.PROBE_OUT+"/f.json", JSON.stringify({ok:true, lazyReadsState: lazy.read(), sameInstance: lazy===lazy2, vscodeSame: lazy.vs===vscode})); }
