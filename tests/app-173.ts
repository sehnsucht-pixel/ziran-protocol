// 173A-173E: the most tickets a draw - the chances it's set by, what's kept, what counts.
import { assert } from "chai";
import * as fs from "fs";
import { PublicKey } from "@solana/web3.js";
import { DEFAULT_LIMIT, MOST_LIMIT, isUnsure, keepLimit, limitFrom, limitWords, readLimit, tooFew, winChance } from "../app/src/ticketlimit";
import { TicketFinder } from "../app/src/ticketfinder";
import { isWinner } from "../client/src";

const read = (p: string) => fs.readFileSync(p, "utf8");
const mem = () => { const d = new Map<string, string>(); return { getItem: (k: string) => d.get(k) ?? null, setItem: (k: string, v: string) => { d.set(k, v); }, removeItem: (k: string) => { d.delete(k); } }; };

describe("173D: the chance a number of tickets buys", () => {
  it("alone: one in ten each, and ten certain", () => {
    assert.closeTo(winChance(5, 0, 13, 10), 0.5, 1e-9);
    assert.closeTo(winChance(9, 0, 13, 10), 0.9, 1e-9);
    for (const n of [10, 15, 200]) assert.equal(winChance(n, 0, 13, 10), 1);
    assert.equal(winChance(0, 50, 13, 10), 0);
    assert.equal(winChance(10, 0, 0, 10), 0);
  });
  it("against others, as the program's own draw comes out (20,000 rolls each)", () => {
    // winners_of (draws.rs) in this file's own words, then the client's isWinner.
    let seed = 7;
    const byte = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 16) & 255; };
    for (const [mine, others] of [[10, 10], [10, 100], [20, 35], [10, 400], [5, 3]]) {
      let won = 0; const all = mine + others, rolls = 20_000;
      for (let r = 0; r < rolls; r++) {
        const roll = Buffer.from(Array.from({ length: 32 }, byte));
        const winners = Math.min(13, Math.floor(all / 10) + (Number(roll.readBigUInt64LE(16) % 10n) < all % 10 ? 1 : 0));
        for (let i = 0; i < mine; i++) if (isWinner(roll as any, all, winners, i)) { won++; break; }
      }
      // Tickets sent one after another; the shuffle is a simple one, so not exactly the formula.
      assert.closeTo(won / rolls, winChance(mine, others, 13, 10), 0.04, `${mine} against ${others}`);
    }
  });
  it("the words: rent, both chances, others now; and no limit's", () => {
    const o = { others: 0, slots: 13, per: 10, rent: 0.00055105 };
    assert.match(limitWords(10, o), /about 0\.0055 SOL.*certain if nobody else enters, about \d\d% against 100/);
    assert.notInclude(limitWords(10, o), "in this draw now");
    assert.include(limitWords(10, { ...o, others: 12 }), "With the 12 from others in this draw now");
    assert.match(limitWords(null, o), /^No limit/);
    assert.isTrue(tooFew(9, 10)); assert.isFalse(tooFew(10, 10)); assert.isFalse(tooFew(null, 10));
  });
});

describe("173C: the number kept", () => {
  it("20 to start with; a number or none kept; junk is the start value; storage off is fine", () => {
    const s = mem();
    assert.equal(DEFAULT_LIMIT, 20);
    assert.equal(readLimit(s), 20);
    keepLimit(s, 10); assert.equal(readLimit(s), 10);
    keepLimit(s, null); assert.isNull(readLimit(s));
    s.setItem("ziran.tickets.max", "lots"); assert.equal(readLimit(s), 20);
    assert.equal(readLimit(null), 20); keepLimit(null, 5);
  });
  it("what's typed: whole numbers from 1, never more than the most", () => {
    assert.deepEqual(["10", " 7 ", "0", "", "-3", "2.5", "1e3", "99999"].map(limitFrom), [10, 7, null, null, null, null, null, MOST_LIMIT]);
  });
});

describe("173B: what counts toward it", () => {
  const z: any = { program: { programId: PublicKey.default }, timing: { start: 1 }, conn: {} };
  const finder = (s: any) => new TicketFinder(z, PublicKey.default, s, "k", { chainNow: () => 0, drawEnd: () => 1, words: String });
  it("a draw's own tickets, from any tab and after a reload; a refused one doesn't", () => {
    const s = mem(), a = finder(s), b = finder(s);
    a.remember([{ key: "t1", draw: 5 }, { key: "t2", draw: 5 }, { key: "t3", draw: 6 }]);
    b.remember([{ key: "t4", draw: 5 }]);
    assert.sameMembers(a.inDraw(5), ["t1", "t2", "t4"]);
    assert.sameMembers(finder(s).inDraw(6), ["t3"]);
    a.forget(["t2"]);
    assert.sameMembers(finder(s).inDraw(5), ["t1", "t4"]);
  });
  it("a send with no answer may still get in; a refusal can't", () => {
    for (const m of ["the chain didn't answer in 20s (sending the ticket)", "Failed to fetch", "Signature x has expired: block height exceeded"]) assert.isTrue(isUnsure(new Error(m)), m);
    for (const m of ["custom program error: 0x1786", "Simulation failed"]) assert.isFalse(isUnsure(new Error(m)), m);
  });
  it("the loop: counted before sending, and at rest once there's enough", () => {
    const a = read("app/src/activity.tsx");
    const at = (x: string) => { const i = a.indexOf(x); assert.isAbove(i, 0, x); return i; };
    assert.isBelow(at("finderRef.current?.remember("), at("await z.simulateItem(me, items[0])"));
    assert.isBelow(at("if (enough) {"), at("const challenge = ticketChallenge("));
  });
});
