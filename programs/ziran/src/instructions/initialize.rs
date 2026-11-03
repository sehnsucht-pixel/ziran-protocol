use anchor_lang::prelude::*;

use crate::constants::*;
use crate::errors::ZiranError;
use crate::schedule;
use crate::state::{Almanac, GenesisRecord};
use crate::text_table::TEXT_SHA256;

/// Writes the genesis record (81E) and takes over the almanac (81C). Only the
/// program's upgrade authority can call it - otherwise anyone could front-run the
/// deploy and pick the start time.
#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub deployer: Signer<'info>,

    #[account(
        init,
        payer = deployer,
        space = 8 + GenesisRecord::INIT_SPACE,
        seeds = [b"genesis"],
        bump,
    )]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    /// Created by the deployer just before, owned by this program and all zeros.
    #[account(zero)]
    pub almanac: AccountLoader<'info, Almanac>,

    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, crate::program::Ziran>,

    #[account(
        constraint = program_data.upgrade_authority_address == Some(deployer.key())
            @ ZiranError::NotUpgradeAuthority
    )]
    pub program_data: Account<'info, ProgramData>,

    pub system_program: Program<'info, System>,
}

pub fn initialize_handler(ctx: Context<Initialize>, start_time: i64, first_character: u32) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(first_character < TOTAL_CHARACTERS, ZiranError::PastTheText);
    require!(first_character == 0 || TEST_BUILD, ZiranError::TestBuildOnly);
    require!(start_time >= now + MIN_COUNTDOWN_SECS, ZiranError::StartTooSoon);
    require!(
        ctx.accounts.almanac.as_ref().data_len() == Almanac::SPACE,
        ZiranError::AlmanacWrongSize
    );
    ctx.accounts.almanac.load_init()?;

    let genesis_ends_at = schedule::genesis_end(start_time, first_character);
    let g = &mut ctx.accounts.genesis;
    g.deployer = ctx.accounts.deployer.key();
    g.almanac = ctx.accounts.almanac.key();
    g.start_time = start_time;
    g.first_character = first_character;
    g.genesis_ends_at = genesis_ends_at;
    g.claims_end_at = genesis_ends_at + FINAL_CLAIM_SECS;
    g.test_build = TEST_BUILD;
    g.window_secs = WINDOW_SECS;
    g.meditation_secs = MEDITATION_SECS;
    g.final_claim_secs = FINAL_CLAIM_SECS;
    g.total_characters = TOTAL_CHARACTERS;
    g.total_chapters = TOTAL_CHAPTERS;
    g.text_sha256 = TEXT_SHA256;
    g.nft_slot_base = NFT_SLOT_BASE;
    g.seat_proof_cap = SEAT_PROOF_CAP;
    g.hash_odds = HASH_ODDS;
    g.seat_difficulty_bits = SEAT_DIFFICULTY_BITS;
    g.draws_per_window = DRAWS_PER_WINDOW;
    g.ticket_target_per_slot = TICKET_TARGET_PER_SLOT;
    g.ticket_difficulty_start = TICKET_DIFFICULTY_START;
    g.ticket_difficulty_floor = TICKET_DIFFICULTY_FLOOR;
    g.shards = SHARDS;
    g.ziran_decimals = ZIRAN_DECIMALS;
    g.supply_ceiling_units = SUPPLY_CEILING_UNITS;
    g.reward_numerator = REWARD_NUMERATOR;
    g.reward_denominator = REWARD_DENOMINATOR;
    g.pay_split_bps = PAY_SPLIT_BPS;
    g.maturation_start = MATURATION_START;
    g.maturation_period_secs = MATURATION_PERIOD_SECS;
    g.bump = ctx.bumps.genesis;

    msg!(
        "Genesis starts at {} with character {}; ends {}; claims end {}; test build: {}",
        start_time,
        first_character,
        genesis_ends_at,
        g.claims_end_at,
        TEST_BUILD
    );
    Ok(())
}
