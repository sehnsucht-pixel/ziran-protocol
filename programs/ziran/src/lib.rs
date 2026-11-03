//! Ziran Protocol: revealing the Tao Te Ching on Solana, one character a window, by
//! proof of work (ARCHITECTURE.md, decisions 76-81). One program (77A).
//!
//! Piece 1 (81A-81F): the genesis record, the clock, window seeds and the reveal.
//! Piece 2 (82A-82H): the ZIRAN mint and its locked metadata, and the NFT collection.
#![allow(unexpected_cfgs)]

use anchor_lang::prelude::*;

pub mod constants;
pub mod errors;
pub mod instructions;
pub mod links;
pub mod schedule;
pub mod state;
pub mod text_table;

use instructions::*;

// A local-test address only. The real program key is made on the dev's laptop at
// devnet time (80C); no private key for this address is kept anywhere.
declare_id!("71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW");

#[program]
pub mod ziran {
    use super::*;

    /// Deploy-time, upgrade authority only: the genesis record and the almanac (81C, 81E).
    pub fn initialize(ctx: Context<Initialize>, start_time: i64, first_character: u32) -> Result<()> {
        instructions::initialize::initialize_handler(ctx, start_time, first_character)
    }

    /// Anyone, once: ZIRAN's locked token metadata (82B).
    pub fn write_token_metadata(ctx: Context<WriteTokenMetadata>) -> Result<()> {
        instructions::write_token_metadata::write_token_metadata_handler(ctx)
    }

    /// Anyone, once a window's time has come: record its seed (79D, 81B).
    pub fn open_window(ctx: Context<OpenWindow>, window: u32) -> Result<()> {
        instructions::open_window::open_window_handler(ctx, window)
    }
}

#[cfg(test)]
mod tests {
    use crate::constants::*;
    use crate::text_table::{CHAPTER_LENGTHS, TEXT, TEXT_SHA256};

    #[test]
    fn the_text_matches_chapters_json() {
        let json = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../../data/chapters.json")).unwrap();
        let start = json.find("\"full_text\": \"").unwrap() + "\"full_text\": \"".len();
        let end = start + json[start..].find('"').unwrap();
        assert_eq!(&json[start..end], TEXT);
        assert_eq!(TEXT.chars().count(), TOTAL_CHARACTERS as usize);
        assert!(TEXT.chars().all(|c| c.len_utf8() == 3));
        assert_eq!(solana_sha256_hasher::hash(TEXT.as_bytes()).to_bytes(), TEXT_SHA256);
        assert_eq!(&TEXT[0..3], "道");
    }

    #[test]
    fn nft_slots_sum_to_the_ceiling() {
        let mut total: u32 = 0;
        for (c, &len) in CHAPTER_LENGTHS.iter().enumerate() {
            total += u32::from(len) * u32::from(nft_slots_for_chapter(c as u8 + 1));
        }
        assert_eq!(total, 215_859, "76B / 77K");
        assert_eq!(nft_slots_for_chapter(1), 81);
        assert_eq!(nft_slots_for_chapter(81), 1);
    }

    #[test]
    fn reward_per_character_times_characters_is_the_ceiling() {
        let units = SUPPLY_CEILING_UNITS as u128;
        let per = units * REWARD_NUMERATOR as u128 / (REWARD_DENOMINATOR as u128 * 100_000_000);
        assert_eq!(per * TOTAL_CHARACTERS as u128 / 1_000_000_000, 99_999_999); // rounding down only
        assert_eq!(PAY_SPLIT_BPS.iter().map(|&b| b as u32).sum::<u32>(), 10_000);
    }

    #[test]
    fn the_almanac_size() {
        // 5,288 entries of 48 bytes: about 254 KB (81C).
        assert_eq!(crate::state::Almanac::SPACE, 8 + 5_288 * 48);
    }
}
