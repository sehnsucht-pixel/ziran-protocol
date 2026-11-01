//! Protocol-wide constants for ziran-mining.
//!
//! Every value here traces back to ARCHITECTURE.md. Nothing in this file should be
//! changed without updating that document first — these are meant to be the
//! immutable, "deploy once, no admin keys" governance-immutables referenced there.

#[cfg(all(feature = "test-timing", feature = "sim-timing"))]
compile_error!("choose one timing: `test-timing` or `sim-timing`, not both");

/// Total ZIRAN characters to be revealed (Wang Bi edition, 81 chapters). ARCHITECTURE.md §3.
pub const TOTAL_CHARACTERS: u32 = 5_288;

/// Total chapters. ARCHITECTURE.md §3.
pub const TOTAL_CHAPTERS: u16 = 81;

/// Maximum number of wallets that can ever be blessed. ARCHITECTURE.md §1.5.
/// Equals the sum over every window of its blessing slots (`82 - chapter` each) -
/// verified by the unit test in timing.rs. With unused slots lost forever, this is a
/// ceiling that is only reached if every window's slots fill.
pub const MAX_BLESSED_WALLETS: u32 = 215_859;

/// Blessing cost: 0.1 SOL, immutable, one-time per wallet. ARCHITECTURE.md §1.5.
pub const BLESSING_COST_LAMPORTS: u64 = 100_000_000;

/// Reward split in basis points: treasury 10%, hash winners 54%, participation 31.5%,
/// lottery 4.5% (ARCHITECTURE.md §1.6). Recorded in the genesis record; rewards.rs
/// pays exactly this (unit-tested in genesis_record.rs).
pub const REWARD_SPLIT_BPS: [u16; 4] = [1_000, 5_400, 3_150, 450];

/// Mining odds: a transaction matches when its outcome nibble equals the character's
/// hex nibble - 1 in 16 (ARCHITECTURE.md §1.3).
pub const MINING_ODDS_DENOMINATOR: u8 = 16;

/// The most of a wallet's transactions that count in one window (46B, 49A; dev 2026-10-16):
/// the first 50 the keepers confirm - in practice its first 50 by slot, as the indexers
/// report them in that order. At 1 in 16 a transaction, 50 give a 96% chance of a hash
/// win, and a wallet wins at most once a window; past that, a transaction is worth almost
/// nothing to the miner and only costs the operators. The same on every build; recorded
/// in the genesis record.
pub const MAX_ATTEMPTS_PER_WINDOW: u32 = 50;

/// The Eternal Journey burns stop once supply reaches 10M ZIRAN (base units; step 4e
/// uses it). Recorded in the genesis record now. Test builds use 1,000 ZIRAN: a local
/// test chain mints only a few windows' rewards, far below 10M, so with the real floor
/// no burn could ever be exercised there (the real floor is unit-tested).
#[cfg(not(feature = "test-timing"))]
pub const BURN_FLOOR_UNITS: u64 = 10_000_000 * 1_000_000_000;
#[cfg(feature = "test-timing")]
pub const BURN_FLOOR_UNITS: u64 = 1_000 * 1_000_000_000;

/// SHA-256 of data/chapters.json's `full_text` (UTF-8, 5,288 characters) - the Wang Bi
/// text this protocol reveals. Checked against the file by a unit test.
pub const CHAPTER_TEXT_SHA256: [u8; 32] = [
    0x3c, 0x1d, 0x63, 0xa8, 0x67, 0xb8, 0x8e, 0x50, 0x08, 0x61, 0x1b, 0xac, 0x67, 0xdd, 0x4a, 0x3b,
    0xc3, 0xbe, 0xfc, 0xd4, 0x34, 0x8c, 0x14, 0xec, 0x14, 0xda, 0x5d, 0xc1, 0x2e, 0x1f, 0x43, 0x77,
];

