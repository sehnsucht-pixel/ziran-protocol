// Your part in one window (110B, 110G): your NFTs' seats there, from the seat each still holds
// or, once it has moved on to a later window, its pay record - one lookup per NFT, for up to
// MAX_LOOKED. Past that, what your record on You says was paid for the window.
import { PublicKey } from "@solana/web3.js";
import { TX_GAP_MS, seatResult, type Ziran } from "../../client/src";
import { heldNfts } from "./chain";
import { cacheKey, cached } from "./historycache";
import { helpedReveal, type MySeat } from "./collect";

export const MAX_LOOKED = 10;

export interface MyWindowSeat extends MySeat { matches: number; lottery: boolean; pay: bigint; settled: boolean }
export interface MyPart {
  window: number;
  seats: MyWindowSeat[];
  /** NFTs you hold, and how many were looked at. */
  held: number;
  looked: number;
  /** ZIRAN paid for this window by your record on You (base units as text), if it's kept. */
  recordPaid?: string;
  helped: boolean;
}

/** Pay records already found, by NFT and window: a paid seat never changes (114F). */
const paidSeen = new Map<string, MyWindowSeat | null>();

export async function myPart(z: Ziran, wallet: { publicKey: PublicKey }, window: number): Promise<MyPart> {
  const held = await heldNfts(z, wallet.publicKey);
  const e = await z.entry(window);
  const seats: MyWindowSeat[] = [];
  const look = held.slice(0, MAX_LOOKED);
  // Their seats in one read (114F).
  const recs: any[] = look.length ? await z.acct.nftRecord.fetchMultiple(look.map((n) => z.addr.nftRecord(n.number))) : [];
  let lookedUp = 0;
  for (const [i, n] of look.entries()) {
    if (!recs[i]) continue;
    const r = recs[i].seat;
    const s = { window: r.window, holder: r.holder as PublicKey, proofs: r.proofs, nextCounter: BigInt(r.nextCounter.toString()), bytes: r.bytes, maturation: BigInt(r.maturation.toString()), shard: r.shard, place: r.place, settled: r.settled };
    // A seat - or pay - from before you bought it is its seller's, not yours.
    const yours = s.holder.equals(wallet.publicKey);
    if (yours && s.window === window && s.proofs > 0 && e.rollCaptured) {
      const c = seatResult(s, e);
      seats.push({ number: n.number, window, proofs: s.proofs, matches: c.matches, lottery: c.won, pay: c.pay, settled: s.settled });
      continue;
    }
    if (yours && s.window === window && s.proofs > 0) {
      seats.push({ number: n.number, window, proofs: s.proofs, matches: 0, lottery: false, pay: 0n, settled: false });
      continue;
    }
    // Moved on (or never mined it): its pay record for the window, if any - looked up once
    // per NFT and window, then remembered (a paid seat doesn't change).
    const key = `${n.number}:${window}:${wallet.publicKey.toBase58()}`;
    if (!paidSeen.has(key)) {
      // 165D: one NFT's lookup at a time, paced like the pages within one.
      if (lookedUp++ > 0) await new Promise((r) => setTimeout(r, TX_GAP_MS));
      const h = await z.payHistory(n.number, { want: 3, scan: 10 });
      const p = h.payments.find((x) => x.window === window);
      paidSeen.set(key, p && p.proofs > 0 && new PublicKey(p.holder).equals(wallet.publicKey) ? { number: n.number, window, proofs: p.proofs, matches: p.matches, lottery: p.lottery, pay: p.paid, settled: true } : null);
    }
    const found = paidSeen.get(key);
    if (found) seats.push(found);
  }
  const recordPaid = cached(cacheKey(z, wallet.publicKey.toBase58()))?.perWindow[String(window)];
  // Pay only ever goes to the wallet that mined the seat, so pay in your record counts too
  // (an NFT since sold, or past the first MAX_LOOKED).
  const helped = helpedReveal(window, seats).helped || (!!recordPaid && BigInt(recordPaid) > 0n);
  return { window, seats, held: held.length, looked: look.length, recordPaid, helped };
}
