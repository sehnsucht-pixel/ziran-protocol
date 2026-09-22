use anchor_lang::prelude::*;

use crate::constants::MAX_KEEPERS;
use crate::errors::MiningError;
use crate::state::ProtocolConfig;

/// TEMPORARY instruction (see constants::MAX_KEEPERS doc comment): adds a keeper to
/// tao-mining's embedded allowlist. This exists only so tao-mining can be built and
/// tested end to end before tao-keeper's real registry exists (ARCHITECTURE.md §6,
/// build order step 3). It has no access control beyond "anyone can call it," which
/// is intentionally unfit for production - do not deploy this instruction to a
/// cluster that isn't purely local/dev, and remove it once tao-keeper is wired in.
#[derive(Accounts)]
pub struct RegisterKeeper<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,

    /// CHECK: the keeper being registered need not sign - this is a dev-only stub.
    pub keeper: UncheckedAccount<'info>,
}

pub fn register_keeper_handler(ctx: Context<RegisterKeeper>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(
        !config.keepers.contains(&ctx.accounts.keeper.key()),
        MiningError::DuplicateVote
    );
    require!(config.keepers.len() < MAX_KEEPERS, MiningError::KeeperSetFull);
    config.keepers.push(ctx.accounts.keeper.key());
    Ok(())
}
