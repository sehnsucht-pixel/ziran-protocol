// Arbitrage for the devnet shakedown (60E, first stage; decisions 62A-62H, dev 2026-10-25).
//
// Nothing routes trades through the protocol's own pools until Jupiter lists them (60H), so
// without arbitrage their price drifts away from an outside ZIRAN pool, and the protocol's
// ZIRAN/SOL and ZIRAN/USDC pools drift apart from each other (the simulator showed 27%). This
// keeps them in line, as the simulator's arbitrageur does (47E): every pair of the three pools
// compared, the widest gap that beats both pools' fees plus a 0.4% margin traded.
//
// One transaction that can't lose (62B): ZIRAN bought in the cheaper pool and sold in the
// dearer one, the sale with a minimum - at least the SOL paid in (plus the transaction's fee)
// between the two SOL pools; between a SOL pool and the USDC pool, at least the dollars paid
// in at Pyth's SOL price. If the pools moved, the transaction is refused and nothing happens.
//
// Its own wallet (62D), devnet only, not blessed (its trades shouldn't mine or count as
// attempts), funded from the market wallet with 5 SOL; it buys stand-in USDC at the practice
// exchange for about a quarter of its value once the ZIRAN/USDC pool is open. It looks every
// 2 minutes (62F, 64E) and records each trade (`arbs.jsonl`); `market.sh status` shows them (62G).

import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import { bestArb, PoolView, priceGap, poolPriceUsd, swapOutExact } from "../../sim/src/plan";
import { keyFile, NATIVE_MINT, Pdas, Programs, TOKEN_PROGRAM_ID } from "./chain";
import { PYTH_SOL_USD } from "./cranks";
import { sendTx } from "./send";
import * as ray from "./raydium";

/** 62C: trade only when the gap beats both pools' fees by this much more. */
export const ARB_MARGIN = 0.004;
/** 62D: what the arbitrage wallet is funded with, and the share of its value held in USDC. */
export const ARB_SOL = BigInt(5) * BigInt(LAMPORTS_PER_SOL);
export const USDC_TARGET_SHARE = 0.25;
export const USDC_LOW_SHARE = 0.1;
/** SOL kept back for fees and deposits; never traded. */
export const SOL_RESERVE = BigInt(50_000_000);
/** What one transaction costs: the minimum a same-currency round trip must come back above. */
export const TX_FEE = BigInt(10_000);
/** 62F: how often it looks (64E: every 2 minutes; was 30 seconds - plenty with few traders,
 *  and a quarter of the node lookups). */
export const ARB_PASS_MS = 120_000;

export type PoolKey = "sol" | "usdc" | "out";
export const POOL_NAMES: Record<PoolKey, string> = { sol: "the protocol's ZIRAN/SOL", usdc: "the protocol's ZIRAN/USDC", out: "Raydium's ZIRAN/SOL" };

export interface ArbPool {
  key: PoolKey;
  feeBps: number;
  /** Reserves in base units. */
  ziran: bigint; quote: bigint;
  view: PoolView;
  /** The protocol's pool account, or Raydium's pool state. */
  ammPool?: PublicKey; raydium?: ray.PoolState;
  quoteMint: PublicKey;
  /** The protocol's fee totals so far (62G, 62H): what its pools earned. */
  feesTotal?: { quote: bigint; ziran: bigint };
}

export interface ArbRecord {
  at: number; cheap: PoolKey; dear: PoolKey; gap: number; sig: string;
  quoteIn: string; ziranBought: string;
  /** What the wallet held before and after, valued in dollars at the same SOL price. */
  usdBefore: number; usdAfter: number;
  solChange: string; usdcChange: string; ziranChange: string;
}

const UNIT: Record<"sol" | "usdc", number> = { sol: 1e9, usdc: 1e6 };

/** SOL's dollar price from Pyth's account (its age isn't checked: it only sizes and values
 *  trades; the can't-lose rule between the SOL pools doesn't use it). */
