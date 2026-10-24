// The app's views (step 6b-i, daemons/src/appviews.ts): the arithmetic the results server
// repeats from the programs, with no chain. The end-to-end check (daemons/scripts/e2e.ts)
// proves the same arithmetic against the chain: each wallet's rewards, worked out window
// by window, equal its ZIRAN balance to the base unit.

import { assert } from "chai";
import * as crypto from "crypto";
import { accelerationStepCost, chaptersView, governanceRules, maturationAt, outcomeNibble, paceOf, participationScore, rewardOf, slotsLeft, voteWeight } from "../daemons/src/appviews";
import { backingOf } from "../daemons/src/dashboard";
import * as fs from "fs";
import * as path from "path";
import { Keypair } from "@solana/web3.js";
import { OPS_SHARE_PCT, connect, opsSplit } from "../daemons/src/chain";

describe("app views: the programs' arithmetic, repeated by the results server", () => {
  it("the split of the operations share is read from the exchange program itself: treasury 50, keepers 40, indexers 10 (16A)", () => {
    const { programs: p } = connect(Keypair.generate());
    const split = opsSplit(p.amm);
    assert.deepEqual(split, { treasuryPct: 50, keeperPct: 40, indexerPct: 10 });
    // ...and those are the figures in the program's source, with the 40% of the protocol's
    // own fees that pays for operations at all.
    const src = fs.readFileSync(path.join(__dirname, "..", "programs", "ziran-amm", "src", "math.rs"), "utf8");
    const num = (name: string) => Number(src.match(new RegExp(`pub const ${name}: u\\d+ = (\\d+);`))![1]);
    assert.equal(num("OPS_KEEPER_PCT"), split.keeperPct);
    assert.equal(num("OPS_INDEXER_PCT"), split.indexerPct);
    assert.equal((100 * num("OPS_SHARE_NUM")) / num("OPS_SHARE_DEN"), OPS_SHARE_PCT);
    // Of all the fees the protocol's own liquidity earns: keepers 16%, indexers 4%.
    assert.deepEqual([(OPS_SHARE_PCT * split.keeperPct) / 100, (OPS_SHARE_PCT * split.indexerPct) / 100], [16, 4]);
    // A program built without the figures is refused, not guessed at.
    assert.throws(() => opsSplit({ idl: { constants: [] } }), /no OPS_KEEPER_PCT/);
  });

  it("participation score is attempts^0.7 in Q32, as ziran-mining computes it", () => {
    assert.equal(participationScore(0), BigInt(0));
    assert.equal(participationScore(1), BigInt(1) << BigInt(32)); // exactly 1.0
    for (const n of [2, 3, 5, 8, 13, 20, 50, 100, 1000, 65_535, 1_000_000]) {
      const got = Number(participationScore(n)) / 2 ** 32;
      assert.approximately(got / Math.pow(n, 0.7), 1, 1e-9, `attempts ${n}`);
    }
    for (let n = 1; n < 300; n++) assert.isTrue(participationScore(n + 1) > participationScore(n), `rising at ${n}`);
  });

  it("a wallet's reward: equal hash shares, participation by score, the lottery on top, scaled by maturation", () => {
    const w = { hashPool: BigInt(10_000), participationPool: BigInt(6_000), lotteryPool: BigInt(900), totalScore: participationScore(1) + participationScore(4), hashWinners: 3, lotteryWinnerIndex: 2 };
    const one = BigInt(1_000_000_000);
    assert.deepEqual(rewardOf(w, { attempts: 9, won: true, participantIndex: 0, maturation: one }), { gross: BigInt(3_333), matured: BigInt(3_333), lottery: false });
    // a non-winner with 4 attempts of the two non-winners (1 and 4 attempts), who also won the lottery, at 75%
    const share = (BigInt(6_000) * participationScore(4)) / w.totalScore;
    const r = rewardOf(w, { attempts: 4, won: false, participantIndex: 2, maturation: (one * BigInt(3)) / BigInt(4) });
    assert.equal(r.gross, share + BigInt(900));
    assert.equal(r.matured, ((share + BigInt(900)) * BigInt(3)) / BigInt(4));
    assert.isTrue(r.lottery);
    // the two non-winners' shares add up to the pool, less rounding
    const other = rewardOf(w, { attempts: 1, won: false, participantIndex: 1, maturation: one }).gross;
    assert.isTrue(share + other <= BigInt(6_000) && BigInt(6_000) - (share + other) <= BigInt(1));
    // nobody to share with: no reward from an empty score
    assert.equal(rewardOf({ ...w, totalScore: BigInt(0), lotteryPool: BigInt(0) }, { attempts: 3, won: false, participantIndex: 5, maturation: one }).gross, BigInt(0));
  });

  it("maturation: 50% at blessing, 100% at 70 days, 5% an acceleration (the program's own test values)", () => {
    const DAY = 86_400, T0 = 1_800_000_000, PCT = BigInt(10_000_000);
    const g = { start: BigInt(500_000_000), one: BigInt(1_000_000_000), periodSecs: 70 * DAY, bonus: BigInt(50_000_000), max: 7 };
    assert.equal(maturationAt(g, T0, T0, 0), BigInt(50) * PCT);
    assert.equal(maturationAt(g, T0, T0 + 35 * DAY, 0), BigInt(75) * PCT);
    assert.equal(maturationAt(g, T0, T0 + 70 * DAY, 0), BigInt(100) * PCT);
    assert.equal(maturationAt(g, T0, T0 + DAY, 0), BigInt(50) * PCT + BigInt(7_142_857));
    assert.equal(maturationAt(g, T0, T0 - 10, 0), BigInt(50) * PCT);
    assert.equal(maturationAt(g, T0, T0, 7), BigInt(85) * PCT);
    assert.equal(maturationAt(g, T0, T0 + 35 * DAY, 7), BigInt(100) * PCT);
    // 40A: seven boosts as fast as the cooldown allows - 97.86% on day 18, 100% on day 21.
    assert.equal(maturationAt(g, T0, T0 + 18 * DAY, 7), BigInt(85) * PCT + BigInt(128_571_428));
    assert.equal(maturationAt(g, T0, T0 + 21 * DAY, 7), BigInt(100) * PCT);
  });

  it("acceleration prices: 0.1 SOL, then 1.5x each, to the lamport (40A, the program's own values)", () => {
    const price = { baseCostLamports: "100000000", stepNum: "3", stepDen: "2" };
    const ladder = Array.from({ length: 7 }, (_, k) => accelerationStepCost(price, k).toString());
    assert.deepEqual(ladder, ["100000000", "150000000", "225000000", "337500000", "506250000", "759375000", "1139062500"]);
    assert.equal(ladder.reduce((x, c) => x + BigInt(c), BigInt(0)), BigInt(3_217_187_500));
  });

  it("an attempt's guess is the last hex digit of sha256(signature || roll)", () => {
    const sig = Buffer.alloc(64, 7), roll = Buffer.alloc(32, 9);
    const want = crypto.createHash("sha256").update(Buffer.concat([sig, roll])).digest()[31] & 0x0f;
    assert.equal(outcomeNibble(sig, roll), want);
    assert.isTrue(want >= 0 && want < 16);
  });

  it("chapters never show a character that isn't revealed, and the meaning unfolds with them", () => {
    const none = chaptersView(0);
    assert.equal(none.length, 81);
    assert.isTrue(none.every((c) => c.text === "" && c.english === "" && c.revealed === 0 && c.title === ""));
    const some = chaptersView(59 + 10); // chapter 1 whole, 10 characters into chapter 2
    assert.equal(some[0].revealed, 59);
    assert.equal([...some[0].text].length, 59);
    assert.equal(some[0].englishHidden, 0);
    assert.isTrue(some[0].title.length > 0);
    assert.equal(some[1].revealed, 10);
    assert.equal([...some[1].text].length, 10);
    assert.isTrue(some[1].english.length > 0 && some[1].englishHidden > 0);
    assert.isFalse(some[1].english.endsWith(" "), "cut at a word");
    assert.isTrue(some.slice(2).every((c) => c.text === "" && c.revealed === 0));
    const all = chaptersView(5288);
    assert.equal(all.reduce((x, c) => x + [...c.text].length, 0), 5288);
    assert.isTrue(all.every((c) => c.englishHidden === 0));
  });

  it("blessing slots left in Genesis: 215,859 at the start, none at the end", () => {
    assert.equal(slotsLeft(0), 215_859);
    assert.equal(slotsLeft(1), 215_859 - 81);
    assert.equal(slotsLeft(59), 215_859 - 59 * 81);
    assert.equal(slotsLeft(5288), 0);
  });

  it("vote weight and governance's periods, per build", () => {
    const prod = governanceRules(10_800, false), sim = governanceRules(1_080, true), test = governanceRules(60, true);
    assert.deepEqual([prod.votingSecs, prod.timelockSecs], [7 * 86_400, 2 * 86_400]);
    assert.deepEqual([sim.votingSecs, sim.timelockSecs], [(7 * 86_400) / 10, (2 * 86_400) / 10]);
    assert.deepEqual([test.votingSecs, test.timelockSecs], [40, 10]);
    assert.deepEqual([paceOf(10_800), paceOf(1_080), paceOf(60)], [1, 10, 1]);
    const now = 2_000_000_000, Y = prod.yearSecs;
    assert.equal(voteWeight(prod, now - 10, 0, now), 1);
    assert.equal(voteWeight(prod, now - Y / 2, 0, now), 2);
    assert.equal(voteWeight(prod, now - Y, now - 86_400, now), 4); // 3 + mined lately
    assert.equal(voteWeight(prod, now - 2 * Y, now - 31 * 86_400, now), 4); // mined too long ago
    assert.equal(voteWeight(prod, now - 2 * Y, now - 86_400, now), 5);
  });

  it("backing per ZIRAN: reserves plus the SOL and USDC side of the protocol's pool share, over supply", () => {
    const pools = [
      { name: "ZIRAN/SOL", price: 0.0001, quoteReserve: "100000000000", lpSupply: "1000", protocolLp: "900" }, // 100 SOL, 90% the protocol's
      { name: "ZIRAN/USDC", price: 0.015, quoteReserve: "3000000000", lpSupply: "1000", protocolLp: "500" }, // 3,000 USDC, half
    ];
    const treasury = { solReserve: "10000000000", usdcReserve: "500000000" }; // 10 SOL, 500 USDC
    const b = backingOf(pools, treasury, BigInt(1_000_000) * BigInt(1_000_000_000), 140)!;
    assert.equal(b.source, "pools");
    assert.approximately(b.solPriceUsd!, 150, 1e-9); // 0.015 / 0.0001: the pools' price, not Pyth's 140
    assert.approximately(b.totalUsd!, 1500 + 500 + (90 + 10) * 150, 1e-6);
    assert.approximately(b.perZiranUsd!, 17_000 / 1_000_000, 1e-12);
    // before ZIRAN/USDC opens: Pyth's price
    const early = backingOf([{ ...pools[0] }, { ...pools[1], price: null }], treasury, BigInt(1_000_000_000), 140)!;
    assert.equal(early.source, "pyth");
    assert.equal(early.solPriceUsd, 140);
    assert.isNull(backingOf(pools, null, BigInt(1), 140));
  });
});
