//! Protocol-wide constants for tao-mining.
//!
//! Every value here traces back to ARCHITECTURE.md. Nothing in this file should be
//! changed without updating that document first — these are meant to be the
//! immutable, "deploy once, no admin keys" governance-immutables referenced there.

/// Total TAO characters to be revealed (Wang Bi edition, 81 chapters). ARCHITECTURE.md §3.
pub const TOTAL_CHARACTERS: u32 = 5_288;

/// Total chapters. ARCHITECTURE.md §3.
pub const TOTAL_CHAPTERS: u16 = 81;

/// Maximum number of wallets that can ever be blessed. ARCHITECTURE.md §1.1.
pub const MAX_BLESSED_WALLETS: u32 = 215_859;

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
/// The outcome hash binds to the blockhash at `landing_slot + RESOLUTION_DELAY_SLOTS`,
/// which does not exist at signing time and therefore cannot be ground offline.
/// ARCHITECTURE.md §1.3.
pub const RESOLUTION_DELAY_SLOTS: u64 = 32;

/// `SlotHashes` only retains recent history (~512 slots). A fact must be resolved
/// within this window after its target slot or the sysvar entry will have aged out
/// and the fact must be considered expired (§ design note in mining/resolve.rs).
pub const SLOT_HASHES_MAX_ENTRIES: u64 = 512;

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
