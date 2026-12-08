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

import { findRefs, type HandlerInfo, type RouteInfo, type Step } from "./scenarioCore";
import type { WcRef } from "./webview/wireContractTypes";

// ---------------------------------------------------------------------------
// The HttpResult vocabulary (bynk-syntax/src/ast.rs, `HTTP_VARIANTS`)

export type Payload = "none" | "value" | "message" | "location" | "tuple";

/** Each variant, its status and what it carries. A tuple payload (`Raw`,
 *  `Streaming`, …) is something a scenario cannot name. */
export const HTTP_VARIANTS: Readonly<Record<string, { status: number; payload: Payload }>> = {
  Ok: { status: 200, payload: "value" },
  Streaming: { status: 200, payload: "tuple" },
  Raw: { status: 200, payload: "tuple" },
  RawTagged: { status: 200, payload: "tuple" },
  RawStreamed: { status: 200, payload: "tuple" },
  RawCreated: { status: 201, payload: "tuple" },
  Created: { status: 201, payload: "value" },
  Accepted: { status: 202, payload: "value" },
  NoContent: { status: 204, payload: "none" },
  MovedPermanently: { status: 301, payload: "location" },
  Found: { status: 302, payload: "location" },
  SeeOther: { status: 303, payload: "location" },
  TemporaryRedirect: { status: 307, payload: "location" },
  PermanentRedirect: { status: 308, payload: "location" },
  BadRequest: { status: 400, payload: "message" },
  Unauthorized: { status: 401, payload: "none" },
  Forbidden: { status: 403, payload: "none" },
  NotFound: { status: 404, payload: "none" },
  MethodNotAllowed: { status: 405, payload: "none" },
  NotAcceptable: { status: 406, payload: "none" },
  RequestTimeout: { status: 408, payload: "none" },
  Conflict: { status: 409, payload: "message" },
  Gone: { status: 410, payload: "none" },
  LengthRequired: { status: 411, payload: "none" },
  PayloadTooLarge: { status: 413, payload: "message" },
  UnsupportedMediaType: { status: 415, payload: "message" },
  UnprocessableEntity: { status: 422, payload: "message" },
  TooManyRequests: { status: 429, payload: "message" },
  UnavailableForLegalReasons: { status: 451, payload: "message" },
  ServerError: { status: 500, payload: "message" },
  NotImplemented: { status: 501, payload: "message" },
  BadGateway: { status: 502, payload: "message" },
  ServiceUnavailable: { status: 503, payload: "message" },
  GatewayTimeout: { status: 504, payload: "message" },
};

// ---------------------------------------------------------------------------
// Inputs and outputs

/** A route as promotion needs it: `RouteInfo`, plus what the handler's
 *  contract and header say. */
export type PromoteRoute = RouteInfo;

export interface PromoteOptions {
  /** What names the case and the header comment: the scenario file's name. */
  name: string;
  /** `by …` clause text for a step (`Visitor`, `User("ada")`), or none. The
   *  host decides it, since a credential is an actor and the actor is a
   *  choice. */
  actorFor(step: Step, route: PromoteRoute): string | undefined;
  /** The one-line statement of that choice, for the summary and the header. */
  actorRule: string;
}

/** One thing a scenario said that the suite does not. */
export interface Unsupported {
  step: string;
  /** Zero-based line in the scenario. */
  line: number;
  /** What was said, as written. */
  what: string;
  why: string;
}

export interface Promoted {
  ok: true;
  /** The unit the suite targets. */
  unit: string;
  text: string;
  /** Steps in the scenario, and how many became calls. */
  steps: number;
  generated: number;
  /** Expectations in the scenario, and how many became assertions. */
  expectations: number;
  expressed: number;
  unsupported: Unsupported[];
  runsAs: string;
}

export interface Refused {
  ok: false;
  reason: string;
  unsupported: Unsupported[];
}

export type PromoteResult = Promoted | Refused;

// ---------------------------------------------------------------------------
// Literals

export type Lit = { text: string } | { why: string };

