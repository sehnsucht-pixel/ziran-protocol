// The site's card for trading outside the protocol (daemons/src/marketview.ts; 63A-63G),
// away from the chain: the gaps between the pools, the last 24 hours of arbitrage and the
// activity bot, and the attempt count `market.sh status` shares.

import { assert } from "chai";
import { PublicKey } from "@solana/web3.js";
import { buildMarketView, countAttempts } from "../daemons/src/marketview";
import type { ArbPool, ArbRecord } from "../daemons/src/arb";
import type { MarketState, TxRecord } from "../daemons/src/market";

const NOW = 1_800_000_000;
const pool = (key: "sol" | "usdc" | "out", ziran: number, quote: number, quoteUsd: number, feeBps: number): ArbPool => ({
  key, feeBps, ziran: BigInt(Math.round(ziran * 1e9)), quote: BigInt(Math.round(quote * (key === "usdc" ? 1e6 : 1e9))),
  view: { ziran, quote, quoteUsd }, quoteMint: PublicKey.default,
});
const state: MarketState = {
  network: "devnet", raydium: { program: "P", feeAccount: "F", tier: "T", tradeFeeRate: 2500 }, tokens: {},
  pools: { ZIRAN: { id: "OUTSIDE", mint: "Z", symbol: "ZIRAN", decimals: 9, createdAt: "" } }, funded: [],
  addresses: { market: "M", activity: ["W1", "W2"], arb: "A" },
};
const tx = (at: number, wallet: string, window: number | null, kind: TxRecord["kind"] = "swap", buy = true): TxRecord => ({ at, wallet, kind, window, buy, pool: "TPINE", sig: "s" });
const arb = (at: number, cheap: ArbRecord["cheap"], dear: ArbRecord["dear"], gained: number): ArbRecord => ({
  at, cheap, dear, gap: 0.02, sig: "s", quoteIn: "1", ziranBought: "1", usdBefore: 100, usdAfter: 100 + gained, solChange: "0", usdcChange: "0", ziranChange: "0",
});

describe("the outside-market card (63A-63G)", () => {
  it("counts attempts per closed window, at most 50 a wallet, leaving out blessings and the open window", () => {
    const recs = [
      ...Array.from({ length: 60 }, () => tx(NOW, "W1", 5)), // 60 made, 50 can count
      tx(NOW, "W2", 5), tx(NOW, "W2", 5), tx(NOW, "W2", 5, "bless"),
      tx(NOW, "W1", 6), tx(NOW, "W1", 7), tx(NOW, "W1", null),
    ];
    const c = countAttempts(recs, { "5": { W1: 50, W2: 2 }, "6": { W1: 0 } }, 7);
    assert.deepEqual(c, { windows: 2, made: 53, counted: 52, short: [{ window: 6, counted: 0, made: 1 }] });
  });

  it("gives each pair's gap and the gap above which arbitrage trades (both fees plus 0.4%)", () => {
    const pools = [pool("sol", 1000, 1, 150, 30), pool("out", 1000, 1.02, 150, 25)];
    const v = buildMarketView({ state, txs: [], arbs: [], counted: {}, pools, testPools: [], sol: 150, openWindow: null, now: NOW });
    assert.equal(v.gaps.length, 1);
    assert.closeTo(v.gaps[0].gap, 0.02, 1e-9);
    assert.closeTo(v.gaps[0].tradesAbove, 0.0095, 1e-9);
    assert.equal(v.outside!.id, "OUTSIDE");
    assert.closeTo(v.outside!.priceSol, 0.00102, 1e-12);
    assert.closeTo(v.outside!.priceUsd!, 0.153, 1e-9);
    assert.deepEqual(v.wallets, { market: "M", activity: ["W1", "W2"], arb: "A" });
  });

  it("sums the last 24 hours only: trades, those through the protocol's pools, what they gained", () => {
    const arbs = [arb(NOW - 25 * 3600, "sol", "out", 5), arb(NOW - 3600, "sol", "out", 0.5), arb(NOW - 60, "usdc", "sol", 0.25)];
    const txs = [tx(NOW - 25 * 3600, "W1", 1), tx(NOW - 10, "W1", 9, "swap", true), tx(NOW - 5, "W2", 9, "swap", false)];
    const v = buildMarketView({ state, txs, arbs, counted: { "9": { W1: 1, W2: 1 } }, pools: [], testPools: [], sol: null, openWindow: null, now: NOW });
    assert.equal(v.arbitrage.trades, 2);
    assert.equal(v.arbitrage.throughProtocol, 2);
    assert.closeTo(v.arbitrage.gainedUsd, 0.75, 1e-9);
    assert.equal(v.arbitrage.lastAt, NOW - 60);
    assert.deepEqual([v.activity.swaps, v.activity.buys, v.activity.sells], [2, 1, 1]);
    assert.deepEqual(v.activity.attempts, { windows: 1, made: 2, counted: 2, short: [] });
    assert.isNull(v.outside, "no pool read: no outside line");
  });

  it("every arbitrage trade has one of the protocol's pools on one side, so each counts as through them", () => {
    const v = buildMarketView({ state, txs: [], arbs: [arb(NOW, "out", "sol", 1), arb(NOW, "sol", "usdc", 1)], counted: {}, pools: [], testPools: [], sol: null, openWindow: null, now: NOW });
    assert.equal(v.arbitrage.throughProtocol, 2);
  });
});