/// Flat reward per character, expressed as an exact fraction to avoid rounding drift
/// across 5,288 payouts (18,910.741301059003 ZIRAN/character = 12,500,000 / 661).
/// ARCHITECTURE.md §1.1.
///
/// Implemented in base units by rewards.rs::reward_for_character (ZIRAN_DECIMALS = 9).
pub const REWARD_NUMERATOR: u128 = 12_500_000;
pub const REWARD_DENOMINATOR: u128 = 661;

/// How the outcome of every attempt in a window is decided (decisions KKKKK-MMMMM,
/// dev 2026-09-27; replaces the per-transaction delay of decision O):
///
/// 1. The window closes at `closed_at_slot`. Keepers may report its facts (only
///    transactions that landed while it was open) until the **reporting deadline**,
///    `closed_at_slot + FACT_REPORTING_GRACE_SLOTS`. After it, no vote of any kind is
///    accepted for the window - so every fact is locked in, and no half-voted fact can
///    be completed, before anything about the roll exists.
/// 2. The window's **outcome roll** is SHA-256 of the hashes of the first
///    OUTCOME_ROLL_SLOTS produced slots after the deadline (skipped slots have no hash
///    and are passed over). Those blocks don't exist when any transaction is signed or
///    any fact is voted, so outcomes can't be ground offline or picked by a committee.
///    The target slot is fixed by the program, so nobody chooses when the roll happens.
/// 3. Each fact's outcome = SHA-256(tx_signature ‖ roll): its last nibble against the
///    window's character (1/16 odds, unchanged).
///
/// About 30 minutes (dev, LLLLL): 4,500 slots at ~400 ms. Slots are used rather than
/// seconds so the roll's position is exact.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const FACT_REPORTING_GRACE_SLOTS: u64 = 4_500;
#[cfg(feature = "test-timing")]
pub const FACT_REPORTING_GRACE_SLOTS: u64 = 15;
#[cfg(feature = "sim-timing")]
pub const FACT_REPORTING_GRACE_SLOTS: u64 = 4_500 / 10;

/// 67D: how long after a window's outcome roll is captured its winners can be proven
/// (`prove_wins`), before the window can be finalized and paid. The same length as the
/// reporting deadline: about 30 minutes in production.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const PROOF_GRACE_SLOTS: u64 = 4_500;
#[cfg(feature = "test-timing")]
pub const PROOF_GRACE_SLOTS: u64 = 15;
#[cfg(feature = "sim-timing")]
pub const PROOF_GRACE_SLOTS: u64 = 4_500 / 10;

/// 72A-72B (dev 2026-10-31, 71E): in a window confirmed by wallet tallies, the reporting
/// deadline and the proof time grow with the wallets blessed when it closes - every blessed
/// wallet may need a tally voted, and about a quarter of active wallets a win proven.
/// Reporting: FACT_REPORTING_GRACE_SLOTS plus TALLY_GRACE_PER_WALLET_NUM/DEN slots per
/// blessed wallet, at most TALLY_GRACE_CAP_SLOTS. Proofs: PROOF_GRACE_SLOTS plus a quarter of
/// the reporting deadline's growth, at most TALLY_PROOF_CAP_SLOTS. Production: 1 slot (0.4 s)
/// a wallet, capped at 2 hours (reached at 13,500 wallets); proofs capped at 45 minutes
/// (reached at 9,000) - 2 h + the roll + 45 min ends inside the 3 hours before the next
/// window's tallies are due. The test build stays flat at 6 s (71B, 72F); the 10x build is
/// production / 10. Windows confirmed per transaction keep the flat deadlines (72E).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const TALLY_GRACE_PER_WALLET_NUM: u64 = 1;
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const TALLY_GRACE_PER_WALLET_DEN: u64 = 1;
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const TALLY_GRACE_CAP_SLOTS: u64 = 18_000;
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const TALLY_PROOF_CAP_SLOTS: u64 = 6_750;
#[cfg(feature = "test-timing")]
pub const TALLY_GRACE_PER_WALLET_NUM: u64 = 0;
#[cfg(feature = "test-timing")]
pub const TALLY_GRACE_PER_WALLET_DEN: u64 = 1;
#[cfg(feature = "test-timing")]
pub const TALLY_GRACE_CAP_SLOTS: u64 = 15;
#[cfg(feature = "test-timing")]
pub const TALLY_PROOF_CAP_SLOTS: u64 = 15;
#[cfg(feature = "sim-timing")]
pub const TALLY_GRACE_PER_WALLET_NUM: u64 = 1;
#[cfg(feature = "sim-timing")]
pub const TALLY_GRACE_PER_WALLET_DEN: u64 = 10;
#[cfg(feature = "sim-timing")]
pub const TALLY_GRACE_CAP_SLOTS: u64 = 18_000 / 10;
#[cfg(feature = "sim-timing")]
pub const TALLY_PROOF_CAP_SLOTS: u64 = 6_750 / 10;
/// The proof time grows by 1 slot for every this many slots the reporting deadline grew (72B).
pub const TALLY_PROOF_GROWTH_DIVISOR: u64 = 4;

