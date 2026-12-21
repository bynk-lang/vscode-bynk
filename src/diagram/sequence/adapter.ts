// `SequenceModel` (the `bynk/sequenceModel` wire shape) → the sequence IR.
//
// The ordering rules are the ones `webview/mermaid-gen.ts` established (#846,
// ADRs 0261, 0274, 0275), now producing structure instead of Mermaid text:
//
// - Content is a recursive walk of the block tree (`AltBlock.parent` and
//   `parentBranch`), not a pass over the flat `messages` array. A branch can
//   hold no messages and still contain a nested block, so the flat array alone
//   cannot place it. At each level, messages and child blocks are merged in
//   source order (`range.start`).
// - A branch's reply (the value the handler yields on that path) is a note over
//   the entry lifeline. A branch with nothing at all gets a `…` note, so the
//   fragment still has a body.
// - A `Collapsed` block (nesting past the server's depth budget) is a note that
//   links to the block's source.
// - A state write (#2194) is a note over the entry lifeline that links to the
//   write itself.
// - Notes anchor to the entry lifeline found by kind, not by position: with a
//   principal, the actor is inserted ahead of the entry.
//
// Unlike Mermaid, UML needs no label on a reply arrow, so an empty return label
// stays empty, and labels need no escaping (drawing sets text, never markup).

import type { AltBlock, Callee, Message, MessageKind, Participant, ParticipantKind, Range, SequenceModel, Trigger } from "../../webview/types";
import { ownMessageIds } from "../../webview/sequence-model";
import { messageLabel } from "../../sequenceLabelCore";
import type { ArrowKind, CalleeLink, FoundMessage, FragmentEvent, Lifeline, LifelineKind, NoteTone, SequenceDiagram, SequenceEvent } from "./ir";

const LIFELINE: Record<ParticipantKind, { kind: LifelineKind; stereotype: string | null }> = {
  Actor: { kind: "actor", stereotype: null },
  Entry: { kind: "entry", stereotype: null },
  Capability: { kind: "capability", stereotype: "capability" },
  Context: { kind: "context", stereotype: "context" },
  Agent: { kind: "agent", stereotype: "agent" },
};

const ARROW: Record<Exclude<MessageKind, "StateWrite">, ArrowKind> = {
  Call: "sync",
  Return: "reply",
  Send: "async",
};

/** Ids are stable for one model: `p<participant id>`, `m<message index>`,
 *  `b<block id>`, `b<block id>.<branch>`, and `n<k>` for the k-th note. */
export const ids = {
  participant: (id: number): string => `p${id}`,
  message: (index: number): string => `m${index}`,
  block: (id: number): string => `b${id}`,
  operand: (block: number, branch: number): string => `b${block}.${branch}`,
  note: (k: number): string => `n${k}`,
};

function clean(label: string): string {
  return label.replace(/\s+/g, " ").trim();
}

function startOf(range: Range): [number, number] {
  return [range.start.line, range.start.character];
}

type Item = { start: [number, number]; message?: { m: Message; index: number }; block?: AltBlock };

export interface AdapterOptions {
  /** #208: label messages with their source text, not the short form. */
  fullLabels?: boolean;
}

