use anchor_lang::prelude::*;

use crate::constants::TOTAL_CHARACTERS;

/// The genesis record (81E): written once at deploy, never changed. Everything a
/// reader needs to check the protocol's rules is here, and the program reads its
/// timing from it.
#[account]
#[derive(InitSpace)]
pub struct GenesisRecord {
    /// The upgrade authority that deployed and initialized the program (77G).
    pub deployer: Pubkey,
    /// The almanac: every window's record (81C).
    pub almanac: Pubkey,
    /// The ZIRAN mint (82A).
    pub ziran_mint: Pubkey,
    /// The NFTs' Core collection (82D).
    pub collection: Pubkey,
    /// When window `first_character` opens (77L).
    pub start_time: i64,
    /// The first window: 0 in production; later only in a test build (81F).
    pub first_character: u32,
    /// When the final meditation ends and every character is revealed (81D).
    pub genesis_ends_at: i64,
    /// When the final claim period ends and the mint is retired (80G).
    pub claims_end_at: i64,
    /// True for a test build - never on devnet or mainnet (81E).
    pub test_build: bool,

    pub window_secs: i64,
    pub meditation_secs: i64,
    pub final_claim_secs: i64,
    pub total_characters: u32,
    pub total_chapters: u8,
    /// SHA-256 of the text the protocol reveals.
    pub text_sha256: [u8; 32],

    pub nft_slot_base: u8,
    pub seat_proof_cap: u16,
    pub hash_odds: u16,
    pub seat_difficulty_bits: u8,
    pub draws_per_window: u8,
    pub ticket_target_per_slot: u16,
    pub ticket_difficulty_start: u8,
    pub ticket_difficulty_floor: u8,
    pub shards: u8,

    pub ziran_decimals: u8,
    pub supply_ceiling_units: u64,
    pub reward_numerator: u64,
    pub reward_denominator: u64,
    pub pay_split_bps: [u16; 3],
    pub maturation_start: u64,
    pub maturation_period_secs: i64,

    pub bump: u8,
}

/// One window's record in the almanac. Piece 1 fills the opening; later pieces add the
/// roll, the per-seat budget and the lottery (81C).
#[zero_copy]
#[derive(Default, Debug)]
pub struct WindowEntry {
    /// The window's seed (79D, 81B); zero until the window is opened.
    pub seed: [u8; 32],
    /// The slot the window was opened in; 0 means not opened (yet, or ever).
    pub opened_slot: u64,
    /// The time it was opened.
    pub opened_at: i64,
}

/// Every window's record, one entry per character (81C). Created once at deploy by the
/// deployer, who pays its rent; too big to create from inside a program, so the
/// deployer creates the account and `initialize` takes it over.
#[account(zero_copy)]
pub struct Almanac {
    pub entries: [WindowEntry; TOTAL_CHARACTERS as usize],
}

impl Almanac {
    pub const SPACE: usize = 8 + core::mem::size_of::<Almanac>();
}
