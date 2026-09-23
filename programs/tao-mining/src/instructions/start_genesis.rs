use anchor_lang::prelude::*;

use crate::errors::MiningError;
use crate::state::{ProtocolConfig, ProtocolPhase};

/// Pre-Genesis -> Genesis (ARCHITECTURE.md §1.8): starts the 24h countdown, after
/// which the first mining window may open. Requires at least one registered keeper,
/// and must be triggered by one.
///
/// TODO(build order step 3): also require >= 1 registered indexer, and check keeper
/// membership against tao-keeper's registry instead of the embedded allowlist.
#[derive(Accounts)]
pub struct StartGenesis<'info> {
    pub keeper: Signer<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,
}

pub fn start_genesis_handler(ctx: Context<StartGenesis>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(config.phase == ProtocolPhase::PreGenesis, MiningError::GenesisAlreadyStarted);
    require!(!config.keepers.is_empty(), MiningError::NoKeepers);
    require!(
        config.keepers.contains(&ctx.accounts.keeper.key()),
        MiningError::NotAKeeper
    );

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
