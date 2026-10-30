use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_lang::AccountsClose;

use crate::errors::MiningError;
use crate::state::{MiningWindow, WalletTally, WindowStatus};

/// Closes a settled window's wallet tallies, many in one transaction, refunding each
/// one's rent to whoever paid it (the deposit float, or the first keeper to vote when
/// the float couldn't) - as `close_facts` does for facts (67E).
///
/// Not before one window's length after the window's scheduled end (28C): a tally stands
/// that long so it can be challenged (66E, piece 2). Permissionless: the refund only ever
/// goes to the recorded payer. `remaining_accounts` holds two writable accounts per
/// tally: the record and its rent payer. One already closed is skipped; if all were, the
/// transaction fails (no fee).
#[derive(Accounts)]
#[instruction(window_index: u64)]
pub struct CloseTallies<'info> {
    #[account(
        mut,
        seeds = [b"window", window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,
    pub worker: Option<Signer<'info>>,
    #[account(mut)]
    pub work: Option<Account<'info, crate::instructions::keeper_work::KeeperWork>>,
    // remaining_accounts: [tally, rent_payer] per tally, both writable.
}

pub fn close_tallies_handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, CloseTallies<'info>>,
    window_index: u64,
) -> Result<()> {
    let rem = ctx.remaining_accounts;
    require!(!rem.is_empty() && rem.len() % 2 == 0, MiningError::BadBatch);
    require!(ctx.accounts.window.status == WindowStatus::Settled, MiningError::WindowNotSettled);
    require!(
        crate::instructions::fact_challenge::facts_closable(Clock::get()?.unix_timestamp, ctx.accounts.window.closes_at),
        MiningError::FactsTooRecent
    );
    let mut closed = 0u32;
    for pair in rem.chunks(2) {
        if pair[0].owner == &system_program::ID {
            continue; // already closed
        }
        let tally: Account<WalletTally> = Account::try_from(&pair[0])?;
        require_eq!(tally.window_index, window_index, MiningError::WindowMismatch);
        require_keys_eq!(pair[1].key(), tally.rent_payer, anchor_lang::error::ErrorCode::ConstraintAddress);
        tally.close(pair[1].clone())?;
        closed += 1;
    }
    require!(closed > 0, MiningError::NothingToClose);
    let window = &mut ctx.accounts.window;
    window.tallies_open = window.tallies_open.saturating_sub(closed);
    msg!("Window {}: closed {} wallet tally(ies), rent refunded to whoever paid it", window_index, closed);
    Ok(())
}
