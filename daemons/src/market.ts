// The devnet shakedown's outside market (decisions 60C, 60D, 60F; 61A-61H, dev 2026-10-25).
//
// Trading that happens outside the protocol, on Raydium, so the shakedown can see two things:
//   - a blessed wallet's swap through a program the protocol knows nothing about counts as
//     a mining attempt (indexers watch blessed wallets, not pools);
//   - an outside ZIRAN pool drifts from the protocol's own, which the arbitrage daemon
//     (60E, the next piece) is to close.
//
// What it holds (61B): its own keys, made on the machine it runs on - a market wallet that
// makes the test tokens and pools, and 3 activity wallets that are blessed and swap. Devnet
// keys, worth nothing; the operators' cold-key rule (QQQQQQ) is about stakes, not these.
// It runs on devnet, or on a practice chain for its tests - never on mainnet or testnet.
//
//   setup       the test tokens (61C), their pools, the activity wallets funded (once each)
//   run         the activity bot (61E): bless, then a small swap per wallet every ~20 min
//   ziran-pool  the outside ZIRAN/SOL pool (61D), at the protocol pool's price, by hand
//   status      wallets, pools, swaps in the last 24 hours, and how many of the activity
//               wallets' transactions the indexers counted as attempts (61G)

import * as anchor from "@coral-xyz/anchor";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction, createInitializeMint2Instruction, createMintToInstruction,
  createTransferInstruction, getAssociatedTokenAddressSync, MINT_SIZE,
} from "@solana/spl-token";
import * as fs from "fs";
import * as path from "path";
import { connect, homeDir, keyFile, NATIVE_MINT, pdas, Pdas, Programs, TOKEN_PROGRAM_ID } from "./chain";
import { PUBLIC_CLUSTERS } from "./relay";
import { sendTx } from "./send";
import * as ray from "./raydium";
import { ARB_SOL, Arbitrage, POOL_NAMES } from "./arb";

// --- the settings (61C-61E) -------------------------------------------------------------

export const TEST_TOKENS = [
  { symbol: "TPINE", name: "Test Pine" },
  { symbol: "TCEDR", name: "Test Cedar" },
] as const;
export type TokenSymbol = (typeof TEST_TOKENS)[number]["symbol"];
export const TOKEN_DECIMALS = 6;
const TOKEN_UNIT = BigInt(10 ** TOKEN_DECIMALS);
/** Minted to the market wallet: the pools' million each, and plenty to hand out. */
export const TOKENS_MINTED = BigInt(10_000_000) * TOKEN_UNIT;
/** 61C: each test pool's first liquidity. */
export const POOL_SOL = BigInt(5) * BigInt(LAMPORTS_PER_SOL);
export const POOL_TOKENS = BigInt(1_000_000) * TOKEN_UNIT;
/** 61D: the outside ZIRAN pool's size, as a share of the protocol pool's ZIRAN. */
export const ZIRAN_POOL_SHARE = 0.25;
export const ACTIVITY_WALLETS = 3;
/** Each activity wallet starts with this SOL and these test tokens, and is topped up when low. */
export const ACTIVITY_SOL = BigInt(LAMPORTS_PER_SOL);
export const ACTIVITY_LOW_SOL = BigInt(LAMPORTS_PER_SOL) * BigInt(3) / BigInt(10);
export const ACTIVITY_TOKENS = BigInt(100_000) * TOKEN_UNIT;
/** 61E: one swap per wallet about every 20 minutes, at random; 0.01-0.05 SOL worth. */
export const MEAN_SWAP_GAP_SECS = 20 * 60;
export const SWAP_SOL_MIN = 0.01;
export const SWAP_SOL_MAX = 0.05;
/** Swaps take at most this much worse than the quote (the pools are only ours and the bot's). */
export const SLIPPAGE_BPS = BigInt(100);
/** No swap moves a pool much: at most 1% of the SOL in it (a small outside ZIRAN pool would
 *  otherwise be pushed far off the protocol's price by every 0.05 SOL swap). */
export const MAX_SHARE_OF_POOL = 0.01;
/** What setup needs in the market wallet before it starts: two pools of 5 SOL, three wallets
 *  of 1 SOL, Raydium's pool-creation fees and deposits, and room for the outside ZIRAN pool. */
export const SETUP_SOL = BigInt(15) * BigInt(LAMPORTS_PER_SOL);
const BLESSING_LAMPORTS = BigInt(100_000_000);

// --- planning, kept pure so the tests can drive it ----------------------------------------

/** Seconds to the next swap: exponential around the mean (a Poisson process), never under a minute. */
export function nextGapSecs(rand: () => number, mean = MEAN_SWAP_GAP_SECS): number {
  return Math.max(Math.min(60, mean), Math.round(-Math.log(1 - rand()) * mean));
}
/** The mean gap in use: 20 minutes; a test chain's check shortens it (ZIRAN_MARKET_MEAN_GAP_SECS). */
export const meanGapSecs = () => Number(process.env.ZIRAN_MARKET_MEAN_GAP_SECS ?? MEAN_SWAP_GAP_SECS);

