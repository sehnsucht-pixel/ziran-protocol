// The community's numbers (103D): read from what the chain already keeps - the almanac's
// windows, the NFTs' own records and Core's assets - with no history to scan.
import { PublicKey } from "@solana/web3.js";
import { ENTRY_SIZE, type WindowEntry, decodeEntry } from "./accounts";
import { CORE_PROGRAM_ID } from "./constants";
import { batchLimitOf } from "./batching";
import { type Pace, retryOnLimit } from "./pacing";
import type { Ziran } from "./ziran";

/** Windows `from` to `to` (inclusive) from the almanac, in one read. */
export async function readEntries(z: Ziran, from: number, to: number): Promise<(WindowEntry & { window: number })[]> {
  if (to < from) return [];
  const a = await z.conn.getAccountInfo(z.almanac, { commitment: "confirmed", dataSlice: { offset: 8 + from * ENTRY_SIZE, length: (to - from + 1) * ENTRY_SIZE } });
  if (!a) throw new Error("no almanac");
  const out = [];
  for (let w = from; w <= to; w++) {
    const d = a.data.subarray((w - from) * ENTRY_SIZE, (w - from + 1) * ENTRY_SIZE);
    out.push({ ...decodeEntry(Buffer.from(d)), window: w });
  }
  return out;
}

export interface HolderSpread {
  nfts: number;
  holders: number;
  /** Shares of all NFTs (0-1) held by the top 1% and 10% of holders, the top 100, and the largest one. */
  top1pct: number;
  top10pct: number;
  top100: number;
  largest: number;
  /** The most any one wallet holds. */
  most: number;
}

/** Who holds the collection's NFTs, read from Core (only each asset's owner is fetched).
 *  A scan of all of Core: public mainnet nodes refuse it (163A) - the site reads owners by
 *  number instead (`ownersOf`); this stays for a local chain's checks. */
export async function holderSpread(z: Ziran): Promise<HolderSpread> {
  const accounts = await z.conn.getProgramAccounts(CORE_PROGRAM_ID, {
    commitment: "confirmed",
    dataSlice: { offset: 1, length: 32 },
    filters: [
      { memcmp: { offset: 0, bytes: "2" } }, // an asset (Core's key 1, in base58)
      { memcmp: { offset: 34, bytes: z.addr.collection.toBase58() } },
    ],
  });
  return spreadFrom(accounts.map((a) => new PublicKey(a.account.data).toBase58()));
}

/** The spread from each NFT's owner (163A); a burned NFT's null is left out. */
export function spreadFrom(owners: (string | null)[]): HolderSpread {
  const count = new Map<string, number>();
  for (const k of owners) if (k) count.set(k, (count.get(k) ?? 0) + 1);
  const sizes = [...count.values()].sort((a, b) => b - a);
  const n = sizes.reduce((a, b) => a + b, 0);
  const share = (k: number) => (n ? sizes.slice(0, k).reduce((a, b) => a + b, 0) / n : 0);
  return {
    nfts: n,
    holders: sizes.length,
    top1pct: share(Math.max(1, Math.ceil(sizes.length * 0.01))),
    top10pct: share(Math.max(1, Math.ceil(sizes.length * 0.1))),
    top100: share(100),
    largest: share(1),
    most: sizes[0] ?? 0,
  };
}

export interface NftEarnings {
  number: number;
  chapter: number;
  paid: bigint;
  seats: number;
  proofs: number;
  hashWins: number;
  lotteryWins: number;
}

/** Every NFT's lifetime totals (93B), from the NFTs' own records. */
/** Where an NFT record's number, chapter and lifetime totals sit (8-byte account mark, then
 *  the fields in order: asset 32, number 4, chapter 1, window 4, draw 1, minted 8, last
 *  holder 32, held since 8, bump 1, seat 109, totals 28). */
export const RECORD_NUMBER_OFFSET = 40;
export const RECORD_TOTALS_OFFSET = 208;
const RECORD_SLICE = RECORD_TOTALS_OFFSET + 28 - RECORD_NUMBER_OFFSET;

/** Every NFT's lifetime totals, from a slice of each record (120D, O-04): 196 of its 252
 *  bytes. The bigger saving is the Community page reading it every 10 minutes, not 2; at
 *  the full 215,859 NFTs that's still about 42 MB a read - before mainnet, a summary the
 *  chores keep, or an indexer, should take its place. */
