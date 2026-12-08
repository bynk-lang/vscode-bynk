import vscode, { commands } from "vscode";
import { writeFileSync } from "node:fs";
export function activate(){ writeFileSync(process.env.PROBE_OUT+"/c.json", JSON.stringify({ok:true, def: typeof vscode, named: typeof commands.registerCommand, defHasWindow: typeof vscode?.window})); }
