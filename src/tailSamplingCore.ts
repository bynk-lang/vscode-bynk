// #224 slice 4 (docs/design/production-observability.md, 2.5, 5.2 and 5.5): what the extension can know
// about sampled request tracing for an environment, and what it says about it.
//
// Sampling is a **deploy-time build option** (`[deploy.environments.<env>] trace_sample`, bynk
// `manifest.md`), not a runtime switch. The manifest says what is *configured*. What the **deployed**
// Worker was built with is what the last deploy recorded in `bynk.deploy.lock`, which `bynk tail` reports
// on `tail_started` as `trace_sample` (bynk-lang/bynk#5052, v0.908.22); where it does, the pages say
// "deployed at 1%" and, apart from that, what `bynk.toml` configures now and "seen: N sampled requests".
// Where it does not (the lock records none, or does not say), nothing is claimed about what is deployed:
// the old "configured, apart from seen" is all they say, never "tracing is on" (5.5). The extension reads
// `bynk.toml` lexically and read-only; it never edits it and never deploys.
//
// No `vscode` import, so the unit tests compile against it directly.

export type Sampling = { kind: "rate"; rate: number } | { kind: "off" } | { kind: "absent" };

export interface SamplingRead {
  sampling: Sampling;
  /** 0-based line of the `[deploy.environments.<env>]` header, for "Open bynk.toml"; undefined when the table is absent. */
  headerLine: number | undefined;
}

const TABLE = /^\s*\[\s*deploy\s*\.\s*environments\s*\.\s*(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/;
const ANY_TABLE = /^\s*\[/;
const KEY = /^\s*trace_sample\s*=\s*([0-9eE+._-]+)\s*(?:#.*)?$/;

/** The `trace_sample` the manifest sets for `environment`, from the text of `bynk.toml`. Only the
 *  table form (`[deploy.environments.staging]`) is read; anything else reads as absent. */
export function readTraceSample(toml: string, environment: string): SamplingRead {
  const lines = toml.split(/\r?\n/);
  let inTable = false;
  let headerLine: number | undefined;
  let sampling: Sampling = { kind: "absent" };
  for (const [i, line] of lines.entries()) {
    const table = TABLE.exec(line);
    if (table) {
      inTable = (table[1] ?? table[2] ?? table[3]) === environment;
      if (inTable && headerLine === undefined) headerLine = i;
      continue;
    }
    if (ANY_TABLE.test(line)) {
      inTable = false;
      continue;
    }
    if (!inTable) continue;
    const key = KEY.exec(line);
    if (!key) continue;
    const rate = Number(key[1]);
    if (Number.isFinite(rate) && rate >= 0 && rate <= 1) sampling = rate > 0 ? { kind: "rate", rate } : { kind: "off" };
  }
  return { sampling, headerLine };
}

/** `0.01` as `1%`, `0.125` as `12.5%`. */
export function ratePhrase(rate: number): string {
  return `${Number((rate * 100).toFixed(2))}%`;
}

export type TracesPrecheck =
  | { kind: "ok"; line: string }
  | { kind: "no-sampling"; message: string }
  | { kind: "status"; message: string };

/** What **Watch Production Traces…** checks before it starts (5.2): that `bynk.production.status` lets a
 *  successful request through (`error` would hide every sampled success), and whether any sampling is
 *  configured (without it no trace will arrive; exceptions still do). */
export function tracesPrecheck(input: { environment: string; sampling: Sampling; status: readonly string[] }): TracesPrecheck {
  if (input.status.length > 0) {
    return {
      kind: "status",
      message: `Sampled request traces are requests that mostly succeed, and \`bynk.production.status\` is set to \`${input.status.join(", ")}\`, which hides them. Set it to \`all\` (the default) to watch traces.`,
    };
  }
  if (input.sampling.kind !== "rate") {
    return {
      kind: "no-sampling",
      message: `No \`trace_sample\` was found for ${input.environment} in bynk.toml (only the \`[deploy.environments.${input.environment}]\` table form is read), so request traces may not arrive. Exceptions still will. Sampling is a deploy-time setting: add \`trace_sample = 0.01\` under \`[deploy.environments.${input.environment}]\` and redeploy.`,
    };
  }
  return { kind: "ok", line: `Sampling is configured at ${ratePhrase(input.sampling.rate)} of requests for ${input.environment} (from bynk.toml); it takes effect at the next \`bynk deploy --env ${input.environment}\`.` };
}

export interface ProductionInfo {
  environments: Array<{
    name: string;
    sampling: Sampling;
    seen: number;
    /** The rate the last deploy recorded (a fraction), `"mixed"` when the watched Workers' deploys recorded
     *  different ones, or undefined when none says (#5052). */
    deployed?: number | "mixed";
  }>;
}

/** The note a page shows under its picker (5.5): configured, apart from seen. Plain text. */
export function productionNote(info: ProductionInfo | undefined): string | undefined {
  if (!info || info.environments.length === 0) return undefined;
  return info.environments
    .map((e) => {
      const configured =
        e.sampling.kind === "rate" ? `sampling configured at ${ratePhrase(e.sampling.rate)} (from bynk.toml)` : "no sampling found in bynk.toml";
      const seen = `${e.seen} sampled request${e.seen === 1 ? "" : "s"} seen in this watch.`;
      if (e.deployed === undefined) return `Production ${e.name}: ${configured}; ${seen}`;
      if (e.deployed === "mixed") return `Production ${e.name}: the Workers were last deployed with different sampling rates; ${configured}; ${seen}`;
      // What was deployed is the last deploy's record; the manifest is what the next deploy will use.
      const deployed = `sampling deployed at ${ratePhrase(e.deployed)} (recorded at the last deploy)`;
      const now = e.sampling.kind === "rate" ? e.sampling.rate : 0;
      const next = e.sampling.kind === "rate" && now === e.deployed ? "" : e.sampling.kind === "rate" ? `; bynk.toml now says ${ratePhrase(now)}, which takes effect at the next deploy` : "; bynk.toml has none now";
      return `Production ${e.name}: ${deployed}${next}; ${seen}`;
    })
    .join(" ");
}

/** The caveat a comparison across sources carries (5.3): a production duration is measured on Cloudflare. */
export const CROSS_SOURCE_NOTE =
  "One request was measured on Cloudflare and the other on your machine: the difference is not only your code (cold starts, the network and a different CPU are in it).";

/** The caveat a production request carries on its own. */
export function productionTimingNote(environment: string): string {
  return `A sampled production request (${environment}), measured on Cloudflare: cold starts and the network are in these times.`;
}
