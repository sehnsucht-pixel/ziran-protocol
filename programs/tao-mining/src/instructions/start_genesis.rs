use anchor_lang::prelude::*;

use crate::constants::MIN_ACTIVE_KEEPERS;
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::state::{ProtocolConfig, ProtocolPhase};

/// Pre-Genesis -> Genesis (ARCHITECTURE.md §1.8): starts the 24h countdown, after
/// which the first mining window may open. Requires at least MIN_ACTIVE_KEEPERS (3)
/// active, staked keepers (decision 13G: with fewer, a 2/3 vote is one operator's say)
/// and one active, staked indexer, and must be triggered by a keeper.
#[derive(Accounts)]
pub struct StartGenesis<'info> {
    pub keeper: Signer<'info>,

    /// The keeper's staked registration in tao-keeper; must be Active (keepers.rs).
    #[account(
        seeds = [tao_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = tao_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, tao_keeper::KeeperOperator>>,

    #[account(
        seeds = [tao_keeper::REGISTRY_SEED],
        bump = keeper_registry.bump,
        seeds::program = tao_keeper::ID,
    )]
    pub keeper_registry: Box<Account<'info, tao_keeper::KeeperRegistry>>,

    #[account(
        seeds = [tao_indexer::REGISTRY_SEED],
        bump = indexer_registry.bump,
        seeds::program = tao_indexer::ID,
    )]
    pub indexer_registry: Box<Account<'info, tao_indexer::IndexerRegistry>>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,
}

pub fn start_genesis_handler(ctx: Context<StartGenesis>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(config.phase == ProtocolPhase::PreGenesis, MiningError::GenesisAlreadyStarted);
    require!(
        ctx.accounts.keeper_registry.active_count >= MIN_ACTIVE_KEEPERS,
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

    msg!("Genesis countdown started; first window may open at {}", starts_at);
    Ok(())
}
