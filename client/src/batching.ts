// A node's limit on batched reads (164A): PublicNode takes at most 10 accounts in one
// getMultipleAccounts and refuses more ("A maximum of 10 accounts is allowed"). Split here,
// once, every part that reads through this connection keeps to it - Anchor's own batched
// fetches included.
import type { Connection } from "@solana/web3.js";

/** The most accounts a node takes in one batched read, when its refusal says (170A): PublicNode's
 *  "A maximum of 10 accounts is allowed", or a standard node's "Too many inputs provided; max 100". */
export function accountsCap(e: unknown): number | null {
  const m = /maximum of (\d+) accounts|too many inputs provided; max (\d+)/i.exec(String((e as any)?.message ?? e));
  return m ? Math.max(1, Number(m[1] ?? m[2])) : null;
}

/** How many accounts one batched read on `conn` takes, as far as is known. */
export const batchLimitOf = (conn: Connection): number => (conn as any).__batchLimit ?? OWN_BATCH;

/** Makes `conn` split its batched reads into at most `max` accounts each, in order. A node that
 *  takes fewer, and says so, is asked that many at a time from then on (170A). */
export function limitBatches(conn: Connection, max: number): Connection {
  const c = conn as any;
  if (c.__batchLimit !== undefined) { c.__batchLimit = max; return conn; }
  c.__batchLimit = max;
  const plain = c.getMultipleAccountsInfo.bind(conn);
  const withContext = c.getMultipleAccountsInfoAndContext.bind(conn);
  const parts = async (keys: any[], read: (part: any[]) => Promise<void>) => {
    let i = 0;
    do {
      const m = c.__batchLimit;
      const part = keys.slice(i, i + m);
      try {
        await read(part);
      } catch (e) {
        const cap = accountsCap(e);
        if (cap === null || cap >= part.length) throw e;
        c.__batchLimit = Math.min(c.__batchLimit, cap);
        continue;
      }
      i += part.length;
    } while (i < keys.length);
  };
  c.getMultipleAccountsInfo = async (keys: any[], cfg?: any) => {
    const out: any[] = [];
    await parts(keys, async (part) => { out.push(...(await plain(part, cfg))); });
    return out;
  };
  c.getMultipleAccountsInfoAndContext = async (keys: any[], cfg?: any) => {
    const value: any[] = [];
    let context: any;
    await parts(keys, async (part) => {
      const r = await withContext(part, cfg);
      value.push(...r.value);
      // The oldest part's slot: every account is at least that fresh.
      if (!context || r.context.slot < context.slot) context = r.context;
    });
    return { context, value };
  };
  return conn;
}

/** Accounts per batched read: 10 on the build's public node, 100 on your own (164A). */
export const PUBLIC_BATCH = 10;
export const OWN_BATCH = 100;
