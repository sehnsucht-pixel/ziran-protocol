// The community's numbers (103D): read from what the chain already keeps - the almanac's
// windows, the NFTs' own records and Core's assets - with no history to scan.
import { PublicKey } from "@solana/web3.js";
import { ENTRY_SIZE, type WindowEntry, decodeEntry } from "./accounts";
import { CORE_PROGRAM_ID } from "./constants";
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

/** Who holds the collection's NFTs, read from Core (only each asset's owner is fetched). */
export async function holderSpread(z: Ziran): Promise<HolderSpread> {
  const accounts = await z.conn.getProgramAccounts(CORE_PROGRAM_ID, {
    commitment: "confirmed",
    dataSlice: { offset: 1, length: 32 },
    filters: [
      { memcmp: { offset: 0, bytes: "2" } }, // an asset (Core's key 1, in base58)
      { memcmp: { offset: 34, bytes: z.addr.collection.toBase58() } },
    ],
  });
  const count = new Map<string, number>();
  for (const a of accounts) {
    const k = new PublicKey(a.account.data).toBase58();
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const sizes = [...count.values()].sort((a, b) => b - a);
  const n = accounts.length;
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
export async function allNftTotals(z: Ziran): Promise<NftEarnings[]> {
  const rows: { account: any }[] = await z.acct.nftRecord.all();
  return rows.map(({ account: a }) => {
    const t = a.totals;
    return {
      number: a.number, chapter: a.chapter, paid: BigInt(t.paid.toString()), seats: t.seats,
      proofs: Number(t.proofs.toString()), hashWins: t.hashWins, lotteryWins: t.lotteryWins,
    };
  });
}
