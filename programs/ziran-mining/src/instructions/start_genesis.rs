use anchor_lang::prelude::*;

use crate::constants::MIN_ACTIVE_KEEPERS;
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::state::{ProtocolConfig, ProtocolPhase};

/// Pre-Genesis -> Genesis (ARCHITECTURE.md §1.8): starts the 24h countdown, after
/// which the first mining window may open. Requires at least MIN_ACTIVE_KEEPERS (3)
/// keepers on the duty list - the founding keepers (decisions 13G, 39M: with fewer, a 2/3 vote is one operator's say)
/// and one active, staked indexer, and must be triggered by a keeper.
///
/// It also tells ziran-keeper that Genesis has started (decision 29A): the keepers
/// registered by now are the founding keepers, on the duty list from the first day;
/// any keeper that registers later seasons for 14 days first (28B).
#[derive(Accounts)]
pub struct StartGenesis<'info> {
    pub keeper: Signer<'info>,

    /// The keeper's staked registration in ziran-keeper; must be Active (keepers.rs).
    #[account(
        seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, ziran_keeper::KeeperOperator>>,

    #[account(
        mut,
        seeds = [ziran_keeper::REGISTRY_SEED],
        bump = keeper_registry.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_registry: Box<Account<'info, ziran_keeper::KeeperRegistry>>,

    /// CHECK: this program's PDA that signs the notice to ziran-keeper.
    #[account(seeds = [ziran_keeper::GENESIS_MARKER_SEED], bump)]
    pub genesis_marker: UncheckedAccount<'info>,

    pub ziran_keeper_program: Program<'info, ziran_keeper::program::ZiranKeeper>,

    #[account(
        seeds = [ziran_indexer::REGISTRY_SEED],
        bump = indexer_registry.bump,
        seeds::program = ziran_indexer::ID,
    )]
    pub indexer_registry: Box<Account<'info, ziran_indexer::IndexerRegistry>>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,
}

pub fn start_genesis_handler(ctx: Context<StartGenesis>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(config.phase == ProtocolPhase::PreGenesis, MiningError::GenesisAlreadyStarted);
    require!(
        // 39M: keepers on the duty list, not merely registered - those still seasoning
        // (and the stood-down) don't judge, so they can't make up the floor.
        ctx.accounts.keeper_registry.seasoned_count >= MIN_ACTIVE_KEEPERS,
        MiningError::TooFewKeepers
    );
    require!(ctx.accounts.indexer_registry.active_count >= 1, MiningError::NoIndexers);
    require_active_keeper(&ctx.accounts.keeper_operator)?;

    let now = Clock::get()?.unix_timestamp;
    let starts_at = now
        .checked_add(config.genesis_countdown_secs)
        .ok_or(MiningError::Overflow)?;
    config.phase = ProtocolPhase::Genesis;
    config.genesis_starts_at = starts_at;
    config.next_window_earliest_at = starts_at;

    let seeds: &[&[u8]] = &[ziran_keeper::GENESIS_MARKER_SEED, &[ctx.bumps.genesis_marker]];
    ziran_keeper::cpi::mark_genesis_started(CpiContext::new_with_signer(
        ctx.accounts.ziran_keeper_program.to_account_info(),
        ziran_keeper::cpi::accounts::MarkGenesisStarted {
            genesis_marker: ctx.accounts.genesis_marker.to_account_info(),
            registry: ctx.accounts.keeper_registry.to_account_info(),
        },
        &[seeds],
    ))?;

    msg!("Genesis countdown started; first window may open at {}", starts_at);
    Ok(())
}
