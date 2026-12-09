// #333, slice 8: reading the `trace_sample` that `bynk.toml` configures for an environment (lexically, from the
// text of the manifest: the configured rate, not what a deployed Worker was built with, which `tailSamplingCore.ts`
// words separately), and the precheck before tracing. The part of `tailSamplingCore.ts` that only the production
// watch body (`tailHub.ts`) uses; this module is bundled into `out/features/productionWatch.js` alone, so it
// stays out of `extension.js`. No `vscode` import.

import { ratePhrase, type Sampling, type SamplingRead, type TracesPrecheck } from "./tailSamplingCore";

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