export async function solUsd(conn: Connection): Promise<number | null> {
  const d = (await conn.getAccountInfo(PYTH_SOL_USD, "confirmed"))?.data;
  if (!d || d.length < 93 || d[40] !== 1) return null;
  const price = Number(d.readBigInt64LE(73));
  const expo = d.readInt32LE(89);
  return price > 0 && expo <= 0 && expo >= -18 ? price * 10 ** expo : null;
}

/** The three pools as they stand (those that are open). */
export async function readPools(conn: Connection, p: Programs, a: Pdas, outside: { program: string; id: string } | null, sol: number | null): Promise<{ pools: ArbPool[]; usdcMint: PublicKey | null }> {
  const pools: ArbPool[] = [];
  const feeBps = ((await p.amm.account.ammConfig.fetch(a.ammConfig)) as any).feeBps as number;
  let usdcMint: PublicKey | null = null;
  try { usdcMint = ((await p.treasury.account.treasury.fetch(a.treasury)) as any).usdcMint; } catch { /* not set up */ }
  for (const key of ["sol", "usdc"] as const) {
    const quoteMint = key === "sol" ? NATIVE_MINT : usdcMint;
    if (!quoteMint) continue;
    const pl: any = await p.amm.account.pool.fetchNullable(a.pool(quoteMint));
    if (!pl?.open) continue;
    const ziran = BigInt(pl.ziranReserve.toString()), quote = BigInt(pl.quoteReserve.toString());
    if (ziran === BigInt(0) || quote === BigInt(0)) continue;
    pools.push({
      key, feeBps, ziran, quote, ammPool: a.pool(quoteMint), quoteMint,
      view: { ziran: Number(ziran) / 1e9, quote: Number(quote) / UNIT[key], quoteUsd: key === "sol" ? sol ?? NaN : 1 },
      feesTotal: { quote: BigInt(pl.quoteFeesTotal.toString()), ziran: BigInt(pl.ziranFeesTotal.toString()) },
    });
  }
  if (outside) {
    const st = await ray.readPool(conn, new PublicKey(outside.program), new PublicKey(outside.id));
    if (st) {
      const ziranIsA = st.mintA.equals(a.ziranMint);
      const [ziran, quote] = ziranIsA ? [st.reserveA, st.reserveB] : [st.reserveB, st.reserveA];
      if (ziran > BigInt(0) && quote > BigInt(0)) {
        pools.push({ key: "out", feeBps: st.tradeFeeRate / 100, ziran, quote, raydium: st, quoteMint: NATIVE_MINT,
          view: { ziran: Number(ziran) / 1e9, quote: Number(quote) / 1e9, quoteUsd: sol ?? NaN } });
      }
    }
  }
  return { pools, usdcMint };
}

/** 62D: how much stand-in USDC to buy (in USDC base units) to bring it to a quarter of the
 *  wallet's value, when it has fallen under a tenth; 0 otherwise. */
export function usdcToBuy(solAll: bigint, usdc: bigint, sol: number): bigint {
  const solUsdValue = (Number(solAll) / 1e9) * sol;
  const usdcValue = Number(usdc) / 1e6;
  const total = solUsdValue + usdcValue;
  if (!(total > 0) || usdcValue >= total * USDC_LOW_SHARE) return BigInt(0);
  return BigInt(Math.floor((total * USDC_TARGET_SHARE - usdcValue) * 1e6));
}

/** The sale's minimum (62B): between two SOL pools, the SOL paid in and the fee; otherwise the
 *  dollars paid in, in the dearer pool's quote token. */
export function saleMinimum(cheap: ArbPool, dear: ArbPool, quoteIn: bigint): bigint {
  const same = (cheap.key === "usdc") === (dear.key === "usdc");
  if (same) return quoteIn + (cheap.key === "usdc" ? BigInt(0) : TX_FEE);
  const usdIn = (Number(quoteIn) / UNIT[cheap.key === "usdc" ? "usdc" : "sol"]) * cheap.view.quoteUsd;
  return BigInt(Math.ceil((usdIn / dear.view.quoteUsd) * UNIT[dear.key === "usdc" ? "usdc" : "sol"]));
}

