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
    // Version 2 (49B, 2026-10-16): the attempt cap added.
    g.version = 2;
    g.created_at = Clock::get()?.unix_timestamp;
    // True for any build that isn't mainnet's: test timing, the 10x sim timing (5f-i), or
    // devnet (41B: production timing, but the practice exchange's stand-in USDC).
    g.test_timing_build = cfg!(any(feature = "test-timing", feature = "sim-timing", feature = "devnet"));
    g.total_supply_units = ZIRAN_TOTAL_SUPPLY_UNITS;
    g.ziran_decimals = ZIRAN_DECIMALS;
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
    g.acceleration_cost_step_numerator = ACCELERATION_COST_STEP_NUMERATOR;
    g.acceleration_cost_step_denominator = ACCELERATION_COST_STEP_DENOMINATOR;
    g.max_accelerations = MAX_ACCELERATIONS;
    g.acceleration_cooldown_secs = ACCELERATION_COOLDOWN_SECS;
    g.mining_odds_denominator = MINING_ODDS_DENOMINATOR;
    g.max_attempts_per_window = MAX_ATTEMPTS_PER_WINDOW;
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
        assert_eq!(ZIRAN_TOTAL_SUPPLY_UNITS, 100_000_000 * 1_000_000_000);
        // The production floor (the 10x sim build keeps it; test builds use 1,000 ZIRAN -
        // this check was failing under `cargo test --features test-timing`, found in 5f-i).
        #[cfg(not(feature = "test-timing"))]
        {
            assert_eq!(BURN_FLOOR_UNITS, 10_000_000 * 1_000_000_000);
            // The treasury enforces the same floor on chapter burns (step 4e-ii).
            assert_eq!(BURN_FLOOR_UNITS, ziran_treasury::eternal::BURN_FLOOR_UNITS);
        }
        assert_eq!(MINING_ODDS_DENOMINATOR, 16);
        assert!(CHARACTER_HEX.iter().all(|&n| n < MINING_ODDS_DENOMINATOR));
        assert_eq!(BLESSING_COST_LAMPORTS, 100_000_000);
        // 40A (dev, 2026-10-14): accelerations start at 0.1 SOL, rise 1.5x each, at most 7.
        assert_eq!(ACCELERATION_BASE_COST_LAMPORTS, 100_000_000);
        assert_eq!((ACCELERATION_COST_STEP_NUMERATOR, ACCELERATION_COST_STEP_DENOMINATOR), (3, 2));
        assert_eq!(MAX_ACCELERATIONS, 7);
        // 46B (dev, 2026-10-16): a wallet's first 50 transactions in a window count.
        assert_eq!(MAX_ATTEMPTS_PER_WINDOW, 50);
    }

    /// 41B: a devnet build has production timing, and its genesis record still says it
    /// isn't a mainnet build (it takes the practice exchange's stand-in USDC).
    #[cfg(feature = "devnet")]
    #[test]
    fn a_devnet_build_has_production_timing_and_says_it_isnt_mainnet() {
        assert!(cfg!(any(feature = "test-timing", feature = "sim-timing", feature = "devnet")));
        assert_eq!(WINDOW_DURATION_SECS, 3 * 60 * 60);
        assert_eq!(GENESIS_COUNTDOWN_SECS, 24 * 60 * 60);
        assert_eq!(MEDITATION_DURATION_SECS, 12 * 60 * 60);
        assert_eq!(MATURATION_PERIOD_SECS, 70 * 24 * 60 * 60);
        assert_eq!(ACCELERATION_COOLDOWN_SECS, 3 * 24 * 60 * 60);
    }

    /// 40B: the ladder anyone can work out from the recorded base and step is exactly
    /// what `accelerate` charges.
    #[test]
    fn recorded_acceleration_ladder_is_what_the_program_charges() {
        for done in 0..MAX_ACCELERATIONS {
            let n = u32::from(done);
            let from_record = ACCELERATION_BASE_COST_LAMPORTS * ACCELERATION_COST_STEP_NUMERATOR.pow(n)
                / ACCELERATION_COST_STEP_DENOMINATOR.pow(n);
            assert_eq!(from_record, crate::maturation::step_cost(done));
        }
    }
}
