// #851: hand-mirrored TS types for `bynk-lsp`'s `bynk/architectureModel` wire
// shape (`bynk-lsp/src/architecture_request.rs`). No codegen exists in this
// repo for LSP payload types, so this is maintained by hand alongside the
// Rust side — the same posture `webview/types.ts` (#846) and `webview/
// docTypes.ts` (#847) take.
//
// Unlike both siblings' wire shapes, this one is project-scoped: there is no
// single document URI the whole payload is relative to, so every location
// here (`ArchLoc`) carries its own `uri` alongside its `range`.

import type { ArchCoverage } from "../architectureCoverageCore";

export type NodeKind = "Context" | "Adapter";

export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

/** A click-to-code target: a file URI plus the range within it. */
export interface ArchLoc {
  uri: string;
  range: Range;
}

export interface ArchCapability {
  name: string;
  local: boolean;
  /** The providing unit's qualified name, for a consumed (non-local)
   *  capability — `"bynk"` for the toolchain's built-in surface. `null` for a
   *  locally-declared capability. */
  from: string | null;
  loc: ArchLoc;
}

/** bynk-lang/bynk#3784 (v0.884.8): one handler (or provider operation) with
 *  the span of its whole declaration beside the name a click lands on. */
export interface ArchHandler {
  name: string;
  loc: ArchLoc;
  /** Omitted when the server could not lower it. */
  extent?: ArchLoc;
}

export interface ArchProvider {
  capability: string;
  providerName: string;
  external: boolean;
  loc: ArchLoc;
  /** bynk#3784: the whole `provides … { … }` declaration. */
  extent?: ArchLoc;
  /** bynk#3784: the provider's operations. */
  handlers?: ArchHandler[];
}

export interface ArchService {
  name: string;
  handlerCount: number;
  loc: ArchLoc;
  /** bynk#3784 (v0.884.8): the whole `service` declaration. Absent from older
   *  servers. */
  extent?: ArchLoc;
  /** bynk#3784: each handler, in declaration order. Absent from older servers. */
  handlers?: ArchHandler[];
  /** Model-diagrams slice 4 (bynk-lang/bynk#3654): how it is reached —
   *  `call`, `http`, `cron`, `queue`, `websocket`, `events` or `email`.
   *  Absent from older servers. */
  protocol?: string;
  /** Model-diagrams slice 4: the actors its handlers admit, sorted. */
  actors?: string[];
}

export interface ArchAgent {
  name: string;
  handlerCount: number;
  loc: ArchLoc;
  /** bynk#3784: the whole `agent` declaration. Absent from older servers. */
  extent?: ArchLoc;
  /** bynk#3784: each handler, in declaration order. Absent from older servers. */
  handlers?: ArchHandler[];
  /** Model-diagrams slice 5 (bynk-lang/bynk#3657): the key as written
   *  (`client: ClientId`). Absent from older servers. */
  key?: string;
  /** Model-diagrams slice 5: the `store` field names, in declaration order. */
  state?: string[];
}

export interface ArchNode {
  name: string;
  kind: NodeKind;
  loc: ArchLoc;
  /** bynk#3784: the whole unit declaration, one range per file the unit spans.
   *  Absent from older servers. */
  extents?: ArchLoc[];
  capabilities: ArchCapability[];
  providers: ArchProvider[];
  services: ArchService[];
  agents: ArchAgent[];
  /** ADR 0854 (bynk v0.625.3). Absent from older servers. */
  uses?: ArchHandlerUses[];
}

export interface ArchEdge {
  from: string;
  to: string;
  /** Selected capability labels (braced `consumes` form); empty for a
   *  whole-unit consumes. */
  capabilities: string[];
  loc: ArchLoc;
}

/** ADR 0854: a handler, service operation or provider operation. */
export interface ArchMember {
  unit: string;
  kind: "service" | "agent" | "provider";
  container: string;
  handler: string;
  loc: ArchLoc;
}

/** ADR 0854: one capability a handler uses (its resolved `given`). */
export interface ArchUse {
  capability: string;
  /** The unit declaring the capability: this unit, a consumed one, or `bynk`. */
  from: string | null;
  inherited: boolean;
  loc: ArchLoc;
  stubbedIn: { suite: string; loc: ArchLoc }[];
}

export interface ArchHandlerUses {
  member: ArchMember;
  uses: ArchUse[];
  /** Model-diagrams slice 5: the services and agents it calls. Absent from
   *  older servers. */
  calls?: ArchCall[];
  /** #225 (bynk-lang/bynk#3804): capability write sites: KV puts, queue sends and event
   *  emissions, each with the type of the value as source text where the server gives it. */
  writes?: ArchWrite[];
}

/** #225: one write site of a handler. The strings come off the wire and are checked before use. */
export interface ArchWrite {
  kind: string;
  capability?: unknown;
  queue?: unknown;
  event?: unknown;
  valueType?: unknown;
  loc: ArchLoc;
}

/** Model-diagrams slice 5: one service or agent a handler calls, at its first
 *  call. */
export interface ArchCall {
  /** A consumed context's service, or one of the caller's own agents. */
  kind: "service" | "agent";
  /** The unit that declares the callee. */
  unit: string;
  container: string;
  /** The agent handler dispatched to; absent for a service. */
  handler?: string;
  loc: ArchLoc;
}

/** ADR 0854: a declared event, who emits it and who subscribes. */
export interface ArchEvent {
  owner: string;
  name: string;
  loc: ArchLoc;
  emitters: { member: ArchMember; loc: ArchLoc }[];
  subscribers: { member: ArchMember; delivery: string; loc: ArchLoc }[];
}

export interface ArchModel {
  nodes: ArchNode[];
  edges: ArchEdge[];
  /** ADR 0854 (bynk v0.625.3). Absent from older servers. */
  events?: ArchEvent[];
}

/** The payload the extension host embeds into the webview. Unlike
 *  `SequencePayload`/`DocPayload`, there is no single `uri` — every location
 *  in the model already carries its own (see the module doc). */
export interface ArchPayload {
  model: ArchModel;
  /** The file used to resolve this project's model, for project-scoped actions. */
  uri: string;
  /** #217: the last coverage run's lines for the model's files; client-only,
   *  never on the wire from the server. */
  coverage?: ArchCoverage;
}

/** Model-diagrams slice 5: the component view's payload — the project's
 *  model and the unit to open up (the one the target file belongs to). */
export interface ComponentPayload {
  model: ArchModel;
  unit: string;
}

/** A click-to-code message the webview posts back to the extension host —
 *  the same shape `RevealMessage` (`webview/types.ts`) uses, kept as its own
 *  type here so this module has no import dependency on the sequence view's. */
export interface ArchRevealMessage {
  type: "reveal";
  uri: string;
  range: Range;
}

/** Open the type model for the same project as the architecture map. */
export interface ArchShowDomainModelMessage {
  type: "showDomainModel";
  uri: string;
}
