// Your part in one window (110B, 110G): your NFTs' seats there, from the seat each still holds
// or, once it has moved on to a later window, its pay record - one lookup per NFT, for up to
// MAX_LOOKED. Past that, what your record on You says was paid for the window.
import { PublicKey, type Keypair } from "@solana/web3.js";
import { heldSeatCheck, type Ziran } from "../../client/src";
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

export async function myPart(z: Ziran, wallet: Keypair, window: number): Promise<MyPart> {
  const held = await heldNfts(z, wallet.publicKey);
  const e = await z.entry(window);
  const seats: MyWindowSeat[] = [];
  const look = held.slice(0, MAX_LOOKED);
  for (const n of look) {
    const s = await z.seat(n.number);
    // A seat - or pay - from before you bought it is its seller's, not yours.
    const yours = s.holder.equals(wallet.publicKey);
    if (yours && s.window === window && s.proofs > 0 && e.rollCaptured) {
      const c = heldSeatCheck(n.number, s, e);
      seats.push({ number: n.number, window, proofs: s.proofs, matches: c.matches, lottery: c.won, pay: c.pay, settled: s.settled });
      continue;
    }
    if (yours && s.window === window && s.proofs > 0) {
      seats.push({ number: n.number, window, proofs: s.proofs, matches: 0, lottery: false, pay: 0n, settled: false });
      continue;
    }
    // Moved on (or never mined it): its pay record for the window, if any.
    const h = await z.payHistory(n.number, { want: 3, scan: 10 });
    const p = h.payments.find((x) => x.window === window);
    if (p && p.proofs > 0 && new PublicKey(p.holder).equals(wallet.publicKey)) seats.push({ number: n.number, window, proofs: p.proofs, matches: p.matches, lottery: p.lottery, pay: p.paid, settled: true });
  }
  const recordPaid = cached(cacheKey(z, wallet.publicKey.toBase58()))?.perWindow[String(window)];
  // Pay only ever goes to the wallet that mined the seat, so pay in your record counts too
  // (an NFT since sold, or past the first MAX_LOOKED).
  const helped = helpedReveal(window, seats).helped || (!!recordPaid && BigInt(recordPaid) > 0n);
  return { window, seats, held: held.length, looked: look.length, recordPaid, helped };
}
