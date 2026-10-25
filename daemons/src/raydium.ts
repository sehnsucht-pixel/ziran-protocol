// Raydium's standard pools (CPMM) for the devnet shakedown's outside market (60C, 60D;
// decisions 61A-61H, dev 2026-10-25). Only the parts the market needs: read a fee tier,
// make a pool, read a pool, quote and swap. Built with Raydium's own SDK
// (`@raydium-io/raydium-sdk-v2`, pinned): its instruction builders, account layouts, PDAs
// and curve, never its web API - everything here is read from the chain (61A).
//
// Tested against Raydium's program built from its open-source code (raydium-cp-swap at
// f4b9b26, its `localnet` feature; daemons/scripts/build-raydium.sh) on a local chain (61H):
// daemons/scripts/e2e-market.sh. The planning parts: tests/market-plan.ts.

import * as anchor from "@coral-xyz/anchor";
import {
  ComputeBudgetProgram, Connection, PublicKey, SystemProgram, TransactionInstruction,
} from "@solana/web3.js";
import {
  CpmmConfigInfoLayout, CpmmPoolInfoLayout, CurveCalculator, DEVNET_PROGRAM_ID,
  getCpmmPdaAmmConfigId, getCreatePoolKeys, makeCreateCpmmPoolInInstruction, makeSwapCpmmBaseInInstruction,
} from "@raydium-io/raydium-sdk-v2";
import {
  createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { NATIVE_MINT, TOKEN_PROGRAM_ID } from "./chain";

const BN = anchor.BN;
type BNType = InstanceType<typeof anchor.BN>;

/** Raydium's standard-pool program on devnet and the account its pool-creation fee goes to
 *  (the SDK's DEVNET_PROGRAM_ID). A local test passes its own (ZIRAN_RAYDIUM_PROGRAM). */
export const DEVNET_CPMM = {
  program: DEVNET_PROGRAM_ID.CREATE_CPMM_POOL_PROGRAM as PublicKey,
  feeAccount: DEVNET_PROGRAM_ID.CREATE_CPMM_POOL_FEE_ACC as PublicKey,
};

/** Raydium's fee rates are parts per million. 61C: the standard 0.25% tier. */
export const FEE_DENOMINATOR = 1_000_000;
export const STANDARD_TRADE_FEE = 2_500;

export interface FeeTier {
  id: PublicKey; index: number; tradeFeeRate: number; protocolFeeRate: number; fundFeeRate: number;
  creatorFeeRate: number; createPoolFee: bigint; disabled: boolean;
}

/** The fee tiers this program has (its configs 0..`upTo`-1 that exist). */
export async function feeTiers(conn: Connection, program: PublicKey, upTo = 16): Promise<FeeTier[]> {
  const ids = Array.from({ length: upTo }, (_, i) => getCpmmPdaAmmConfigId(program, i).publicKey as PublicKey);
  const infos = await conn.getMultipleAccountsInfo(ids);
  const out: FeeTier[] = [];
  infos.forEach((info, i) => {
    if (!info || !info.owner.equals(program)) return;
    const c: any = CpmmConfigInfoLayout.decode(info.data);
    out.push({
      id: ids[i], index: i, tradeFeeRate: Number(c.tradeFeeRate), protocolFeeRate: Number(c.protocolFeeRate),
      fundFeeRate: Number(c.fundFeeRate), creatorFeeRate: Number(c.creatorFeeRate ?? 0),
      createPoolFee: BigInt(c.createPoolFee.toString()), disabled: !!c.disableCreatePool,
    });
  });
  return out;
}

/** 61C: the tier a new pool uses - 0.25%, open for new pools. */
export function standardTier(tiers: FeeTier[]): FeeTier | null {
  return tiers.find((t) => t.tradeFeeRate === STANDARD_TRADE_FEE && !t.disabled) ?? null;
}

/** A Raydium pool keeps its two tokens in address order (the program refuses otherwise). */
export function ordered(x: PublicKey, y: PublicKey): [PublicKey, PublicKey] {
  return Buffer.compare(x.toBuffer(), y.toBuffer()) < 0 ? [x, y] : [y, x];
}

/** Where a pool for these two tokens on this fee tier lives, with its vaults and LP mint. */
export function poolKeys(program: PublicKey, tier: PublicKey, x: PublicKey, y: PublicKey) {
  const [mintA, mintB] = ordered(x, y);
  const k = getCreatePoolKeys({ programId: program, configId: tier, mintA, mintB });
  return { mintA, mintB, ...k } as { mintA: PublicKey; mintB: PublicKey; poolId: PublicKey; configId: PublicKey; authority: PublicKey; lpMint: PublicKey; vaultA: PublicKey; vaultB: PublicKey; observationId: PublicKey };
}

const ata = (owner: PublicKey, mint: PublicKey) => getAssociatedTokenAddressSync(mint, owner, true);

/** Opens `owner`'s account for `mint` if it isn't open (and, for SOL, wraps `wrap` lamports
 *  into it). */
export function accountIxs(payer: PublicKey, owner: PublicKey, mint: PublicKey, wrap = BigInt(0)): TransactionInstruction[] {
  const acct = ata(owner, mint);
  const ixs = [createAssociatedTokenAccountIdempotentInstruction(payer, acct, owner, mint)];
  if (mint.equals(NATIVE_MINT) && wrap > BigInt(0)) {
    ixs.push(SystemProgram.transfer({ fromPubkey: owner, toPubkey: acct, lamports: Number(wrap) }));
    ixs.push(createSyncNativeInstruction(acct));
  }
  return ixs;
}

/** The instructions that make a pool and put its first liquidity in: `amounts` keyed by
 *  mint (SOL wrapped as needed). The pool's price is the ratio of the two. */
export function createPoolIxs(
  program: PublicKey, feeAccount: PublicKey, tier: PublicKey, creator: PublicKey,
  x: { mint: PublicKey; amount: bigint }, y: { mint: PublicKey; amount: bigint },
): { ixs: TransactionInstruction[]; keys: ReturnType<typeof poolKeys> } {
  const keys = poolKeys(program, tier, x.mint, y.mint);
  const [a, b] = keys.mintA.equals(x.mint) ? [x, y] : [y, x];
  const ixs: TransactionInstruction[] = [
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    ...accountIxs(creator, creator, a.mint, a.mint.equals(NATIVE_MINT) ? a.amount : BigInt(0)),
    ...accountIxs(creator, creator, b.mint, b.mint.equals(NATIVE_MINT) ? b.amount : BigInt(0)),
    makeCreateCpmmPoolInInstruction(
      program, creator, tier, keys.authority, keys.poolId, keys.mintA, keys.mintB, keys.lpMint,
      ata(creator, keys.mintA), ata(creator, keys.mintB), ata(creator, keys.lpMint),
      keys.vaultA, keys.vaultB, feeAccount, TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, keys.observationId,
      new BN(a.amount.toString()), new BN(b.amount.toString()), new BN(0),
    ),
  ];
  return { ixs, keys };
}

export interface PoolState {
  id: PublicKey; program: PublicKey; tier: PublicKey; mintA: PublicKey; mintB: PublicKey;
  vaultA: PublicKey; vaultB: PublicKey; observationId: PublicKey; lpMint: PublicKey;
  /** What the pool trades with: its vaults less the fees set aside in them. */
  reserveA: bigint; reserveB: bigint;
  tradeFeeRate: number; protocolFeeRate: number; fundFeeRate: number;
  /** Creator fee in force (0 unless the pool was made with it on). */
  creatorFeeRate: number; creatorFeeOnInput: boolean;
}

/** A pool as it stands, or null if there's none at that address. */
export async function readPool(conn: Connection, program: PublicKey, id: PublicKey): Promise<PoolState | null> {
  const info = await conn.getAccountInfo(id);
  if (!info || !info.owner.equals(program)) return null;
  const p: any = CpmmPoolInfoLayout.decode(info.data);
  const [cfgInfo, va, vb] = await conn.getMultipleAccountsInfo([p.configId, p.vaultA, p.vaultB]);
  if (!cfgInfo || !va || !vb) return null;
  const c: any = CpmmConfigInfoLayout.decode(cfgInfo.data);
  const amount = (data: Buffer) => data.readBigUInt64LE(64);
  const big = (v: any) => BigInt(v.toString());
  const reserveA = amount(va.data) - big(p.protocolFeesMintA) - big(p.fundFeesMintA) - big(p.creatorFeesMintA ?? 0);
  const reserveB = amount(vb.data) - big(p.protocolFeesMintB) - big(p.fundFeesMintB) - big(p.creatorFeesMintB ?? 0);
  return {
    id, program, tier: p.configId, mintA: p.mintA, mintB: p.mintB, vaultA: p.vaultA, vaultB: p.vaultB,
    observationId: p.observationId, lpMint: p.mintLp, reserveA, reserveB,
    tradeFeeRate: Number(c.tradeFeeRate), protocolFeeRate: Number(c.protocolFeeRate), fundFeeRate: Number(c.fundFeeRate),
    creatorFeeRate: p.enableCreatorFee ? Number(c.creatorFeeRate ?? 0) : 0,
    // feeOn: 0 = either token (the input), 1 = only token 0, 2 = only token 1 (the SDK's FeeOn).
    creatorFeeOnInput: Number(p.feeOn ?? 0) === 0,
  };
}

/** The price of A in B (B per one A), in whole tokens. */
export function priceAinB(p: PoolState, decimalsA: number, decimalsB: number): number {
  if (p.reserveA === BigInt(0)) return 0;
  return (Number(p.reserveB) / 10 ** decimalsB) / (Number(p.reserveA) / 10 ** decimalsA);
}

/** What `amountIn` of `inputMint` buys, by the program's own curve and fees. */
export function quote(p: PoolState, inputMint: PublicKey, amountIn: bigint): bigint {
  const aIn = inputMint.equals(p.mintA);
  const [rin, rout] = aIn ? [p.reserveA, p.reserveB] : [p.reserveB, p.reserveA];
  const r = CurveCalculator.swapBaseInput(
    new BN(amountIn.toString()), new BN(rin.toString()), new BN(rout.toString()),
    new BN(p.tradeFeeRate), new BN(p.creatorFeeRate), new BN(p.protocolFeeRate), new BN(p.fundFeeRate),
    p.creatorFeeOnInput,
  );
  return BigInt((r.outputAmount as BNType).toString());
}

/** The instructions for one swap: `amountIn` of `inputMint` for at least `minOut` of the
 *  other. SOL in is wrapped first; what comes out stays in the wallet's token account. */
export function swapIxs(p: PoolState, owner: PublicKey, inputMint: PublicKey, amountIn: bigint, minOut: bigint): TransactionInstruction[] {
  const outputMint = inputMint.equals(p.mintA) ? p.mintB : p.mintA;
  const [inVault, outVault] = inputMint.equals(p.mintA) ? [p.vaultA, p.vaultB] : [p.vaultB, p.vaultA];
  const authority = poolKeys(p.program, p.tier, p.mintA, p.mintB).authority;
  return [
    ...accountIxs(owner, owner, inputMint, inputMint.equals(NATIVE_MINT) ? amountIn : BigInt(0)),
    ...accountIxs(owner, owner, outputMint),
    makeSwapCpmmBaseInInstruction(
      p.program, owner, authority, p.tier, p.id, ata(owner, inputMint), ata(owner, outputMint),
      inVault, outVault, TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, inputMint, outputMint, p.observationId,
      new BN(amountIn.toString()), new BN(minOut.toString()),
    ),
  ];
}

/** A wallet's balance of `mint` in its token account (0 if it has none). */
export async function tokenBalance(conn: Connection, owner: PublicKey, mint: PublicKey): Promise<bigint> {
  const info = await conn.getAccountInfo(ata(owner, mint));
  return info ? info.data.readBigUInt64LE(64) : BigInt(0);
}

export { ata as tokenAccount };