/// 67F: a practice-chain build (a test timing) keeps the per-transaction way next to the
/// per-wallet one; a devnet or mainnet build has only the per-wallet way.
pub const PRACTICE_BUILD: bool = cfg!(any(feature = "test-timing", feature = "sim-timing"));

/// Produced slots mixed into a window's outcome roll (dev, MMMMM). Each block producer
/// gets 4 slots in a row, so 32 slots span about 8 producers.
pub const OUTCOME_ROLL_SLOTS: usize = 32;

/// Keeper consensus threshold numerator/denominator (2/3). ARCHITECTURE.md §1.2/§1.3.
pub const KEEPER_CONSENSUS_NUMERATOR: u64 = 2;
pub const KEEPER_CONSENSUS_DENOMINATOR: u64 = 3;

/// The fewest active keepers with which Genesis can start or a new window can open
/// (decision 13G, dev 2026-10-06). Below this, 2/3 of the keepers is one operator's
/// say. Also the smallest rotation governance can set.
pub const MIN_ACTIVE_KEEPERS: u32 = 3;

/// How long an accusation against an indexer stays open (decision 15E): it can be
/// voted on in the window it was opened in and the two after. Not decided by then, it
/// lapses and nothing happens to anyone.
pub const ACCUSATION_OPEN_WINDOWS: u64 = 2;

/// False facts (28C, 36A-36I). The bond a challenger puts up (36B): returned if the
/// challenge is upheld, forfeit to the treasury's pending SOL if it isn't.
pub const CHALLENGE_BOND_LAMPORTS: u64 = 50_000_000;
/// A challenge can be voted on in the window it was opened in and the two after, as an
/// accusation against an indexer can.
pub const CHALLENGE_OPEN_WINDOWS: u64 = 2;
/// The fewest keepers that may judge a challenge (the duty list less the keepers who
/// vouched). With fewer, a challenge is refused: one or two keepers must never be able
/// to take the others' stakes.
pub const MIN_JURY: u32 = 3;
/// How long a fact's record stands after its window's scheduled end before it can be
/// closed - the time anyone has to challenge it: one window's length.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const FACT_CHALLENGE_SECS: i64 = 3 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const FACT_CHALLENGE_SECS: i64 = 45;
#[cfg(feature = "sim-timing")]
pub const FACT_CHALLENGE_SECS: i64 = 3 * 60 * 60 / 10;

/// Maximum keeper votes stored on one fact: the largest keeper rotation (governable
/// 3-11, ARCHITECTURE.md §1.9). With rotation (step 3b) only a window's rotation
/// keepers vote. Until then consensus is 2/3 of all active keepers, which fits here
/// for up to 16 active keepers.
pub const MAX_FACT_VOTES: usize = 11;

