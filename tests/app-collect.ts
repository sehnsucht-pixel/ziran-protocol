// The recap, the chapter grid and the share card's rules (110K): app/src/collect.ts.
import { assert } from "chai";
import { cardWords, chapterCells, endsChapter, helpedReveal, recapCandidates } from "../app/src/collect";
import { PublicKey } from "@solana/web3.js";
import { LOTTERY, MATURATION_ONE, isMatch, seatPay, seatResult } from "../client/src";

describe("the recap, the chapter grid and the share card (110K)", () => {
  it("the recap is about the last closed window, or the one before while its roll comes in", () => {
    assert.deepEqual(recapCandidates({ kind: "window", window: 120 }, 100), [119, 118]);
    assert.deepEqual(recapCandidates({ kind: "window", window: 101 }, 100), [100], "nothing before Genesis's first");
    assert.deepEqual(recapCandidates({ kind: "window", window: 100 }, 100), [], "the first window is still open");
    assert.deepEqual(recapCandidates({ kind: "meditation", next: 147 }, 100), [146, 145], "in meditation: the chapter's last character");
    assert.deepEqual(recapCandidates({ kind: "complete" }, 0), [5287, 5286]);
    assert.deepEqual(recapCandidates({ kind: "countdown" }, 0), []);
    assert.deepEqual(recapCandidates(null, 0), []);
  });

  it("knows a chapter's last character (110C)", () => {
    assert.isTrue(endsChapter(58), "chapter 1 has 59 characters");
    assert.isFalse(endsChapter(57));
    assert.isTrue(endsChapter(59 + 88 - 1), "chapter 2's last");
    assert.isTrue(endsChapter(5287));
  });

  it("the grid: held with counts, drawn but not yours, not drawn yet (110D)", () => {
    // Genesis from character 100 (in chapter 2); window 200 open now (in chapter 3).
    const cells = chapterCells([2, 3, 3], 100, 200);
    assert.equal(cells.length, 81);
    assert.deepEqual(cells[0], { chapter: 1, state: "locked", count: 0 }, "chapter 1 was before this chain's Genesis");
    assert.deepEqual(cells[1], { chapter: 2, state: "held", count: 1 });
    assert.deepEqual(cells[2], { chapter: 3, state: "held", count: 2 });
    assert.equal(cells[3].state, "locked", "chapter 4 hasn't opened");
    const drawnOnly = chapterCells([], 100, 200);
    assert.equal(drawnOnly[1].state, "drawn");
    assert.equal(drawnOnly[2].state, "drawn", "chapter 3's first window has opened");
    assert.equal(chapterCells([], 0, 5287).filter((c) => c.state === "drawn").length, 81, "all drawn at the end");
  });

  it("helped reveal only with a seat with proofs in that very window (110G)", () => {
    const yes = helpedReveal(119, [{ number: 4, window: 119, proofs: 50 }, { number: 9, window: 119, proofs: 12 }]);
    assert.deepEqual(yes, { helped: true, seats: 2, proofs: 62, nfts: [4, 9] });
    // Planted false claims: a seat in another window, or one with no proofs.
    assert.isFalse(helpedReveal(119, [{ number: 4, window: 118, proofs: 50 }]).helped);
    assert.isFalse(helpedReveal(119, [{ number: 4, window: 119, proofs: 0 }]).helped);
    assert.isFalse(helpedReveal(119, []).helped);
    // The same seat seen twice (held seat and pay record) counts once.
    assert.equal(helpedReveal(119, [{ number: 4, window: 119, proofs: 50 }, { number: 4, window: 119, proofs: 50 }]).seats, 1);
  });

  it("the card's words: the character and your part, no price, amounts or address (110H)", () => {
    const w = cardWords({ glyph: "和", window: 100, seatsInWindow: 37, site: "https://ziranprotocol.org" });
    assert.equal(w.headline, "I helped reveal 和");
    assert.equal(w.place, "Character 101 of 5,288 · Chapter 2, character 42");
    assert.equal(w.together, "Revealed by 37 seats");
    assert.equal(w.text, "I helped reveal 和, character 101 of the Tao Te Ching's 5,288, on Ziran Protocol. https://ziranprotocol.org/#/char/101");
    assert.notMatch(`${w.headline} ${w.place} ${w.together} ${w.text}`, /ZIRAN\b|SOL|\$|[1-9A-HJ-NP-Za-km-z]{32,}/, "no amounts or keys");
    assert.equal(cardWords({ glyph: "和", window: 100, seatsInWindow: 1, nft: 7, site: "x" }).together, "Revealed by 1 seat · mine was NFT #7");
  });

  it("a seat's matches, lottery and pay, as settle works them out (113B)", () => {
    const e = { seed: new Uint8Array(32), openedSlot: 1, openedAt: 1, closedSlot: 9, nftCount: 4, seats: 3, proofs: 90, lotteryPlace: 2, lotteryShard: 5, rollByte: 0b10110100, rollCaptured: true, lottery: LOTTERY.drawn, rearms: 0, agedOut: false, maxDifficulty: 8, tickets: 10, matches: 5 };
    const bytes = new Array(50).fill(0);
    bytes[0] = 0b10110111; bytes[1] = 0b10110110; bytes[2] = 0b01110100; // two match the first 6 bits, one doesn't
    assert.isTrue(isMatch(bytes[0], e.rollByte) && isMatch(bytes[1], e.rollByte) && !isMatch(bytes[2], e.rollByte));
    const seat = { window: 7, holder: PublicKey.default, proofs: 3, nextCounter: 0n, bytes, maturation: MATURATION_ONE, shard: 5, place: 2, settled: false };
    const r = seatResult(seat, e);
    assert.deepEqual([r.matches, r.won], [2, true]);
    assert.equal(r.pay, seatPay(3, 2, 3, MATURATION_ONE, 4, 90, 5));
    const other = seatResult({ ...seat, place: 1 }, e);
    assert.isFalse(other.won, "another place in the shard isn't the lottery seat");
    // 115A: a window whose roll aged out pays participation only.
    const aged = seatResult(seat, { ...e, rearms: 1, agedOut: true, lottery: LOTTERY.void });
    assert.deepEqual([aged.matches, aged.won], [0, false]);
    assert.equal(aged.pay, seatPay(3, 0, 0, MATURATION_ONE, 4, 90, 5));
    assert.equal(other.pay, seatPay(3, 2, 0, MATURATION_ONE, 4, 90, 5));
  });
});
