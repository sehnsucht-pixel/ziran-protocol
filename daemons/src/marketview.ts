// The site's card for trading outside the protocol (60G; decisions 63A-63G, dev 2026-10-25):
// the Raydium ZIRAN pool against the protocol's two, the arbitrage and the activity bot over
// the last 24 hours. For the public devnet site, labelled as the dev's shakedown tools.
//
// Where it comes from (63A): the market's own records on the same machine, read-only -
// `state.json` (the pools, and its wallets' public addresses), `transactions.jsonl` (the
// bot's), `arbs.jsonl` (the arbitrage's) and `attempts.json` (what the chain counted) - and
// the pools themselves from the chain. Never the market's keys folder.
//
// `buildMarketView` is pure (the tests drive it); `readMarketView` reads and calls it. The
// attempt count is shared with `market.sh status` (`countAttempts`).

import { Connection } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { poolPriceUsd, priceGap } from "../../sim/src/plan";
import { ARB_MARGIN, ArbPool, ArbRecord, POOL_NAMES, PoolKey, readPools, solUsd } from "./arb";
import { Pdas, Programs } from "./chain";
import type { MarketState, TxRecord } from "./market";

export interface MarketView {
  ready: true;
  network: string;
  /** Its wallets' public addresses (63C: linked to the explorer). */
  wallets: { market: string | null; activity: string[]; arb: string | null };
  /** The test tokens' pools (61C) and the outside ZIRAN pool (61D). */
  testPools: { symbol: string; id: string; priceSol: number }[];
  outside: { id: string; ziran: number; sol: number; priceSol: number; priceUsd: number | null } | null;
  /** Each pair of open pools: how far apart, and the gap above which the arbitrage trades. */
  gaps: { a: string; b: string; gap: number; tradesAbove: number }[];
  arbitrage: { trades: number; throughProtocol: number; gainedUsd: number; lastAt: number | null };
  activity: { swaps: number; buys: number; sells: number; attempts: AttemptCount };
  at: number;
}
export type MarketViewOrNot = MarketView | { ready: false; why: string };

export interface AttemptCount { windows: number; made: number; counted: number; short: { window: number; counted: number; made: number }[] }

/** 61G: per closed window, the activity wallets' transactions made there (at most 50 count)
 *  against the attempts the chain counted for them (read while each window settled). */
export function countAttempts(recs: TxRecord[], counted: Record<string, Record<string, number>>, openWindow: number | null): AttemptCount {
  const made = new Map<string, number>();
  for (const r of recs) {
    if (r.window === null || r.kind === "bless") continue;
    const k = `${r.window}|${r.wallet}`;
    made.set(k, (made.get(k) ?? 0) + 1);
  }
  const byWindow = new Map<number, { made: number; counted: number }>();
  for (const [k, n] of made) {
    const [win, wallet] = k.split("|");
    if (openWindow !== null && Number(win) === openWindow) continue; // still being reported
    const row = byWindow.get(Number(win)) ?? { made: 0, counted: 0 };
    row.made += Math.min(n, 50);
    row.counted += counted[win]?.[wallet] ?? 0;
    byWindow.set(Number(win), row);
  }
  const rows = [...byWindow].sort((x, y) => x[0] - y[0]);
  return {
    windows: rows.length,
    made: rows.reduce((t, [, r]) => t + r.made, 0),
    counted: rows.reduce((t, [, r]) => t + r.counted, 0),
    short: rows.filter(([, r]) => r.counted < r.made).map(([window, r]) => ({ window, ...r })),
  };
}