/** How much SOL a swap is worth: 0.01-0.05 SOL, uniform. */
export function swapSolLamports(rand: () => number): bigint {
  const sol = SWAP_SOL_MIN + rand() * (SWAP_SOL_MAX - SWAP_SOL_MIN);
  return BigInt(Math.round(sol * LAMPORTS_PER_SOL));
}

export interface SwapChoice { pool: string; buy: boolean; amountIn: bigint }

/** One swap's plan for one wallet: which pool, buy (SOL in) or sell (tokens in), how much.
 *  Buys when the wallet holds little of that token, sells when its SOL runs low, else
 *  either. Null when it can't do either. */
export function planSwap(
  rand: () => number,
  pools: { name: string; priceInSol: number; decimals: number; solDepth?: bigint }[],
  solFree: bigint,
  held: Record<string, bigint>,
): SwapChoice | null {
  if (pools.length === 0) return null;
  const p = pools[Math.floor(rand() * pools.length) % pools.length];
  const drawn = swapSolLamports(rand);
  const cap = p.solDepth !== undefined ? BigInt(Math.floor(Number(p.solDepth) * MAX_SHARE_OF_POOL)) : drawn;
  const worth = drawn < cap ? drawn : cap;
  if (worth <= BigInt(0)) return null;
  const tokensFor = (lamports: bigint) => {
    if (!(p.priceInSol > 0)) return BigInt(0);
    return BigInt(Math.floor((Number(lamports) / LAMPORTS_PER_SOL / p.priceInSol) * 10 ** p.decimals));
  };
  const have = held[p.name] ?? BigInt(0);
  const sellAmount = tokensFor(worth) < have ? tokensFor(worth) : have;
  const canBuy = solFree >= worth;
  const canSell = sellAmount > BigInt(0);
  if (!canBuy && !canSell) return null;
  const lowOnToken = have < tokensFor(worth) * BigInt(3);
  const lowOnSol = solFree < worth * BigInt(3);
  const buy = !canSell ? true : !canBuy ? false : lowOnToken ? true : lowOnSol ? false : rand() < 0.5;
  return { pool: p.name, buy, amountIn: buy ? worth : sellAmount };
}

/** 61D: the outside ZIRAN pool's first liquidity, at the protocol pool's price: a quarter of
 *  the protocol pool's ZIRAN, or all the market holds if that's less, and the SOL that matches. */
export function ziranPoolAmounts(protocol: { ziran: bigint; sol: bigint }, ziranHeld: bigint, share = ZIRAN_POOL_SHARE): { ziran: bigint; sol: bigint } | null {
  if (protocol.ziran <= BigInt(0) || protocol.sol <= BigInt(0)) return null;
  const want = BigInt(Math.floor(Number(protocol.ziran) * share));
  const ziran = want < ziranHeld ? want : ziranHeld;
  if (ziran <= BigInt(0)) return null;
  const sol = (ziran * protocol.sol) / protocol.ziran;
  return sol > BigInt(0) ? { ziran, sol } : null;
}

/** The lowest the swap may give: the quote less the slippage allowance. */
export const minOut = (quoted: bigint) => (quoted * (BigInt(10_000) - SLIPPAGE_BPS)) / BigInt(10_000);

// --- the market --------------------------------------------------------------------------

export interface PoolRecord { id: string; mint: string; symbol: string; decimals: number; createdAt: string }
export interface MarketState {
  network: string;
  raydium: { program: string; feeAccount: string; tier: string; tradeFeeRate: number };
  tokens: Partial<Record<TokenSymbol, string>>;
  pools: Record<string, PoolRecord>;
  funded: string[];
}

export interface TxRecord { at: number; wallet: string; kind: "bless" | "swap" | "sweep"; pool?: string; buy?: boolean; window: number | null; sig: string }

export const marketDir = () => path.join(homeDir(), "market");

export class Market {
  readonly dir = marketDir();
  readonly market: Keypair;
  readonly wallets: Keypair[];
  readonly conn: Connection;
  readonly p: Programs;
  readonly a: Pdas;
  state: MarketState;
  private nextAt = new Map<string, number>();
  private log = (s: string) => console.log(`${new Date().toISOString()} ${s}`);

  constructor(private rand: () => number = Math.random) {
    fs.mkdirSync(path.join(this.dir, "keys"), { recursive: true, mode: 0o700 });
    this.market = keyFile(path.join(this.dir, "keys"), "market", true);
    this.wallets = Array.from({ length: ACTIVITY_WALLETS }, (_, i) => keyFile(path.join(this.dir, "keys"), `activity-${i + 1}`, true));
    const c = connect(this.market);
    this.conn = c.conn;
    this.p = c.programs;
    this.a = pdas(this.p);
    this.state = this.load();
  }