const PLACEHOLDER = /^__bynk_capture_(\d+)__$/;

/** Everything the typed literals need to know about the route. */
export interface LitEnv {
  types: PromoteRoute["model"]["types"];
  instantiations: PromoteRoute["model"]["instantiations"];
  /** A capture, as the expression that reads it. */
  captures: readonly string[];
  /** Turn a quoted string with `{{…}}` in it into an interpolation. */
  interpolate(text: string): Lit;
  /** A value known to satisfy a refined type (#229), by the type's name: what
   *  `sampleOf` writes for it in place of its base type's placeholder, which a
   *  predicate may refuse. */
  valid?: ReadonlyMap<string, string | number>;
}

export const quote = (s: string): string => JSON.stringify(s);

export function hasControl(s: string): boolean {
  return /[\u0000-\u0008\u000b-\u001f\u007f]/.test(s);
}

function stringLit(s: string): Lit {
  return hasControl(s) ? { why: "a string with a control character" } : { text: quote(s) };
}

/** A JSON value as a Bynk value of wire type `ref`. */
export function literal(value: unknown, ref: WcRef, env: LitEnv): Lit {
  if (typeof value === "string") {
    const m = PLACEHOLDER.exec(value);
    if (m) return { text: env.captures[Number(m[1])] };
    if (findRefs(value).length > 0) return env.interpolate(value);
  }
  switch (ref.kind) {
    case "Base":
      return baseLit(value, ref.base);
    case "Named":
      return namedLit(value, ref.name, env);
    case "Inst": {
      const inst = env.instantiations.find((i) => i.key === ref.key);
      if (inst?.kind === "ListInst") {
        if (!Array.isArray(value)) return { why: "a list needs a JSON array" };
        const items: string[] = [];
        for (const v of value) {
          const l = literal(v, inst.elem, env);
          if ("why" in l) return l;
          items.push(l.text);
        }
        return { text: `[${items.join(", ")}]` };
      }
      if (inst?.kind === "OptionInst") {
        const o = value as { kind?: unknown; value?: unknown } | null;
        if (o && o.kind === "None") return { text: "None" };
        if (o && o.kind === "Some") {
          const l = literal(o.value, inst.inner, env);
          return "why" in l ? l : { text: `Some(${l.text})` };
        }
        return { why: "an option needs {\"kind\": \"Some\"|\"None\"}" };
      }
      return { why: "a map, a result or a generic type has no literal here" };
    }
    default:
      return { why: "this value has no literal form" };
  }
}

function baseLit(value: unknown, base: string): Lit {
  switch (base) {
    case "String":
      return typeof value === "string" ? stringLit(value) : { why: "a string was expected" };
    case "Int":
      return typeof value === "number" && Number.isInteger(value) ? { text: String(value) } : { why: "an integer was expected" };
    case "Float":
      return typeof value === "number" ? { text: Number.isInteger(value) ? `${value}.0` : String(value) } : { why: "a number was expected" };
    case "Bool":
      return typeof value === "boolean" ? { text: String(value) } : { why: "a boolean was expected" };
    default:
      return { why: `a ${base} has no literal here` };
  }
}

function namedLit(value: unknown, name: string, env: LitEnv): Lit {
  const type = env.types.find((t) => t.name === name);
  if (!type) return { why: `the type ${name} is not in the contract` };
  const body = type.body;
  if (body.kind === "Scalar") {
    const base = baseLit(value, body.base);
    if ("why" in base) return base;
    // An opaque type has only `.unsafe`; a refined one takes the literal, which
    // the compiler admits against its predicates.
    return { text: body.opaque ? `${name}.unsafe(${base.text})` : base.text };
  }
  if (body.kind === "Record") {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return { why: `${name} needs a JSON object` };
    const obj = value as Record<string, unknown>;
    const fields: string[] = [];
    for (const f of body.fields) {
      if (!(f.name in obj)) {
        if (f.default === null) return { why: `${name} needs "${f.name}"` };
        continue;
      }
      const l = literal(obj[f.name], f.shape, env);
      if ("why" in l) return { why: `${name}.${f.name}: ${l.why}` };
      fields.push(`${f.name}: ${l.text}`);
    }
    return { text: `${name} { ${fields.join(", ")} }` };
  }
  return { why: `${name} is a sum type, which has no literal here` };
}

