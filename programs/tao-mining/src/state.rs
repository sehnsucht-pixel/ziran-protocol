use anchor_lang::prelude::*;

use crate::constants::MAX_KEEPERS;

/// Global protocol state. Singleton PDA at seeds = [b"config"].
#[account]
#[derive(InitSpace)]
pub struct ProtocolConfig {
    /// Whoever paid to initialize the protocol. Kept only for provenance in logs -
    /// per ARCHITECTURE.md's "no admin keys" philosophy this key has no special
    /// authority over any instruction in this program.
    pub initializer: Pubkey,

    /// Characters revealed so far (0..=TOTAL_CHARACTERS).
    pub characters_revealed: u32,

    /// Wallets blessed so far (0..=MAX_BLESSED_WALLETS).
    pub blessed_wallet_count: u32,

    /// Next mining window index to be opened.
    pub next_window_index: u64,

    /// TEMPORARY (see constants::MAX_KEEPERS doc comment): embedded keeper allowlist
    /// used until tao-keeper's registry exists and this program CPIs into it instead.
    #[max_len(MAX_KEEPERS)]
    pub keepers: Vec<Pubkey>,

    pub bump: u8,
}

/// Per-wallet blessing record. PDA at seeds = [b"blessing", wallet.key()].
#[account]
#[derive(InitSpace)]
pub struct BlessingRecord {
    pub wallet: Pubkey,
    /// Slot at which this wallet was blessed - maturation curve (ARCHITECTURE.md §2,
    /// "starts 50%, +0.714%/day to 100% over 70 days") is computed off this.
    pub blessed_at_slot: u64,
    /// Number of acceleration purchases applied (0..=8 per ARCHITECTURE.md §2).
    pub accelerations: u8,
    pub last_acceleration_slot: u64,
    pub bump: u8,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum WindowStatus {
    Open,
    Closed,
}

/// A mining window. PDA at seeds = [b"window", window_index.to_le_bytes()].
///
/// Windows exist to batch fact submission/consensus; they do NOT themselves decide
/// mining outcomes (ARCHITECTURE.md §1.2 - keepers/indexers are observers/reporters
/// of facts, never deciders of outcomes).
#[account]
#[derive(InitSpace)]
pub struct MiningWindow {
    pub window_index: u64,
    pub opened_at_slot: u64,
    pub status: WindowStatus,

    /// The character this window is mining for, fixed at `open_window` time as a
    /// snapshot of `ProtocolConfig.characters_revealed`. Facts in this window are
    /// checked against `CHARACTER_HEX[target_character_index]`
    /// (TAO-Technical-Architecture-v2.md's `get_expected_hex()`), not against
    /// whatever the live counter happens to read when each fact resolves - the
    /// target must not move mid-window just because attempts resolve at different
    /// times.
    pub target_character_index: u32,

    pub bump: u8,
}

/// A single reported mining fact awaiting/holding keeper consensus, and - once
/// consensus is reached - the on-chain-computed outcome.
///
/// PDA at seeds = [b"fact", window_index.to_le_bytes(), sha256(tx_signature)].
///
/// CRITICAL (ARCHITECTURE.md §1.3): the payload keepers vote on is strictly the fact
/// `(wallet, signature, landing_slot)`. No indexer or keeper ever submits or votes on
/// a win/loss result or a precomputed outcome hash - the program computes the outcome
/// itself, after consensus, by reading SlotHashes directly. This split is the entire
/// point of the anti-grinding fix; do not collapse it for convenience.
#[account]
#[derive(InitSpace)]
pub struct MiningFact {
    /// True once the first keeper vote has populated this account's fields. Needed
    /// because `init_if_needed` means this account may exist-but-empty; without an
    /// explicit flag, a legitimate all-zero `wallet`/`tx_signature` (astronomically
    /// unlikely but not impossible to construct adversarially) could be confused
    /// with "not yet initialized."
    pub initialized: bool,
    pub window_index: u64,
    pub wallet: Pubkey,
    /// Solana transaction signatures are 64 bytes.
    pub tx_signature: [u8; 64],
    pub landing_slot: u64,

    /// Keepers who have voted that this fact is accurate. Consensus is reached at
    /// keepers.len() * 2/3 (ARCHITECTURE.md §1.2/§1.3), evaluated against the
    /// embedded keeper set size at vote time.
    #[max_len(MAX_KEEPERS)]
    pub votes: Vec<Pubkey>,

    pub consensus_finalized: bool,

    /// Set once `resolve_outcome` runs.
    pub outcome_resolved: bool,
    /// True if this attempt's computed nibble matched the window's target
    /// character's expected hex value (ARCHITECTURE.md / TAO-Technical-Architecture-
    /// v2.md "Hash Matching Algorithm" - 1/16 odds). This makes the wallet a **hash
    /// winner candidate** for the window, not an immediate, standalone reveal:
    /// per TAO-Technical-Architecture-v2.md's `mining_phase()`, a window can have
    /// multiple hash winners who split the 54% hash pool, and exactly one character
    /// is revealed per window regardless of how many wallets matched. Aggregating
    /// all of a window's facts into that reward split and the single character
    /// advance is a separate, not-yet-built `finalize_window` instruction - see
    /// ARCHITECTURE.md open items. This program does not advance
    /// `ProtocolConfig.characters_revealed` on its own.
    pub won: bool,
    /// The slot whose hash resolved this fact: the first produced slot at or after
    /// `landing_slot + RESOLUTION_DELAY_SLOTS` (usually exactly that slot; later only
    /// if the leader skipped it). Recorded so anyone can re-derive the outcome.
    /// Zero until `outcome_resolved`.
    pub outcome_slot: u64,
    /// The character index this fact was mining for (copy of the parent window's
    /// `target_character_index`, kept here for convenient per-fact auditing).
    pub target_character_index: u32,

    pub bump: u8,
}
