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
    // (A group whose instruction can't even be encoded is too big as well: Anchor encodes an
    // instruction's data into 1,000 bytes, so several win proofs - about 276 bytes each -
    // fail there before the transaction's own limit is reached. Found by piece 4's
    // simulator run on tallies.)
    const size = async (g: T[]) => { try { return txSize(await build(g), payer); } catch { return Infinity; } };
    while (n > 1 && (await size(items.slice(i, i + n))) > TX_LIMIT) n--;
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

/** 71A: tally votes go out after a window closes, all inside its reporting deadline - so a
 *  keeper keeps this many in flight at once rather than waiting for each to confirm. More
 *  than a free node plan's send rate allows would just be turned away by the node; set
 *  ZIRAN_TALLY_IN_FLIGHT to change it. Lists are checked this many at once, times two. */
export const TALLY_IN_FLIGHT = Math.max(1, Math.min(32, Number(process.env.ZIRAN_TALLY_IN_FLIGHT) || 4));

/** Runs `fn` over `items` with at most `limit` running at once; results in the items' order. */
export async function inFlight<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const k = next++;
      if (k >= items.length) return;
      out[k] = await fn(items[k], k);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return out;
}

/** 71A: how many wallets the indexer looks at at once right after a tally window closes
 *  (ZIRAN_INDEXER_IN_FLIGHT to change it). */
export const INDEXER_IN_FLIGHT = Math.max(1, Math.min(32, Number(process.env.ZIRAN_INDEXER_IN_FLIGHT) || 8));

/** 72G: while a tally window is open a keeper opens the indexers' running list ahead, in the
 *  background, this many at once (ZIRAN_PRECHECK_IN_FLIGHT; low, so the votes and the node's
 *  rate limit come first) and at most PRECHECK_MOST a look (ZIRAN_PRECHECK_MOST; production
 *  looks every 20 minutes, so 5,000 a look covers about 45,000 a window). */
export const PRECHECK_IN_FLIGHT = Math.max(1, Math.min(32, Number(process.env.ZIRAN_PRECHECK_IN_FLIGHT) || 2));
export const PRECHECK_MOST = Math.max(1, Number(process.env.ZIRAN_PRECHECK_MOST) || 5_000);