  private file = (name: string) => path.join(this.dir, name);
  private load(): MarketState {
    try { return JSON.parse(fs.readFileSync(this.file("state.json"), "utf8")); }
    catch { return { network: "", raydium: { program: "", feeAccount: "", tier: "", tradeFeeRate: 0 }, tokens: {}, pools: {}, funded: [] }; }
  }
  private save() {
    fs.writeFileSync(this.file("state.json.tmp"), JSON.stringify(this.state, null, 2));
    fs.renameSync(this.file("state.json.tmp"), this.file("state.json"));
  }
  private record(r: TxRecord) { fs.appendFileSync(this.file("transactions.jsonl"), JSON.stringify(r) + "\n"); }
  records(sinceSecs: number): TxRecord[] {
    try {
      return fs.readFileSync(this.file("transactions.jsonl"), "utf8").split("\n").filter(Boolean)
        .map((l) => JSON.parse(l) as TxRecord).filter((r) => r.at >= sinceSecs);
    } catch { return []; }
  }

  /** Devnet, or a practice chain (its tests); never mainnet or testnet. Raydium's program and
   *  fee account: devnet's, or the ones a practice chain's test names. */
  async checkNetwork(): Promise<{ network: string; program: PublicKey; feeAccount: PublicKey }> {
    const hash = await this.conn.getGenesisHash();
    const known = PUBLIC_CLUSTERS[hash];
    if (known === "devnet") return { network: "devnet", program: ray.DEVNET_CPMM.program, feeAccount: ray.DEVNET_CPMM.feeAccount };
    if (known) throw new Error(`this is ${known}: the outside market runs on devnet (or a practice chain) only`);
    const prog = process.env.ZIRAN_RAYDIUM_PROGRAM, fee = process.env.ZIRAN_RAYDIUM_FEE_ACCOUNT;
    if (!prog || !fee) throw new Error("a practice chain: name Raydium's program and fee account (ZIRAN_RAYDIUM_PROGRAM, ZIRAN_RAYDIUM_FEE_ACCOUNT)");
    return { network: "practice", program: new PublicKey(prog), feeAccount: new PublicKey(fee) };
  }

  private async send(ixs: anchor.web3.TransactionInstruction[], payer: Keypair, extra: Keypair[] = []): Promise<string> {
    return sendTx(this.conn, new Transaction().add(...ixs), [payer, ...extra]);
  }

  // --- setup (61B, 61C) ---

