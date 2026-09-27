//! Protocol-wide constants for tao-mining.
//!
//! Every value here traces back to ARCHITECTURE.md. Nothing in this file should be
//! changed without updating that document first — these are meant to be the
//! immutable, "deploy once, no admin keys" governance-immutables referenced there.

/// Total TAO characters to be revealed (Wang Bi edition, 81 chapters). ARCHITECTURE.md §3.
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

/// The Eternal Journey burns stop once supply reaches 10M TAO (base units; step 4e
/// uses it). Recorded in the genesis record now. Test builds use 1,000 TAO: a local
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
/// across 5,288 payouts (18,910.741301059003 TAO/character = 12,500,000 / 661).
/// ARCHITECTURE.md §1.1.
///
/// Implemented in base units by rewards.rs::reward_for_character (TAO_DECIMALS = 9).
pub const REWARD_NUMERATOR: u128 = 12_500_000;
pub const REWARD_DENOMINATOR: u128 = 661;

/// Slots between a transaction landing and the slot whose hash decides its outcome.
/// The outcome hash binds to the hash of the first produced slot at or after
/// `landing_slot + RESOLUTION_DELAY_SLOTS` (skipped slots have no hash - see
/// instructions/resolve_outcome.rs::find_outcome_slot), which does not exist at
/// signing time and therefore cannot be ground offline. ARCHITECTURE.md §1.3.
///
/// A fact's FIRST keeper vote must also arrive before that slot (submit_fact), so a
/// fact is always committed before its outcome can be known - otherwise a colluding
/// committee could report a backdated landing slot whose outcome hash already exists
/// and pick winners (dev, 2026-09-23, decision O). 150 slots (~1 minute) gives
/// honest keepers time to report; outcomes resolve about a minute after a transaction.
///
/// `SlotHashes` only retains the most recent 512 *produced* slots, so a fact must be
/// resolved while that history still reaches back to its target slot; after that it
/// is expired (MiningError::SlotHashExpired) and can never be resolved.
#[cfg(not(feature = "test-timing"))]
pub const RESOLUTION_DELAY_SLOTS: u64 = 150;
#[cfg(feature = "test-timing")]
pub const RESOLUTION_DELAY_SLOTS: u64 = 40;

/// Keeper consensus threshold numerator/denominator (2/3). ARCHITECTURE.md §1.2/§1.3.
pub const KEEPER_CONSENSUS_NUMERATOR: u64 = 2;
pub const KEEPER_CONSENSUS_DENOMINATOR: u64 = 3;

/// Maximum keeper votes stored on one fact: the largest keeper rotation (governable
/// 3-11, ARCHITECTURE.md §1.9). With rotation (step 3b) only a window's rotation
/// keepers vote. Until then consensus is 2/3 of all active keepers, which fits here
/// for up to 16 active keepers.
pub const MAX_FACT_VOTES: usize = 11;

// ---------------------------------------------------------------------------------
// Window timing (ARCHITECTURE.md §1.8). All durations are in seconds, measured
// against Solana's on-chain clock timestamp (Clock::unix_timestamp), not slots.
//
// The `test-timing` cargo feature swaps in short durations so the local-validator
// test suite can run whole windows in about a minute instead of 3 hours. It exists
// ONLY for `anchor test -- --features test-timing`. A build with it must never be
// deployed to devnet or mainnet: `initialize` logs a loud warning and records the
// durations it was built with in ProtocolConfig, so any deployment's timing is
// publicly visible on-chain.
// ---------------------------------------------------------------------------------

/// One mining window per character: 3 hours.
#[cfg(not(feature = "test-timing"))]
pub const WINDOW_DURATION_SECS: i64 = 3 * 60 * 60;
/// Meditation between chapters: 12 hours (4 windows), no mining and no blessing.
#[cfg(not(feature = "test-timing"))]
pub const MEDITATION_DURATION_SECS: i64 = 12 * 60 * 60;
/// Pre-Genesis -> Genesis countdown: 8 windows (24 hours).
#[cfg(not(feature = "test-timing"))]
pub const GENESIS_COUNTDOWN_SECS: i64 = 8 * WINDOW_DURATION_SECS;

