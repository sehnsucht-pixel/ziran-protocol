// 168A: which of a wallet's tickets can be closed now, their rent going back to whoever paid
// it - the program's own rules for close_ticket, read the same way the site reads them: a
// ticket whose draw record has moved on to a later draw (expired, 83H); a losing ticket once
// its draw's roll is in; a win the wallet can no longer mint (one a window, 147A-147B).
import { PublicKey } from "@solana/web3.js";
import { mayMintIn } from "./accounts";
import { DRAWS_PER_WINDOW } from "./constants";
import { isWinner } from "./puzzles";

export interface TicketLike {
  publicKey: PublicKey;
  account: { owner: PublicKey; payer?: PublicKey; draw: { toString(): string }; position: number; number: number };
}
export interface DrawRecordLike {
  draw: { toString(): string };
  rollCaptured: boolean;
  roll: Uint8Array | number[];
  tickets: number;
  winners: number;
}

export type TicketFate = "expired" | "lost" | "lapsed" | "won" | "waiting" | "unknown";

/** What a ticket is now, given its draw record (null if it couldn't be read) and its
 *  wallet's last mint window. */
export function ticketFate(t: TicketLike, rec: DrawRecordLike | null, lastMint: number | null): TicketFate {
  if (!rec) return "unknown";
  if (rec.draw.toString() !== t.account.draw.toString()) return "expired";
  if (!rec.rollCaptured) return "waiting";
  if (!isWinner(rec.roll, rec.tickets, rec.winners, t.account.number)) return "lost";
  const window = Math.floor(Number(t.account.draw.toString()) / DRAWS_PER_WINDOW);
  return mayMintIn(lastMint, window) ? "won" : "lapsed";
}

/** Whether a ticket of this fate can be closed now. */
export const closable = (f: TicketFate): boolean => f === "expired" || f === "lost" || f === "lapsed";
