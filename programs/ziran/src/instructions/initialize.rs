use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token};
use mpl_core::instructions::CreateCollectionV2CpiBuilder;

use crate::constants::*;
use crate::errors::ZiranError;
use crate::schedule;
use crate::state::{Almanac, GenesisRecord, Ledger, NO_DRAW};
use crate::instructions::write_token_metadata::MINT_AUTHORITY_SEED;
use crate::links::{collection_uri, COLLECTION_NAME};
use crate::text_table::TEXT_SHA256;

pub const COLLECTION_SEED: &[u8] = b"collection";
/// The program's address that is the collection's update authority (82D). No
/// instruction ever uses it to change anything.
pub const NFT_AUTHORITY_SEED: &[u8] = b"nft_authority";

/// Writes the genesis record (81E), takes over the almanac (81C), and creates the ZIRAN
/// mint (82A) and the NFTs' Core collection (82D). Only the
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

    /// The running ledger (83J).
    #[account(
        init,
        payer = deployer,
        space = 8 + Ledger::INIT_SPACE,
        seeds = [b"ledger"],
        bump,
    )]
    pub ledger: Box<Account<'info, Ledger>>,

    /// ZIRAN (82A): classic SPL Token, 9 decimals, no freeze authority. Its mint
    /// authority is this program's address - nobody holds a key that can mint ZIRAN, and
    /// nothing is minted here.
    #[account(
        init,
        payer = deployer,
        seeds = [b"ziran_mint"],
        bump,
        mint::decimals = ZIRAN_DECIMALS,
        mint::authority = mint_authority,
    )]
    pub ziran_mint: Box<Account<'info, Mint>>,

    /// CHECK: an address of this program, holding no data: ZIRAN's mint authority.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,

    /// CHECK: the collection's address, derived from this program; Core creates it below
    /// with this program signing for the address.
    #[account(mut, seeds = [COLLECTION_SEED], bump)]
    pub collection: UncheckedAccount<'info>,

    /// CHECK: an address of this program, holding no data: the collection's update authority.
    #[account(seeds = [NFT_AUTHORITY_SEED], bump)]
    pub nft_authority: UncheckedAccount<'info>,

    /// CHECK: Metaplex Core, checked by address.
    #[account(address = mpl_core::ID)]
    pub core_program: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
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
    let uri = collection_uri().ok_or(ZiranError::LinkNotReady)?;

    // The collection (82D, 82G): a name, a link, this program's address as its update
    // authority, and no plugins - no freeze, no delegates, no royalties.
    let a = &ctx.accounts;
    let collection_seeds: &[&[u8]] = &[COLLECTION_SEED, &[ctx.bumps.collection]];
    CreateCollectionV2CpiBuilder::new(&a.core_program.to_account_info())
        .collection(&a.collection.to_account_info())
        .update_authority(Some(&a.nft_authority.to_account_info()))
        .payer(&a.deployer.to_account_info())
        .system_program(&a.system_program.to_account_info())
        .name(COLLECTION_NAME.to_string())
        .uri(uri.to_string())
        .invoke_signed(&[collection_seeds])?;

    let ledger = &mut ctx.accounts.ledger;
    ledger.difficulty = TICKET_DIFFICULTY_START;
    ledger.current_draw = NO_DRAW;
    ledger.current_tickets = 0;
    ledger.current_target = 0;
    ledger.nft_count = 0;
    ledger.burned = 0;
    ledger.transmuted = 0;
    ledger.transmute_burned = 0;
    ledger.minted = 0;
    ledger.bump = ctx.bumps.ledger;

    let genesis_ends_at = schedule::genesis_end(start_time, first_character);
    let g = &mut ctx.accounts.genesis;
    g.deployer = ctx.accounts.deployer.key();
    g.almanac = ctx.accounts.almanac.key();
    g.ziran_mint = ctx.accounts.ziran_mint.key();
    g.collection = ctx.accounts.collection.key();
    g.start_time = start_time;
    g.first_character = first_character;
    g.genesis_ends_at = genesis_ends_at;
    g.claims_end_at = genesis_ends_at + FINAL_CLAIM_SECS;
    write_rules(g);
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

/// Every rule the program follows, written into the genesis record (81E, 146C). The program's
/// rules are its constants; this is where a reader finds them all, and a test fails the build if
/// a rule is missing here (`every_rule_is_in_the_genesis_record`).
pub fn write_rules(g: &mut GenesisRecord) {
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
    g.tickets_per_nft = TICKETS_PER_NFT;
    g.ticket_difficulty_start = TICKET_DIFFICULTY_START;
    g.ticket_difficulty_floor = TICKET_DIFFICULTY_FLOOR;
    g.shards = SHARDS;
    g.draw_ring = DRAW_RING as u16;
    g.ziran_decimals = ZIRAN_DECIMALS;
    g.supply_ceiling_units = SUPPLY_CEILING_UNITS;
    g.reward_numerator = REWARD_NUMERATOR;
    g.reward_denominator = REWARD_DENOMINATOR;
    g.pay_split_bps = PAY_SPLIT_BPS;
    g.maturation_start = MATURATION_START;
    g.maturation_period_secs = MATURATION_PERIOD_SECS;
    g.tickets_per_slot_cap = TICKETS_PER_SLOT_CAP;
    g.retarget_max_climb = RETARGET_MAX_CLIMB;
    g.roll_slots = ROLL_SLOTS as u8;
    g.hash_match_bits = HASH_MATCH_BITS;
    g.wallet_mints_per_window = WALLET_MINTS_PER_WINDOW;
    g.transmute_cost_units = TRANSMUTE_COST_UNITS;
    g.total_nft_slots = total_nft_slots();
    g.min_countdown_secs = MIN_COUNTDOWN_SECS;
    g.shard_ring = SHARD_RING as u8;
}

