// 177: what the site is, Start here, the next chapter in a calendar.
import { assert } from "chai";
import { readFileSync } from "fs";
import { chapterGoogleUrl, chapterIcs, stamp } from "../app/src/calendar";
import { MINING_SUGGESTED_SOL } from "../app/src/miningkeystate";
import { browserTime, rightNow, START_SOL } from "../app/src/startwords";

const read = (p: string) => readFileSync(p, "utf8");
const CH4 = Date.UTC(2026, 11, 28, 6) / 1000;

describe("177: the first two minutes", () => {
  it("Home says what it is, and leads someone without a wallet to Start here (177A)", () => {
    const home = read("app/src/pages/Home.tsx");
    assert.include(home, "The Tao Te Ching, revealed one character every three hours by the people who mine it.");
    assert.include(home, "息 means rest, or breath");
    assert.include(home, '{!wallet && <a className="btn btn-p" href="#/how/start">Start here</a>}');
  });

  it("the start names the node, and its SOL covers what the mining key asks for (177B)", () => {
    const start = read("app/src/start.tsx");
    for (const s of ["Get a free node address", "Helius or Alchemy", "recovery phrase", "may be worth nothing"]) assert.include(start, s);
    assert.include(start, `puts ${MINING_SUGGESTED_SOL} SOL on a key`);
    assert.isAbove(START_SOL, MINING_SUGGESTED_SOL);
  });

  it("right now: certain only while the draw is empty, and nothing said of a draw it can't read (177B)", () => {
    const at = (tickets: number, slots = 13) => rightNow({ chapter: null, draw: { tickets, bits: 8, slots }, perNft: 10 });
    assert.match(at(0)!, /Nobody has entered.*If it stays that way, 10 tickets of your own win an NFT for certain/);
    assert.match(at(1)!, /^1 ticket is in/);
    assert.match(at(40)!, /^40 tickets are in/);
    assert.notInclude(at(40)!, "certain");
    assert.isNull(at(0, 0));
    assert.isNull(rightNow({ chapter: null, perNft: 10 }));
    assert.include(rightNow({ chapter: 4, perNft: 10 })!, "until chapter 4 begins");
  });

  it("the time for ten tickets follows the difficulty", () => {
    assert.equal(browserTime(10, 8), "a minute");
    assert.equal(browserTime(10, 11), "8 minutes");
    assert.equal(browserTime(10, 16), "4 hours");
  });

  it("the calendar entry is the chapter's own start, with a reminder (177C)", () => {
    assert.equal(stamp(CH4), "20261228T060000Z");
    const ics = chapterIcs(4, CH4, CH4 - 3600);
    for (const s of ["DTSTART:20261228T060000Z", "DTEND:20261228T063000Z", "SUMMARY:Ziran: chapter 4 begins", "TRIGGER:-PT10M"]) assert.include(ics, `\r\n${s}\r\n`);
    assert.isTrue(ics.split("\r\n").every((l) => l.length <= 75 && !l.includes("\n")), "the format's line rule");
    const u = new URL(chapterGoogleUrl(4, CH4));
    assert.equal(u.searchParams.get("dates"), "20261228T060000Z/20261228T063000Z");
  });

  it("the health card shows no row it can't fill (177D)", () => {
    assert.notInclude(read("app/src/pages/Keep.tsx"), "NEEDS_NODE");
  });
});
