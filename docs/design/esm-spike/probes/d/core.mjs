import * as vscode from "vscode";
import { writeFileSync } from "node:fs";
export async function activate(ctx){ const lazy = await import("./lazy.mjs"); writeFileSync(process.env.PROBE_OUT+"/d.json", JSON.stringify({ok:true, lazy: lazy.hello(), cmds: typeof vscode.commands.registerCommand})); }
