use anchor_lang::prelude::*;

use crate::instructions::submit_ticket::MINING_KEY_SEED;
use crate::state::MiningKey;

/// The holder names their mining key (126H, 140C, 140G): one approval; it replaces any key
/// named before. The holder pays the record's rent, back when they remove it.
#[derive(Accounts)]
pub struct SetMiningKey<'info> {
    #[account(mut)]
    pub holder: Signer<'info>,

    #[account(init_if_needed, payer = holder, space = 8 + MiningKey::INIT_SPACE, seeds = [MINING_KEY_SEED, holder.key().as_ref()], bump)]
    pub mining_key: Box<Account<'info, MiningKey>>,

    pub system_program: Program<'info, System>,
}

/// The holder removes their mining key (140C): one approval; the record's rent back to them.
#[derive(Accounts)]
pub struct ClearMiningKey<'info> {
    #[account(mut)]
    pub holder: Signer<'info>,

    #[account(mut, close = holder, seeds = [MINING_KEY_SEED, holder.key().as_ref()], bump = mining_key.bump, has_one = holder)]
    pub mining_key: Box<Account<'info, MiningKey>>,
}

#[event]
pub struct MiningKeySet {
    pub holder: Pubkey,
    /// The key named; the default (all zeros) when removed.
    pub key: Pubkey,
}

pub fn set_mining_key_handler(ctx: Context<SetMiningKey>, key: Pubkey) -> Result<()> {
    let m = &mut ctx.accounts.mining_key;
    m.holder = ctx.accounts.holder.key();
    m.key = key;
    m.bump = ctx.bumps.mining_key;
    emit!(MiningKeySet { holder: m.holder, key });
    msg!("Mining key for {} is now {}", m.holder, key);
    Ok(())
}

pub fn clear_mining_key_handler(ctx: Context<ClearMiningKey>) -> Result<()> {
    emit!(MiningKeySet { holder: ctx.accounts.holder.key(), key: Pubkey::default() });
    msg!("Mining key for {} removed", ctx.accounts.holder.key());
    Ok(())
}
