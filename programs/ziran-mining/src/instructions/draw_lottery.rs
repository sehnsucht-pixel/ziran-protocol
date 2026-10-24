use anchor_lang::prelude::*;
use solana_sysvar::slot_hashes::PodSlotHashes;

use crate::constants::LOTTERY_DELAY_SLOTS;
use crate::errors::MiningError;
use crate::instructions::resolve_outcome::{find_outcome_slot, OutcomeSlotLookup};
use crate::state::{MiningWindow, WindowStatus};

/// Draws a finalized window's lottery winner (ARCHITECTURE.md §1.6): one entry per
/// participating wallet, winner = (hash of the first produced slot at or after the
/// lottery target slot) mod participants. The target slot was set at finalization,
/// 32 slots in the future, so nobody knew the hash when the participants were
/// frozen. Permissionless and deterministic - anyone gets the same answer.
///
/// If nobody draws before that slot's hash ages out of SlotHashes (~512 produced
/// slots, a few minutes), the draw re-arms with a new future slot rather than leaving
/// the window stuck forever. That gives no one an advantage: the new hash is just as
/// unknowable, and any keeper (or anyone) can draw the moment the first one exists.
#[derive(Accounts)]
pub struct DrawLottery<'info> {
    #[account(
        mut,
        seeds = [b"window", window.window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,

    /// Counted work (decision 17A), both or neither: a keeper that signs as `worker`
    /// and passes its own work record has this transaction counted toward its fee
    /// refund. Anyone else leaves both out and the step runs just the same.
    pub worker: Option<Signer<'info>>,
    #[account(mut)]
    pub work: Option<Account<'info, crate::instructions::keeper_work::KeeperWork>>,
}

pub fn draw_lottery_handler(ctx: Context<DrawLottery>) -> Result<()> {
    let window = &mut ctx.accounts.window;
    require!(window.status == WindowStatus::Finalized, MiningError::LotteryNotPending);
    let clock = Clock::get()?;
    require!(clock.slot > window.lottery_target_slot, MiningError::LotteryNotYetDue);

    let pod = PodSlotHashes::fetch().map_err(|_| error!(MiningError::SlotHashesUnavailable))?;
    let entries = pod
        .as_slice()
        .map_err(|_| error!(MiningError::SlotHashesUnavailable))?;
    match find_outcome_slot(entries, window.lottery_target_slot) {
        OutcomeSlotLookup::Found(i) => {
            let entry = entries[i];
            let bytes = entry.hash.to_bytes();
            let mut low = [0u8; 16];
            low.copy_from_slice(&bytes[..16]);
            let seed = u128::from_le_bytes(low);
            window.lottery_winner_index = (seed % u128::from(window.participants)) as u32;
            window.lottery_draw_slot = entry.slot;
            window.status = WindowStatus::Distributing;
            msg!(
                "Window {} lottery: participant {} of {} (slot {})",
                window.window_index,
                window.lottery_winner_index,
                window.participants,
                entry.slot
            );
        }
        OutcomeSlotLookup::NotYetAvailable => return err!(MiningError::LotteryNotYetDue),
        OutcomeSlotLookup::Expired => {
            window.lottery_target_slot = clock
                .slot
                .checked_add(LOTTERY_DELAY_SLOTS)
                .ok_or(MiningError::Overflow)?;
            msg!(
                "Window {} lottery slot aged out undrawn - re-armed for slot >= {}",
                window.window_index,
                window.lottery_target_slot
            );
        }
    }
    Ok(())
}