// ---------------------------------------------------------------------------------
// Window timing (ARCHITECTURE.md §1.8). All durations are in seconds, measured
// against Solana's on-chain clock timestamp (Clock::unix_timestamp), not slots.
//
// The `sim-timing` feature (step 5f-i, decisions XXXXXXX-ZZZZZZZ) runs every duration
// exactly 10x faster (production / 10) for long simulation runs on a practice chain;
// everything that isn't time stays at its production value. Like `test-timing` it
// must never be deployed: the genesis record marks both as not production builds.
//
// The `test-timing` cargo feature swaps in short durations so the local-validator
// test suite can run whole windows in about a minute instead of 3 hours. It exists
// ONLY for `anchor test -- --features test-timing`. A build with it must never be
// deployed to devnet or mainnet: `initialize` logs a loud warning and records the
// durations it was built with in ProtocolConfig, so any deployment's timing is
// publicly visible on-chain.
// ---------------------------------------------------------------------------------

/// One mining window per character: 3 hours.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const WINDOW_DURATION_SECS: i64 = 3 * 60 * 60;
/// Meditation between chapters: 12 hours (4 windows), no mining and no blessing.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const MEDITATION_DURATION_SECS: i64 = 12 * 60 * 60;
/// Pre-Genesis -> Genesis countdown: 8 windows (24 hours).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const GENESIS_COUNTDOWN_SECS: i64 = 8 * WINDOW_DURATION_SECS;

#[cfg(feature = "test-timing")]
pub const WINDOW_DURATION_SECS: i64 = 60;
#[cfg(feature = "sim-timing")]
pub const WINDOW_DURATION_SECS: i64 = 3 * 60 * 60 / 10;
#[cfg(feature = "test-timing")]
pub const MEDITATION_DURATION_SECS: i64 = 30;
#[cfg(feature = "sim-timing")]
pub const MEDITATION_DURATION_SECS: i64 = 12 * 60 * 60 / 10;
#[cfg(feature = "test-timing")]
pub const GENESIS_COUNTDOWN_SECS: i64 = 8;
#[cfg(feature = "sim-timing")]
pub const GENESIS_COUNTDOWN_SECS: i64 = 8 * WINDOW_DURATION_SECS;

// ---------------------------------------------------------------------------------
// Maturation & acceleration (ARCHITECTURE.md §1.7).
// ---------------------------------------------------------------------------------

/// Fixed-point 100% for maturation: 1e9 = 100% (so 1 unit = 0.0000001%). Integer
/// math only - no floats anywhere in consensus-critical code.
pub const MATURATION_ONE: u64 = 1_000_000_000;
/// Every blessed wallet starts at 50%.
pub const MATURATION_START: u64 = MATURATION_ONE / 2;
/// Each acceleration adds 5% instantly.
pub const ACCELERATION_BONUS: u64 = MATURATION_ONE / 20;
/// At most 7 accelerations per wallet (dev, 2026-10-14, 40A: was 8). Seven boosts as
/// fast as the cooldown allows (days 0, 3 ... 18) leave a wallet at 97.86% on day 18,
/// and time alone fills the rest by day 21 - the day an 8th boost would have reached.
/// An 8th only ever took SOL for maturation time was about to give anyway.
pub const MAX_ACCELERATIONS: u8 = 7;
/// First acceleration costs 0.1 SOL; each one after costs 1.5x the last (dev,
/// 2026-10-14, 40A: was 0.01 SOL doubling): 0.1, 0.15, 0.225, 0.3375, 0.50625,
/// 0.759375, 1.1390625 SOL - about 3.217 SOL for all 7. Every step is a whole number
/// of lamports (100,000,000 divides by 2^7), so nothing is rounded.
pub const ACCELERATION_BASE_COST_LAMPORTS: u64 = 100_000_000;
/// Each acceleration costs (numerator / denominator) times the one before: 3/2 = 1.5x.
/// Recorded in the genesis record (40B) so the whole ladder can be checked on-chain.
pub const ACCELERATION_COST_STEP_NUMERATOR: u64 = 3;
pub const ACCELERATION_COST_STEP_DENOMINATOR: u64 = 2;