// ---------------------------------------------------------------------------
// Captures

type Sample = { value: unknown } | { why: string };

/** A JSON value of wire type `ref`, for `literal` to write: a placeholder to
 *  edit, not a value that is meant. */
function sampleOf(ref: WcRef, env: LitEnv, depth = 0): Sample {
  if (depth > 4) return { why: "a type that nests too deeply to sample" };
  switch (ref.kind) {
    case "Base":
      switch (ref.base) {
        case "String":
          return { value: "sample" };
        case "Int":
          return { value: 1 };
        case "Float":
          return { value: 1.5 };
        case "Bool":
          return { value: true };
        default:
          return { why: `a ${ref.base} has no literal here` };
      }
    case "Named": {
      const known = env.valid?.get(ref.name);
      if (known !== undefined) return { value: known };
      const t = env.types.find((x) => x.name === ref.name);
      if (!t) return { why: `the type ${ref.name} is not in the contract` };
      if (t.body.kind === "Scalar") return sampleOf({ kind: "Base", base: t.body.base, json: t.body.json, guards: [], expected: { kind: "Json", json: t.body.json } }, env, depth + 1);
      if (t.body.kind === "Sum") return { why: `${ref.name} is a sum type, which has no literal here` };
      const obj: Record<string, unknown> = {};
      for (const f of t.body.fields) {
        if (f.default !== null) continue;
        const s = sampleOf(f.shape, env, depth + 1);
        if ("why" in s) return { why: `${ref.name}.${f.name}: ${s.why}` };
        obj[f.name] = s.value;
      }
      return { value: obj };
    }
    case "Inst": {
      const inst = env.instantiations.find((i) => i.key === ref.key);
      if (inst?.kind === "ListInst") {
        const e = sampleOf(inst.elem, env, depth + 1);
        return "why" in e ? e : { value: [e.value] };
      }
      if (inst?.kind === "OptionInst") return { value: { kind: "None" } };
      return { why: "a map, a result or a generic type has no literal here" };
    }
    default:
      return { why: "this value has no literal form" };
  }
}

/** How a written call departs from the plain sample (#229). */
export interface CallVariation {
  /** A value that satisfies each refined type, by name, in place of the placeholder. */
  valid?: ReadonlyMap<string, string | number>;
  /** Replace the value at `path` (record field names) inside parameter `param`. */
  set?: { param: string; path: readonly string[]; value: string | number };
}

export function setAt(value: unknown, path: readonly string[], replacement: unknown): unknown {
  if (path.length === 0) return replacement;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const o = value as Record<string, unknown>;
  return { ...o, [path[0]]: setAt(o[path[0]], path.slice(1), replacement) };
}

export interface WrittenCall {
  /** `api.POST("/todos", Todo { … }) by Visitor`, on one line. */
  text: string;
  /** Arguments that could not be sampled: each is written as a `_` with a comment saying why, for the user to fill in. */
  holes: string[];
}

type WireModel = PromoteRoute["model"];

/** A JSON sample of wire type `ref`, with `valid` values for refined types (#229): the raw body of a scenario step. */
export function sampleJson(model: Pick<WireModel, "types" | "instantiations">, ref: WcRef, valid?: ReadonlyMap<string, string | number>): { value: unknown } | { why: string } {
  return sampleOf(ref, { types: model.types, instantiations: model.instantiations, captures: [], interpolate: () => ({ why: "no captures here" }), valid });
}

/** A sample argument for each of a handler's parameters, as source; the ones
 *  that could not be sampled are written as `_` with a comment, and listed. */
