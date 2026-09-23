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

    /// Next mining window index to be opened. Window i mines character i, so during
    /// Genesis this always equals `characters_revealed` whenever no window is open.
    pub next_window_index: u64,

    /// Protocol phase (ARCHITECTURE.md §1.8).
    pub phase: ProtocolPhase,
    /// When Genesis mining may begin: set by `start_genesis` to now + the 24h
    /// countdown. 0 until then.
    pub genesis_starts_at: i64,
    /// True while a mining window is open. Only one window is ever open at a time.
    pub window_open: bool,
    /// Earliest on-chain timestamp at which the next window may be opened: the end of
    /// the Genesis countdown, the close of the previous window, or - after a chapter's
    /// last character - the end of the 12h meditation.
    pub next_window_earliest_at: i64,

    /// The durations this program was built with (constants.rs), recorded at
    /// `initialize` so any deployment's timing is publicly verifiable on-chain - and
    /// so a mistaken `test-timing` build is impossible to miss.
    /// Total blessing SOL (lamports) paid into the liquidity vault. Public running
    /// total; the vault's own balance is the authoritative figure.
    pub blessing_lamports_collected: u64,
    /// Total acceleration SOL (lamports) paid into the same liquidity vault.
    pub acceleration_lamports_collected: u64,

    pub window_duration_secs: i64,
    pub meditation_duration_secs: i64,
    pub genesis_countdown_secs: i64,

    /// TEMPORARY (see constants::MAX_KEEPERS doc comment): embedded keeper allowlist
    /// used until tao-keeper's registry exists and this program CPIs into it instead.
    #[max_len(MAX_KEEPERS)]
    pub keepers: Vec<Pubkey>,

    pub bump: u8,
}

/// ARCHITECTURE.md §1.8. The countdown is `Genesis` with `now < genesis_starts_at`.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace, Debug)]
pub enum ProtocolPhase {
    /// Before `start_genesis`: no windows, no mining.
    PreGenesis,
    /// Active mining, one character per window (countdown first).
    Genesis,
    /// All 5,288 characters revealed. No new TAO is minted. (Ceremonial mining and
    /// chapter-transition burns are built later.)
    EternalJourney,
}

/// Per-wallet blessing record. PDA at seeds = [b"blessing", wallet.key()].
#[account]
#[derive(InitSpace)]
pub struct BlessingRecord {
    pub wallet: Pubkey,
    /// Slot at which this wallet was blessed. submit_fact uses it: only transactions
    /// that landed strictly after this slot are mining attempts.
    pub blessed_at_slot: u64,
    /// On-chain timestamp (to the second) of the blessing. Maturation (ARCHITECTURE.md
    /// §1.7: 50% -> 100% over 70 days) is computed from this.
    pub blessed_at: i64,
    /// The window whose blessing slot this wallet took.
    pub blessed_in_window: u64,
    /// Number of acceleration purchases applied (0..=8, ARCHITECTURE.md §1.7).
    pub accelerations: u8,
    /// Timestamp of the most recent acceleration (0 if none) - the 3-day cooldown
    /// runs from here.
    pub last_acceleration_at: i64,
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
    pub status: WindowStatus,

    /// Chapter (1..=81) of `target_character_index`.
    pub chapter: u8,

    /// Slot and timestamp at which `open_window` ran. Only transactions that landed
    /// strictly after `opened_at_slot` count for this window (a transaction in the
    /// same slot can't be ordered against the open).
    pub opened_at_slot: u64,
    pub opened_at: i64,
    /// Earliest timestamp at which `close_window` may run (opened_at + 3h).
    pub closes_at: i64,

    /// Blessing slots this window opened (82 - chapter; ARCHITECTURE.md §1.5) and how
    /// many were taken. Untaken slots are gone forever when the window closes.
    pub blessing_slots: u8,
    pub blessings_used: u8,
    /// Slot and timestamp at which `close_window` ran (0 while open). Only
    /// transactions that landed strictly before `closed_at_slot` count.
    pub closed_at_slot: u64,
    pub closed_at: i64,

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