export async function allNftTotals(z: Ziran): Promise<NftEarnings[]> {
  // The record kind's 8-byte mark, as the account client's own `all()` filters by.
  const client = z.acct.nftRecord as any;
  const disc = client.coder.accounts.memcmp(client._idlAccount.name);
  const rows = await z.conn.getProgramAccounts(z.program.programId, {
    commitment: "confirmed",
    dataSlice: { offset: RECORD_NUMBER_OFFSET, length: RECORD_SLICE },
    filters: [{ memcmp: disc }],
  });
  return rows.map(({ account }) => decodeTotals(Buffer.from(account.data)));
}

/** One record's number, chapter and totals from the slice above. */
export function decodeTotals(d: Buffer): NftEarnings {
  const t = RECORD_TOTALS_OFFSET - RECORD_NUMBER_OFFSET;
  return {
    number: d.readUInt32LE(0),
    chapter: d[4],
    paid: d.readBigUInt64LE(t),
    seats: d.readUInt32LE(t + 8),
    proofs: Number(d.readBigUInt64LE(t + 12)),
    hashWins: d.readUInt32LE(t + 20),
    lotteryWins: d.readUInt32LE(t + 24),
  };
}

/** How many NFTs one batched read covers (163A): the most \`getMultipleAccounts\` takes. */
export const BATCH = 100;

/** NFT numbers 1 to \`count\` in batches of \`size\` (163A). */
export function batches(count: number, size = BATCH): number[][] {
  const out: number[][] = [];
  for (let n = 1; n <= count; n += size) out.push(Array.from({ length: Math.min(size, count - n + 1) }, (_, i) => n + i));
  return out;
}

/** These NFTs' lifetime totals (163A), from their records' addresses - one batched read, no
 *  scan, so a public node takes it. A burned NFT's record stays, so it's counted as before. */
export async function nftTotalsFor(z: Ziran, numbers: number[]): Promise<NftEarnings[]> {
  const infos = await z.conn.getMultipleAccountsInfo(numbers.map((n) => z.addr.nftRecord(n)), {
    commitment: "confirmed",
    dataSlice: { offset: RECORD_NUMBER_OFFSET, length: RECORD_SLICE },
  });
  return infos.flatMap((i) => (i ? [decodeTotals(Buffer.from(i.data))] : []));
}

/** Who holds each of these NFTs now (163A), from its Core asset's first 33 bytes - its kind
 *  (1, an asset) and owner; null for a burned one. */
export async function ownersOf(z: Ziran, numbers: number[]): Promise<(string | null)[]> {
  const infos = await z.conn.getMultipleAccountsInfo(numbers.map((n) => z.addr.asset(n)), {
    commitment: "confirmed",
    dataSlice: { offset: 0, length: 33 },
  });
  return infos.map((i) => (i && i.data.length >= 33 && i.data[0] === 1 ? new PublicKey(i.data.subarray(1, 33)).toBase58() : null));
}

/** The pause between reads when finding a wallet's NFTs by number (170A): under 7 a second. */
export const HELD_GAP_MS = 150;

/** A wallet's NFTs found by number (170A), for a node without the asset lookup: who holds each
 *  NFT there is, as many a read as the node takes, then the chapter of the wallet's own from
 *  their records. Plain batched reads, so any node can do it. The cost grows with the NFTs in
 *  existence: one read per 100 (170D: past about 5,000, remember owners and recheck in slices). */
export async function heldByNumber(z: Ziran, owner: PublicKey, pace: Pace = {}): Promise<{ number: number; chapter: number; asset: PublicKey }[]> {
  const sleep = pace.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const me = owner.toBase58();
  const count: number = (await retryOnLimit<any>(() => z.ledger(), pace)).nftCount;
  const mine: number[] = [];
  for (let n = 1; n <= count; ) {
    if (n > 1) await sleep(HELD_GAP_MS);
    const numbers = Array.from({ length: Math.min(batchLimitOf(z.conn), count - n + 1) }, (_, i) => n + i);
    const owners = await retryOnLimit(() => ownersOf(z, numbers), pace);
    numbers.forEach((k, i) => { if (owners[i] === me) mine.push(k); });
    n += numbers.length;
  }
  const out: { number: number; chapter: number; asset: PublicKey }[] = [];
  for (let i = 0; i < mine.length; ) {
    await sleep(HELD_GAP_MS);
    const part = mine.slice(i, i + batchLimitOf(z.conn));
    for (const t of await retryOnLimit(() => nftTotalsFor(z, part), pace)) out.push({ number: t.number, chapter: t.chapter, asset: z.addr.asset(t.number) });
    i += part.length;
  }
  return out;
}
