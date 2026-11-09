// A seat's pay (85C-85E, 120J), exactly as rewards.rs works it out.
import { HASH_MATCH_BITS, MATURATION_ONE, PAY_SPLIT_BPS, SEAT_PROOF_CAP, SUPPLY_CEILING_UNITS } from "./constants";

/** Whether a proof's byte wins the hash: its first 6 bits are the roll byte's (97E) - the
 *  program's `rewards::is_match`. */
export const isMatch = (byte: number, rollByte: number): boolean => ((byte ^ rollByte) & 0xff) >> (8 - HASH_MATCH_BITS) === 0;

/** How many of a seat's proofs win the hash - the program's `rewards::matches`. */
export const matchesOf = (bytes: number[], rollByte: number): number => bytes.filter((b) => isMatch(b, rollByte)).length;
import { TOTAL_CHARACTERS } from "./text";

/** The window's hash-win pool (120J): 60% ÷ 50 of the budget for every proof its seats put
 *  in - the program's `rewards::hash_pool`. */
export function hashPool(windowProofs: number, nfts: number): bigint {
  if (nfts === 0) return 0n;
  return (SUPPLY_CEILING_UNITS * PAY_SPLIT_BPS[0] * BigInt(windowProofs)) / (BigInt(TOTAL_CHARACTERS) * 10_000n * BigInt(SEAT_PROOF_CAP) * BigInt(nfts));
}

/** A seat's pay - the program's `rewards::seat_pay` (120J): participation and the lottery as
 *  before, and its matches' share of the window's hash pool (`windowProofs`, `windowMatches`:
 *  the window's, all seats). */
export function seatPay(proofs: number, matches: number, lotterySeats: number, maturation: bigint, nfts: number, windowProofs: number, windowMatches: number): bigint {
  if (proofs === 0 || nfts === 0) return 0n;
  const [, part, lot] = PAY_SPLIT_BPS;
  const p = BigInt(proofs);
  const mat = maturation < MATURATION_ONE ? maturation : MATURATION_ONE;
  const weighted = part * p + lot * BigInt(lotterySeats) * p;
  const num = SUPPLY_CEILING_UNITS * mat * weighted;
  const den = BigInt(TOTAL_CHARACTERS) * MATURATION_ONE * 10_000n * BigInt(SEAT_PROOF_CAP) * BigInt(nfts);
  const m = Math.min(matches, windowMatches);
  const hash = m === 0 ? 0n : (hashPool(windowProofs, nfts) * BigInt(m) * mat) / (BigInt(windowMatches) * MATURATION_ONE);
  return num / den + hash;
}

/** A payment cut to fit under the 100M ceiling, counted over the protocol's life (120J). */
export function withinCeiling(pay: bigint, minted: bigint): bigint {
  const room = SUPPLY_CEILING_UNITS - minted;
  return pay < room ? pay : room > 0n ? room : 0n;
}