export function buildMarketView(input: {
  state: MarketState; txs: TxRecord[]; arbs: ArbRecord[]; counted: Record<string, Record<string, number>>;
  pools: ArbPool[]; testPools: { symbol: string; id: string; priceSol: number }[];
  sol: number | null; openWindow: number | null; now: number;
}): MarketView {
  const { state, pools, sol, now } = input;
  const out = pools.find((x) => x.key === "out") ?? null;
  const gaps: MarketView["gaps"] = [];
  for (let i = 0; i < pools.length; i++) for (let j = i + 1; j < pools.length; j++) {
    const [x, y] = [pools[i], pools[j]];
    const g = priceGap(poolPriceUsd(x.view), poolPriceUsd(y.view));
    if (Number.isFinite(g)) gaps.push({ a: POOL_NAMES[x.key], b: POOL_NAMES[y.key], gap: g, tradesAbove: (x.feeBps + y.feeBps) / 10_000 + ARB_MARGIN });
  }
  const day = now - 24 * 3600;
  const arbs = input.arbs.filter((r) => r.at >= day);
  const txs = input.txs.filter((r) => r.at >= day);
  const swaps = txs.filter((r) => r.kind === "swap");
  const protocolKey = (k: PoolKey) => k === "sol" || k === "usdc";
  return {
    ready: true,
    network: state.network,
    wallets: { market: state.addresses?.market ?? null, activity: state.addresses?.activity ?? [], arb: state.addresses?.arb ?? null },
    testPools: input.testPools,
    outside: out && state.pools.ZIRAN ? {
      id: state.pools.ZIRAN.id, ziran: Number(out.ziran) / 1e9, sol: Number(out.quote) / 1e9,
      priceSol: out.view.quote / out.view.ziran, priceUsd: sol === null ? null : poolPriceUsd(out.view),
    } : null,
    gaps,
    arbitrage: {
      trades: arbs.length,
      throughProtocol: arbs.filter((r) => protocolKey(r.cheap) || protocolKey(r.dear)).length,
      gainedUsd: arbs.reduce((t, r) => t + (r.usdAfter - r.usdBefore), 0),
      lastAt: arbs.length ? arbs[arbs.length - 1].at : null,
    },
    activity: { swaps: swaps.length, buys: swaps.filter((r) => r.buy).length, sells: swaps.filter((r) => !r.buy).length, attempts: countAttempts(txs, input.counted, input.openWindow) },
    at: now,
  };
}

const readJson = <T>(file: string, fallback: T): T => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return fallback; } };
const readLines = <T>(file: string): T[] => {
  try { return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as T); } catch { return []; }
};

/** 63A, 63F: the card's data, or why there's none (no market here, or not set up). */
export async function readMarketView(dir: string | undefined, conn: Connection, p: Programs, a: Pdas): Promise<MarketViewOrNot> {
  if (!dir) return { ready: false, why: "no outside market on this site" };
  const state = readJson<MarketState | null>(path.join(dir, "state.json"), null);
  if (!state || !state.raydium?.program) return { ready: false, why: "the outside market isn't set up yet" };
  const sol = await solUsd(conn).catch(() => null);
  const outsideRec = state.pools.ZIRAN ? { program: state.raydium.program, id: state.pools.ZIRAN.id } : null;
  const { pools } = await readPools(conn, p, a, outsideRec, sol);
  // The test-token pools' prices, read the same way the market reads them.
  const ray = await import("./raydium");
  const testPools: MarketView["testPools"] = [];
  for (const rec of Object.values(state.pools)) {
    if (rec.symbol === "ZIRAN") continue;
    const { PublicKey } = await import("@solana/web3.js");
    const st = await ray.readPool(conn, new PublicKey(state.raydium.program), new PublicKey(rec.id)).catch(() => null);
    if (!st) continue;
    const tokenIsA = st.mintA.toBase58() === rec.mint;
    testPools.push({ symbol: rec.symbol, id: rec.id, priceSol: tokenIsA ? ray.priceAinB(st, rec.decimals, 9) : 1 / ray.priceAinB(st, 9, rec.decimals) });
  }
  const cfg: any = await p.mining.account.protocolConfig.fetch(a.config).catch(() => null);
  const openWindow = cfg?.windowOpen ? Number(cfg.nextWindowIndex.toString()) - 1 : null;
  return buildMarketView({
    state, pools, testPools, sol, openWindow, now: Math.floor(Date.now() / 1000),
    txs: readLines<TxRecord>(path.join(dir, "transactions.jsonl")),
    arbs: readLines<ArbRecord>(path.join(dir, "arbs.jsonl")),
    counted: readJson(path.join(dir, "attempts.json"), {}),
  });
}
