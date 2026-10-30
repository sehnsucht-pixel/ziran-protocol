use anchor_lang::prelude::*;

use crate::constants::WINDOW_RETENTION_WINDOWS;
use crate::errors::MiningError;
use crate::state::{MiningWindow, ProtocolConfig, WindowStatus};

/// Retires a window's record once it is long settled (decision 33B, dev 2026-10-11):
/// closes it and returns its deposit to whoever paid it - the treasury's deposit float,
/// or the keeper that opened the window when the float couldn't cover it.
///
/// Without this every window would lock about 0.0076 SOL for ever: 40 SOL over Genesis
/// and 22 SOL a year after it - out of the keepers' pockets before 33A, out of the
/// float's after it.
///
/// Permissionless: the deposit can only go to the recorded payer. Allowed when
/// - the window is settled (every participant paid, its whole reward minted);
/// - every one of its fact records is closed (closing a fact needs its window);
/// - WINDOW_RETENTION_WINDOWS (56) newer windows have opened - 7 days. Nothing in the
///   protocol reads a window that old: the next window needs only the one before it, an
///   accusation the last two.
///
/// What goes with it: the chain no longer holds that window's details (who was on duty,
/// its tallies, its roll). The transactions that made them stay on the chain for ever,
/// and the site keeps its own history of every window.
#[derive(Accounts)]
#[instruction(window_index: u64)]
pub struct RetireWindow<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    #[account(
        mut,
        close = rent_payer,
        seeds = [b"window", window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,

    /// CHECK: whoever paid the record's deposit - pinned to the address in the record.
    #[account(mut, address = window.rent_payer)]
    pub rent_payer: UncheckedAccount<'info>,

    /// Counted work (decision 17A), both or neither: a keeper that signs as `worker`
    /// and passes its own work record has this transaction counted toward its fee
    /// refund. Anyone else leaves both out and the step runs just the same.
    pub worker: Option<Signer<'info>>,
    #[account(mut)]
    pub work: Option<Account<'info, crate::instructions::keeper_work::KeeperWork>>,
}

/// Whether window `index` is old enough to retire when `next_window_index` windows
/// have been opened: at least WINDOW_RETENTION_WINDOWS newer ones.
pub fn old_enough_to_retire(index: u64, next_window_index: u64) -> bool {
    next_window_index > index.saturating_add(WINDOW_RETENTION_WINDOWS)
}

pub fn retire_window_handler(ctx: Context<RetireWindow>, window_index: u64) -> Result<()> {
    let window = &ctx.accounts.window;
    require!(
        old_enough_to_retire(window_index, ctx.accounts.config.next_window_index),
        MiningError::WindowTooRecent
    );
    require!(window.status == WindowStatus::Settled, MiningError::WindowNotSettled);
    require!(window.facts_open == 0, MiningError::FactsStillOpen);
    require!(window.tallies_open == 0, MiningError::FactsStillOpen);
    // The review: a payout record that never reached consensus is closed first, so its
    // deposit goes back to whoever paid it (it can't be closed once the window is gone).
    require!(window.participations_open == 0, MiningError::FactsStillOpen);
    msg!(
        "Window {} retired: its record is closed and its deposit returned to {}",
        window_index,
        window.rent_payer
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_is_retired_only_after_56_newer_ones() {
        assert_eq!(WINDOW_RETENTION_WINDOWS, 56);
        // Window 0: windows 1..=56 are the 56 newer ones, so 57 must have been opened.
        assert!(!old_enough_to_retire(0, 1));
        assert!(!old_enough_to_retire(0, 56));
        assert!(old_enough_to_retire(0, 57));
        assert!(!old_enough_to_retire(100, 156));
        assert!(old_enough_to_retire(100, 157));
        // The newest window, and one that doesn't exist yet: never.
        assert!(!old_enough_to_retire(10, 11));
        assert!(!old_enough_to_retire(10, 5));
        assert!(!old_enough_to_retire(u64::MAX, u64::MAX));
    }
}