/// Natural maturation: 50% -> 100% linearly over exactly 70 days (dev, 2026-09-22:
/// exactly 50%/70 days, not the docs' rounded 0.714%/day, which only reaches 99.98%).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const MATURATION_PERIOD_SECS: i64 = 70 * 24 * 60 * 60;
/// Wait between accelerations: 3 days (24 windows). None before the first one.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const ACCELERATION_COOLDOWN_SECS: i64 = 3 * 24 * 60 * 60;

#[cfg(feature = "test-timing")]
pub const MATURATION_PERIOD_SECS: i64 = 30;
#[cfg(feature = "sim-timing")]
pub const MATURATION_PERIOD_SECS: i64 = 70 * 24 * 60 * 60 / 10;
#[cfg(feature = "test-timing")]
pub const ACCELERATION_COOLDOWN_SECS: i64 = 4;
#[cfg(feature = "sim-timing")]
pub const ACCELERATION_COOLDOWN_SECS: i64 = 3 * 24 * 60 * 60 / 10;

// ---------------------------------------------------------------------------------
// ZIRAN token & reward settlement (ARCHITECTURE.md §1.1, §1.6).
// ---------------------------------------------------------------------------------

/// ZIRAN decimals: 9, the Solana standard (dev, 2026-09-22).
pub const ZIRAN_DECIMALS: u8 = 9;
/// Total ZIRAN that will ever exist: 100,000,000 ZIRAN in base units. Enforced on every
/// mint; the mint authority is destroyed once all 5,288 windows are settled.
pub const ZIRAN_TOTAL_SUPPLY_UNITS: u64 = 100_000_000 * 1_000_000_000;


/// The lottery is drawn from the hash of the first produced slot at least this many
/// slots after `finalize_window` - unknowable when finalization happens, so no one
/// can pick a finalization moment that favours a particular participant (the same
/// anti-grinding principle as mining, ARCHITECTURE.md §1.3).
pub const LOTTERY_DELAY_SLOTS: u64 = 32;

// ---------------------------------------------------------------------------------
// Keeper rotation (ARCHITECTURE.md §1.9, decisions B-D, K).
// ---------------------------------------------------------------------------------

/// Keepers on duty per window at launch. Governable 3-11 (step 4d-i-b): the live
/// value is `ProtocolConfig::rotation_size`, changed only through ziran-governance.
pub const DEFAULT_ROTATION_SIZE: u8 = 7;
pub const MIN_ROTATION_SIZE: u8 = 3;
/// Also the size of every rotation array and a fact's vote list (MAX_FACT_VOTES).
pub const MAX_ROTATION_SIZE: u8 = 11;
const _: () = assert!(MAX_ROTATION_SIZE as usize == MAX_FACT_VOTES);

/// A window's rotation is drawn from the hash of the first produced slot at least
/// this many slots after the window opens - unknowable when it opens (decision C).
pub const ROTATION_DELAY_SLOTS: u64 = 32;

/// If the keepers on duty haven't opened/closed a window this long after it was due,
/// any active, staked keeper may (decision D).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const LIVENESS_FALLBACK_SECS: i64 = 30 * 60;
#[cfg(feature = "test-timing")]
pub const LIVENESS_FALLBACK_SECS: i64 = 8;
#[cfg(feature = "sim-timing")]
pub const LIVENESS_FALLBACK_SECS: i64 = 30 * 60 / 10;

// ---------------------------------------------------------------------------------
// Emergency pause (ARCHITECTURE.md §1.9 decision J).
// ---------------------------------------------------------------------------------

/// A window's record is retired - closed, its deposit returned - once this many newer
/// windows have opened and it is settled with every fact closed (decision 33B, dev
/// 2026-10-11): 56 windows, 7 days. Windows, not time, on every build. Nothing in the
/// protocol reads a window that old; the site keeps its own history of each one.
pub const WINDOW_RETENTION_WINDOWS: u64 = 56;

