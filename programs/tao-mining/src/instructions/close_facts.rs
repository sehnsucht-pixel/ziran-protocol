use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_lang::AccountsClose;

use crate::errors::MiningError;
use crate::state::{MiningFact, MiningWindow, WindowStatus};

/// Closes mining facts once their window is fully settled, many in one transaction
/// (batch voting, decision ZZZZZZZZ), refunding each one's rent (~0.0043 SOL) to whoever
/// paid for it - the treasury's deposit float, or the keeper that first reported it when
/// the float couldn't.
///
/// Not before one window's length after the window's scheduled end (28C): until then a
/// fact can be challenged as false (fact_challenge.rs).
///
/// Permissionless: after settlement a fact has no further use (its outcome is already
/// counted in the paid-out window), and the refund can only ever go to the recorded
/// payer, so anyone may crank it. `remaining_accounts` holds two writable accounts per
/// fact: the fact record and its recorded rent payer. A fact already closed is skipped;
/// if every one was, the transaction fails (no fee).
#[derive(Accounts)]
#[instruction(window_index: u64)]
pub struct CloseFacts<'info> {
    #[account(
        mut,
        seeds = [b"window", window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,
    // remaining_accounts: [fact, rent_payer] per fact, both writable.

    /// Counted work (decision 17A), both or neither: a keeper that signs as `worker`
    /// and passes its own work record has this transaction counted toward its fee
    /// refund. Anyone else leaves both out and the step runs just the same.
    pub worker: Option<Signer<'info>>,
    #[account(mut)]
    pub work: Option<Account<'info, crate::instructions::keeper_work::KeeperWork>>,
}

pub fn close_facts_handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, CloseFacts<'info>>,
    window_index: u64,
) -> Result<()> {
    let rem = ctx.remaining_accounts;
    require!(!rem.is_empty() && rem.len() % 2 == 0, MiningError::BadBatch);
    require!(
        ctx.accounts.window.status == WindowStatus::Settled,
        MiningError::WindowNotSettled
    );
    // 28C: a fact's record stands for one window's length after its window, so that it
    // can be challenged - nobody can clear the evidence away first.
    require!(
        crate::instructions::fact_challenge::facts_closable(Clock::get()?.unix_timestamp, ctx.accounts.window.closes_at),
        MiningError::FactsTooRecent
    );
    let mut closed = 0u32;
    for pair in rem.chunks(2) {
        if pair[0].owner == &system_program::ID {
            continue; // already closed
        }
        let fact: Account<MiningFact> = Account::try_from(&pair[0])?;
        require_eq!(fact.window_index, window_index, MiningError::WindowMismatch);
        // The refund goes to the recorded payer and nobody else.
        require_keys_eq!(pair[1].key(), fact.rent_payer, anchor_lang::error::ErrorCode::ConstraintAddress);
        fact.close(pair[1].clone())?;
        closed += 1;
    }
    require!(closed > 0, MiningError::NothingToClose);
    // 33B: once this reaches zero the window's own record can be retired.
    let window = &mut ctx.accounts.window;
    window.facts_open = window.facts_open.saturating_sub(closed);
    msg!("Window {}: closed {} fact(s), rent refunded to whoever paid it", window_index, closed);
    Ok(())
}
