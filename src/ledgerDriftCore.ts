// The portable half of the Environments view's data (#150), moved out of
// `environmentsCore.ts` so the deployment diagram (#266) shares it without pulling
// that module's imports (`migrationsCore` reaches Node's `path`): `bynk.deploy.lock`
// read for what is deployed where, and the drift states a contract diff's service
// rows come to, with the words the Environments view uses for them. No `vscode`
// import and no Node import. `environmentsCore.ts` re-exports every name, so its
// importers are unchanged.
//
// The lock's format is the driver's `DeployLock` (bynk v0.614.0,
// `bynk/src/deploy/ledger.rs`): TOML, `version = 1`, then
// `[environments.<env>.workers.<worker>]` with `deployed = true` and a
// `[…contracts]` table of service name → contract hash. A Worker group
// (`[deploy.workers.<key>]`) is one ledger Worker keyed by the group's key; its
// record also holds `contexts` (the members as of the push) and, when `name`
// overrides the key, `script`.

import type { CdService } from "./webview/contractDiffTypes";

/** One Worker the ledger records in an environment. */
export interface WorkerRecord {
  /** The ledger's key: the Worker-directory form of the context (`shop-payment`). */
  worker: string;
  /** Whether a push of it succeeded. */
  deployed: boolean;
  /** Service → contract hash the Worker provides (what is live). `undefined`
   *  when the ledger holds no contract record for it (an older driver's push). */
  contracts: Record<string, string> | undefined;
  /** A group Worker's members as of the push that recorded it (`contexts`);
   *  absent for a context on its own Worker and for a ledger from before groups. */
  contexts?: string[];
  /** The Cloudflare script name when it is not the key (a group's `name`). */
  script?: string;
}

export interface LedgerEnvironment {
  name: string;
  workers: WorkerRecord[];
}

// ---------------------------------------------------------------------------
// A reader for the TOML subset the ledger uses.

/** Split a TOML dotted key (`a."b.c".d`) into its parts; `undefined` if malformed. */
export function splitDottedKey(text: string): string[] | undefined {
  const parts: string[] = [];
  let i = 0;
  const n = text.length;
  for (;;) {
    while (i < n && (text[i] === " " || text[i] === "\t")) i++;
    let part = "";
    if (text[i] === '"' || text[i] === "'") {
      const q = text[i++];
      for (; i < n && text[i] !== q; i++) {
        if (q === '"' && text[i] === "\\" && i + 1 < n) i++;
        part += text[i];
      }
      if (i >= n) return undefined;
      i++;
    } else {
      const m = /^[A-Za-z0-9_-]+/.exec(text.slice(i));
      if (!m) return undefined;
      part = m[0];
      i += part.length;
    }
    parts.push(part);
    while (i < n && (text[i] === " " || text[i] === "\t")) i++;
    if (i >= n) return parts;
    if (text[i] !== ".") return undefined;
    i++;
  }
}

/** A `key = value` line, with a basic- or literal-string, boolean or
 *  string-array value (an array on one line; the driver writes it so). */
function keyValue(line: string): { key: string; value: string | boolean | string[] } | undefined {
  const m = /^\s*("(?:[^"\\]|\\.)*"|'[^']*'|[A-Za-z0-9_-]+)\s*=\s*(.*?)\s*(?:#.*)?$/.exec(line);
  if (!m) return undefined;
  const key = splitDottedKey(m[1]);
  if (!key || key.length !== 1) return undefined;
  const raw = m[2];
  if (raw === "true") return { key: key[0], value: true };
  if (raw === "false") return { key: key[0], value: false };
  if (raw.startsWith("[")) {
    const list = /^\[(.*)\]/.exec(raw);
    if (!list) return undefined;
    return { key: key[0], value: [...list[1].matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((x) => x[1] ?? x[2]) };
  }
  const s = /^"((?:[^"\\]|\\.)*)"/.exec(raw);
  if (s) return { key: key[0], value: s[1].replace(/\\(.)/g, "$1") };
  const l = /^'([^']*)'/.exec(raw);
  if (l) return { key: key[0], value: l[1] };
  return undefined;
}

