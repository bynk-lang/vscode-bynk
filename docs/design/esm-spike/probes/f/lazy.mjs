import * as vscode from "vscode"; import { get } from "./state.mjs";
export const vs = vscode; export const read = () => get();
