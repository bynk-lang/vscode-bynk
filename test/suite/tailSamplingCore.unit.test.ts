// #224 slice 4: what is known about sampled tracing from bynk.toml, and what is said about it (5.2, 5.5).

import * as assert from "assert";

import { CROSS_SOURCE_NOTE, productionNote, productionTimingNote, ratePhrase } from "../../src/tailSamplingCore";
import { readTraceSample, tracesPrecheck } from "../../src/tailSamplingReadCore";

const TOML = `[project]
name = "shop"

[deploy.environments.staging]
trace_sample = 0.01   # one in a hundred

[deploy.environments."prod.eu"]
trace_sample = 1

[deploy.environments.qa]
other = 1

[deploy.environments.off]
trace_sample = 0
`;

describe("readTraceSample", () => {
  it("reads the rate and the line of the table header", () => {
    assert.deepStrictEqual(readTraceSample(TOML, "staging"), { sampling: { kind: "rate", rate: 0.01 }, headerLine: 3 });
  });
  it("reads a quoted environment name and an integer rate", () => {
    assert.deepStrictEqual(readTraceSample(TOML, "prod.eu").sampling, { kind: "rate", rate: 1 });
  });
  it("reads 0 as off, a table with no key as absent (with its line), and a missing table as absent with no line", () => {
    assert.deepStrictEqual(readTraceSample(TOML, "off").sampling, { kind: "off" });
    assert.deepStrictEqual(readTraceSample(TOML, "qa"), { sampling: { kind: "absent" }, headerLine: 9 });
    assert.deepStrictEqual(readTraceSample(TOML, "nope"), { sampling: { kind: "absent" }, headerLine: undefined });
  });
  it("does not read another table's key, or a value out of range", () => {
    assert.deepStrictEqual(readTraceSample("[project]\ntrace_sample = 0.5\n", "staging").sampling, { kind: "absent" });
    assert.deepStrictEqual(readTraceSample("[deploy.environments.staging]\ntrace_sample = 1.5\n", "staging").sampling, { kind: "absent" });
    assert.deepStrictEqual(readTraceSample("[deploy.environments.staging]\ntrace_sample = \"x\"\n", "staging").sampling, { kind: "absent" });
  });
  it("copes with CRLF and a file with no tables", () => {
    assert.deepStrictEqual(readTraceSample("[deploy.environments.staging]\r\ntrace_sample = 0.25\r\n", "staging").sampling, { kind: "rate", rate: 0.25 });
    assert.deepStrictEqual(readTraceSample("", "staging"), { sampling: { kind: "absent" }, headerLine: undefined });
  });
});

describe("ratePhrase", () => {
  it("is a percentage", () => {
    assert.strictEqual(ratePhrase(0.01), "1%");
    assert.strictEqual(ratePhrase(0.125), "12.5%");
    assert.strictEqual(ratePhrase(1), "100%");
  });
});

describe("tracesPrecheck (5.2)", () => {
  const rate = { kind: "rate" as const, rate: 0.01 };
  it("is ok with sampling configured and no status filter, and says it takes effect at the next deploy", () => {
    const r = tracesPrecheck({ environment: "staging", sampling: rate, status: [] });
    assert.ok(r.kind === "ok" && /1% of requests for staging \(from bynk.toml\)/.test(r.line) && /next `bynk deploy --env staging`/.test(r.line));
  });
  it("refuses a status filter, because it hides the sampled successes", () => {
    const r = tracesPrecheck({ environment: "staging", sampling: rate, status: ["error"] });
    assert.ok(r.kind === "status" && /hides them/.test(r.message) && /`all`/.test(r.message));
  });
  it("says nothing will arrive without sampling, how to set it, and that exceptions still do", () => {
    for (const sampling of [{ kind: "off" as const }, { kind: "absent" as const }]) {
      const r = tracesPrecheck({ environment: "staging", sampling, status: [] });
      assert.ok(r.kind === "no-sampling" && /request traces may not arrive/.test(r.message) && /only the .*table form is read/.test(r.message) && /Exceptions still will/.test(r.message) && /\[deploy\.environments\.staging\]/.test(r.message) && /redeploy/.test(r.message));
    }
  });
});

describe("productionNote (5.5: configured, apart from seen)", () => {
  it("says configured and seen separately, never that tracing is on", () => {
    const text = productionNote({ environments: [{ name: "staging", sampling: { kind: "rate", rate: 0.01 }, seen: 31 }] });
    assert.strictEqual(text, "Production staging: sampling configured at 1% (from bynk.toml); 31 sampled requests seen in this watch.");
    assert.ok(!/is on|enabled/.test(text ?? ""));
  });
  it("singular, no sampling found, several environments", () => {
    assert.match(productionNote({ environments: [{ name: "qa", sampling: { kind: "absent" }, seen: 1 }] }) ?? "", /no sampling found in bynk.toml; 1 sampled request seen/);
    assert.match(productionNote({ environments: [{ name: "a", sampling: { kind: "off" }, seen: 0 }, { name: "b", sampling: { kind: "rate", rate: 1 }, seen: 2 }] }) ?? "", /Production a: .*Production b: sampling configured at 100%/);
  });
  it("says what the last deploy recorded (#5052), apart from what bynk.toml says now and what was seen", () => {
    const note = (sampling: never, deployed: number | "mixed" | undefined) => productionNote({ environments: [{ name: "staging", sampling, seen: 2, deployed }] });
    assert.strictEqual(note({ kind: "rate", rate: 0.01 } as never, 0.01), "Production staging: sampling deployed at 1% (recorded at the last deploy); 2 sampled requests seen in this watch.");
    assert.match(note({ kind: "rate", rate: 0.05 } as never, 0.01) ?? "", /deployed at 1% .*; bynk.toml now says 5%, which takes effect at the next deploy; 2 sampled/);
    assert.match(note({ kind: "absent" } as never, 0.01) ?? "", /deployed at 1% .*; bynk.toml has none now;/);
    assert.match(note({ kind: "rate", rate: 0.01 } as never, "mixed") ?? "", /different sampling rates; sampling configured at 1%/);
    assert.ok(!/deployed/.test(note({ kind: "rate", rate: 0.01 } as never, undefined) ?? ""), "the lock says nothing: nothing is claimed about what is deployed");
    assert.ok(!/is on|enabled|off/.test(note({ kind: "absent" } as never, 0.01) ?? ""));
  });
  it("is nothing when nothing is watched", () => {
    assert.strictEqual(productionNote(undefined), undefined);
    assert.strictEqual(productionNote({ environments: [] }), undefined);
  });
});

describe("the timing caveats (5.3)", () => {
  it("say where a production time was measured", () => {
    assert.match(CROSS_SOURCE_NOTE, /Cloudflare/);
    assert.match(CROSS_SOURCE_NOTE, /not only your code/);
    assert.match(productionTimingNote("staging"), /sampled production request \(staging\)/);
  });
});
