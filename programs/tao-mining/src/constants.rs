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

/// Flat reward per character, expressed as an exact fraction to avoid rounding drift
/// across 5,288 payouts (18,910.741301059003 TAO/character = 12,500,000 / 661).
/// ARCHITECTURE.md §1.1.
///
/// TODO(confirm against TAO-Tokenomics-v2.md): the token's decimals constant below is
/// a placeholder (6, matching typical SPL mints) — it has not yet been confirmed
/// against the whitepaper. Do not deploy against this constant until that's verified.
pub const REWARD_NUMERATOR: u128 = 12_500_000;
pub const REWARD_DENOMINATOR: u128 = 661;
pub const TAO_DECIMALS: u8 = 6;

/// Slots to wait after a transaction lands before its mining outcome can be resolved.
/// The outcome hash binds to the hash of the first produced slot at or after
/// `landing_slot + RESOLUTION_DELAY_SLOTS` (skipped slots have no hash - see
/// instructions/resolve_outcome.rs::find_outcome_slot), which does not exist at
/// signing time and therefore cannot be ground offline. ARCHITECTURE.md §1.3.
///
/// `SlotHashes` only retains the most recent 512 *produced* slots, so a fact must be
/// resolved while that history still reaches back to its target slot; after that it
/// is expired (MiningError::SlotHashExpired) and can never be resolved.
pub const RESOLUTION_DELAY_SLOTS: u64 = 32;

/// Keeper consensus threshold numerator/denominator (2/3). ARCHITECTURE.md §1.2/§1.3.
pub const KEEPER_CONSENSUS_NUMERATOR: u64 = 2;
pub const KEEPER_CONSENSUS_DENOMINATOR: u64 = 3;

/// Upper bound on the embedded keeper set this program tracks directly.
///
/// TODO(build order step 3, ARCHITECTURE.md §6): tao-mining currently owns a small
/// embedded keeper allowlist (see `state::ProtocolConfig.keepers`) so it can be built
/// and tested in isolation before `tao-keeper` exists. Once `tao-keeper` is built,
/// this allowlist should be replaced with a CPI read of that program's registry
/// (rotation size governable 3-11 per ARCHITECTURE.md §2) rather than living here.
pub const MAX_KEEPERS: usize = 11;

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
