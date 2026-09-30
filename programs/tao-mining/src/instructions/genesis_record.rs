//! The genesis record (step 4d-iii-a, decision QQQQ; ARCHITECTURE.md §1.12, §1.21).
//!
//! A public, permanent statement of the protocol's fixed economics, created once by
//! anyone and never changed: this program has no instruction that writes to it after
//! creation, and nothing (no vote, no key) can.
//!
//! Honest caveat (Claude, §1.12): a locked account only binds code that chooses to
//! honour it - an upgraded program could ignore it. What protects people is the
//! upgrade process itself (a public patch, a vote, a timelock) and, once the community
//! freezes the code, nothing at all can change. The record's value is that anyone can
//! compare a proposed patch against it, and honest code is built from the same
//! constants (checked by the unit tests below).

use anchor_lang::prelude::*;
use solana_sha256_hasher::hash;

use crate::character_hex_table::CHARACTER_HEX;
use crate::constants::*;
use crate::state::GenesisRecord;

#[derive(Accounts)]
pub struct RecordGenesis<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// Created once; a second attempt fails because it already exists.
    #[account(init, payer = payer, space = 8 + GenesisRecord::INIT_SPACE, seeds = [b"genesis"], bump)]
    pub genesis: Box<Account<'info, GenesisRecord>>,
    pub system_program: Program<'info, System>,
}

pub fn record_genesis_handler(ctx: Context<RecordGenesis>) -> Result<()> {
    let g = &mut ctx.accounts.genesis;
    g.version = 1;
    g.created_at = Clock::get()?.unix_timestamp;
    // True for any non-production build: test timing or the 10x sim timing (5f-i).
    g.test_timing_build = cfg!(any(feature = "test-timing", feature = "sim-timing"));
    g.total_supply_units = TAO_TOTAL_SUPPLY_UNITS;
    g.tao_decimals = TAO_DECIMALS;
    g.total_characters = TOTAL_CHARACTERS;
    g.total_chapters = TOTAL_CHAPTERS;
    g.reward_numerator = REWARD_NUMERATOR as u64;
    g.reward_denominator = REWARD_DENOMINATOR as u64;
    g.reward_split_bps = REWARD_SPLIT_BPS;
    g.blessing_cost_lamports = BLESSING_COST_LAMPORTS;
    g.max_blessed_wallets = MAX_BLESSED_WALLETS;
    g.maturation_start = MATURATION_START;
    g.maturation_one = MATURATION_ONE;
    g.maturation_period_secs = MATURATION_PERIOD_SECS;
    g.acceleration_bonus = ACCELERATION_BONUS;
    g.acceleration_base_cost_lamports = ACCELERATION_BASE_COST_LAMPORTS;
    g.max_accelerations = MAX_ACCELERATIONS;
    g.acceleration_cooldown_secs = ACCELERATION_COOLDOWN_SECS;
    g.mining_odds_denominator = MINING_ODDS_DENOMINATOR;
    g.reporting_grace_slots = FACT_REPORTING_GRACE_SLOTS;
    g.outcome_roll_slots = OUTCOME_ROLL_SLOTS as u64;
    g.window_duration_secs = WINDOW_DURATION_SECS;
    g.meditation_duration_secs = MEDITATION_DURATION_SECS;
    g.genesis_countdown_secs = GENESIS_COUNTDOWN_SECS;
    g.burn_floor_units = BURN_FLOOR_UNITS;
    g.text_sha256 = CHAPTER_TEXT_SHA256;
    // Hashed on-chain from the table this program actually mines against.
    g.character_hex_sha256 = hash(&CHARACTER_HEX).to_bytes();
    g.bump = ctx.bumps.genesis;
    msg!("Genesis record written (version {}); it can never be changed", g.version);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rewards::split_reward;

    /// The chapter text's SHA-256 matches data/chapters.json's `full_text` exactly.
    #[test]
    fn text_hash_matches_chapters_json() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../data/chapters.json");
        let json = std::fs::read_to_string(path).expect("data/chapters.json");
        let start = json.find("\"full_text\": \"").expect("full_text") + "\"full_text\": \"".len();
        let len = json[start..].find('"').unwrap();
        let text = &json[start..start + len];
        assert_eq!(text.chars().count(), TOTAL_CHARACTERS as usize);
        assert_eq!(hash(text.as_bytes()).to_bytes(), CHAPTER_TEXT_SHA256);
    }

    /// The recorded split is the one the reward code actually pays (10 / 54 / 31.5 / 4.5%).
    #[test]
    fn split_bps_match_the_reward_code() {
        let [t, h, p, l] = REWARD_SPLIT_BPS;
        assert_eq!(u32::from(t) + u32::from(h) + u32::from(p) + u32::from(l), 10_000);
        let pools = split_reward(10_000, 1, 1, 2);
        assert_eq!((pools.treasury, pools.hash, pools.participation, pools.lottery), (u64::from(t), u64::from(h), u64::from(p), u64::from(l)));
    }

    #[test]
    fn recorded_values_are_the_spec() {
        assert_eq!(TAO_TOTAL_SUPPLY_UNITS, 100_000_000 * 1_000_000_000);
        // The production floor (the 10x sim build keeps it; test builds use 1,000 TAO -
        // this check was failing under `cargo test --features test-timing`, found in 5f-i).
        #[cfg(not(feature = "test-timing"))]
        {
            assert_eq!(BURN_FLOOR_UNITS, 10_000_000 * 1_000_000_000);
            // The treasury enforces the same floor on chapter burns (step 4e-ii).
            assert_eq!(BURN_FLOOR_UNITS, tao_treasury::eternal::BURN_FLOOR_UNITS);
        }
        assert_eq!(MINING_ODDS_DENOMINATOR, 16);
        assert!(CHARACTER_HEX.iter().all(|&n| n < MINING_ODDS_DENOMINATOR));
        assert_eq!(BLESSING_COST_LAMPORTS, 100_000_000);
    }
}
