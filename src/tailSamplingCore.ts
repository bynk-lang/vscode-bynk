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

/** `0.01` as `1%`, `0.125` as `12.5%`. */
export function ratePhrase(rate: number): string {
  return `${Number((rate * 100).toFixed(2))}%`;
}

export type TracesPrecheck =
  | { kind: "ok"; line: string }
  | { kind: "no-sampling"; message: string }
  | { kind: "status"; message: string };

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