/** Parse `bynk.deploy.lock`. Lenient: fields it does not know are ignored, so a
 *  driver that adds to the ledger does not break the view. Throws when the text
 *  has no `version` (the driver treats that as corruption too). */
export function parseDeployLock(text: string): LedgerEnvironment[] {
  if (!/^\s*version\s*=\s*\d+/m.test(text)) throw new Error("not a bynk.deploy.lock (no `version`)");
  const envs = new Map<string, Map<string, WorkerRecord>>();
  let target: { env: string; worker: string; table: "worker" | "contracts" } | undefined;
  for (const line of text.split(/\r?\n/)) {
    const header = /^\s*(\[\[?)\s*(.*?)\s*\]\]?\s*(?:#.*)?$/.exec(line);
    if (header && !/^\s*[A-Za-z0-9_"'-]+\s*=/.test(line)) {
      target = undefined;
      if (header[1] === "[[") continue;
      const key = splitDottedKey(header[2]);
      if (!key || key[0] !== "environments" || key.length < 2) continue;
      const env = key[1];
      if (!envs.has(env)) envs.set(env, new Map());
      if (key.length >= 4 && key[2] === "workers") {
        const workers = envs.get(env) as Map<string, WorkerRecord>;
        const worker = key[3];
        if (!workers.has(worker)) workers.set(worker, { worker, deployed: false, contracts: undefined });
        if (key.length === 4) target = { env, worker, table: "worker" };
        else if (key.length === 5 && key[4] === "contracts") {
          const rec = workers.get(worker) as WorkerRecord;
          rec.contracts ??= {};
          target = { env, worker, table: "contracts" };
        }
      }
      continue;
    }
    if (!target) continue;
    const kv = keyValue(line);
    if (!kv) continue;
    const rec = (envs.get(target.env) as Map<string, WorkerRecord>).get(target.worker) as WorkerRecord;
    if (target.table === "worker" && kv.key === "deployed" && typeof kv.value === "boolean") rec.deployed = kv.value;
    else if (target.table === "worker" && kv.key === "contexts" && Array.isArray(kv.value)) rec.contexts = kv.value.length > 0 ? kv.value : undefined;
    else if (target.table === "worker" && kv.key === "script" && typeof kv.value === "string") rec.script = kv.value;
    else if (target.table === "contracts" && typeof kv.value === "string") (rec.contracts as Record<string, string>)[kv.key] = kv.value;
  }
  return [...envs.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, workers]) => ({
      name,
      workers: [...workers.values()].sort((a, b) => a.worker.localeCompare(b.worker)),
    }));
}

// ---------------------------------------------------------------------------
// Drift

/** How a context's live contracts stand against the working tree. */
export type DriftState = "in-sync" | "compatible" | "breaking" | "changed" | "added" | "removed" | "unknown";

const SEVERITY: Record<DriftState, number> = {
  "in-sync": 0,
  added: 1,
  compatible: 2,
  removed: 3,
  // Not known to be in sync, and not known to be gone: worse than a removal, short of a change.
  unknown: 4,
  changed: 5,
  breaking: 6,
};

/** One service row's drift: the compatibility verdict when the ledger and the
 *  build both recorded structure, else the bare hash comparison. */
export function serviceDrift(s: CdService): DriftState {
  if (s.status === "added") return "added";
  if (s.status === "removed") return "removed";
  if (s.status === "unknown") return "unknown";
  return s.compat?.verdict ?? "changed";
}

/** The worst of some states (`in-sync` for none). */
export function worstDrift(states: DriftState[]): DriftState {
  return states.reduce<DriftState>((w, s) => (SEVERITY[s] > SEVERITY[w] ? s : w), "in-sync");
}

const DRIFT_LABEL: Record<DriftState, string> = {
  "in-sync": "in sync",
  compatible: "compatible change",
  breaking: "breaking change",
  changed: "contract changed",
  added: "new service",
  removed: "service removed",
  unknown: "not classified (a file does not parse)",
};

export function driftLabel(s: DriftState): string {
  return DRIFT_LABEL[s];
}
