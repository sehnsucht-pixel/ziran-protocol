use anchor_lang::prelude::*;
use solana_sysvar::slot_hashes::PodSlotHashes;

use crate::constants::ROTATION_DELAY_SLOTS;
use crate::errors::MiningError;
use crate::instructions::resolve_outcome::{find_outcome_slot, OutcomeSlotLookup};
use crate::rotation::select_rotation;
use crate::state::{MiningWindow, ProtocolConfig};

/// Draws a window's keeper rotation (ARCHITECTURE.md §1.9, decisions B/C/K): up to
/// `config.rotation_size` keepers (7 at launch, governable 3-11) from ziran-keeper's
/// list of active keepers, chosen from the hash of the first produced slot at or after the window's rotation target slot (set when it
/// opened, 32 slots ahead). Until this runs, the previous window's keepers remain on
/// duty; from now on this rotation is. Permissionless and deterministic.
///
/// If nobody draws before that slot's hash ages out of SlotHashes, the draw re-arms
/// with a new future slot (as draw_lottery does) instead of leaving the window
/// without a rotation.
#[derive(Accounts)]
pub struct DrawRotation<'info> {
    #[account(
        mut,
        seeds = [b"window", window.window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,

    /// ziran-keeper's list of active keepers (header + raw entries).
    #[account(
        seeds = [ziran_keeper::KEEPER_LIST_SEED],
        bump = keeper_list.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_list: Box<Account<'info, ziran_keeper::KeeperList>>,

    /// ziran-keeper's registry, for the duty list's version (39G).
    #[account(
        seeds = [ziran_keeper::REGISTRY_SEED],
        bump = keeper_registry.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_registry: Box<Account<'info, ziran_keeper::KeeperRegistry>>,

    /// For the governed rotation size (step 4d-i-b).
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    /// Counted work (decision 17A), both or neither: a keeper that signs as `worker`
    /// and passes its own work record has this transaction counted toward its fee
    /// refund. Anyone else leaves both out and the step runs just the same.
    pub worker: Option<Signer<'info>>,
    #[account(mut)]
    pub work: Option<Account<'info, crate::instructions::keeper_work::KeeperWork>>,
}

pub fn draw_rotation_handler(ctx: Context<DrawRotation>) -> Result<()> {
    let window = &mut ctx.accounts.window;
    require!(!window.rotation_drawn, MiningError::RotationAlreadyDrawn);
    let clock = Clock::get()?;
    require!(clock.slot > window.rotation_target_slot, MiningError::RotationNotYetDue);

    // 39G: the list must be the one the window noted. If it changed since - a keeper
    // seasoned, stood down, returned, unstaking or slashed - nobody may draw from it once
    // the slot hash is known (so this comes before the hash is looked at): the draw
    // re-arms on a future slot and notes the list as it is now. The keepers on duty keep
    // serving meanwhile.
    let version = ctx.accounts.keeper_registry.list_version;
    if version != window.list_version {
        window.list_version = version;
        window.rotation_target_slot = clock
            .slot
            .checked_add(ROTATION_DELAY_SLOTS)
            .ok_or(MiningError::Overflow)?;
        msg!(
            "Window {} duty list changed since it was noted - draw re-armed for slot >= {}",
            window.window_index,
            window.rotation_target_slot
        );
        return Ok(());
    }

    let pod = PodSlotHashes::fetch().map_err(|_| error!(MiningError::SlotHashesUnavailable))?;
    let entries = pod
        .as_slice()
        .map_err(|_| error!(MiningError::SlotHashesUnavailable))?;
    let entry = match find_outcome_slot(entries, window.rotation_target_slot) {
        OutcomeSlotLookup::Found(i) => entries[i],
        OutcomeSlotLookup::NotYetAvailable => return err!(MiningError::RotationNotYetDue),
        OutcomeSlotLookup::Expired => {
            window.rotation_target_slot = clock
                .slot
                .checked_add(ROTATION_DELAY_SLOTS)
                .ok_or(MiningError::Overflow)?;
            msg!(
                "Window {} rotation slot aged out undrawn - re-armed for slot >= {}",
                window.window_index,
                window.rotation_target_slot
            );
            return Ok(());
        }
    };

    let count = ctx.accounts.keeper_list.count;
    require!(count > 0, MiningError::NoKeepers);
    let list_info = ctx.accounts.keeper_list.to_account_info();
    let data = list_info.try_borrow_data()?;
    let picks = select_rotation(&entry.hash.to_bytes(), count, u32::from(ctx.accounts.config.rotation_size));
    for (slot, &idx) in picks.iter().enumerate() {
        window.rotation[slot] =
            ziran_keeper::keeper_list_entry(&data, idx).ok_or(MiningError::Overflow)?;
    }
    window.rotation_len = picks.len() as u8;
    window.rotation_drawn = true;
    msg!(
        "Window {} rotation drawn: {} of {} keepers (slot {})",
        window.window_index,
        picks.len(),
        count,
        entry.slot
    );
    Ok(())
}
