// #158: promote a request scenario (`.bynk-http`) to a `system`-tier test suite.
// A dependency-free companion to `scenarioCore.ts` (no `vscode` import), so the
// unit tests compile against it directly.
//
// What a `system` case can express (bynk v0.614.0, testing.md):
//   - a call: `api.PUT("/items/:id", "abc", Item { name: "x", qty: 2 }) by Visitor`,
//     the path being the route PATTERN and the arguments typed values, not JSON;
//   - the outcome, typed by the handler: `let Created(item) <- … else { … }` binds
//     the payload of a variant, which is how a value is carried between calls;
//   - a status, only as the variant that carries it (`Created`, `NotFound`, …);
//   - credentials as the case's `by <Actor>`, never a header (a literal
//     `Authorization` is refused on purpose);
//   - extra request headers as a trailing `RequestHeaders.of([...])`;
//   - NOT response headers (`HttpResult` has only `withCookie`, `clearCookie` and
//     `cookies()`), apart from a redirect's `Location`, which is the payload of
//     `Found(url)` and its kin.
//
// Everything a scenario says that this cannot express is listed, never dropped
// silently, and a step that cannot be a call is left out with the steps that read
// it. The suite is a one-way copy.
//
// #333, slice 8: this is the part of the promotion that only the scenario body (`scenario.ts`) uses
// (`promote`, `summarise` and what they alone call). `scenarioPromoteCore.ts` keeps what Generate Edge Cases
// and the notebook also call, which the core holds for the bodies; this module is bundled into
// `out/features/scenario.js` alone, so it stays out of `extension.js`.

import { quote, HTTP_VARIANTS, hasControl, literal, type Payload, type PromoteRoute, type PromoteOptions, type Unsupported, type Promoted, type PromoteResult, type Lit, type LitEnv } from "./scenarioPromoteCore";
import { findRefs, type Resolved, type Scenario, type Step, type Expectation, type PathSeg } from "./scenarioCore";
import { checkResponsePath, fieldKind, parseRef, stepDependencies } from "./scenarioRunCore";
import type { WcRef } from "./webview/wireContractTypes";

// ---------------------------------------------------------------------------
// Captures

/** What a step's response can offer a later one. */
interface Offer {
  /** The variable the payload is bound to, or undefined when not bound. */
  variable?: string;
  payload: Payload;
}

function esc(s: string): string {
  return quote(s).slice(1, -1);
}

/** The expression for a body path under a payload variable: `item.a.b`. A
 *  numeric segment (a list index) has no spelling here. */
