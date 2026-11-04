// Steps the new program's tests share: closing a window with its 16 shards, capturing
// its roll, and settling a seat (piece 5).
import { Program } from "@coral-xyz/anchor";
import { AccountMeta, ComputeBudgetProgram, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";

export function pdaOf(program: Program, ...seeds: (Buffer | Uint8Array)[]): PublicKey {
  return PublicKey.findProgramAddressSync(seeds, program.programId)[0];
}

export const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};

/** A window's 16 shard accounts, in order (85A). */
export function shardMetas(program: Program, window: number): AccountMeta[] {
  return Array.from({ length: 16 }, (_, part) => ({
    pubkey: pdaOf(program, Buffer.from("shard"), Buffer.from([window % 4]), Buffer.from([part])),
    isSigner: false,
    isWritable: false,
  }));
}

export async function errorOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e: any) {
    return e?.error?.errorCode?.code ?? String(e);
  }
  return "no error";
}

export function closeWindow(program: Program, almanac: PublicKey, window: number) {
  return program.methods
    .closeWindow(window)
    .accounts({ almanac } as any)
    .remainingAccounts(shardMetas(program, window))
    .rpc();
}

export function captureWindowRoll(program: Program, almanac: PublicKey, window: number) {
  return program.methods
    .captureWindowRoll(window)
    .accounts({ almanac } as any)
    .remainingAccounts(shardMetas(program, window))
    .rpc();
}

/** Close a window and capture its roll, waiting for the 32 slots (85A, 85B). */
export async function finishWindow(program: Program, almanac: PublicKey, window: number) {
  await closeWindow(program, almanac, window);
  const conn = program.provider.connection;
  for (;;) {
    const err = await errorOf(captureWindowRoll(program, almanac, window));
    if (err === "no error") return;
    if (err !== "RollNotYet") throw new Error(`capturing window ${window}'s roll: ${err}`);
    const s = await conn.getSlot("confirmed");
    while ((await conn.getSlot("confirmed")) < s + 8) await new Promise((r) => setTimeout(r, 400));
  }
}

/** Settle NFT `number`'s seat, paying `holder` (85F); `payer` signs and pays any account. */
export function settle(program: Program, almanac: PublicKey, number: number, holder: PublicKey, payer?: any) {
  const b = program.methods
    .settle(number)
    .accounts({
      almanac,
      nftRecord: pdaOf(program, Buffer.from("nft_record"), u32(number)),
      seatHolder: holder,
      payer: payer ? payer.publicKey : program.provider.publicKey,
    } as any)
    .preInstructions([ComputeBudgetProgram.setComputeUnitLimit({ units: 200_000 })]);
  return payer ? b.signers([payer]).rpc() : b.rpc();
}

export function ziranAccount(program: Program, holder: PublicKey): PublicKey {
  return getAssociatedTokenAddressSync(pdaOf(program, Buffer.from("ziran_mint")), holder);
}

/** A seat's pay, exactly as the program works it out (85C-85E). */
export function seatPay(proofs: number, matches: number, lotterySeats: number, maturation: bigint, nfts: number): bigint {
  if (proofs === 0 || nfts === 0) return 0n;
  const p = BigInt(proofs);
  const weighted = 3500n * p + 6000n * 256n * BigInt(matches) + 500n * BigInt(lotterySeats) * p;
  const num = 100_000_000n * 1_000_000_000n * maturation * weighted;
  const den = 5288n * 1_000_000_000n * 10_000n * 50n * BigInt(nfts);
  return num / den;
}
