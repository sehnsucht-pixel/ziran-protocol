// The outside market's decisions (daemons/src/market.ts, raydium.ts; 61A-61H), away from the
// chain: the activity bot's pace and sizes, which side it trades, the outside ZIRAN pool's
// first liquidity, Raydium's fee tier and token order, and the swap's slippage floor.
// The same code against Raydium's real program on a local chain: daemons/scripts/e2e-market.sh.

import { assert } from "chai";
import { PublicKey } from "@solana/web3.js";
import {
  MEAN_SWAP_GAP_SECS, SWAP_SOL_MAX, SWAP_SOL_MIN, minOut, nextGapSecs, planSwap, swapSolLamports, ziranPoolAmounts,
} from "../daemons/src/market";
import { FeeTier, STANDARD_TRADE_FEE, ordered, standardTier } from "../daemons/src/raydium";
import { ARB_MARGIN, ArbPool, TX_FEE, saleMinimum, usdcToBuy } from "../daemons/src/arb";
import { bestArb } from "../sim/src/plan";

/** A small seeded generator, so each test replays. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const SOL = BigInt(1_000_000_000);

describe("the outside market's plan (61C-61G)", () => {
  it("swaps come about every 20 minutes, never closer than a minute (61E)", () => {
    const r = rng(1);
    const gaps = Array.from({ length: 20_000 }, () => nextGapSecs(r));
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    assert.isAtLeast(Math.min(...gaps), 60);
    assert.closeTo(mean, MEAN_SWAP_GAP_SECS, MEAN_SWAP_GAP_SECS * 0.05, "the mean stays within 5% of 20 minutes");
    // A test chain's shorter mean (a 60-second window) isn't held to the one-minute floor.
    assert.isAtMost(Math.min(...Array.from({ length: 2000 }, () => nextGapSecs(r, 10))), 10);
  });

  it("each swap is worth 0.01-0.05 SOL (61E)", () => {
    const r = rng(2);
    for (let i = 0; i < 5000; i++) {
      const v = Number(swapSolLamports(r)) / 1e9;
      assert.isAtLeast(v, SWAP_SOL_MIN - 1e-9);
      assert.isAtMost(v, SWAP_SOL_MAX + 1e-9);
    }
  });

  const pools = [{ name: "TPINE", priceInSol: 0.000005, decimals: 6 }, { name: "TCEDR", priceInSol: 0.000005, decimals: 6 }];

  it("buys when it holds little of a token, sells when its SOL runs low, and never spends what it hasn't got", () => {
    const r = rng(3);
    // No tokens at all: only buys.
    for (let i = 0; i < 200; i++) assert.isTrue(planSwap(r, pools, SOL, {})!.buy);
    // Almost no SOL, plenty of tokens: only sells, and never more than it holds.
    const lots = { TPINE: BigInt(100_000) * BigInt(1e6), TCEDR: BigInt(100_000) * BigInt(1e6) };
    for (let i = 0; i < 200; i++) {
      const s = planSwap(r, pools, BigInt(1_000_000), lots)!;
      assert.isFalse(s.buy);
      assert.isTrue(s.amountIn > BigInt(0) && s.amountIn <= lots[s.pool as "TPINE"]);
    }
    // Neither: nothing.
    assert.isNull(planSwap(r, pools, BigInt(0), {}));
    // No pools: nothing.
    assert.isNull(planSwap(r, [], SOL, lots));
  });

  it("with plenty of both, it buys and sells in about equal measure, across both pools", () => {
    const r = rng(4);
    const lots = { TPINE: BigInt(1_000_000) * BigInt(1e6), TCEDR: BigInt(1_000_000) * BigInt(1e6) };
    let buys = 0, pine = 0;
    const n = 4000;
    for (let i = 0; i < n; i++) {
      const s = planSwap(r, pools, BigInt(10) * SOL, lots)!;
      if (s.buy) buys++;
      if (s.pool === "TPINE") pine++;
      if (s.buy) assert.isTrue(s.amountIn >= BigInt(10_000_000) && s.amountIn <= BigInt(50_000_000), "a buy spends 0.01-0.05 SOL");
    }
    assert.closeTo(buys / n, 0.5, 0.05);
    assert.closeTo(pine / n, 0.5, 0.05);
  });

  it("no swap is more than 1% of the SOL in its pool, so a small pool isn't pushed far off its price", () => {
    const r = rng(5);
    const small = [{ name: "ZIRAN", priceInSol: 0.0001, decimals: 9, solDepth: BigInt(500_000_000) }]; // 0.5 SOL deep
    for (let i = 0; i < 1000; i++) {
      const s = planSwap(r, small, BigInt(10) * SOL, { ZIRAN: BigInt(1_000_000) * SOL })!;
      const solWorth = s.buy ? s.amountIn : BigInt(Math.round(Number(s.amountIn) / 1e9 * 0.0001 * 1e9));
      assert.isAtMost(Number(solWorth), 5_000_000 + 1, "at most 0.005 SOL against a 0.5 SOL pool");
    }
    // A deep pool keeps the full 0.01-0.05 SOL range.
    const deep = [{ name: "TPINE", priceInSol: 0.000005, decimals: 6, solDepth: BigInt(100) * SOL }];
    const sizes = Array.from({ length: 2000 }, () => planSwap(r, deep, BigInt(10) * SOL, {})!.amountIn);
    assert.isAbove(Number(sizes.reduce((m, x) => (x > m ? x : m), BigInt(0))), 45_000_000);
    // An empty pool: nothing.
    assert.isNull(planSwap(r, [{ name: "X", priceInSol: 1, decimals: 9, solDepth: BigInt(0) }], SOL, {}));
  });

  it("the outside ZIRAN pool opens at the protocol pool's price, a quarter of its size, capped by what's held (61D)", () => {
    const protocol = { ziran: BigInt(1_000_000) * SOL, sol: BigInt(40) * SOL }; // 0.00004 SOL a ZIRAN
    const big = ziranPoolAmounts(protocol, BigInt(10_000_000) * SOL)!;
    assert.equal(big.ziran, BigInt(250_000) * SOL);
    assert.equal(big.sol, BigInt(10) * SOL);
    const small = ziranPoolAmounts(protocol, BigInt(1_000) * SOL)!;
    assert.equal(small.ziran, BigInt(1_000) * SOL);
    assert.equal(small.sol * protocol.ziran / small.ziran, protocol.sol, "the same price");
    assert.isNull(ziranPoolAmounts(protocol, BigInt(0)));
    assert.isNull(ziranPoolAmounts({ ziran: BigInt(0), sol: BigInt(0) }, SOL));
  });

  it("a swap takes at most 1% worse than its quote", () => {
    assert.equal(minOut(BigInt(1_000_000)), BigInt(990_000));
    assert.equal(minOut(BigInt(0)), BigInt(0));
  });

  it("Raydium: the 0.25% tier open for new pools, and tokens in address order", () => {
    const t = (index: number, rate: number, disabled = false): FeeTier => ({ id: PublicKey.default, index, tradeFeeRate: rate, protocolFeeRate: 0, fundFeeRate: 0, creatorFeeRate: 0, createPoolFee: BigInt(0), disabled });
    assert.equal(standardTier([t(0, 10_000), t(1, STANDARD_TRADE_FEE, true), t(2, STANDARD_TRADE_FEE)])!.index, 2);
    assert.isNull(standardTier([t(0, 10_000), t(1, STANDARD_TRADE_FEE, true)]));
    const a = new PublicKey(Buffer.alloc(32, 1)), b = new PublicKey(Buffer.alloc(32, 2));
    assert.deepEqual(ordered(b, a).map(String), [a, b].map(String));
    assert.deepEqual(ordered(a, b).map(String), [a, b].map(String));
  });

  // --- arbitrage (62A-62H) ---

  it("keeps about a quarter of its value in USDC, topping up only once it's under a tenth (62D)", () => {
    // 5 SOL at $150 = $750, no USDC: buy up to a quarter of $750 = $187.50.
    assert.equal(usdcToBuy(BigInt(5) * SOL, BigInt(0), 150), BigInt(187_500_000));
    // $100 of USDC with $750 of SOL ($850 in all): over a tenth - nothing.
    assert.equal(usdcToBuy(BigInt(5) * SOL, BigInt(100_000_000), 150), BigInt(0));
    // $50 of USDC ($800): under a tenth - up to $200.
    assert.equal(usdcToBuy(BigInt(5) * SOL, BigInt(50_000_000), 150), BigInt(150_000_000));
    assert.equal(usdcToBuy(BigInt(0), BigInt(0), 150), BigInt(0));
  });

  const pool = (key: "sol" | "usdc" | "out", quoteUsd: number): ArbPool => ({ key, feeBps: 30, ziran: BigInt(0), quote: BigInt(0), view: { ziran: 1, quote: 1, quoteUsd }, quoteMint: PublicKey.default });

  it("the sale must bring back at least what was paid in: in SOL between the SOL pools, in dollars otherwise (62B)", () => {
    assert.equal(saleMinimum(pool("sol", 150), pool("out", 150), BigInt(1_000_000_000)), BigInt(1_000_000_000) + TX_FEE);
    assert.equal(saleMinimum(pool("out", 150), pool("sol", 150), BigInt(7)), BigInt(7) + TX_FEE);
    // 1 SOL at $150 in, out in USDC: at least $150.
    assert.equal(saleMinimum(pool("sol", 150), pool("usdc", 1), BigInt(1_000_000_000)), BigInt(150_000_000));
    // $150 of USDC in, out in SOL at $150: at least 1 SOL.
    assert.equal(saleMinimum(pool("usdc", 1), pool("out", 150), BigInt(150_000_000)), BigInt(1_000_000_000));
  });

  it("trades only gaps that beat both pools' fees plus the margin (62C)", () => {
    const v = (ziran: number, quote: number) => ({ ziran, quote, quoteUsd: 150 });
    const fees = (30 + 25) / 10_000;
    const at = (gap: number) => bestArb([
      { key: "sol", view: v(1_000_000, 100), feeBps: 30, maxUsd: 1e6 },
      { key: "out", view: v(1_000_000, 100 * (1 + gap)), feeBps: 25, maxUsd: 1e6 },
    ], ARB_MARGIN);
    assert.isNull(at(fees + ARB_MARGIN - 0.001), "just under: no trade");
    const p = at(0.05)!;
    assert.isNotNull(p);
    assert.equal(p.cheap, "sol", "bought where ZIRAN is cheaper");
    assert.isAbove(p.usdOut, p.usdIn);
  });
});
