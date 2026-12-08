import * as vscode from "vscode";
import { writeFileSync } from "node:fs";
export function activate(){ writeFileSync(process.env.PROBE_OUT+"/b.json", JSON.stringify({ok:true, v: typeof vscode.window.showInformationMessage})); }