#[cfg(feature = "test-timing")]
pub const WINDOW_DURATION_SECS: i64 = 60;
#[cfg(feature = "test-timing")]
pub const MEDITATION_DURATION_SECS: i64 = 30;
#[cfg(feature = "test-timing")]
pub const GENESIS_COUNTDOWN_SECS: i64 = 8;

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
/// At most 8 accelerations per wallet.
pub const MAX_ACCELERATIONS: u8 = 8;
/// First acceleration costs 0.01 SOL; each one after costs double the last
/// (0.01, 0.02, 0.04 ... 1.28 SOL; 2.55 SOL for all 8).
pub const ACCELERATION_BASE_COST_LAMPORTS: u64 = 10_000_000;

/// Natural maturation: 50% -> 100% linearly over exactly 70 days (dev, 2026-09-22:
/// exactly 50%/70 days, not the docs' rounded 0.714%/day, which only reaches 99.98%).
#[cfg(not(feature = "test-timing"))]
pub const MATURATION_PERIOD_SECS: i64 = 70 * 24 * 60 * 60;
/// Wait between accelerations: 3 days (24 windows). None before the first one.
#[cfg(not(feature = "test-timing"))]
pub const ACCELERATION_COOLDOWN_SECS: i64 = 3 * 24 * 60 * 60;

#[cfg(feature = "test-timing")]
pub const MATURATION_PERIOD_SECS: i64 = 30;
#[cfg(feature = "test-timing")]
pub const ACCELERATION_COOLDOWN_SECS: i64 = 4;

// ---------------------------------------------------------------------------------
// TAO token & reward settlement (ARCHITECTURE.md §1.1, §1.6).
// ---------------------------------------------------------------------------------

/// TAO decimals: 9, the Solana standard (dev, 2026-09-22).
pub const TAO_DECIMALS: u8 = 9;
/// Total TAO that will ever exist: 100,000,000 TAO in base units. Enforced on every
/// mint; the mint authority is destroyed once all 5,288 windows are settled.
pub const TAO_TOTAL_SUPPLY_UNITS: u64 = 100_000_000 * 1_000_000_000;

/// After a window closes, keepers may still report its facts for this long (they
/// observe and report with a lag). Only transactions that landed while the window
/// was open are accepted, whenever they're reported. (dev, 2026-09-22: 10 minutes.)
#[cfg(not(feature = "test-timing"))]
pub const FACT_SUBMISSION_GRACE_SECS: i64 = 10 * 60;
/// Earliest `finalize_window` after close: the submission grace plus a minute for
/// the last facts' 32-slot resolution delay. Facts still unresolved then count as
/// non-matching attempts.
#[cfg(not(feature = "test-timing"))]
pub const FINALIZE_DELAY_SECS: i64 = FACT_SUBMISSION_GRACE_SECS + 60;

#[cfg(feature = "test-timing")]
pub const FACT_SUBMISSION_GRACE_SECS: i64 = 6;
#[cfg(feature = "test-timing")]
pub const FINALIZE_DELAY_SECS: i64 = FACT_SUBMISSION_GRACE_SECS + 16;

/// The lottery is drawn from the hash of the first produced slot at least this many
/// slots after `finalize_window` - unknowable when finalization happens, so no one
/// can pick a finalization moment that favours a particular participant (the same
/// anti-grinding principle as mining, ARCHITECTURE.md §1.3).
pub const LOTTERY_DELAY_SLOTS: u64 = 32;

// ---------------------------------------------------------------------------------
// Keeper rotation (ARCHITECTURE.md §1.9, decisions B-D, K).
// ---------------------------------------------------------------------------------

/// Keepers on duty per window at launch. Governable 3-11 (step 4d-i-b): the live
/// value is `ProtocolConfig::rotation_size`, changed only through tao-governance.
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
#[cfg(not(feature = "test-timing"))]
pub const LIVENESS_FALLBACK_SECS: i64 = 30 * 60;
#[cfg(feature = "test-timing")]
pub const LIVENESS_FALLBACK_SECS: i64 = 8;

// ---------------------------------------------------------------------------------
// Emergency pause (ARCHITECTURE.md §1.9 decision J).
// ---------------------------------------------------------------------------------

/// A pause that hasn't been lifted after this long is "expired": anyone can then start
/// the emergency wind-down. The protocol must never sit paused forever. 14 days (dev,
/// 2026-09-26, decision EEEE; was 7) so a public bug fix - a 7-day vote plus a 2-day
/// timelock - can land before the pause runs out.
#[cfg(not(feature = "test-timing"))]
pub const PAUSE_MAX_SECS: i64 = 14 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const PAUSE_MAX_SECS: i64 = 20;
