// A node's limit on batched reads (164A): PublicNode takes at most 10 accounts in one
// getMultipleAccounts and refuses more ("A maximum of 10 accounts is allowed"). Split here,
// once, every part that reads through this connection keeps to it - Anchor's own batched
// fetches included.
import type { Connection } from "@solana/web3.js";

/** Makes `conn` split its batched reads into at most `max` accounts each, in order. */
export function limitBatches(conn: Connection, max: number): Connection {
  const c = conn as any;
  if (c.__batchLimit !== undefined) { c.__batchLimit = max; return conn; }
  c.__batchLimit = max;
  const plain = c.getMultipleAccountsInfo.bind(conn);
  const withContext = c.getMultipleAccountsInfoAndContext.bind(conn);
  c.getMultipleAccountsInfo = async (keys: any[], cfg?: any) => {
    const m = c.__batchLimit;
    if (keys.length <= m) return plain(keys, cfg);
    const out: any[] = [];
    for (let i = 0; i < keys.length; i += m) out.push(...(await plain(keys.slice(i, i + m), cfg)));
    return out;
  };
  c.getMultipleAccountsInfoAndContext = async (keys: any[], cfg?: any) => {
    const m = c.__batchLimit;
    if (keys.length <= m) return withContext(keys, cfg);
    const value: any[] = [];
    let context: any;
    for (let i = 0; i < keys.length; i += m) {
      const r = await withContext(keys.slice(i, i + m), cfg);
      value.push(...r.value);
      // The oldest part's slot: every account is at least that fresh.
      if (!context || r.context.slot < context.slot) context = r.context;
    }
    return { context, value };
  };
  return conn;
}

/** Accounts per batched read: 10 on the build's public node, 100 on your own (164A). */
export const PUBLIC_BATCH = 10;
export const OWN_BATCH = 100;
