// #333: the `bynk migrate status --format json` document and what a status run came to: the part of the State Migrations view the
// core keeps, since `migrationsStore.ts` (the store the Project view, the deploy readiness check and the environments view read) classifies
// a status run with it. The rest of the view's pure logic (the sweep, the confirmation rule, the plan's markup) is in `migrationsCore.ts`,
// which five bodies each bundle the parts they use (deploy, deployment diagram, Project view, revert and scenario: `features/*.js`), as a copy in each, since it holds no state. No `vscode` import. See `migrationsCore.ts` for the
// driver contract.

/** One valid `migrate from N` step. */
export interface MigrationStep {
  from: number;
  /** The oldest stored version the step covers (`coversFrom..=from`). */
  coversFrom: number;
}

/** One agent class's migration state, as `bynk migrate status` reports it. */
export interface ClassStatus {
  /** `<context>.<Agent>`, the schema lock's key. */
  class: string;
  version: number;
  floor: number;
  oldestReadable: number;
  steps: MigrationStep[];
  /** Stored versions a record cannot be read forward from (`NoMigrationPath`). */
  withoutPath: number[];
  /** The environments `bynk.deploy.lock` records the class's Worker in. */
  deployedTo: string[];
  /** A state change deployed data cannot be read through, still waiting on a
   *  step. Absent from a driver that predates it (bynk-lang/bynk#5010), and
   *  `null`/absent for a class with nothing pending: both read as no change. */
  pending?: PendingChange;
}

/** The state change a class is waiting on (`bynk.agent.non_additive_state_change`),
 *  against the version `bynk.schema.lock` records. */
export interface PendingChange {
  lockedVersion: number;
  removed: { name: string; kind: string; type: string }[];
  retyped: { name: string; oldType: string; newType: string; detail: string }[];
  rekinded: { name: string; detail: string }[];
  renameHints: { from: string; to: string }[];
  renameAmbiguous: boolean;
  /** Whether a `migrate from N` step for the locked version exists. */
  stepExists: boolean;
}

/** One error of the project the report lists beside its classes. */
export interface MigrateError {
  code: string;
  message: string;
  /** `path:line:col`, when the error has a source file. */
  location?: string;
}

/** A parsed status document. `errors` is empty from a driver that predates it. */
export interface MigrateReport {
  classes: ClassStatus[];
  errors: MigrateError[];
}

const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);
const str = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

function parsePending(v: unknown): PendingChange | undefined {
  if (!v || typeof v !== "object") return undefined;
  const r = rec(v);
  return {
    lockedVersion: num(r.locked_version),
    removed: arr(r.removed).map((x) => ({ name: str(rec(x).name), kind: str(rec(x).kind), type: str(rec(x).type) })),
    retyped: arr(r.retyped).map((x) => ({
      name: str(rec(x).name),
      oldType: str(rec(x).old_type),
      newType: str(rec(x).new_type),
      detail: str(rec(x).detail),
    })),
    rekinded: arr(r.rekinded).map((x) => ({
      name: str(rec(x).name),
      // The driver's shape for a storage-kind change is not pinned by a golden yet:
      // keep whatever description it gives.
      detail: str(rec(x).detail, str(rec(x).new_kind)),
    })),
    renameHints: arr(r.rename_hints).map((x) => ({ from: str(rec(x).from), to: str(rec(x).to) })),
    renameAmbiguous: r.rename_ambiguous === true,
    stepExists: r.step_exists === true,
  };
}

/** Parse the status document. Lenient: unknown fields are ignored and a missing
 *  list reads as empty, so a driver that adds to the report does not break the
 *  view. `pending` and `errors` (bynk-lang/bynk#5010) are read only when present.
 *  Throws only when the text is not a JSON object with `classes`. */
export function parseMigrateReport(text: string): MigrateReport {
  const o = rec(JSON.parse(text) as unknown);
  if (!Array.isArray(o.classes)) throw new Error("not a `bynk migrate status` report (no `classes`)");
  const classes = o.classes.map((c): ClassStatus => {
    const r = rec(c);
    const version = num(r.version);
    const pending = parsePending(r.pending);
    return {
      class: str(r.class),
      version,
      floor: num(r.floor),
      oldestReadable: num(r.oldest_readable, version),
      steps: arr(r.steps).map((s) => {
        const x = rec(s);
        return { from: num(x.from), coversFrom: num(x.covers_from, num(x.from)) };
      }),
      withoutPath: arr(r.without_path).map((v) => num(v)),
      deployedTo: arr(r.deployed_to).map((v) => str(v)),
      ...(pending ? { pending } : {}),
    };
  });
  const errors = arr(o.errors).map((e): MigrateError => {
    const x = rec(e);
    const location = str(x.location);
    return { code: str(x.code), message: str(x.message), ...(location ? { location } : {}) };
  });
  return { classes, errors };
}

/** The classes of a status document (see `parseMigrateReport`). */
export function parseMigrateStatus(text: string): ClassStatus[] {
  return parseMigrateReport(text).classes;
}

/** What a status run came to: a report to show, or the driver's refusal. */
export type StatusOutcome =
  | { kind: "status"; classes: ClassStatus[]; errors?: MigrateError[] }
  | { kind: "failed"; detail: string };

/** Classify a finished `bynk migrate status --format json` run.
 *
 *  Exit `0` is a report. Since bynk-lang/bynk#5010 exit `1` is also one when the
 *  source has a compile error (a pending change included), and the report is
 *  printed in full; a driver that predates it exits `1` with nothing on stdout
 *  (its refusal is on stderr), which stays a failure here. Any other exit, or
 *  output that is not a report, is a failure. */
export function statusOutcome(result: { code: number | null; stdout: string; stderr: string }): StatusOutcome {
  if (result.code === 0 || result.code === 1) {
    try {
      const report = parseMigrateReport(result.stdout);
      return { kind: "status", classes: report.classes, errors: report.errors };
    } catch {
      /* fall through: report what the driver printed */
    }
  }
  return { kind: "failed", detail: (result.stderr || result.stdout).trim() };
}
