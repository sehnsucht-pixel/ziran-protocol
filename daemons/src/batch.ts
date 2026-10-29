// Batch voting (decisions XXXXXXXX-BBBBBBBBB): fitting as many facts as possible into each
// of a keeper's transactions. A Solana transaction is at most 1,232 bytes; every fact adds
// its accounts (32 bytes each the first time they appear) and, for a first report, its
// signature and slot. Rather than trust an estimate, a batch is built and measured.

import { ComputeBudgetProgram, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";

export const TX_LIMIT = 1232;

/** The most facts tried per transaction, by what the batch does. Measured against the size
 *  limit (tests/daemons-batch.ts): 4 first reports or 7 agreeing votes fit, 14 outcomes, and
 *  27 closings refunding the float (14 when every refund goes to a different keeper) - each
 *  with the keeper's work record riding along (decision 17A). Votes
 *  are left to the size limit; outcomes and closings stop short of it, to stay well inside
 *  a transaction's computing allowance. */
export const MOST = { votes: 8, outcomes: 12, closings: 20, payments: 6 } as const;

/** Sent with every vote batch: a larger computing allowance than a transaction's default
 *  200,000 units (a full batch creating records and confirming facts can pass it). The fee
 *  is per signature, so this costs nothing extra; it takes about 40 bytes of the transaction. */
export const VOTE_ALLOWANCE = ComputeBudgetProgram.setComputeUnitLimit({ units: 600_000 });

/** 65C: sent with every group of reward payments - each may open the wallet's token account
 *  and mint its reward, more than a transaction's default allowance holds for several. */
export const PAY_ALLOWANCE = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 });

/** The size of a transaction carrying these instructions, signed by `payer` alone
 *  (Infinity if it can't be built at all, e.g. too many accounts). */
export function txSize(ixs: TransactionInstruction[], payer: PublicKey): number {
  try {
    const tx = new Transaction().add(...ixs);
    tx.feePayer = payer;
    tx.recentBlockhash = PublicKey.default.toBase58();
    return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length;
  } catch {
    return Infinity;
  }
}

/** Splits `items` into consecutive groups, each as large as fits one transaction (never
 *  more than `most`). `build` returns a group's instructions. A single item that doesn't
 *  fit is still returned alone (sending it will fail, and say why). */
export async function fitBatches<T>(
  items: T[], most: number, payer: PublicKey, build: (group: T[]) => Promise<TransactionInstruction[]>
): Promise<T[][]> {
  const out: T[][] = [];
  for (let i = 0; i < items.length; ) {
    let n = Math.min(most, items.length - i);
    while (n > 1 && txSize(await build(items.slice(i, i + n)), payer) > TX_LIMIT) n--;
    out.push(items.slice(i, i + n));
    i += n;
  }
  return out;
}

/** Votes go out with first reports ahead of agreeing votes (the program reads the first
 *  `reports` facts as carrying details). Keeps each kind in its original order. */
export function reportsFirst<T extends { report: unknown | null }>(items: T[]): T[] {
  return [...items.filter((x) => x.report !== null), ...items.filter((x) => x.report === null)];
}
