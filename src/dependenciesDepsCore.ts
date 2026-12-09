// #333: `bynk deps --format json` and semver precedence: the part of the dependency support the core keeps. `dependenciesLoad.ts`
// (the Project view's and the upgrade lenses' one cache of `bynk deps`) reads the first, and the dev events (`devEvents.ts`) compare
// versions with the second. The rest (search, add, publish, the `bynk.toml` scan, the plan's text) is in `dependenciesCore.ts`, which only
// the dependencies body (`features/dependencies.js`) uses. No `vscode` import.

/** One `[dependencies]` / `[dev-dependencies]` entry, as `bynk deps` reports it. */
export interface DepRow {
  alias: string;
  /** `org/package`. */
  package: string;
  dev: boolean;
  kind: "registry" | "git" | "path";
  /** The version range, git revision or path the manifest asks for. */
  requested: string;
  /** The registry name, git URL or path. */
  source: string;
  /** The version `bynk.lock` pins, when it records one. */
  locked: string | null;
}

export function parseJson(stdout: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(stdout);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export const str = (v: unknown): v is string => typeof v === "string";

/** `bynk deps --format json`, or `undefined` for anything else. */
export function parseDeps(stdout: string): DepRow[] | undefined {
  const doc = parseJson(stdout);
  if (!doc || !Array.isArray(doc.dependencies)) return undefined;
  const rows: DepRow[] = [];
  for (const d of doc.dependencies as Record<string, unknown>[]) {
    if (!str(d.alias) || !str(d.package) || !str(d.requested) || !str(d.source)) return undefined;
    if (d.kind !== "registry" && d.kind !== "git" && d.kind !== "path") return undefined;
    rows.push({
      alias: d.alias,
      package: d.package,
      dev: d.dev === true,
      kind: d.kind,
      requested: d.requested,
      source: d.source,
      locked: str(d.locked) ? d.locked : null,
    });
  }
  return rows;
}

export const depsArgs = (): string[] => ["deps", "--format", "json"];

interface Semver {
  major: number;
  minor: number;
  patch: number;
  pre: string[];
}

export function parseSemver(s: string): Semver | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(s.trim());
  if (!m) return undefined;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split(".") : [] };
}

/** Semver precedence (a release outranks its pre-releases); `NaN` when either
 *  side is not a version. */
export function compareVersions(a: string, b: string): number {
  const x = parseSemver(a);
  const y = parseSemver(b);
  if (!x || !y) return NaN;
  for (const k of ["major", "minor", "patch"] as const) {
    if (x[k] !== y[k]) return x[k] < y[k] ? -1 : 1;
  }
  if (x.pre.length === 0 || y.pre.length === 0) {
    return x.pre.length === y.pre.length ? 0 : x.pre.length === 0 ? 1 : -1;
  }
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return +p < +q ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}
