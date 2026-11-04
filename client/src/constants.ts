// The program's fixed numbers the client needs (programs/ziran/src/constants.rs).
import { PublicKey } from "@solana/web3.js";

// The local-test address; the devnet and mainnet addresses are passed in (80C).
export const LOCAL_PROGRAM_ID = new PublicKey("71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW");
export const CORE_PROGRAM_ID = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

export const DRAWS_PER_WINDOW = 6;
export const SEAT_PROOF_CAP = 50;
export const HASH_ODDS = 256;
export const SHARDS = 16;
export const SHARD_RING = 4;
export const NFT_SLOT_BASE = 82;
export const SUPPLY_CEILING_UNITS = 100_000_000n * 1_000_000_000n;
export const MATURATION_ONE = 1_000_000_000n;
export const PAY_SPLIT_BPS = [6_000n, 3_500n, 500n] as const;
export const NO_WINDOW = 0xffffffff;

/** Ring size of the draw records: 48 in production, 8 in a test build (83H). */
export function drawRing(testBuild: boolean): number {
  return testBuild ? 8 : 48;
}

/** Leading bits a seat proof must match (84A, 87A): 24 in production, 8 in a test build. */
export function seatBits(testBuild: boolean): number {
  return testBuild ? 8 : 24;
}

/** The ticket difficulty floor (83I). */
export function ticketFloor(testBuild: boolean): number {
  return testBuild ? 1 : 8;
}
