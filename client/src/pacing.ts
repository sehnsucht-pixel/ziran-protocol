// 165A-165D: reading transactions at a pace a node's per-second limit allows. A batch of
// transaction lookups counts as one request per transaction on Helius (10 a second on its
// free plan), so they go 10 at a time with a pause between, and a 429 waits and tries the
// same batch again instead of failing the whole read.
import type { Connection, VersionedTransactionResponse } from "@solana/web3.js";

/** Transactions looked up a batch, and the pause between batches: about 7 a second (165A). */
export const TX_PAGE = 10;
export const TX_GAP_MS = 1_500;
/** How long to wait before each retry after a 429 (165B): five tries in all. */
export const RETRY_WAITS_MS = [2_000, 4_000, 8_000, 16_000];

export interface Pace {
  page?: number;
  gapMs?: number;
  /** Stands in for the clock in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Hears each wait after a 429, before it starts. */
  onWait?: (ms: number) => void;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Whether an error is the node saying it's over its limit. */
export function isRateLimit(e: unknown): boolean {
  const any = e as { status?: number; message?: string } | null;
  if (any?.status === 429) return true;
  return /\b429\b|too many requests|rate limit/i.test(String(any?.message ?? e));
}

/** Runs `fn`; on a 429 waits and runs it again, up to five tries. Other errors pass straight through. */
export async function retryOnLimit<T>(fn: () => Promise<T>, pace: Pace = {}): Promise<T> {
  const sleep = pace.sleep ?? realSleep;
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!isRateLimit(e) || i >= RETRY_WAITS_MS.length) throw e;
      pace.onWait?.(RETRY_WAITS_MS[i]);
      await sleep(RETRY_WAITS_MS[i]);
    }
  }
}

/** Looks up `signatures` a page at a time, pausing between pages, and hands each page to
 *  `each` with its offset. `each` returning true stops early. */
export async function eachTransactionPage(
  conn: Connection,
  signatures: string[],
  each: (txs: (VersionedTransactionResponse | null)[], offset: number) => boolean | void | Promise<boolean | void>,
  pace: Pace = {},
): Promise<void> {
  const page = pace.page ?? TX_PAGE;
  const gap = pace.gapMs ?? TX_GAP_MS;
  const sleep = pace.sleep ?? realSleep;
  for (let i = 0; i < signatures.length; i += page) {
    if (i > 0 && gap > 0) await sleep(gap);
    const part = signatures.slice(i, i + page);
    const txs = await retryOnLimit(
      () => conn.getTransactions(part, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }),
      pace,
    );
    if ((await each(txs, i)) === true) return;
  }
}