/// NFT slots over the whole text: each window's `NFT_SLOT_BASE - chapter`, 215,859 (76B).
pub const fn total_nft_slots() -> u32 {
    let mut total = 0u32;
    let mut c = 0;
    while c < crate::text_table::CHAPTER_LENGTHS.len() {
        total += crate::text_table::CHAPTER_LENGTHS[c] as u32 * nft_slots_for_chapter(c as u8 + 1) as u32;
        c += 1;
    }
    total
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 146C: every `pub const` in constants.rs is either written into the genesis record by
    /// `write_rules`, or listed here as not a rule (with why). A new rule left out of the record
    /// fails this test - and so the build's checks.
    #[test]
    fn every_rule_is_in_the_genesis_record() {
        const NOT_RULES: &[(&str, &str)] = &[
            ("TOTAL_CHAPTERS", "written as total_chapters"),
            ("DRAW_SECS", "window_secs / draws_per_window"),
            ("PRODUCTION", "the opposite of test_build"),
            ("HASH_ODDS", "written as hash_odds"),
            ("MATURATION_ONE", "100%, the unit maturation is counted in"),
            ("LEGACY_PACE", "the chain's measured pace (148A), not a rule"),
            ("PACE_MAX", "the chain's measured pace (148A), not a rule"),
            ("PACE_MIN", "the chain's measured pace (148A), not a rule"),
            ("PACE_MIN_SECS", "the chain's measured pace (148A), not a rule"),
            ("PACE_LOOKBACK", "the chain's measured pace (148A), not a rule"),
            ("FIRST_PACE", "the chain's measured pace (148A), not a rule"),
        ];
        let src = include_str!("../constants.rs");
        let init = include_str!("initialize.rs");
        let mut missing = Vec::new();
        for line in src.lines() {
            let t = line.trim_start();
            let Some(rest) = t.strip_prefix("pub const ") else { continue };
            let name: String = rest.chars().take_while(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || *c == '_').collect();
            if name.is_empty() || NOT_RULES.iter().any(|(n, _)| *n == name) {
                continue;
            }
            if !init.contains(&format!("= {};", name)) && !init.contains(&format!("= {} as", name)) {
                missing.push(name);
            }
        }
        missing.sort();
        missing.dedup();
        assert!(missing.is_empty(), "rules not written into the genesis record: {missing:?}");
    }

    #[test]
    fn the_record_holds_the_rules_as_the_program_follows_them() {
        let mut g = GenesisRecord {
            deployer: Pubkey::default(), almanac: Pubkey::default(), ziran_mint: Pubkey::default(), collection: Pubkey::default(),
            start_time: 0, first_character: 0, genesis_ends_at: 0, claims_end_at: 0, test_build: true, window_secs: 0,
            meditation_secs: 0, final_claim_secs: 0, total_characters: 0, total_chapters: 0, text_sha256: [0; 32],
            nft_slot_base: 0, seat_proof_cap: 0, hash_odds: 0, seat_difficulty_bits: 0, draws_per_window: 0,
            ticket_target_per_slot: 0, tickets_per_nft: 0, ticket_difficulty_start: 0, ticket_difficulty_floor: 0, shards: 0,
            draw_ring: 0, ziran_decimals: 0, supply_ceiling_units: 0, reward_numerator: 0, reward_denominator: 0,
            pay_split_bps: [0; 3], maturation_start: 0, maturation_period_secs: 0, bump: 0, tickets_per_slot_cap: 0,
            retarget_max_climb: 0, roll_slots: 0, hash_match_bits: 0, wallet_mints_per_window: 0, transmute_cost_units: 0,
            total_nft_slots: 0, min_countdown_secs: 0, shard_ring: 0,
        };
        write_rules(&mut g);
        assert_eq!(g.total_nft_slots, 215_859);
        assert_eq!(u32::from(g.hash_odds), 1u32 << g.hash_match_bits);
        assert_eq!(usize::from(g.roll_slots), ROLL_SLOTS);
        assert_eq!(g.transmute_cost_units, 233_465_941_988);
        // One a wallet a window: the record says 1, and the rule allows exactly one mint a window.
        assert_eq!(g.wallet_mints_per_window, 1);
        let r = crate::state::WalletRecord { wallet: Pubkey::new_unique(), last_window: 7, minted: 1, bump: 0 };
        assert!(!r.may_mint_in(7) && r.may_mint_in(8));
        #[cfg(not(any(feature = "test-timing", feature = "play-timing")))]
        {
            assert!(!g.test_build);
            assert_eq!((g.window_secs, g.seat_difficulty_bits, g.tickets_per_nft), (10_800, 25, 10));
        }
    }
}
