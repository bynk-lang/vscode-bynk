// The Faults view's pure half (bynk-lang/bynk#5771): the address it may send a key to, and what a list of
// faults, or a failure, says.

import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";

import { clean, failureText, faultLenses, faultNodes, faultsUrl, isFaultPage, parseFaults } from "../../src/faultsCore";

const LIST = fs.readFileSync(path.resolve(__dirname, "../../../test/fixtures/faults.json"), "utf8");
const NOW = Date.parse("2026-12-31T12:00:00.000Z");

describe("faultsUrl", () => {
  it("reads `[faults] url`, in either quotes, with a comment, without its trailing slash", () => {
    assert.strictEqual(faultsUrl('[project]\nname = "shop"\n\n[faults]\n# where\nurl = "https://faults.example.com/" # ours\n'), "https://faults.example.com");
    assert.strictEqual(faultsUrl("[ faults ]\r\nurl = 'http://localhost:8787'\r\n"), "http://localhost:8787");
  });

  it("is nothing without the table, and another table's `url` isn't it", () => {
    assert.strictEqual(faultsUrl('[project]\nname = "shop"\n'), undefined);
    assert.strictEqual(faultsUrl('[faults]\n\n[test.targets.preview]\nurl = "https://other.example.com"\n'), undefined);
  });

  it("refuses what `bynk` refuses, because the key is sent there", () => {
    for (const url of ["http://faults.example.com", "https://faults.example.com/x", "https://a@b.example.com", "https://", "http://localhost.example.com", "file:///x"]) {
      assert.strictEqual(faultsUrl(`[faults]\nurl = "${url}"\n`), undefined, url);
    }
  });
});

describe("the Faults view's rows", () => {
  it("say what, how often, when and where, then which Workers were heard from", () => {
    const nodes = faultNodes(parseFaults(LIST), NOW);
    assert.deepStrictEqual(nodes.map((n) => n.kind), ["fault", "fault", "fault", "heard"]);
    assert.strictEqual(nodes[0].label, "BynkIntOverflow");
    assert.strictEqual(nodes[0].description, "14 times, 2 h ago · src/shop/api.bynk:3");
    assert.match(nodes[0].tooltip ?? "", /in shop\.api GET \/orders\/:id[^]*Built from abc1234/);
    assert.strictEqual(nodes[3].description, "shop-api 2 h ago");
  });

  it("hold none of the characters that control a terminal or reorder text", () => {
    assert.strictEqual(faultNodes(parseFaults(LIST), NOW)[1].label, "Bad [31m Name $(key)");
    assert.strictEqual(clean("a\u009bb\u2066c"), "a b c");
  });

  it("tell an empty list that means all is well from one that doesn't, and put trouble first", () => {
    const of = (over: object) => faultNodes(parseFaults(JSON.stringify({ site: "s", faults: [], more: false, workers: [], troubles: [], ...over })), NOW);
    assert.deepStrictEqual(of({}).map((n) => n.label), ["No Worker has been heard from yet"]);
    assert.strictEqual(of({ workers: [{ name: "api", lastHeard: "2026-12-31T11:59:00.000Z" }] })[0].label, "No open faults");
    assert.strictEqual(of({ troubles: [{ detail: "D1 is full", latest: "2026-12-31T11:00:00.000Z" }] })[0].kind, "trouble");
    assert.ok(faultNodes({ ...parseFaults(LIST), more: true }, NOW).some((n) => /may be more/.test(n.label)));
  });

  it("refuses an answer that isn't a list", () => {
    assert.throws(() => parseFaults("{}"), /no `faults`/);
    assert.throws(() => parseFaults("<html>"));
  });

  it("drops a place it can't use, and keeps the fault", () => {
    const list = parseFaults('{"faults":[{"id":1,"kind":"E","place":{"file":"a.bynk","line":0}},{"id":2}]}');
    assert.deepStrictEqual(list.faults.map((f) => [f.kind, f.place]), [["E", undefined], ["Fault", undefined]]);
  });
});

describe("the Faults lenses", () => {
  it("are one for each line, for the latest fault, counting the others", () => {
    const lenses = faultLenses(parseFaults(LIST), "src/shop/api.bynk", NOW);
    assert.deepStrictEqual(lenses.map((l) => [l.line, l.title, l.fault.id]), [[3, "$(warning) BynkIntOverflow 14 times, latest 2 h ago, and 1 more here", 12]]);
    assert.deepStrictEqual(faultLenses(parseFaults(LIST), "src/shop/other.bynk", NOW), []);
  });

  it("draw no icon a fault's own text names", () => {
    const list = parseFaults(LIST);
    const [lens] = faultLenses({ ...list, faults: [list.faults[1]] }, "src/shop/api.bynk", NOW);
    assert.ok(lens.title.startsWith("$(warning) ") && !lens.title.slice(3).includes("$("), lens.title);
  });
});

describe("a Faults link and a Faults failure", () => {
  it("a page is only ever on the project's own copy", () => {
    assert.ok(isFaultPage("https://faults.example.com/faults/12", "https://faults.example.com"));
    assert.ok(!isFaultPage("https://faults.example.com.evil.example/faults/12", "https://faults.example.com"));
    assert.ok(!isFaultPage("command:bynk.deploy", "https://faults.example.com"));
  });

  it("says to update an older `bynk`, and offers the key only when the key is the problem", () => {
    assert.match(failureText("error: unrecognized subcommand 'faults'\n").text, /after 1\.5\.1/);
    assert.deepStrictEqual(failureText("bynk: error: https://f.example.com refused the key in `BYNK_FAULTS_KEY`\n"), {
      text: "https://f.example.com refused the key in `BYNK_FAULTS_KEY`",
      key: true,
    });
    assert.deepStrictEqual(failureText("bynk: error: set `BYNK_FAULTS_KEY` to the read key of https://f.example.com; `./deploy.sh` makes one"), {
      text: "No read key yet for https://f.example.com",
      key: true,
    });
    assert.strictEqual(failureText("bynk: error: could not reach https://f.example.com: timeout").key, false);
    assert.match(failureText("").text, /said nothing/);
  });
});
