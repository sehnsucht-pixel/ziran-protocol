// Program-wide searches (getProgramAccounts), and what to do on a node that doesn't do them
// (171B, 171E). The first Alchemy test (2026-12-22) had 13 winning tickets nobody minted: the
// page looked for them with a search, got nothing it could use, and didn't say so. A node is
// tried once with a search whose answer is known; without one, NFT records are read by number
// and a wallet's tickets come from its own transactions.
import { PublicKey } from "@solana/web3.js";
import { type Pace, eachTransactionPage, isRateLimit, retryOnLimit } from "./pacing";
import { batchLimitOf } from "./batching";
import { drawIndex } from "./schedule";
import type { Ziran } from "./ziran";

const known = new WeakMap<object, boolean>();
const passing = (e: unknown) => isRateLimit(e) || /failed to fetch|fetch failed|networkerror|load failed|timed? ?out|didn't answer/i.test(String((e as any)?.message ?? e));

/** Whether this node does program-wide searches: asked once a visit, for the ledger - there is
 *  always exactly one, so an empty answer is a no as much as a refusal is. A node only busy or
 *  out of reach answers false this time and is asked again the next. */
export async function searchWorks(z: Ziran): Promise<boolean> {
  const k = known.get(z);
  if (k !== undefined) return k;
  const ledger = (z.acct as any).ledger;
  if (typeof ledger?.all !== "function") return true; // a stand-in without one (the tests')
  try {
    const works = (await ledger.all()).length > 0;
    known.set(z, works);
    return works;
  } catch (e) {
    if (!passing(e)) known.set(z, false);
    return false;
  }
}

/** The pause between reads when going through every NFT's record, and how long one such
 *  reading serves every part that asks (171E). */
export const RECORDS_GAP_MS = 250;
export const RECORDS_KEEP_MS = 60_000;
const byNumber = new WeakMap<object, { at: number; rows: Promise<{ account: any }[]> }>();

/** NFT records matching `filters`: by a search where the node does them; otherwise every
 *  record, read by number - so the caller must check each row itself, as they all do. */
export async function nftRecordsWhere(z: Ziran, filters: any[], pace: Pace = {}): Promise<{ account: any }[]> {
  if (await searchWorks(z)) return z.acct.nftRecord.all(filters);
  const hit = byNumber.get(z);
  if (hit && Date.now() - hit.at < RECORDS_KEEP_MS) return hit.rows;
  const rows = everyRecord(z, pace);
  byNumber.set(z, { at: Date.now(), rows });
  rows.catch(() => byNumber.delete(z));
  return rows;
}
async function everyRecord(z: Ziran, pace: Pace): Promise<{ account: any }[]> {
  const sleep = pace.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const count: number = (await retryOnLimit<any>(() => z.ledger(), pace)).nftCount;
  const out: { account: any }[] = [];
  for (let n = 1; n <= count; ) {
    if (n > 1) await sleep(RECORDS_GAP_MS);
    const numbers = Array.from({ length: Math.min(batchLimitOf(z.conn), count - n + 1) }, (_, i) => n + i);
    const got = await retryOnLimit<any[]>(() => z.acct.nftRecord.fetchMultiple(numbers.map((k) => z.addr.nftRecord(k)), "confirmed"), pace);
    for (const account of got) if (account) out.push({ account });
    n += numbers.length;
  }
  return out;
}

/** A ticket named by a transaction: its address and its draw's index. */
export interface NamedTicket { key: string; draw: number }

/** How far back a wallet's transactions are read for tickets: draws' records are reused after
 *  a day (48 draws), or up to two with a meditation, and a win can't be minted after that. */
export const TICKET_LOOK_BACK_SECS = 2 * 86_400;

/** The tickets `wallet` sent, itself or by its mining key, from its own transactions, newest
 *  first (171B). `skip` holds signatures already looked at, and gains each one read, so a
 *  reading that fails partway carries on. Returns the newest signature, for `until` next time. */
export async function ticketsSentBy(
  z: Ziran,
  wallet: PublicKey,
  opts: Pace & { until?: string; since?: number; skip?: Set<string>; onPage?: (found: NamedTicket[], done: number, of: number) => void } = {},
): Promise<string | undefined> {
  const skip = opts.skip ?? new Set<string>();
  const sigs: { signature: string; blockTime?: number | null; err?: unknown }[] = [];
  let before: string | undefined;
  for (;;) {
    const page = await retryOnLimit(() => z.conn.getSignaturesForAddress(wallet, { before, until: opts.until, limit: 1000 }, "confirmed"), opts);
    sigs.push(...page);
    const last = page[page.length - 1];
    if (page.length < 1000 || (opts.since !== undefined && (last.blockTime ?? Infinity) < opts.since)) break;
    before = last.signature;
  }
  const newest = sigs[0]?.signature ?? opts.until;
  const look = sigs.filter((s) => !s.err && !skip.has(s.signature) && (opts.since === undefined || (s.blockTime ?? Infinity) >= opts.since)).map((s) => s.signature);
  // Where the ticket and its wallet sit among each submit instruction's accounts.
  const kinds = new Map<string, { ticket: number; holder: number }>();
  for (const ix of ((z.program.idl as any).instructions ?? []) as any[]) {
    const names: string[] = (ix.accounts ?? []).map((a: any) => a.name);
    if (!/^submit_?ticket/i.test(ix.name) || !ix.discriminator) continue;
    kinds.set(Buffer.from(ix.discriminator).toString("hex"), { ticket: names.indexOf("ticket"), holder: names.indexOf("holder") >= 0 ? names.indexOf("holder") : names.indexOf("wallet") });
  }
  const program = z.program.programId.toBase58(), me = wallet.toBase58();
  await eachTransactionPage(z.conn, look, (txs, offset) => {
    const found: NamedTicket[] = [];
    txs.forEach((tx, j) => {
      skip.add(look[offset + j]);
      if (!tx?.meta || tx.meta.err) return;
      const accounts = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses });
      for (const ix of tx.transaction.message.compiledInstructions) {
        if (accounts.get(ix.programIdIndex)?.toBase58() !== program) continue;
        const d = Buffer.from(ix.data);
        const k = kinds.get(d.subarray(0, 8).toString("hex"));
        if (!k || accounts.get(ix.accountKeyIndexes[k.holder])?.toBase58() !== me) continue;
        found.push({ key: accounts.get(ix.accountKeyIndexes[k.ticket])!.toBase58(), draw: drawIndex(d.readUInt32LE(8), d[12]) });
      }
    });
    opts.onPage?.(found, offset + txs.length, look.length);
  }, opts);
  return newest;
}
