// Readers for one window (113B): the NFTs born in it, and the seats NFTs still hold there
// with what each matched and earns. Used by each character's page, Home's last window and
// your part in a window.
import { utils } from "@coral-xyz/anchor";
import type { PublicKey } from "@solana/web3.js";
import { LOTTERY, type WindowEntry } from "./accounts";
import { matchesOf, seatPay } from "./pay";
import { SEAT_WINDOW_OFFSET } from "./chores";
import { nftRecordsWhere } from "./search";
import { seatOf, type Seat, type Ziran } from "./ziran";

/** Where an NFT record keeps the window and draw it was born in (after the 8-byte
 *  discriminator, the asset, the number and the chapter). */
export const BORN_WINDOW_OFFSET = 45;
export const BORN_DRAW_OFFSET = 49;

const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

/** NFT numbers born in `window` (and, given, its draw `draw`). */
export async function bornIn(z: Ziran, window: number, draw?: number): Promise<number[]> {
  const f: any[] = [{ memcmp: { offset: BORN_WINDOW_OFFSET, bytes: utils.bytes.bs58.encode(u32(window)) } }];
  if (draw !== undefined) f.push({ memcmp: { offset: BORN_DRAW_OFFSET, bytes: utils.bytes.bs58.encode(Buffer.from([draw])) } });
  const rows: { account: any }[] = await nftRecordsWhere(z, f);
  return rows.filter((r) => r.account.window === window && (draw === undefined || r.account.draw === draw)).map((r) => r.account.number as number).sort((a, b) => a - b);
}

/** A seat against its window: how many proofs matched the roll byte, whether it was the
 *  lottery seat, and its pay - as the program's settle works them out. A window whose roll
 *  aged out (115A) pays participation only. */
export function seatResult(s: Seat, e: WindowEntry): { matches: number; won: boolean; pay: bigint } {
  const matches = e.agedOut ? 0 : matchesOf(Array.from(s.bytes).slice(0, s.proofs) as number[], e.rollByte);
  const won = !e.agedOut && e.lottery === LOTTERY.drawn && e.lotteryShard === s.shard && e.lotteryPlace === s.place;
  return { matches, won, pay: seatPay(s.proofs, matches, won ? e.seats : 0, s.maturation, e.nftCount, e.proofs, e.matches) };
}

export interface HeldSeat { number: number; holder: PublicKey; proofs: number; matches: number; pay: bigint; won: boolean; settled: boolean }

/** The seats NFTs still hold for `window`, in NFT order (once its roll is in): an NFT that
 *  has moved on to a later window no longer holds this one. */
export async function heldSeatsIn(z: Ziran, window: number, e: WindowEntry, limit = 500): Promise<HeldSeat[]> {
  if (e.closedSlot === 0 || !e.rollCaptured) return [];
  const rows: { account: any }[] = await nftRecordsWhere(z, [{ memcmp: { offset: SEAT_WINDOW_OFFSET, bytes: utils.bytes.bs58.encode(u32(window)) } }]);
  const seats = rows.filter((r) => r.account.seat.window === window && r.account.seat.proofs > 0).sort((a, b) => a.account.number - b.account.number).slice(0, limit);
  const out: HeldSeat[] = [];
  // Each seat from the record already read - not read again one by one (120D, O-04).
  for (const r of seats) {
    const number = r.account.number as number;
    const s = seatOf(r.account.seat);
    const c = seatResult(s, e);
    out.push({ number, holder: s.holder, proofs: s.proofs, matches: c.matches, pay: c.pay, won: c.won, settled: s.settled });
  }
  return out;
}
