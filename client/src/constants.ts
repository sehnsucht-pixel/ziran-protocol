// The program's fixed numbers the client needs (programs/ziran/src/constants.rs).
import { PublicKey } from "@solana/web3.js";

// The local-test address; the devnet and mainnet addresses are passed in (80C).
export const LOCAL_PROGRAM_ID = new PublicKey("71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW");
/** Devnet's program (121A), written by `deploy/devnet.sh key`; null until then. */
export const DEVNET_PROGRAM_ID: PublicKey | null = new PublicKey("97djy6PSVgdaytXYkN32DyexEp99suB8SJ7dSBTyp3tD"); // devnet-address
export const CORE_PROGRAM_ID = new PublicKey("CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d");

export const DRAWS_PER_WINDOW = 6;
export const SEAT_PROOF_CAP = 50;
/** A proof wins the hash when its byte's first 6 bits are the roll's: 1 in 64 (97E). */
export const HASH_MATCH_BITS = 6;
export const HASH_ODDS = 1 << HASH_MATCH_BITS;
/** The most tickets a draw takes, per NFT slot (97C). */
export const TICKETS_PER_SLOT_CAP = 81;
/** The most bits the retarget climbs after one draw (97B). */
export const RETARGET_MAX_CLIMB = 8;
export const SHARDS = 16;
export const SHARD_RING = 4;
export const NFT_SLOT_BASE = 82;
export const SUPPLY_CEILING_UNITS = 100_000_000n * 1_000_000_000n;
/** What transmuting an NFT burns (116A, 116K): one 81st of a window's reward, in base
 *  units - 233.465941988 ZIRAN. */
export const TRANSMUTE_COST_UNITS = SUPPLY_CEILING_UNITS / 5_288n / 81n;
export const MATURATION_ONE = 1_000_000_000n;
export const PAY_SPLIT_BPS = [6_000n, 3_500n, 500n] as const;
export const NO_WINDOW = 0xffffffff;
/** The chain's pace a window opened before 148 is read at: slots per 1,000 seconds, 400 ms a
 *  slot (the program's `LEGACY_PACE`, 148A). */
export const LEGACY_PACE = 2_500;
/** Slots whose block hashes the chain keeps (SlotHashes): a roll not captured within them ages
 *  out (115A). */
export const SLOT_HASHES_KEPT = 512;

// The seat difficulty, the ticket floor and the draw ring differ by kind of build (test,
// play, production); the client reads them from the genesis record (Ziran.load).
