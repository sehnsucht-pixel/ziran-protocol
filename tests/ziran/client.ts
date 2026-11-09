// The client library's own rules against the program's (86B): the clock, slots, the
// retarget, the winner rule and the pay rule. No chain needed; the crowd test checks the
// client against a real one.
import { expect } from "chai";
import {
  CHAPTER_LENGTHS,
  TOTAL_CHARACTERS,
  clockAt,
  drawTimes,
  genesisEnd,
  isWinner,
  winnersOf,
  slottedBetween,
  drawIndex,
  HASH_ODDS,
  isMatch,
  matchesOf,
  retarget,
  seatPay,
  slotsInDraw,
  windowStart,
} from "../../client/src";
import { errorName, registerErrorCodes } from "../../client/src/errors";
import { seatPay as testSeatPay } from "./helpers";

describe("ziran: the client library's rules (86B)", () => {
  const prod = { start: 1_800_000_000, first: 0, windowSecs: 10_800, meditationSecs: 43_200 };

  it("has the program's whole schedule", () => {
    expect(CHAPTER_LENGTHS.reduce((a, b) => a + b, 0)).to.equal(TOTAL_CHARACTERS);
    expect(genesisEnd(prod) - prod.start).to.equal(16_836 * 3600, "701.5 days, as schedule.rs");
    expect(windowStart(prod, 59)! - windowStart(prod, 58)!).to.equal(10_800 + 43_200, "a meditation after chapter 1");
    expect(clockAt(prod, windowStart(prod, 58)! + 10_800)).to.deep.equal({ kind: "meditation", next: 59 });
    expect(drawTimes(prod, 0, 5)!.end).to.equal(prod.start + 10_800);
  });

  it("has the program's NFT slots", () => {
    let total = 0;
    CHAPTER_LENGTHS.forEach((len, c) => {
      for (let d = 0; d < 6; d++) total += len * slotsInDraw(c + 1, d);
    });
    expect(total).to.equal(215_859);
    expect([0, 1, 2, 3, 4, 5].map((d) => slotsInDraw(1, d))).to.deep.equal([13, 14, 13, 14, 13, 14]);
  });

  it("has the program's retarget", () => {
    expect(retarget(13, 100, 50, 0, 8)).to.equal(14);
    expect(retarget(13, 99, 50, 0, 8)).to.equal(13);
    expect(retarget(13, 25, 50, 0, 8)).to.equal(12);
    expect(retarget(13, 50, 50, 2, 8)).to.equal(11);
    expect(retarget(13, 0, 50, 1_000, 8)).to.equal(8);
    // 97B: by the overshoot, at most 8 bits.
    expect(retarget(13, 200, 50, 0, 8)).to.equal(15);
    expect(retarget(13, 50_000, 50, 0, 8)).to.equal(21);
  });

  it("eases only for draws with slots, and wins the hash 1 in 64 (97A, 97E)", () => {
    const last81 = 5287;
    expect(slottedBetween(drawIndex(last81 - 1, 5), drawIndex(last81, 5), 100)).to.equal(0);
    expect(slottedBetween(drawIndex(0, 0), drawIndex(2, 0), 100)).to.equal(11);
    expect(slottedBetween(drawIndex(0, 0), drawIndex(2, 0), 4)).to.equal(4);
    expect(HASH_ODDS).to.equal(64);
    for (let b = 0; b < 256; b += 17) expect(Array.from({ length: 256 }, (_, r) => r).filter((r) => isMatch(b, r)).length).to.equal(4);
    expect(matchesOf([1, 2, 2, 3, 2, 4, 7, 200], 2)).to.equal(5);
  });

  it("picks exactly as many winners as slots", () => {
    for (let r = 0; r < 20; r++) {
      const roll = Array.from({ length: 32 }, (_, i) => (r * 31 + i * 7) & 0xff);
      for (const [n, k] of [[14, 13], [100, 13], [97, 5], [3, 1]]) {
        expect(Array.from({ length: n }, (_, i) => i).filter((i) => isWinner(roll, n, k, i)).length).to.equal(k);
      }
    }
  });

  it("has the program's winner count (93E, 95A)", () => {
    const zero = new Array(32).fill(0); // the roll's third 8 bytes are 0: the leftover always adds one
    expect(winnersOf(zero, 0, 13, 10)).to.equal(0);
    expect(winnersOf(zero, 1, 13, 10)).to.equal(1);
    expect(winnersOf(zero, 23, 13, 10)).to.equal(3);
    expect(winnersOf(zero, 1_000, 13, 10)).to.equal(13);
    const high = new Array(32).fill(0);
    high[16] = 9; // 9 % 10: only a full 10 adds one
    expect(winnersOf(high, 9, 13, 10)).to.equal(0);
    expect(winnersOf(high, 23, 13, 10)).to.equal(2);
    expect(winnersOf(high, 30, 13, 10)).to.equal(3);
    expect(winnersOf(zero, 7, 13, 1)).to.equal(7);
    expect([0, 1, 2].filter((i) => isWinner(zero, 3, 0, i)).length).to.equal(0, "no winners: nobody wins, nothing fails");
  });

  it("names a program error from its number when no logs came back", () => {
    registerErrorCodes({ errors: [{ code: 6018, name: "DrawFull" }] });
    const landed = new Error('Transaction 3v5Y resulted in an error. \nStatus: ({"err":{"InstructionError":[1,{"Custom":6018}]}}).');
    expect(errorName(landed)).to.equal("DrawFull");
    expect(errorName(new Error("failed to send transaction: custom program error: 0x1782"))).to.equal("DrawFull");
    expect(errorName({ logs: ["Program log: AnchorError occurred. Error Code: TooEasy. Error Number: 6017."] })).to.equal("TooEasy");
    expect(errorName(new Error("something else"))).to.equal("something else");
    expect(errorName({ InstructionError: [0, { Custom: 6018 }] }), "a bare error object").to.equal("DrawFull");
  });

  it("has the program's pay rule", () => {
    for (const [p, m, s, mat, n, wp, wm] of [[50, 0, 0, 1_000_000_000n, 1, 50, 0], [50, 1, 2, 550_000_000n, 3, 120, 2], [20, 0, 0, 566_666_666n, 3, 70, 1], [7, 3, 9, 999_999_999n, 215_859, 9_000_000, 140_000], [50, 2, 0, 1_000_000_000n, 2, 100, 2]] as [number, number, number, bigint, number, number, number][]) {
      expect(seatPay(p, m, s, mat, n, wp, wm)).to.equal(testSeatPay(p, m, s, mat, n, wp, wm));
    }
    // 35% of the reward for one full seat, no match, no lottery.
    expect(seatPay(50, 0, 0, 1_000_000_000n, 1, 50, 0)).to.equal(100_000_000_000_000_000n * 35n / 100n / 5288n);
    // 120J: one NFT, its seat holds the window's only 2 matches - the whole 60% pool, so the
    // whole reward with the lottery (rounding down only).
    const all = seatPay(50, 2, 1, 1_000_000_000n, 1, 50, 2);
    expect(Number(100_000_000_000_000_000n / 5288n - all)).to.be.within(0, 2);
  });
});