function pathExpr(variable: string, path: readonly PathSeg[]): string | undefined {
  let out = variable;
  for (const seg of path) {
    if (typeof seg !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(seg)) return undefined;
    out += `.${seg}`;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The suite

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

interface Made {
  lines: string[];
  offer: Offer;
  expressed: number;
}

/** Turn `scenario`, whose steps are resolved to `resolved`, into a `system`
 *  suite. Refuses when no step can be a call, or when the steps span contexts
 *  (a suite targets one). */
export function promote(scenario: Scenario, resolved: readonly (Resolved | undefined)[], opts: PromoteOptions): PromoteResult {
  const unsupported: Unsupported[] = [];
  const steps = scenario.steps;
  const total = steps.reduce((n, s) => n + s.expects.length, 0);
  const note = (s: Step, line: number, what: string, why: string): void => {
    unsupported.push({ step: s.name, line, what, why });
  };

  // Every step needs its route, and the routes one context.
  const routes: (PromoteRoute | undefined)[] = steps.map((s, i) => {
    const r = resolved[i];
    if (!r) return undefined;
    if ("error" in r) {
      note(s, s.requestLine, `${s.method} ${s.path}`, r.error);
      return undefined;
    }
    return r.route as PromoteRoute;
  });
  const units = [...new Set(routes.filter((r): r is PromoteRoute => !!r).map((r) => r.unit))];
  if (units.length === 0) return { ok: false, reason: "No step resolves to a route, so there is nothing to call.", unsupported };
  if (units.length > 1) {
    return {
      ok: false,
      reason: `A system suite targets one context, and this scenario spans ${units.join(" and ")}. Split it into one scenario per context.`,
      unsupported,
    };
  }
  const unit = units[0];

  // The steps whose answer a later step reads.
  const readLater = new Set(steps.flatMap((s) => stepDependencies(s)));
  const offers = new Map<string, Offer>();
  const skipped = new Set<string>();
  const body: string[] = [];
  let expressed = 0;
  let generated = 0;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const route = routes[i];
    const blockedBy = stepDependencies(step).find((d) => skipped.has(d));
    if (blockedBy) {
      skipped.add(step.name);
      note(step, step.requestLine, `${step.method} ${step.path}`, `reads \`${blockedBy}\`, which is not in the suite`);
      continue;
    }
    if (!route) {
      skipped.add(step.name);
      continue;
    }
    const made = makeStep(step, route, offers, opts, readLater.has(step.name), (line, what, why) => note(step, line, what, why));
    if ("skip" in made) {
      skipped.add(step.name);
      note(step, step.requestLine, `${step.method} ${step.path}`, made.skip);
      continue;
    }
    generated++;
    expressed += made.expressed;
    offers.set(step.name, made.offer);
    body.push(...made.lines);
  }

  if (generated === 0) return { ok: false, reason: "No step could be written as a call.", unsupported };

  const head = [
    `// Promoted from ${opts.name} by Bynk: Promote Scenario to Test Suite.`,
    "// A one-way copy: edits here are not carried back to the scenario, and the scenario",
    "// is not regenerated from this suite.",
    `// ${opts.actorRule}`,
  ];
  if (unsupported.length > 0 || expressed < total) {
    head.push("//", `// Not expressed (${total - expressed} of ${total} expectation${total === 1 ? "" : "s"}, ${steps.length - generated} of ${steps.length} step${steps.length === 1 ? "" : "s"} left out):`);
    for (const u of unsupported) head.push(`//   - ${u.step} (line ${u.line + 1}): ${oneLine(u.what)}: ${oneLine(u.why)}`);
  }
  const caseName = opts.name.replace(/^.*[\\/]/, "").replace(/\.bynk-http$/, "");
  const text = [
    ...head,
    `suite ${unit} as system {`,
    `\tcase ${quote(caseName)} {`,
    ...body.slice(0, body.at(-1) === "" ? -1 : undefined).map((l) => (l === "" ? "" : `\t\t${l}`)),
    "\t}",
    "}",
    "",
  ].join("\n");
  return { ok: true, unit, text, steps: steps.length, generated, expectations: total, expressed, unsupported, runsAs: opts.actorRule };
}

const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();

/** The step as a call and its assertions, or why it cannot be one. */
function makeStep(
  step: Step,
  route: PromoteRoute,
  offers: ReadonlyMap<string, Offer>,
  opts: PromoteOptions,
  readLater: boolean,
  report: (line: number, what: string, why: string) => void,
): Made | { skip: string } {
  if (!route.service) return { skip: "the language server did not name the service that serves it" };
  if (!IDENT.test(step.name)) return { skip: "its name is not an identifier" };
  const env = route.model.envelope;
  if (env.kind === "Raw") return { skip: `it sends a raw ${env.contentType} body, which a suite cannot spell as JSON` };
  const params = env.kind === "Keyed" ? env.params : env.kind === "Bare" ? [{ name: env.param, shape: env.shape }] : [];

  // Captures a request mentions: each becomes the expression that reads it.
  const captureExprs: string[] = [];
  const captureOf = (ref: string): Lit => {
    const p = parseRef(ref);
    if ("error" in p) return { why: p.error };
    if (p.kind === "env") return { why: "an environment value is never written into a suite (credentials are the case's `by` actor)" };
    if (p.kind === "status") return { why: "a status can't be read as a value, only matched as a variant" };
    const offer = offers.get(p.step);
    if (!offer) return { why: `\`${p.step}\` is not in the suite` };
    if (p.kind === "header") {
      if (p.name.toLowerCase() === "location" && offer.payload === "location" && offer.variable) return { text: offer.variable };
      return { why: `a ${p.name} header can't be read; only a redirect's Location is, as its payload` };
    }
    if (offer.payload !== "value" && offer.payload !== "message") return { why: `\`${p.step}\`'s answer carries no body` };
    if (!offer.variable) return { why: `\`${p.step}\` did not bind its response` };
    if (offer.payload === "message") return p.path.length === 1 && p.path[0] === "error" ? { text: offer.variable } : { why: "an error message carries only `error`" };
    const e = pathExpr(offer.variable, p.path);
    return e ? { text: e } : { why: "a list index has no spelling in a case" };
  };
  const interpolate = (text: string): Lit => {
    let out = "";
    let at = 0;
    for (const r of findRefs(text)) {
      out += esc(text.slice(at, r.start));
      at = r.end;
      const c = captureOf(r.text);
      if ("why" in c) return c;
      out += `\\(${c.text})`;
    }
    out += esc(text.slice(at));
    return hasControl(text) ? { why: "a string with a control character" } : { text: `"${out}"` };
  };
  const litEnv: LitEnv = { types: route.model.types, instantiations: route.model.instantiations, captures: captureExprs, interpolate };

  // Path parameters, from the route pattern against the path as written.
  const [pathOnly, query] = splitQuery(step.path);
  if (query !== undefined) return { skip: "it sends a query string, which a suite passes as a typed `query` value" };
  const pattern = route.path.split("/");
  const given = pathOnly.split("/");
  const pathValues = new Map<string, string>();
  pattern.forEach((seg, k) => {
    if (seg.startsWith(":")) pathValues.set(seg.slice(1), given[k] ?? "");
  });

  const args: string[] = [quote(route.path)];
  const headersParam = params.find((p) => p.name === "headers");
  const extra: string[] = [];
  for (const h of step.headers) {
    const lower = h.name.toLowerCase();
    if (lower === "content-type") continue;
    if (/^(authorization|proxy-authorization|cookie)$/.test(lower) || /(token|secret|api-?key|password|auth)/.test(lower)) {
      continue;
    }
    if (findRefs(h.value).some((r) => r.text.startsWith("env."))) return { skip: `the ${h.name} header reads the environment, which a suite never does` };
    const v = findRefs(h.value).length > 0 ? interpolate(h.value) : { text: quote(h.value) };
    if ("why" in v) return { skip: `the ${h.name} header: ${v.why}` };
    // `RequestHeaders.of` takes "name: value" lines.
    extra.push(findRefs(h.value).length > 0 ? `"${esc(`${h.name}: `)}${v.text.slice(1)}` : quote(`${h.name}: ${h.value}`));
  }

  let sentBody = false;
  for (const p of params) {
    if (pathValues.has(p.name)) {
      const raw = pathValues.get(p.name) ?? "";
      const refs = findRefs(raw);
      let l: Lit;
      if (refs.length === 1 && refs[0].start === 0 && refs[0].end === raw.length) {
        l = captureOf(refs[0].text);
      } else if (refs.length > 0) {
        l = interpolate(raw);
      } else {
        l = literal(coerce(raw, p.shape, litEnv), p.shape, litEnv);
      }
      if ("why" in l) return { skip: `the path parameter \`${p.name}\`: ${l.why}` };
      args.push(l.text);
    } else if (p.name === "body") {
      if (!step.body) return { skip: "the route takes a body and the step sends none" };
      const parsed = parseBody(step.body.text, captureExprs.length);
      if ("error" in parsed) return { skip: `the body: ${parsed.error}` };
      const holders: string[] = [];
      for (const r of parsed.refs) {
        const c = captureOf(r);
        if ("why" in c) return { skip: `the body: ${c.why}` };
        holders.push(c.text);
      }
      captureExprs.push(...holders);
      const l = literal(parsed.value, p.shape, litEnv);
      if ("why" in l) return { skip: `the body: ${l.why}` };
      args.push(l.text);
      sentBody = true;
    } else if (p.name === "headers") {
      args.push(`RequestHeaders.of([${extra.join(", ")}])`);
    } else {
      return { skip: `the route's \`${p.name}\` parameter has no counterpart in a request line` };
    }
  }
  if (step.body && !sentBody) return { skip: "the step sends a body the route does not take" };
  if (!headersParam && extra.length > 0) args.push(`RequestHeaders.of([${extra.join(", ")}])`);

  // The outcome: the variant a status expectation names, else the declared
  // success; its payload is bound when something reads it.
  const status = step.expects.find((e) => e.subject.kind === "status" && e.op === "==");
  const variantPick = status ? variantFor(route, Number(status.value)) : undefined;
  if (status && variantPick && "why" in variantPick) report(status.line, `? status == ${String(status.value)}`, variantPick.why);
  const variant = variantPick && "name" in variantPick ? variantPick.name : status ? undefined : "Ok";
  const info = variant ? HTTP_VARIANTS[variant] : undefined;
  const payload: Payload = info ? info.payload : "none";

  const lines: string[] = [`// ${step.name}: ${step.method} ${step.path}`];
  const asActor = opts.actorFor(step, route);
  const by = asActor ? ` by ${asActor}` : "";
  const call = `${route.service}.${step.method}(${args.join(", ")})${by}`;

  const variable = `v_${step.name}`;
  let expressed = 0;
  const checks: string[] = [];
  let needsPayload = false;
  for (const e of step.expects) {
    // A status that named no variant was reported above.
    if (e === status && !variant) continue;
    const out = assertion(e, variable, variant, payload, status === e, route, status ? Number(status.value) : undefined);
    if ("why" in out) {
      report(e.line, describe(e), out.why);
      continue;
    }
    expressed++;
    if (out.payload) needsPayload = true;
    if (out.text) checks.push(out.text);
  }
  // A later step reads this one's payload through its capture expressions.
  const bindable = payload === "value" || payload === "message" || payload === "location";
  const bind = bindable && (needsPayload || readLater);

  // With no status expectation the declared success is only matched when its
  // payload is read: otherwise the step asserts nothing about the answer.
  if (!status && !bind) {
    lines.push(`let r_${step.name} <- ${call}`);
  } else if (variant && info && info.payload !== "tuple") {
    // A bare variant name is a binding, not a pattern: qualify it.
    const pattern = bind ? `${variant}(${variable})` : bindable ? `${variant}(_)` : `HttpResult.${variant}`;
    lines.push(`let ${pattern} <- ${call} else { expect false }`);
  } else if (variant && info) {
    return { skip: `it answers ${variant}, which carries a raw body` };
  } else {
    lines.push(`let r_${step.name} <- ${call}`);
  }
  lines.push(...checks);
  lines.push("");
  return { lines, offer: { variable: bind ? variable : undefined, payload }, expressed };
}

function describe(e: Expectation): string {
  const s = e.subject;
  const left = s.kind === "status" ? "status" : s.kind === "header" ? `header ${s.name}` : `body${s.path.map((p) => (typeof p === "number" ? `[${p}]` : `.${p}`)).join("")}`;
  const right = e.op === "exists" || e.op === "absent" ? "" : ` ${JSON.stringify(e.value)}`;
  return `? ${left} ${e.op}${right}`;
}

type Assertion = { text?: string; payload: boolean } | { why: string };

/** One expectation as an assertion on the bound outcome. */
function assertion(e: Expectation, variable: string, variant: string | undefined, payload: Payload, isStatus: boolean, route: PromoteRoute, status: number | undefined): Assertion {
  const s = e.subject;
  if (s.kind === "status") {
    // The status became the pattern of the `let`; it is the assertion.
    if (isStatus && variant) return { payload: false };
    return { why: e.op === "==" ? "no single HttpResult variant answers that status" : "only `status ==` has a variant to match" };
  }
  if (s.kind === "header") {
    if (s.name.toLowerCase() === "location" && payload === "location" && (e.op === "==" || e.op === "contains")) {
      const v = e.value;
      if (typeof v !== "string" || hasControl(v)) return { why: "a Location is compared with a string" };
      return { payload: true, text: e.op === "==" ? `expect ${variable} == ${quote(v)}` : `expect ${variable}.contains(${quote(v)})` };
    }
    return { why: s.name.toLowerCase() === "set-cookie" ? "only the names of the cookies a result sets are readable (`.cookies()`), not the header" : `a test cannot read a ${s.name} response header (HttpResult has only withCookie, clearCookie and cookies())` };
  }
  // A body expectation.
  if (payload === "none") return { why: "the answer carries no body" };
  if (payload === "location") return { why: "a redirect's answer is its Location, not a body" };
  // These need the field's type, which the contract carries for a value
  // response since bynk-lang/bynk#3609 (v0.633.4); an older server leaves them listed.
  if (e.op === "exists" || e.op === "absent" || e.op === "contains") return typedAssertion(e, s.path, variable, payload, route, status);
  const target = payload === "message" ? (s.path.length === 1 && s.path[0] === "error" ? variable : undefined) : pathExpr(variable, s.path);
  if (!target) return { why: "that path has no typed spelling (a list index, or a message's other fields)" };
  const v = e.value;
  const lit: string | undefined =
    typeof v === "string" ? (hasControl(v) ? undefined : quote(v)) : typeof v === "number" ? (Number.isInteger(v) ? String(v) : String(v)) : typeof v === "boolean" ? String(v) : undefined;
  if (lit === undefined) return { why: "only a string, number or boolean can be compared without the field's type" };
  return { payload: true, text: `expect ${target} ${e.op === "==" ? "==" : "!="} ${lit}` };
}

/** `exists`, `absent` and `contains` on a body field, spelt by the field's type (#160). */
function typedAssertion(e: Expectation, path: readonly PathSeg[], variable: string, payload: Payload, route: PromoteRoute, status: number | undefined): Assertion {
  if (payload !== "value") return { why: "an error message carries only `error`, a String, and its presence is the variant" };
  const target = pathExpr(variable, path);
  if (!target) return { why: "that path has no typed spelling (a list index)" };
  const found = checkResponsePath(route, status, path);
  if (!found.ref) return { why: found.issue ? `${found.issue}, so there is nothing to assert` : `\`${e.op}\` has no typed spelling: the field's type is not in the contract` };
  // Only a path of record fields is read directly in a suite: a field of one sum
  // variant, or what is inside a `Some`, `Ok` or `Err`, is matched, not selected.
  if (!found.plain) return { why: "a field reached through a sum variant, an Option, a Result or a list can't be read directly in a suite" };
  const kind = fieldKind(found.ref, route.model);
  if (e.op === "contains") {
    const v = e.value;
    if (kind !== "string") return { why: "`contains` is spelt only for a String field (a list's `contains` is not)" };
    if (typeof v !== "string" || hasControl(v)) return { why: "`contains` takes a string" };
    return { payload: true, text: `expect ${target}.contains(${quote(v)})` };
  }
  if (kind === "option") return { why: "an Option field is `Some` or `None` in a suite, which a body's `exists` does not tell apart" };
  if (kind !== "required" && kind !== "string") return { why: `\`${e.op}\` has no typed spelling: the field's type is not in the contract` };
  // A field the type requires is always there, so `exists` holds by the type
  // and `absent` can never hold.
  if (e.op === "absent") return { why: "the field is required by its type, so it is never absent" };
  return { text: `// ${describe(e)}: ${target} is required by its type`, payload: false };
}

/** The variant a route answers with for `status`, or why none can be chosen. */
export function variantFor(route: PromoteRoute, status: number): { name: string } | { why: string } {
  const answers = (route.responses ?? []).filter((r) => r.status === status);
  if (!route.responses) return { why: "the language server did not give the route's responses" };
  if (answers.length === 0) return { why: `the route does not answer ${status}` };
  const named = answers.filter((r) => r.variant in HTTP_VARIANTS && r.origin.kind !== "BoundaryImplicit");
  if (named.length === 0) return { why: `${status} is the boundary's own rejection (${answers[0].variant}), which a suite matches as an HttpOutcome, not a variant` };
  const declared = named.filter((r) => r.origin.kind === "DeclaredSuccess");
  const pick = declared.length === 1 ? declared : named;
  const names = [...new Set(pick.map((r) => r.variant))];
  if (names.length > 1) return { why: `${status} is answered by ${names.join(" and ")}; naming one would be a guess` };
  return { name: names[0] };
}

function splitQuery(path: string): [string, string | undefined] {
  const i = path.indexOf("?");
  return i < 0 ? [path, undefined] : [path.slice(0, i), path.slice(i + 1)];
}

/** A path segment as the JSON value for its parameter's type. */
function coerce(raw: string, ref: WcRef, env: LitEnv): unknown {
  const base = ref.kind === "Base" ? ref.base : ref.kind === "Named" ? scalarBase(ref.name, env) : undefined;
  if (base === "Int" && /^-?\d+$/.test(raw)) return Number(raw);
  if (base === "Bool" && (raw === "true" || raw === "false")) return raw === "true";
  return raw;
}

function scalarBase(name: string, env: LitEnv): string | undefined {
  const t = env.types.find((x) => x.name === name);
  return t && t.body.kind === "Scalar" ? t.body.base : undefined;
}

/** A body's JSON with each unquoted `{{…}}` swapped for a placeholder string,
 *  numbered from `first`, and the references in order. */
function parseBody(text: string, first: number): { value: unknown; refs: string[] } | { error: string } {
  const refs: string[] = [];
  const masked = text.replace(/\{\{([^{}]*)\}\}/g, (m: string, inner: string, off: number, s: string) => {
    if (inString(s, off)) return m;
    refs.push(inner.trim());
    return `"__bynk_capture_${first + refs.length - 1}__"`;
  });
  try {
    return { value: JSON.parse(masked), refs };
  } catch (e) {
    return { error: `it isn't valid JSON (${e instanceof Error ? e.message : String(e)})` };
  }
}

function inString(src: string, offset: number): boolean {
  let inStr = false;
  for (let i = 0; i < offset; i++) {
    const c = src[i];
    if (c === "\\" && inStr) i++;
    else if (c === '"') inStr = !inStr;
  }
  return inStr;
}

// ---------------------------------------------------------------------------
// Telling the user

/** The summary shown before anything is written. */
export function summarise(p: Promoted): string {
  const lines = [
    `${p.generated} of ${p.steps} step${p.steps === 1 ? "" : "s"} became calls, and ${p.expressed} of ${p.expectations} expectation${p.expectations === 1 ? "" : "s"} became assertions.`,
    p.runsAs,
  ];
  if (p.unsupported.length > 0) {
    lines.push(`${p.unsupported.length} thing${p.unsupported.length === 1 ? "" : "s"} could not be expressed, and are listed at the top of the suite:`);
    for (const u of p.unsupported.slice(0, 8)) lines.push(`• ${u.step}: ${oneLine(u.what)} — ${oneLine(u.why)}`);
    if (p.unsupported.length > 8) lines.push(`• …and ${p.unsupported.length - 8} more`);
  }
  return lines.join("\n");
}