  async setup(): Promise<string[]> {
    const said: string[] = [];
    const net = await this.checkNetwork();
    const bal = BigInt(await this.conn.getBalance(this.market.publicKey));
    const needs = this.state.funded.length >= ACTIVITY_WALLETS && Object.keys(this.state.pools).length >= TEST_TOKENS.length ? BigInt(0) : SETUP_SOL;
    if (bal < needs) {
      throw new NeedsFunding(this.market.publicKey, needs, bal);
    }
    const tiers = await ray.feeTiers(this.conn, net.program);
    const tier = ray.standardTier(tiers);
    if (!tier) throw new Error(`Raydium (${net.program.toBase58()}) has no open 0.25% fee tier here (found: ${tiers.map((t) => `${t.index}: ${t.tradeFeeRate / 10_000}%${t.disabled ? " closed" : ""}`).join(", ") || "none"}) - stopped, nothing made`);
    this.state.network = net.network;
    this.state.raydium = { program: net.program.toBase58(), feeAccount: net.feeAccount.toBase58(), tier: tier.id.toBase58(), tradeFeeRate: tier.tradeFeeRate };
    this.save();

    for (const t of TEST_TOKENS) {
      if (this.state.tokens[t.symbol]) continue;
      const mint = Keypair.generate();
      const rent = await this.conn.getMinimumBalanceForRentExemption(MINT_SIZE);
      const mine = getAssociatedTokenAddressSync(mint.publicKey, this.market.publicKey);
      await this.send([
        SystemProgram.createAccount({ fromPubkey: this.market.publicKey, newAccountPubkey: mint.publicKey, lamports: rent, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
        createInitializeMint2Instruction(mint.publicKey, TOKEN_DECIMALS, this.market.publicKey, null),
        createAssociatedTokenAccountIdempotentInstruction(this.market.publicKey, mine, this.market.publicKey, mint.publicKey),
        createMintToInstruction(mint.publicKey, mine, this.market.publicKey, TOKENS_MINTED),
      ], this.market, [mint]);
      this.state.tokens[t.symbol] = mint.publicKey.toBase58();
      this.save();
      said.push(`made ${t.name} (${t.symbol}): ${mint.publicKey.toBase58()}`);
    }

    for (const t of TEST_TOKENS) {
      if (this.state.pools[t.symbol]) continue;
      const mint = new PublicKey(this.state.tokens[t.symbol]!);
      const { ixs, keys } = ray.createPoolIxs(net.program, net.feeAccount, tier.id, this.market.publicKey,
        { mint, amount: POOL_TOKENS }, { mint: NATIVE_MINT, amount: POOL_SOL });
      await this.send(ixs, this.market);
      this.state.pools[t.symbol] = { id: keys.poolId.toBase58(), mint: mint.toBase58(), symbol: t.symbol, decimals: TOKEN_DECIMALS, createdAt: new Date().toISOString() };
      this.save();
      said.push(`made the ${t.symbol}/SOL pool on Raydium: ${keys.poolId.toBase58()} (${Number(POOL_TOKENS / TOKEN_UNIT).toLocaleString("en-US")} ${t.symbol} and ${Number(POOL_SOL) / LAMPORTS_PER_SOL} SOL)`);
    }

    for (const w of this.wallets) {
      const who = w.publicKey.toBase58();
      if (this.state.funded.includes(who)) continue;
      const ixs: anchor.web3.TransactionInstruction[] = [SystemProgram.transfer({ fromPubkey: this.market.publicKey, toPubkey: w.publicKey, lamports: Number(ACTIVITY_SOL) })];
      for (const t of TEST_TOKENS) {
        const mint = new PublicKey(this.state.tokens[t.symbol]!);
        const to = getAssociatedTokenAddressSync(mint, w.publicKey);
        ixs.push(createAssociatedTokenAccountIdempotentInstruction(this.market.publicKey, to, w.publicKey, mint));
        ixs.push(createTransferInstruction(getAssociatedTokenAddressSync(mint, this.market.publicKey), to, this.market.publicKey, ACTIVITY_TOKENS));
      }
      await this.send(ixs, this.market);
      this.state.funded.push(who);
      this.save();
      said.push(`funded activity wallet ${who}: ${Number(ACTIVITY_SOL) / LAMPORTS_PER_SOL} SOL and ${Number(ACTIVITY_TOKENS / TOKEN_UNIT).toLocaleString("en-US")} of each test token`);
    }
    if (said.length === 0) said.push("already set up - nothing to do");
    return said;
  }

  // --- the protocol's side ---

  /** The window open now, or null. */
  async openWindow(): Promise<number | null> {
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    if (!cfg.windowOpen) return null;
    return Number(cfg.nextWindowIndex.toString()) - 1;
  }

  /** The window a landed transaction counts in, by the chain's own rule (submit_facts):
   *  after the window opened and before it closed - or null if it fell between windows. */
  async windowOfLanded(sig: string): Promise<number | null> {
    let slot: number | null = null;
    for (let i = 0; i < 10 && slot === null; i++) {
      const st = (await this.conn.getSignatureStatuses([sig])).value[0];
      if (st?.slot) slot = st.slot; else await new Promise((r) => setTimeout(r, 500));
    }
    if (slot === null) return null;
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    const newest = Number(cfg.nextWindowIndex.toString()) - 1;
    for (let w = newest; w >= Math.max(0, newest - 2); w--) {
      try {
        const win: any = await this.p.mining.account.miningWindow.fetch(this.a.window(w));
        const opened = Number(win.openedAtSlot.toString());
        const closed = "open" in win.status ? Number.MAX_SAFE_INTEGER : Number(win.closedAtSlot.toString());
        if (slot > opened && slot < closed) return w;
        if (slot >= closed) return null; // after this window closed, before the next opened
      } catch { /* not there */ }
    }
    return null;
  }

  private async blessed(w: PublicKey): Promise<boolean> {
    return (await this.conn.getAccountInfo(this.a.blessing(w))) !== null;
  }

  private async bless(w: Keypair, window: number): Promise<string | null> {
    const win: any = await this.p.mining.account.miningWindow.fetch(this.a.window(window));
    if (!("open" in win.status) || win.blessingsUsed >= win.blessingSlots) return null;
    const ix = await this.p.mining.methods.blessWallet().accounts({
      wallet: w.publicKey, config: this.a.config, window: this.a.window(window), blessingRecord: this.a.blessing(w.publicKey),
      pendingSol: this.a.pendingSol, ziranMint: this.a.ziranMint, walletZiran: this.a.ziranAccountOf(w.publicKey),
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: anchor.utils.token.ASSOCIATED_PROGRAM_ID, systemProgram: SystemProgram.programId,
    } as any).instruction();
    return this.send([ix], w);
  }

  /** The protocol's own ZIRAN/SOL pool's reserves, or null before it opens. */
  async protocolPool(): Promise<{ ziran: bigint; sol: bigint } | null> {
    try {
      const pl: any = await this.p.amm.account.pool.fetch(this.a.pool(NATIVE_MINT));
      if (!pl.open) return null;
      return { ziran: BigInt(pl.ziranReserve.toString()), sol: BigInt(pl.quoteReserve.toString()) };
    } catch { return null; }
  }

  // --- the pools, as they stand ---

  async pools(): Promise<{ rec: PoolRecord; state: ray.PoolState; priceInSol: number }[]> {
    const out: { rec: PoolRecord; state: ray.PoolState; priceInSol: number }[] = [];
    const program = new PublicKey(this.state.raydium.program || ray.DEVNET_CPMM.program);
    for (const rec of Object.values(this.state.pools)) {
      const st = await ray.readPool(this.conn, program, new PublicKey(rec.id));
      if (!st) continue;
      const tokenIsA = st.mintA.toBase58() === rec.mint;
      const price = tokenIsA ? ray.priceAinB(st, rec.decimals, 9) : 1 / ray.priceAinB(st, 9, rec.decimals);
      out.push({ rec, state: st, priceInSol: price });
    }
    return out;
  }

  // --- 61D: the outside ZIRAN pool ---

  async ziranPool(): Promise<string> {
    if (this.state.pools.ZIRAN) {
      const st = await ray.readPool(this.conn, new PublicKey(this.state.raydium.program), new PublicKey(this.state.pools.ZIRAN.id));
      if (st) return `the outside ZIRAN pool is already open: ${this.state.pools.ZIRAN.id}`;
      // A fresh deploy made a new ZIRAN: the old pool is of the old token (60D).
      delete this.state.pools.ZIRAN;
    }
    if (!this.state.raydium.tier) throw new Error("run setup first");
    await this.sweepZiran(true);
    const protocol = await this.protocolPool();
    if (!protocol) throw new Error("the protocol's ZIRAN/SOL pool isn't open yet - it opens at the first settlement with blessing SOL to pair");
    const held = await ray.tokenBalance(this.conn, this.market.publicKey, this.a.ziranMint);
    const amounts = ziranPoolAmounts(protocol, held);
    if (!amounts) throw new Error(`the market wallet holds no ZIRAN yet (the activity wallets' mined ZIRAN is swept to it) - try again once they've won some`);
    const sol = BigInt(await this.conn.getBalance(this.market.publicKey));
    if (sol < amounts.sol + BigInt(LAMPORTS_PER_SOL)) throw new NeedsFunding(this.market.publicKey, amounts.sol + BigInt(LAMPORTS_PER_SOL), sol);
    const { ixs, keys } = ray.createPoolIxs(new PublicKey(this.state.raydium.program), new PublicKey(this.state.raydium.feeAccount), new PublicKey(this.state.raydium.tier),
      this.market.publicKey, { mint: this.a.ziranMint, amount: amounts.ziran }, { mint: NATIVE_MINT, amount: amounts.sol });
    await this.send(ixs, this.market);
    this.state.pools.ZIRAN = { id: keys.poolId.toBase58(), mint: this.a.ziranMint.toBase58(), symbol: "ZIRAN", decimals: 9, createdAt: new Date().toISOString() };
    this.save();
    const price = Number(protocol.sol) / Number(protocol.ziran);
    return `made the outside ZIRAN/SOL pool on Raydium: ${keys.poolId.toBase58()} - ${(Number(amounts.ziran) / 1e9).toLocaleString("en-US")} ZIRAN and ${(Number(amounts.sol) / 1e9).toFixed(4)} SOL, at the protocol pool's price (${price.toExponential(4)} SOL per ZIRAN)`;
  }

  /** The activity wallets' mined ZIRAN goes to the market wallet until the outside ZIRAN pool
   *  is open (61D); after that they keep it, to trade there. `all` sweeps regardless. */
  async sweepZiran(all = false): Promise<void> {
    if (this.state.pools.ZIRAN && !all) return;
    const to = this.a.ziranAccountOf(this.market.publicKey);
    for (const w of this.wallets) {
      const amt = await ray.tokenBalance(this.conn, w.publicKey, this.a.ziranMint);
      if (amt === BigInt(0)) continue;
      const sig = await this.send([
        createAssociatedTokenAccountIdempotentInstruction(w.publicKey, to, this.market.publicKey, this.a.ziranMint),
        createTransferInstruction(this.a.ziranAccountOf(w.publicKey), to, w.publicKey, amt),
      ], w);
      this.record({ at: Math.floor(Date.now() / 1000), wallet: w.publicKey.toBase58(), kind: "sweep", window: await this.windowOfLanded(sig).catch(() => null), sig });
      this.log(`swept ${(Number(amt) / 1e9).toLocaleString("en-US")} mined ZIRAN from ${w.publicKey.toBase58().slice(0, 8)} to the market wallet`);
    }
  }

  // --- 61E: the activity bot ---

  /** One pass: bless whoever isn't, top up whoever is low, swap for whoever is due. */
  async pass(now = Math.floor(Date.now() / 1000)): Promise<void> {
    const window = await this.openWindow();
    for (const w of this.wallets) {
      const who = w.publicKey.toBase58();
      try {
        if (!(await this.blessed(w.publicKey))) {
          if (window === null) continue;
          const sig = await this.bless(w, window);
          if (sig) {
            this.record({ at: now, wallet: who, kind: "bless", window, sig });
            this.log(`blessed activity wallet ${who.slice(0, 8)} in window ${window}`);
          }
          continue;
        }
        const sol = BigInt(await this.conn.getBalance(w.publicKey));
        if (sol < ACTIVITY_LOW_SOL) {
          const marketSol = BigInt(await this.conn.getBalance(this.market.publicKey));
          if (marketSol > ACTIVITY_SOL * BigInt(2)) {
            await this.send([SystemProgram.transfer({ fromPubkey: this.market.publicKey, toPubkey: w.publicKey, lamports: Number(ACTIVITY_SOL - sol) })], this.market);
            this.log(`topped up ${who.slice(0, 8)} to ${Number(ACTIVITY_SOL) / LAMPORTS_PER_SOL} SOL`);
          }
        }
        const due = this.nextAt.get(who) ?? now + nextGapSecs(this.rand, meanGapSecs()) / 4;
        if (!this.nextAt.has(who)) { this.nextAt.set(who, due); continue; }
        if (now < due) continue;
        this.nextAt.set(who, now + nextGapSecs(this.rand, meanGapSecs()));
        await this.swapOnce(w, window, now);
      } catch (e: any) {
        this.log(`activity wallet ${who.slice(0, 8)}: ${e?.message ?? e}`);
      }
    }
    await this.sweepZiran().catch((e) => this.log(`sweep: ${e?.message ?? e}`));
    await this.snapshotAttempts().catch((e) => this.log(`attempts: ${e?.message ?? e}`));
  }

  private async swapOnce(w: Keypair, window: number | null, now: number): Promise<void> {
    // `window` is the guess before sending; the record takes the window the swap landed in.
    const pools = await this.pools();
    const held: Record<string, bigint> = {};
    for (const p of pools) held[p.rec.symbol] = await ray.tokenBalance(this.conn, w.publicKey, new PublicKey(p.rec.mint));
    // SOL it may spend: its balance (and wrapped SOL) less what fees and deposits need.
    const solFree = BigInt(await this.conn.getBalance(w.publicKey)) + (await ray.tokenBalance(this.conn, w.publicKey, NATIVE_MINT)) - BigInt(50_000_000);
    const plan = planSwap(this.rand, pools.map((p) => ({
      name: p.rec.symbol, priceInSol: p.priceInSol, decimals: p.rec.decimals,
      solDepth: p.state.mintA.equals(NATIVE_MINT) ? p.state.reserveA : p.state.reserveB,
    })), solFree, held);
    if (!plan) return;
    const pool = pools.find((p) => p.rec.symbol === plan.pool)!;
    const tokenMint = new PublicKey(pool.rec.mint);
    const inputMint = plan.buy ? NATIVE_MINT : tokenMint;
    // SOL already wrapped in its account is spent first; only the rest is wrapped.
    const wrapped = plan.buy ? await ray.tokenBalance(this.conn, w.publicKey, NATIVE_MINT) : BigInt(0);
    const quoted = ray.quote(pool.state, inputMint, plan.amountIn);
    if (quoted === BigInt(0)) return;
    const ixs = ray.swapIxs(pool.state, w.publicKey, inputMint, plan.amountIn, minOut(quoted));
    if (plan.buy && wrapped > BigInt(0)) {
      // swapIxs wraps the whole amount; wrap only what's missing.
      const transfer = ixs.findIndex((ix) => ix.programId.equals(SystemProgram.programId));
      const need = plan.amountIn > wrapped ? plan.amountIn - wrapped : BigInt(0);
      if (transfer >= 0) {
        if (need === BigInt(0)) ixs.splice(transfer, 2);
        else ixs[transfer] = SystemProgram.transfer({ fromPubkey: w.publicKey, toPubkey: ray.tokenAccount(w.publicKey, NATIVE_MINT), lamports: Number(need) });
      }
    }
    const sig = await this.send(ixs, w);
    window = await this.windowOfLanded(sig).catch(() => window);
    this.record({ at: now, wallet: w.publicKey.toBase58(), kind: "swap", pool: plan.pool, buy: plan.buy, window, sig });
    const shown = plan.buy ? `${(Number(plan.amountIn) / 1e9).toFixed(4)} SOL for ${plan.pool}` : `${(Number(plan.amountIn) / 10 ** pool.rec.decimals).toLocaleString("en-US")} ${plan.pool} for SOL`;
    this.log(`${w.publicKey.toBase58().slice(0, 8)} swapped ${shown} on Raydium${window === null ? " (no window open: not an attempt)" : ` in window ${window}`}`);
  }

  // --- 62A-62H: arbitrage ---

  /** The arbitrage daemon, on this market's keys folder and its outside ZIRAN pool. */
  arbitrage(): Arbitrage {
    return new Arbitrage(this.dir, this.conn, this.p, this.a,
      () => {
        // Read fresh each look: `ziran-pool` may have opened the outside pool since it started.
        this.state = this.load();
        return this.state.pools.ZIRAN ? { program: this.state.raydium.program, id: this.state.pools.ZIRAN.id } : null;
      });
  }

  /** 62D: brings the arbitrage wallet up to 5 SOL from the market wallet. */
  async fundArb(): Promise<string> {
    await this.checkNetwork();
    const arb = this.arbitrage();
    // Its wrapped-SOL and ZIRAN accounts opened up front (paid by the market wallet), so no
    // trade pays an account's deposit and each can be held to coming back no worse off.
    const opens = [NATIVE_MINT, this.a.ziranMint].map((mint) =>
      createAssociatedTokenAccountIdempotentInstruction(this.market.publicKey, getAssociatedTokenAddressSync(mint, arb.wallet.publicKey), arb.wallet.publicKey, mint));
    await this.send(opens, this.market);
    const has = BigInt(await this.conn.getBalance(arb.wallet.publicKey));
    if (has >= ARB_SOL) return `the arbitrage wallet ${arb.wallet.publicKey.toBase58()} holds ${(Number(has) / 1e9).toFixed(3)} SOL - enough`;
    const need = ARB_SOL - has;
    const mine = BigInt(await this.conn.getBalance(this.market.publicKey));
    if (mine < need + BigInt(LAMPORTS_PER_SOL) / BigInt(10)) throw new NeedsFunding(this.market.publicKey, need + BigInt(LAMPORTS_PER_SOL) / BigInt(10), mine);
    await this.send([SystemProgram.transfer({ fromPubkey: this.market.publicKey, toPubkey: arb.wallet.publicKey, lamports: Number(need) })], this.market);
    return `funded the arbitrage wallet ${arb.wallet.publicKey.toBase58()}: ${(Number(need) / 1e9).toFixed(3)} SOL from the market wallet (now ${(Number(ARB_SOL) / 1e9).toFixed(0)} SOL)`;
  }

  // --- 61G: status ---

  async status(now = Math.floor(Date.now() / 1000)): Promise<string[]> {
    const lines: string[] = [];
    const sol = async (k: PublicKey) => (await this.conn.getBalance(k)) / LAMPORTS_PER_SOL;
    lines.push(`network: ${this.state.network || "(not set up)"}   Raydium program ${this.state.raydium.program || "-"}`);
    lines.push(`market wallet ${this.market.publicKey.toBase58()}: ${(await sol(this.market.publicKey)).toFixed(3)} SOL, ${(Number(await ray.tokenBalance(this.conn, this.market.publicKey, this.a.ziranMint)) / 1e9).toLocaleString("en-US")} ZIRAN`);
    for (const w of this.wallets) {
      const parts = [`${(await sol(w.publicKey)).toFixed(3)} SOL`];
      for (const t of TEST_TOKENS) if (this.state.tokens[t.symbol]) parts.push(`${(Number(await ray.tokenBalance(this.conn, w.publicKey, new PublicKey(this.state.tokens[t.symbol]!))) / 1e6).toLocaleString("en-US")} ${t.symbol}`);
      parts.push(`${(Number(await ray.tokenBalance(this.conn, w.publicKey, this.a.ziranMint)) / 1e9).toLocaleString("en-US")} ZIRAN`);
      lines.push(`activity ${w.publicKey.toBase58()}: ${parts.join(", ")}${(await this.blessed(w.publicKey)) ? ", blessed" : ", not blessed yet"}`);
    }
    for (const p of await this.pools()) {
      const [tok, solR] = p.state.mintA.toBase58() === p.rec.mint ? [p.state.reserveA, p.state.reserveB] : [p.state.reserveB, p.state.reserveA];
      lines.push(`pool ${p.rec.symbol}/SOL ${p.rec.id}: ${(Number(tok) / 10 ** p.rec.decimals).toLocaleString("en-US")} ${p.rec.symbol} and ${(Number(solR) / 1e9).toFixed(4)} SOL, price ${p.priceInSol.toExponential(4)} SOL`);
    }
    if (this.state.pools.ZIRAN) {
      const protocol = await this.protocolPool();
      const outside = (await this.pools()).find((p) => p.rec.symbol === "ZIRAN");
      if (protocol && outside) {
        const inside = Number(protocol.sol) / Number(protocol.ziran);
        lines.push(`ZIRAN: protocol pool ${inside.toExponential(4)} SOL, outside pool ${outside.priceInSol.toExponential(4)} SOL - ${((outside.priceInSol / inside - 1) * 100).toFixed(2)}% apart`);
      }
    }
    const day = this.records(now - 24 * 3600);
    const swaps = day.filter((r) => r.kind === "swap");
    lines.push(`last 24 hours: ${swaps.length} swaps (${swaps.filter((r) => r.buy).length} buys, ${swaps.filter((r) => !r.buy).length} sells), ${day.filter((r) => r.kind === "bless").length} blessings, ${day.filter((r) => r.kind === "sweep").length} ZIRAN sweeps`);
    lines.push(...(await this.attemptsCounted(day)));
    lines.push(...(await this.arbStatus(now)));
    return lines;
  }

  /** 62G: the gaps between the pools now, and the arbitrage over the last 24 hours. */
  async arbStatus(now: number): Promise<string[]> {
    const arb = this.arbitrage();
    const out: string[] = [];
    const h = await arb.holdings(null);
    out.push(`arbitrage wallet ${arb.wallet.publicKey.toBase58()}: ${(Number(h.sol) / 1e9).toFixed(3)} SOL, ${(Number(h.ziran) / 1e9).toLocaleString("en-US")} ZIRAN`);
    const g = await arb.gaps().catch(() => ({ lines: ["(pools unreadable)"], worthTrading: false }));
    for (const l of g.lines) out.push(`gap: ${l}`);
    const recs = arb.records(now - 24 * 3600);
    if (recs.length === 0) { out.push("arbitrage: no trades in the last 24 hours"); return out; }
    const profit = recs.reduce((t, r) => t + (r.usdAfter - r.usdBefore), 0);
    const through: Record<string, number> = {};
    for (const r of recs) { through[r.cheap] = (through[r.cheap] ?? 0) + 1; through[r.dear] = (through[r.dear] ?? 0) + 1; }
    out.push(`arbitrage: ${recs.length} trades in the last 24 hours, $${profit.toFixed(4)} gained in all; ${Object.entries(through).map(([k, n]) => `${n} through ${POOL_NAMES[k as keyof typeof POOL_NAMES]}`).join(", ")}`);
    return out;
  }

  /** 61G: the attempts the chain counted for each activity wallet, read while a window is
   *  open or settling (its participation records close once its rewards are paid), kept as
   *  the highest seen: `attempts.json` {window: {wallet: attempts}}. */
  async snapshotAttempts(): Promise<void> {
    const cfg: any = await this.p.mining.account.protocolConfig.fetch(this.a.config);
    const next = Number(cfg.nextWindowIndex.toString());
    const seen = this.counted();
    for (const win of [next - 1, next - 2].filter((w) => w >= 0)) {
      for (const w of this.wallets) {
        try {
          const part: any = await this.p.mining.account.participation.fetch(this.a.participation(win, w.publicKey));
          const k = String(win), who = w.publicKey.toBase58();
          seen[k] ??= {};
          seen[k][who] = Math.max(seen[k][who] ?? 0, Number(part.attempts));
        } catch { /* none yet, or paid and closed */ }
      }
    }
    fs.writeFileSync(this.file("attempts.json"), JSON.stringify(seen));
  }
  private counted(): Record<string, Record<string, number>> {
    try { return JSON.parse(fs.readFileSync(this.file("attempts.json"), "utf8")); } catch { return {}; }
  }

  /** 61G: per closed window, each activity wallet's transactions made in it (after its
   *  blessing) against the attempts the chain counted for it (at most 50 count). */
  async attemptsCounted(recs: TxRecord[]): Promise<string[]> {
    const made = new Map<string, number>();
    for (const r of recs) {
      if (r.window === null || r.kind === "bless") continue;
      const k = `${r.window}|${r.wallet}`;
      made.set(k, (made.get(k) ?? 0) + 1);
    }
    const open = await this.openWindow().catch(() => null);
    const seen = this.counted();
    const rows: { win: number; made: number; counted: number }[] = [];
    const byWindow = new Map<number, { made: number; counted: number }>();
    for (const [k, n] of made) {
      const [win, wallet] = k.split("|");
      if (open !== null && Number(win) === open) continue; // still being reported
      const row = byWindow.get(Number(win)) ?? { made: 0, counted: 0 };
      row.made += Math.min(n, 50);
      row.counted += seen[win]?.[wallet] ?? 0;
      byWindow.set(Number(win), row);
    }
    for (const [win, r] of [...byWindow].sort((a, b) => a[0] - b[0])) rows.push({ win, ...r });
    if (rows.length === 0) return ["attempts: no closed window with activity-wallet transactions in the last 24 hours yet"];
    const made2 = rows.reduce((t, r) => t + r.made, 0), counted2 = rows.reduce((t, r) => t + r.counted, 0);
    const short = rows.filter((r) => r.counted < r.made).map((r) => `window ${r.win}: ${r.counted} of ${r.made}`);
    return [`attempts: in ${rows.length} closed window(s) the activity wallets made ${made2} transactions that should count; the chain counted ${counted2}${short.length ? ` - short in ${short.join(", ")}` : " - every one"}`];
  }
}

export class NeedsFunding extends Error {
  constructor(readonly wallet: PublicKey, readonly needs: bigint, readonly has: bigint) {
    super(`the market wallet needs ${(Number(needs) / LAMPORTS_PER_SOL).toFixed(2)} SOL and holds ${(Number(has) / LAMPORTS_PER_SOL).toFixed(3)}: send devnet SOL to ${wallet.toBase58()} from your wallet, then run it again`);
  }
}