/// 39U (D1): no wind-down, by any of the three ways in, for this long after Genesis
/// starts (nor before it). The same 12 months as ziran-governance's emergency lane.
#[cfg(not(feature = "sim-timing"))]
pub const FIRST_YEAR_SECS: i64 = 365 * 24 * 60 * 60;
#[cfg(feature = "sim-timing")]
pub const FIRST_YEAR_SECS: i64 = 365 * 24 * 60 * 60 / 10;

/// A pause that hasn't been lifted after this long is "expired": anyone can then start
/// the emergency wind-down - after the first 12 months (39U); in them it just continues
/// until the keepers resume. 14 days (dev,
/// 2026-09-26, decision EEEE; was 7) so a public bug fix - a 7-day vote plus a 2-day
/// timelock - can land before the pause runs out.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const PAUSE_MAX_SECS: i64 = 14 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const PAUSE_MAX_SECS: i64 = 20;
#[cfg(feature = "sim-timing")]
pub const PAUSE_MAX_SECS: i64 = 14 * 24 * 60 * 60 / 10;

/// 39K: a round of pause, resume or wind-down signals lasts at most this long from its
/// first signal; after that the signals no longer count and a new round starts. 1 day:
/// the watcher signals within minutes; seats recycled to keep old signals counting take
/// 14 days of seasoning each.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const SIGNAL_ROUND_SECS: i64 = 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const SIGNAL_ROUND_SECS: i64 = 60;
#[cfg(feature = "sim-timing")]
pub const SIGNAL_ROUND_SECS: i64 = 24 * 60 * 60 / 10;

/// 39L: a challenge or an accusation not decided this long after it was opened has
/// lapsed, even if no new windows open (a pause, a wind-down). 24 hours: longer than the
/// three windows it normally has, across a 12-hour meditation too. (15 minutes in test
/// builds, longer than any challenge in the suite takes to decide.)
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const JUDGING_MAX_SECS: i64 = 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const JUDGING_MAX_SECS: i64 = 15 * 60;
#[cfg(feature = "sim-timing")]
pub const JUDGING_MAX_SECS: i64 = 24 * 60 * 60 / 10;

/// 39N: an indexer's report can be accused only if it is about the newest window or one of
/// the two before it.
pub const ACCUSE_WITHIN_WINDOWS: u64 = 2;

#[cfg(all(test, feature = "sim-timing"))]
mod sim_timing_values {
    use super::*;
    // Step 5f-i (XXXXXXX): every duration is exactly production / 10; what isn't time
    // stays at its production value.
    #[test]
    fn durations_are_production_over_ten() {
        assert_eq!(WINDOW_DURATION_SECS, 3 * 3600 / 10); // 18 minutes
        assert_eq!(MEDITATION_DURATION_SECS, 12 * 3600 / 10);
        assert_eq!(GENESIS_COUNTDOWN_SECS, 24 * 3600 / 10);
        assert_eq!(MATURATION_PERIOD_SECS, 70 * 86_400 / 10); // 7 days
        assert_eq!(ACCELERATION_COOLDOWN_SECS, 3 * 86_400 / 10);
        assert_eq!(LIVENESS_FALLBACK_SECS, 30 * 60 / 10);
        assert_eq!(PAUSE_MAX_SECS, 14 * 86_400 / 10);
        assert_eq!(SIGNAL_ROUND_SECS, 86_400 / 10);
        assert_eq!(JUDGING_MAX_SECS, 86_400 / 10);
        assert_eq!(FACT_REPORTING_GRACE_SLOTS, 4_500 / 10);
        assert_eq!(PROOF_GRACE_SLOTS, 4_500 / 10);
        assert_eq!(TALLY_GRACE_CAP_SLOTS, 18_000 / 10);
        assert_eq!(TALLY_PROOF_CAP_SLOTS, 6_750 / 10);
    }
    #[test]
    fn what_is_not_time_stays_production() {
        assert_eq!(BURN_FLOOR_UNITS, 10_000_000 * 1_000_000_000);
        assert_eq!(OUTCOME_ROLL_SLOTS, 32);
    }
}
