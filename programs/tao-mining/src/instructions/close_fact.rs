use anchor_lang::prelude::*;

use crate::errors::MiningError;
use crate::state::{MiningFact, MiningWindow, WindowStatus};

/// Closes a mining fact once its window is fully settled, refunding its rent
/// (~0.0043 SOL) to whoever paid for it - normally the keeper that first reported
/// it. Without this, every mining transaction would cost keepers that rent forever.
///
/// Permissionless: after settlement a fact has no further use (its outcome is
/// already counted in the paid-out window), and the refund can only ever go to the
/// original payer, so anyone may crank it.
#[derive(Accounts)]
pub struct CloseFact<'info> {
    /// Any MiningFact account (Anchor verifies it's owned by this program and is a
    /// genuine MiningFact); its window is looked up from the fact's own data below.
    #[account(mut, close = rent_payer)]
    pub fact: Box<Account<'info, MiningFact>>,

    #[account(
        seeds = [b"window", fact.window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,

    /// CHECK: receives the refund; must be the fact's original rent payer.
    #[account(mut, address = fact.rent_payer)]
    pub rent_payer: UncheckedAccount<'info>,
}

pub fn close_fact_handler(ctx: Context<CloseFact>) -> Result<()> {
    require!(
        ctx.accounts.window.status == WindowStatus::Settled,
        MiningError::WindowNotSettled
    );
    msg!(
        "Closed fact for window {}; rent refunded to {}",
        ctx.accounts.fact.window_index,
        ctx.accounts.rent_payer.key()
    );
    Ok(())
}
