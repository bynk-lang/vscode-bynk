// #2472, #333 slice 7: `bynk deps` for a project, as the Project view (`projectTree.ts`) and the upgrade
// lenses (`dependencies.ts`) both read it. Its answers are cached by manifest directory, so the module
// that holds the cache is one instance: it is `coreKeeps` in `scripts/lazy-features.mjs`, and the two
// bodies take it from the core.

import * as fs from "node:fs";
import * as path from "node:path";

import { runBynk } from "./cli";
import { type DepRow, depsArgs, parseDeps } from "./dependenciesDepsCore";
import { depsKey, statStamp } from "./refreshScope";

/** `bynk deps` for the project at `root` (`fresh` skips the cache): `undefined` when the driver is
 *  missing or does not know the command (an older toolchain). Never throws. */
export async function loadDependencies(root: string, fresh = false): Promise<DepRow[] | undefined> {
  const key = depsKey(await stamp(path.join(root, "bynk.toml")), await stamp(path.join(root, "bynk.lock")));
  const hit = depsCache.get(root);
  if (!fresh && hit?.key === key) return hit.rows;
  try {
    const r = await runBynk(depsArgs(), root);
    const rows = r.code === 0 ? parseDeps(r.stdout) : undefined;
    // Only an answer is remembered: no driver, or one that doesn't know the
    // command, is asked again next time.
    if (rows) depsCache.set(root, { key, rows });
    return rows;
  } catch {
    return undefined;
  }
}

/** `bynk deps` answers by manifest directory, valid while neither the manifest
 *  nor the lock has changed (a save elsewhere in the project leaves it alone). */
const depsCache = new Map<string, { key: string; rows: DepRow[] }>();

async function stamp(file: string): Promise<string> {
  try {
    return statStamp(await fs.promises.stat(file));
  } catch {
    return statStamp(undefined);
  }
}
