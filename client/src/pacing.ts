// 165A-165D: reading transactions at a pace a node's per-second limit allows. A batch of
// transaction lookups counts as one request per transaction on Helius (10 a second on its
// free plan), so they go 10 at a time with a pause between, and a 429 waits and tries the
// same batch again instead of failing the whole read.
import type { Connection, VersionedTransactionResponse } from "@solana/web3.js";

/** The newest transaction format asked for (169A): Solana's v1, live on mainnet since
 *  2026-09-15. A node refuses the whole lookup if a transaction is newer than this. */
export const MAX_TX_VERSION = 1;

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

/** The most transaction lookups a node takes in one batch, when it says (168D): PublicNode
 *  answers "Maximum number of 'getTransaction' calls in a batch request is 1". */
export function batchCap(e: unknown): number | null {
  const m = /calls in a batch request is (\d+)/i.exec(String((e as any)?.message ?? e));
  return m ? Math.max(1, Number(m[1])) : null;
}

/** A node's cap, once it has said, for the rest of this page's reads. */
let knownCap: number | null = null;
export const forgetBatchCap = () => { knownCap = null; };

/** Looks up `signatures` a page at a time, pausing between pages, and hands each page to
 *  `each` with its offset. `each` returning true stops early. A node that takes fewer in a
 *  batch is asked that many at a time, the pause shortened to keep the same pace (168D). */
export async function eachTransactionPage(
  conn: Connection,
  signatures: string[],
  each: (txs: (VersionedTransactionResponse | null)[], offset: number) => boolean | void | Promise<boolean | void>,
  pace: Pace = {},
): Promise<void> {
  const want = pace.page ?? TX_PAGE;
  const gapFor = (n: number) => ((pace.gapMs ?? TX_GAP_MS) * n) / want;
  const sleep = pace.sleep ?? realSleep;
  let page = Math.min(want, knownCap ?? want);
  for (let i = 0; i < signatures.length; ) {
    if (i > 0 && gapFor(page) > 0) await sleep(gapFor(page));
    const part = signatures.slice(i, i + page);
    let txs: (VersionedTransactionResponse | null)[];
    try {
      txs = await retryOnLimit(
        () => conn.getTransactions(part, { maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: "confirmed" }),
        pace,
      );
    } catch (e) {
      const cap = batchCap(e);
      if (cap === null || cap >= page) throw e;
      knownCap = cap;
      page = cap;
      continue;
    }
    if ((await each(txs, i)) === true) return;
    i += part.length;
  }
}
