// bynk#5095 (bynk#5091): the declaration keywords are reserved only where they
// open a unit or an item, and are ordinary names everywhere else. The grammar
// colours them only in a keyword position. As with by-contextual-grammar.unit.test.ts
// there is no tokenizer harness, so this runs the regexes of #keywords and asks
// whether any of them covers the word.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

// out/test/suite -> the extension root.
const ROOT = path.resolve(__dirname, "../../..");

interface Rule {
  match?: string;
  patterns?: Rule[];
}

const grammar = JSON.parse(
  fs.readFileSync(path.join(ROOT, "syntaxes/bynk.tmLanguage.json"), "utf8"),
) as { repository: Record<string, Rule> };
const keywordRules = (grammar.repository["keywords"].patterns ?? []).filter((r) => r.match);

/** Whether some #keywords rule's match covers the `nth` occurrence of `word` in `line`. */
function isKeyword(line: string, word: string, nth = 0): boolean {
  const at = [...line.matchAll(new RegExp(`\\b${word}\\b`, "g"))][nth]?.index;
  assert.notStrictEqual(at, undefined, `no occurrence ${nth} of \`${word}\` in: ${line}`);
  return keywordRules.some((r) =>
    [...line.matchAll(new RegExp(r.match!, "g"))].some(
      (m) => m.index! <= at! && at! < m.index! + m[0].length,
    ),
  );
}

describe("declaration keywords as contextual keywords", () => {
  describe("are keywords where they open a unit or an item", () => {
    for (const [line, word] of [
      ["context shop {", "context"],
      ["commons shop.kit for tests", "commons"],
      ["commons", "commons"],
      ["adapter kv {", "adapter"],
      ["  actor User { auth = Bearer(secret = \"S\") }", "actor"],
      ["  agent Cart {", "agent"],
      ["  agent New replaces Old {", "agent"],
      ["  service api from http {", "service"],
      ["  service api from http {", "http"],
      ["  service jobs from queue(\"jobs\") {", "queue"],
      ["  service tick from cron(\"0 * * * *\") {", "cron"],
      ["  capability Store {", "capability"],
      ["  provides Store = Memory", "provides"],
      ["  binding \"./kv.js\"", "binding"],
      ["  uses shop.kit", "uses"],
      ["  consumes payments as P", "consumes"],
      ["  exports transparent { Order }", "exports"],
      ["  exports transparent { Order }", "transparent"],
      ["  exports capability { Crypto }", "capability"],
      ["  exports { Order }", "exports"],
      ["  invariant nonNegative: count >= 0", "invariant"],
      ["  transition paidStays: old.status is Paid implies new.status is Paid", "transition"],
      ["  property \"round trips\" {", "property"],
      ["  event Placed = { id: String }", "event"],
      ["    on event(e: PaymentConfirmed) -> Effect[()] {", "event"],
      ["    on call addItem(item: Item) -> Effect[Int] {", "on"],
      ["    on GET(\"/x\") () -> Effect[HttpResult[String]] {", "on"],
      ["  case \"adds an item\" {", "case"],
    ]) {
      it(`\`${word}\` in: ${line.trim()}`, () => assert.ok(isKeyword(line, word)));
    }
  });

  describe("are ordinary names elsewhere", () => {
    for (const [line, word, nth] of [
      ["  fn f(service: String, agent: Int) -> Int {", "service"],
      ["  fn f(service: String, agent: Int) -> Int {", "agent"],
      ["    let context = route.context", "context"],
      ["    let queue = http + 1", "queue"],
      ["    let queue = http + 1", "http"],
      ["    service", "service"],
      ["    match actor {", "actor"],
      ["    match event {", "event"],
      ["    if binding { 1 } else { 2 }", "binding"],
      ["    xs.map((uses) => uses + 1)", "uses", 1],
      ["    Some(adapter) => adapter", "adapter", 1],
      ["    Route { service, agent, context, http }", "http"],
      ["    capability is Some(_)", "capability"],
      ["    exports implies provides", "exports"],
      ["    transparent", "transparent"],
      ["    let on = event + 1", "on"],
      ["    on(1)", "on"],
      ["    if on is Some(_) { 1 } else { 2 }", "on"],
      ["    on as Int", "on"],
      ["    expect on matches Some(_)", "on"],
      ["    transition(1, 2)", "transition"],
      ["  fn invariant(commons: Int) -> Int { commons }", "invariant"],
      ["  fn invariant(commons: Int) -> Int { commons }", "commons", 1],
    ] as [string, string, number?][]) {
      it(`\`${word}\` in: ${line.trim()}`, () => assert.ok(!isKeyword(line, word, nth)));
    }
  });
});
