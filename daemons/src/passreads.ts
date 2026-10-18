// 51F (2026-10-18): the site's reading of a public network, in fewer requests.
//
// A node provider charges by the request (Helius: 1 credit, 10 for a whole-program search),
// and the site's reading cycle used to ask for each account on its own - forty-odd
// requests a cycle. Almost all of them are the same accounts every time (the protocol's
// config, the pools, the treasury's accounts, each operator's balance). So a "pass" here
// remembers which accounts the last passes asked for and fetches them all at its start,
// a hundred to a request; during the pass, asking for one of them is answered from that
// batch. An account asked for the first time is fetched as before, and remembered for the
// next pass. Accounts no pass has asked for in a while are forgotten again.
//
// Only the plain reads are answered this way: an account's data (with or without the slot
// it was read at - Anchor's reads ask with it), and its balance (an account that doesn't
// exist reads as none, with a balance of 0 - as the node says).
// Everything a pass returns is as fresh as the pass's start. Passes run one at a time (a
// second waits for the first), so the connection is never answered from two batches at once.

import { AccountInfo, Connection, PublicKey } from "@solana/web3.js";

/** How many passes an account may go unasked before it is dropped from the batch. */
export const FORGET_AFTER_PASSES = 10;
/** The most accounts one request may ask for (the node's own limit). */
export const BATCH = 100;

export class PassReads {
  /** Account -> the pass it was last asked for in. */
  private readonly learned = new Map<string, number>();
  private pass = 0;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly conn: Connection) {}

  /** The accounts the next pass will fetch at its start. */
  get remembered(): number {
    return this.learned.size;
  }

  /** Runs `f` with the connection's account and balance reads answered from one batch. */
  run<T>(f: () => Promise<T>): Promise<T> {
    const turn = this.queue.then(() => this.one(f));
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  private async one<T>(f: () => Promise<T>): Promise<T> {
    this.pass++;
    for (const [k, at] of this.learned) if (this.pass - at > FORGET_AFTER_PASSES) this.learned.delete(k);
    const keys = [...this.learned.keys()];
    const got = new Map<string, AccountInfo<Buffer> | null>();
    let slot = 0;
    for (let i = 0; i < keys.length; i += BATCH) {
      const chunk = keys.slice(i, i + BATCH);
      const { context, value } = await this.conn.getMultipleAccountsInfoAndContext(chunk.map((k) => new PublicKey(k)), "confirmed");
      slot = Math.max(slot, context.slot);
      chunk.forEach((k, j) => got.set(k, value[j] ?? null));
    }
    const c = this.conn as any;
    const info = c.getAccountInfo, withContext = c.getAccountInfoAndContext, balance = c.getBalance;
    const pass = this.pass;
    c.getAccountInfo = async (key: PublicKey, cfg?: unknown) => {
      const k = key.toBase58();
      this.learned.set(k, pass);
      if (got.has(k)) return got.get(k);
      const v = await info.call(c, key, cfg);
      got.set(k, v);
      return v;
    };
    c.getAccountInfoAndContext = async (key: PublicKey, cfg?: unknown) => {
      const k = key.toBase58();
      this.learned.set(k, pass);
      if (got.has(k)) return { context: { slot }, value: got.get(k) };
      const v = await withContext.call(c, key, cfg);
      got.set(k, v.value);
      return v;
    };
    c.getBalance = async (key: PublicKey, cfg?: unknown) => {
      const k = key.toBase58();
      this.learned.set(k, pass);
      if (got.has(k)) return got.get(k)?.lamports ?? 0;
      return balance.call(c, key, cfg);
    };
    try {
      return await f();
    } finally {
      c.getAccountInfo = info;
      c.getAccountInfoAndContext = withContext;
      c.getBalance = balance;
    }
  }
}