function sampleArgs(model: WireModel, params: readonly { name: string; shape: WcRef }[], skip: (name: string) => boolean = () => false, vary?: CallVariation): { args: string[]; holes: string[] } {
  const litEnv: LitEnv = { types: model.types, instantiations: model.instantiations, captures: [], interpolate: () => ({ why: "no captures here" }), valid: vary?.valid };
  const holes: string[] = [];
  const args: string[] = [];
  for (const p of params) {
    if (skip(p.name)) continue;
    let s = sampleOf(p.shape, litEnv);
    if (vary?.set && vary.set.param === p.name && !("why" in s)) s = { value: setAt(s.value, vary.set.path, vary.set.value) };
    const l = "why" in s ? s : literal(s.value, p.shape, litEnv);
    if ("why" in l) {
      holes.push(`\`${p.name}\`: ${l.why}`);
      args.push(`_ /* ${p.name}: ${l.why.replace(/\*\//g, "* /")} */`);
    } else {
      args.push(l.text);
    }
  }
  return { args, holes };
}

const paramsOf = (env: WireModel["envelope"]): { name: string; shape: WcRef }[] => (env.kind === "Keyed" ? env.params : env.kind === "Bare" ? [{ name: env.param, shape: env.shape }] : []);

/** The call a case writes for `route`, with a sample argument for each of the
 *  handler's parameters and `by` as its actor clause (none when undefined).
 *  `undefined` when the route cannot be called from a case: no service named,
 *  or a raw body. */
export function writeCall(route: PromoteRoute, by: string | undefined, vary?: CallVariation): WrittenCall | undefined {
  if (!route.service) return undefined;
  const env = route.model.envelope;
  if (env.kind === "Raw") return undefined;
  const pattern = new Set(route.path.split("/").filter((s) => s.startsWith(":")).map((s) => s.slice(1)));
  const args: string[] = [quote(route.path)];
  const holes: string[] = [];
  for (const p of paramsOf(env)) {
    if (p.name === "headers" && !pattern.has("headers")) {
      args.push("RequestHeaders.of([])");
      continue;
    }
    const got = sampleArgs(route.model, [p], undefined, vary);
    args.push(...got.args);
    holes.push(...got.holes);
  }
  return { text: `${route.service}.${route.method}(${args.join(", ")})${by ? ` by ${by}` : ""}`, holes };
}

/** The unit-tier call for a handler that is not an HTTP route (#213), at the
 *  address its kind has (`testing.md`): `svc.call(args)`, `svc.schedule("<expr>"
 *  [, at])`, `svc.message(msg)`, `svc.event(e)`. An event is delivered with the
 *  default envelope: the handler's `env` parameter is left to the case's runner
 *  (`svc.event(e, env)` would need an `EventEnvelope` the cell may not have in
 *  scope). `undefined` for a WebSocket handler, a raw body or an envelope with
 *  no sample to write. */
export function writeHandlerCall(h: HandlerInfo, by: string | undefined): WrittenCall | undefined {
  const env = h.model.envelope;
  if (h.kind === "websocket" || env.kind === "Raw") return undefined;
  let params = paramsOf(env);
  let verb: string;
  const lead: string[] = [];
  switch (h.kind) {
    case "call":
      verb = "call";
      break;
    case "cron":
      if (h.expr === undefined) return undefined;
      verb = "schedule";
      lead.push(quote(h.expr));
      break;
    case "queue":
      verb = "message";
      break;
    case "event":
      verb = "event";
      params = params.slice(0, 1);
      break;
  }
  const got = sampleArgs(h.model, params);
  return { text: `${h.service}.${verb}(${[...lead, ...got.args].join(", ")})${by ? ` by ${by}` : ""}`, holes: got.holes };
}

/** The `by` clause text for an actor a route admits: `Visitor`, `User("sample")`
 *  for a `String` identity, `User(UserId.unsafe("sample"))` for any other. */
export function actorClause(actor: string, identityType: string | undefined): string {
  if (actor === "Visitor") return "Visitor";
  if (!identityType || identityType === "String") return `${actor}("sample")`;
  if (identityType === "Int") return `${actor}(1)`;
  return `${actor}(${identityType}.unsafe("sample"))`;
}
