// A seat's pay (85C-85E), exactly as rewards.rs works it out.
import { HASH_MATCH_BITS, HASH_ODDS, MATURATION_ONE, PAY_SPLIT_BPS, SEAT_PROOF_CAP, SUPPLY_CEILING_UNITS } from "./constants";

/** Whether a proof's byte wins the hash: its first 6 bits are the roll byte's (97E) - the
 *  program's `rewards::is_match`. */
export const isMatch = (byte: number, rollByte: number): boolean => ((byte ^ rollByte) & 0xff) >> (8 - HASH_MATCH_BITS) === 0;

/** How many of a seat's proofs win the hash - the program's `rewards::matches`. */
export const matchesOf = (bytes: number[], rollByte: number): number => bytes.filter((b) => isMatch(b, rollByte)).length;
import { TOTAL_CHARACTERS } from "./text";

export function seatPay(proofs: number, matches: number, lotterySeats: number, maturation: bigint, nfts: number): bigint {
  if (proofs === 0 || nfts === 0) return 0n;
  const [hash, part, lot] = PAY_SPLIT_BPS;
  const p = BigInt(proofs);
  const m = maturation < MATURATION_ONE ? maturation : MATURATION_ONE;
  const weighted = part * p + hash * BigInt(HASH_ODDS) * BigInt(matches) + lot * BigInt(lotterySeats) * p;
  const num = SUPPLY_CEILING_UNITS * m * weighted;
  const den = BigInt(TOTAL_CHARACTERS) * MATURATION_ONE * 10_000n * BigInt(SEAT_PROOF_CAP) * BigInt(nfts);
  return num / den;
}

export function withinCeiling(pay: bigint, supply: bigint): bigint {
  const room = SUPPLY_CEILING_UNITS - supply;
  return pay < room ? pay : room > 0n ? room : 0n;
}
