import * as vscode from "vscode";
import { writeFileSync } from "node:fs";
export function activate(ctx){ writeFileSync(process.env.PROBE_OUT+"/a.json", JSON.stringify({ok:true, hasCommands: typeof vscode.commands.registerCommand, keys:Object.keys(vscode).length, esm: typeof require==="undefined", importMeta: import.meta.url})); }