export class Arbitrage {
  readonly wallet: Keypair;
  private log = (s: string) => console.log(`${new Date().toISOString()} [arb] ${s}`);

  constructor(readonly dir: string, readonly conn: Connection, readonly p: Programs, readonly a: Pdas, private outside: () => { program: string; id: string } | null) {
    this.wallet = keyFile(path.join(dir, "keys"), "arb", true);
  }

  private ata = (mint: PublicKey) => getAssociatedTokenAddressSync(mint, this.wallet.publicKey, true);
  private async bal(mint: PublicKey): Promise<bigint> { return ray.tokenBalance(this.conn, this.wallet.publicKey, mint); }
  private record(r: ArbRecord) { fs.appendFileSync(path.join(this.dir, "arbs.jsonl"), JSON.stringify(r) + "\n"); }
  records(sinceSecs: number): ArbRecord[] {
    try {
      return fs.readFileSync(path.join(this.dir, "arbs.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as ArbRecord).filter((r) => r.at >= sinceSecs);
    } catch { return []; }
  }

  /** What it holds: SOL (plain and wrapped), stand-in USDC, ZIRAN. */
  async holdings(usdcMint: PublicKey | null): Promise<{ sol: bigint; usdc: bigint; ziran: bigint }> {
    return {
      sol: BigInt(await this.conn.getBalance(this.wallet.publicKey)) + (await this.bal(NATIVE_MINT)),
      usdc: usdcMint ? await this.bal(usdcMint) : BigInt(0),
      ziran: await this.bal(this.a.ziranMint),
    };
  }

  /** Wraps what's missing of `need` lamports in its wrapped-SOL account. */
  private async wrapIxs(need: bigint): Promise<TransactionInstruction[]> {
    const acct = this.ata(NATIVE_MINT);
    const held = await this.bal(NATIVE_MINT);
    const ixs: TransactionInstruction[] = [createAssociatedTokenAccountIdempotentInstruction(this.wallet.publicKey, acct, this.wallet.publicKey, NATIVE_MINT)];
    if (held < need) ixs.push(SystemProgram.transfer({ fromPubkey: this.wallet.publicKey, toPubkey: acct, lamports: Number(need - held) }), createSyncNativeInstruction(acct));
    return ixs;
  }

  /** One swap leg in one pool: `amount` of ZIRAN (sell) or of the quote token (buy). */
  private async legIxs(pool: ArbPool, amount: bigint, sell: boolean, minOut: bigint): Promise<TransactionInstruction[]> {
    const me = this.wallet.publicKey;
    if (pool.raydium) {
      const input = sell ? this.a.ziranMint : NATIVE_MINT;
      // raydium.swapIxs wraps the whole amount; the wrapping is done here instead.
      const ixs = ray.swapIxs(pool.raydium, me, input, amount, minOut).filter((ix) => !ix.programId.equals(SystemProgram.programId) && !(ix.programId.equals(TOKEN_PROGRAM_ID) && ix.data.length === 1 && ix.data[0] === 17));
      return sell ? ixs : [...(await this.wrapIxs(amount)), ...ixs];
    }
    const quoteAcct = this.ata(pool.quoteMint);
    const ziranAcct = this.a.ziranAccountOf(me);
    const pre: TransactionInstruction[] = [
      createAssociatedTokenAccountIdempotentInstruction(me, quoteAcct, me, pool.quoteMint),
      createAssociatedTokenAccountIdempotentInstruction(me, ziranAcct, me, this.a.ziranMint),
    ];
    if (!sell && pool.key === "sol") pre.push(...(await this.wrapIxs(amount)));
    const ix = await this.p.amm.methods.swap(new anchor.BN(amount.toString()), new anchor.BN(minOut.toString()), sell).accounts({
      user: me, config: this.a.ammConfig, pool: pool.ammPool!, ziranVault: this.a.poolAcct("ziran_vault", pool.ammPool!),
      quoteVault: this.a.poolAcct("quote_vault", pool.ammPool!), lpMint: this.a.poolAcct("lp_mint", pool.ammPool!), protocolLp: this.a.poolAcct("protocol_lp", pool.ammPool!),
      userSource: sell ? ziranAcct : quoteAcct, userDestination: sell ? quoteAcct : ziranAcct, tokenProgram: TOKEN_PROGRAM_ID,
    } as any).instruction();
    return [...pre, ix];
  }

  /** ZIRAN out of a pool for `quoteIn` of its quote token, by that pool's own arithmetic. */
  private ziranFor(pool: ArbPool, quoteIn: bigint): bigint {
    if (pool.raydium) return ray.quote(pool.raydium, NATIVE_MINT, quoteIn);
    return swapOutExact(quoteIn, pool.quote, pool.ziran, pool.feeBps)[0];
  }

  /** The quote token a pool gives for selling `ziranIn`, by that pool's own arithmetic. */
  private quoteFor(pool: ArbPool, ziranIn: bigint): bigint {
    if (pool.raydium) return ray.quote(pool.raydium, this.a.ziranMint, ziranIn);
    return swapOutExact(ziranIn, pool.ziran, pool.quote, pool.feeBps)[0];
  }

  /** 62D: tops its USDC up at the practice exchange when it's run low (once ZIRAN/USDC is open). */
  private async rebalance(usdcMint: PublicKey, sol: number): Promise<void> {
    const h = await this.holdings(usdcMint);
    const want = usdcToBuy(h.sol, h.usdc, sol);
    if (want === BigInt(0)) return;
    const exchange: any = await this.p.exchange.account.exchange.fetchNullable(this.a.exchange).catch(() => null);
    if (!exchange || !exchange.usdcMint.equals(usdcMint)) return; // no stand-in USDC here (mainnet: none)
    const ix = await this.p.exchange.methods.buy(new anchor.BN(want.toString())).accounts({
      payer: this.wallet.publicKey, exchange: this.a.exchange, usdcMint, solVault: this.a.exchangeSolVault,
      toUsdc: this.ata(usdcMint), pythSolUsd: PYTH_SOL_USD, tokenProgram: TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    } as any).instruction();
    await sendTx(this.conn, new Transaction().add(createAssociatedTokenAccountIdempotentInstruction(this.wallet.publicKey, this.ata(usdcMint), this.wallet.publicKey, usdcMint), ix), [this.wallet]);
    this.log(`bought ${(Number(want) / 1e6).toFixed(2)} stand-in USDC at the practice exchange (keeping about a quarter of its value in USDC)`);
  }

  /** The trade a look would make now, if one pays: the best gap within what this wallet
   *  holds, sized and checked by both pools' own arithmetic (whole units, fees rounded as
   *  they round them). Shared by `pass` and `gaps` (69G), so the two can't disagree. */
  private async plan(pools: Awaited<ReturnType<typeof readPools>>["pools"], usdcMint: PublicKey | null, sol: number) {
    const h = await this.holdings(usdcMint);
    const spendSol = h.sol > SOL_RESERVE ? h.sol - SOL_RESERVE : BigInt(0);
    const maxUsd = { sol: (Number(spendSol) / 1e9) * sol, usdc: Number(h.usdc) / 1e6 };
    const plan = bestArb(pools.map((x) => ({ key: x.key, view: x.view, feeBps: x.feeBps, maxUsd: x.key === "usdc" ? maxUsd.usdc : maxUsd.sol })), ARB_MARGIN);
    if (!plan) return null;
    const cheap = pools.find((x) => x.key === plan.cheap)!, dear = pools.find((x) => x.key === plan.dear)!;
    // Smaller sizes tried if the plan's doesn't clear the sale's minimum. All the ZIRAN
    // bought is sold: a haircut "in case the pool moved" ate the whole profit at these sizes
    // (found in testing). If a pool did move, the chain refuses the transaction.
    let quoteIn = BigInt(Math.floor(plan.quoteIn * UNIT[cheap.key === "usdc" ? "usdc" : "sol"]));
    for (let tries = 0; tries < 5 && quoteIn > BigInt(0); tries++, quoteIn /= BigInt(2)) {
      const ziranOut = this.ziranFor(cheap, quoteIn);
      const minOut = saleMinimum(cheap, dear, quoteIn);
      if (ziranOut > BigInt(0) && this.quoteFor(dear, ziranOut) >= minOut) return { h, plan, cheap, dear, quoteIn, ziranOut, minOut };
    }
    return null;
  }

  /** One look: rebalance if needed, then the best trade, if one pays. Returns its record. */
  async pass(): Promise<ArbRecord | null> {
    const sol = await solUsd(this.conn);
    if (sol === null) return null;
    const { pools, usdcMint } = await readPools(this.conn, this.p, this.a, this.outside(), sol);
    if (pools.length < 2) return null;
    if (usdcMint && pools.some((x) => x.key === "usdc")) await this.rebalance(usdcMint, sol).catch((e) => this.log(`USDC top-up: ${e?.message ?? e}`));
    const t = await this.plan(pools, usdcMint, sol);
    if (!t) return null;
    const { h, plan, cheap, dear, quoteIn, ziranOut, minOut } = t;
    const ziranSell = ziranOut;
    const ixs = [...(await this.legIxs(cheap, quoteIn, false, BigInt(0))), ...(await this.legIxs(dear, ziranSell, true, minOut))];
    const value = (x: { sol: bigint; usdc: bigint; ziran: bigint }) => (Number(x.sol) / 1e9) * sol + Number(x.usdc) / 1e6 + (Number(x.ziran) / 1e9) * poolPriceUsd(dear.view);
    const sig = await sendTx(this.conn, new Transaction().add(...ixs), [this.wallet]);
    const after = await this.holdings(usdcMint);
    const rec: ArbRecord = {
      at: Math.floor(Date.now() / 1000), cheap: cheap.key, dear: dear.key, gap: plan.gap, sig,
      quoteIn: quoteIn.toString(), ziranBought: ziranOut.toString(),
      usdBefore: value(h), usdAfter: value(after),
      solChange: (after.sol - h.sol).toString(), usdcChange: (after.usdc - h.usdc).toString(), ziranChange: (after.ziran - h.ziran).toString(),
    };
    this.record(rec);
    this.log(`${POOL_NAMES[cheap.key]} and ${POOL_NAMES[dear.key]} ${(plan.gap * 100).toFixed(2)}% apart: bought in the first, sold in the second; worth $${rec.usdBefore.toFixed(4)} before, $${rec.usdAfter.toFixed(4)} after`);
    return rec;
  }

  /** The largest gap left among the open pools, and whether a trade would still pay. */
  async gaps(): Promise<{ lines: string[]; worthTrading: boolean }> {
    const sol = await solUsd(this.conn);
    const { pools, usdcMint } = await readPools(this.conn, this.p, this.a, this.outside(), sol);
    const lines: string[] = [];
    for (let i = 0; i < pools.length; i++) for (let j = i + 1; j < pools.length; j++) {
      const [x, y] = [pools[i], pools[j]];
      const g = priceGap(poolPriceUsd(x.view), poolPriceUsd(y.view));
      if (Number.isFinite(g)) lines.push(`${POOL_NAMES[x.key]} / ${POOL_NAMES[y.key]}: ${(g * 100).toFixed(2)}% apart (trades above ${(((x.feeBps + y.feeBps) / 10_000 + ARB_MARGIN) * 100).toFixed(2)}%)`);
    }
    // 69G: "worth a trade" is what the trader itself would trade (it once said yes to a gap on
    // a 0.011-SOL pool that whole units and fees left nothing in, which the trader rightly
    // left alone - the market check failed on it once in four runs).
    const t = sol === null || pools.length < 2 ? null : await this.plan(pools, usdcMint, sol);
    return { lines, worthTrading: t !== null };
  }
}