export function toSequenceDiagram(model: SequenceModel, opts: AdapterOptions = {}): SequenceDiagram {
  const indexOf = new Map<number, number>();
  const lifelines: Lifeline[] = model.participants.map((p: Participant, i) => {
    indexOf.set(p.id, i);
    const { kind, stereotype } = LIFELINE[p.kind] ?? { kind: "capability", stereotype: null };
    // Model-diagrams slice 3: an agent lifeline names the instance called,
    // `Limiter[client]` (UML's selector), when the server says which.
    const key = kind === "agent" && p.key ? `[${clean(p.key)}]` : "";
    return { ref: { id: ids.participant(p.id), range: p.range }, kind, name: `${clean(p.name)}${key}`, stereotype };
  });
  const entry = Math.max(0, lifelines.findIndex((l) => l.kind === "entry"));
  const lifelineOf = (participantId: number): number => indexOf.get(participantId) ?? entry;

  let notes = 0;
  const note = (of: { range: Range; source?: string | null }, text: string, tone: NoteTone): SequenceEvent => ({
    type: "note",
    ref: { id: ids.note(notes++), ...located(of) },
    over: entry,
    text,
    tone,
  });

  const messageIndex = new Map<Message, number>();
  model.messages.forEach((m, i) => messageIndex.set(m, i));

  const content = (messages: Message[], blocks: AltBlock[]): SequenceEvent[] => {
    const items: Item[] = [
      ...messages.map((m) => ({ start: startOf(m.range), message: { m, index: messageIndex.get(m) ?? -1 } })),
      ...blocks.map((b) => ({ start: startOf(b.range), block: b })),
    ];
    // Stable sort: a message and a block at the same position keep their
    // message-then-block order, as `mermaid-gen.ts` did.
    items.sort((a, b) => a.start[0] - b.start[0] || a.start[1] - b.start[1]);
    return items.map((item) => (item.message ? messageEvent(item.message.m, item.message.index) : blockEvent(item.block as AltBlock)));
  };

  const messageEvent = (m: Message, index: number): SequenceEvent => {
    if (m.kind === "StateWrite") return note(m, clean(m.label), "state");
    const callee = calleeLink(m.callee);
    const label = clean(messageLabel(m, opts.fullLabels === true));
    const source = clean(m.label);
    return {
      type: "message",
      ref: { id: ids.message(index), ...located(m) },
      from: lifelineOf(m.from),
      to: lifelineOf(m.to),
      arrow: ARROW[m.kind] ?? "sync",
      label,
      ...(source !== label ? { source } : {}),
      ...(callee ? { callee } : {}),
    };
  };

  const blockEvent = (block: AltBlock): SequenceEvent => {
    if (block.kind === "Collapsed") return note(block, collapsedText(block), "collapsed");
    const operands = block.branches.map((branch, b) => {
      const branchMessages = ownMessageIds(model, block, b).map((id) => model.messages[id]);
      const children = model.blocks.filter((c) => c.parent === block.id && c.parentBranch === b);
      const events = content(branchMessages, children);
      if (branch.reply) events.push(note(block, clean(branch.reply), "reply"));
      if (events.length === 0) events.push(note(block, "…", "empty"));
      // ADR 0853: an operand links to its own arm when the server says where.
      return { ref: { id: ids.operand(block.id, b), ...located(block), range: branch.range ?? block.range }, guard: clean(branch.label), events };
    });
    return {
      type: "fragment",
      ref: { id: ids.block(block.id), ...located(block) },
      operator: fragmentOperator(block),
      operands,
    };
  };

  const events = content(
    model.messages.filter((m) => m.block === null),
    model.blocks.filter((b) => b.parent === null),
  );
  const found = foundMessage(model.trigger, lifelines);
  return found ? { lifelines, events, found } : { lifelines, events };
}

/** The source of a message or block: its range, and its file when that is a helper function's. */
function located(of: { range: Range; source?: string | null }): { range: Range; uri?: string } {
  return typeof of.source === "string" ? { range: of.range, uri: of.source } : { range: of.range };
}

/** What stands in for a block the server did not walk into. */
export function collapsedText(block: AltBlock): string {
  return block.helper?.name ? `calls in ${clean(block.helper.name)} not shown — click to view source` : "nested branching — click to view source";
}

/** The UML operator for a block: `loop`, `break`, `call` and `par` by kind (UML has no operator for a
 *  race, whose operands do run in parallel; their labels are the calls raced), else `opt` for one branch, `alt` for more. */
function fragmentOperator(block: AltBlock): FragmentEvent["operator"] {
  if (block.kind === "Loop") return "loop";
  if (block.kind === "Break") return "break";
  if (block.kind === "Call") return "call";
  if (block.kind === "Par" || block.kind === "Race") return "par";
  return block.branches.length <= 1 ? "opt" : "alt";
}

/** A handler with no principal starts from a found message labelled by its
 *  trigger (model-diagrams slice 3); one with a principal already has the
 *  actor's inbound message. `null` from an older server, which sends none. */
function foundMessage(trigger: Trigger | undefined, lifelines: Lifeline[]): FoundMessage | null {
  if (!trigger || lifelines.some((l) => l.kind === "actor")) return null;
  const label = TRIGGER_WORD[trigger.kind]?.(clean(trigger.label)) ?? clean(trigger.label);
  return { ref: { id: "t", range: null }, label };
}

const TRIGGER_WORD: Record<Trigger["kind"], (label: string) => string> = {
  Request: (l) => l,
  Call: (l) => (l === "call" ? "call" : `call ${l}`),
  Schedule: (l) => l,
  Event: () => "event",
  Message: () => "message",
  Connection: (l) => l,
  Rejected: () => "rejected request",
};

/** A located callee as a drill-down link; `undefined` when the server did not
 *  find (or, being older, does not send) one. */
function calleeLink(callee: Callee | null | undefined): CalleeLink | undefined {
  if (!callee?.location) return undefined;
  const owner = callee.unit ? `${callee.unit}.${callee.owner}` : callee.owner;
  return { name: callee.method ? `${owner}.${callee.method}` : owner, location: callee.location };
}
