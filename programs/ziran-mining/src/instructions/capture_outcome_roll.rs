use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;
use solana_sysvar::slot_hashes::{PodSlotHash, PodSlotHashes};

use crate::constants::OUTCOME_ROLL_SLOTS;
use crate::errors::MiningError;
use crate::instructions::resolve_outcome::{find_outcome_slot, OutcomeSlotLookup};
use crate::state::{MiningWindow, WindowStatus};

/// Permissionless: captures a closed window's outcome roll (decisions KKKKK-MMMMM,
/// ARCHITECTURE.md §1.3/§1.23): SHA-256 of the hashes of the first OUTCOME_ROLL_SLOTS
/// produced slots at or after `roll_target_slot` - the slot after the window's
/// reporting deadline, fixed when the window closed. Every attempt in the window is
/// then resolved against this one roll, at any pace (`resolve_outcomes`).
///
/// SlotHashes only remembers the last 512 produced slots (about 3.4 minutes). If
/// nobody captures the roll in that time, it re-arms at the next slot instead (as
/// the rotation and lottery draws do) - no fact can be voted by then, so a later roll
/// is just as unknowable to everyone who reported.
#[derive(Accounts)]
pub struct CaptureOutcomeRoll<'info> {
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

/// Result of looking for a window's roll in SlotHashes.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RollLookup {
    /// The first slot used, and the roll.
    Ready(u64, [u8; 32]),
    /// Fewer than OUTCOME_ROLL_SLOTS slots have been produced at or after the target.
    NotYetAvailable,
    /// The history no longer reaches back to the target.
    Expired,
}

/// `entries` is SlotHashes as stored: produced slots only, newest first.
pub(crate) fn roll_from_entries(entries: &[PodSlotHash], target_slot: u64) -> RollLookup {
    match find_outcome_slot(entries, target_slot) {
        OutcomeSlotLookup::Expired => RollLookup::Expired,
        OutcomeSlotLookup::NotYetAvailable => RollLookup::NotYetAvailable,
        // entries[0..=first] are exactly the produced slots at or after the target,
        // newest first; the roll takes the OUTCOME_ROLL_SLOTS oldest of them, in slot
        // order.
        OutcomeSlotLookup::Found(first) if first + 1 < OUTCOME_ROLL_SLOTS => RollLookup::NotYetAvailable,
        OutcomeSlotLookup::Found(first) => {
            let used: Vec<&[u8]> = (0..OUTCOME_ROLL_SLOTS)
                .map(|k| entries[first - k].hash.as_ref())
                .collect();
            RollLookup::Ready(entries[first].slot, hashv(&used).to_bytes())
        }
    }
}

pub fn capture_outcome_roll_handler(ctx: Context<CaptureOutcomeRoll>) -> Result<()> {
    let window = &mut ctx.accounts.window;
    require!(window.status == WindowStatus::Closed, MiningError::WindowNotClosed);
    require!(!window.roll_captured, MiningError::OutcomeRollAlreadyCaptured);
    let clock = Clock::get()?;
    require!(clock.slot > window.roll_target_slot, MiningError::OutcomeRollNotYetDue);

    let pod = PodSlotHashes::fetch().map_err(|_| error!(MiningError::SlotHashesUnavailable))?;
    let entries = pod
        .as_slice()
        .map_err(|_| error!(MiningError::SlotHashesUnavailable))?;
    match roll_from_entries(entries, window.roll_target_slot) {
        RollLookup::Ready(first_slot, roll) => {
            window.roll_first_slot = first_slot;
            window.roll = roll;
            window.roll_captured = true;
            window.roll_captured_at_slot = clock.slot;
            msg!("Window {} outcome roll captured from slots from {}", window.window_index, first_slot);
        }
        RollLookup::NotYetAvailable => return err!(MiningError::OutcomeRollNotYetDue),
        RollLookup::Expired => {
            window.roll_target_slot = clock.slot.checked_add(1).ok_or(MiningError::Overflow)?;
            msg!(
                "Window {} outcome roll aged out uncaptured - re-armed for slot >= {}",
                window.window_index,
                window.roll_target_slot
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use solana_sha256_hasher::hashv;

    /// Produced slots, newest first, each with a distinct hash.
    fn entries(produced_newest_first: &[u64]) -> Vec<PodSlotHash> {
        produced_newest_first
            .iter()
            .map(|&slot| {
                let mut e = PodSlotHash { slot, ..Default::default() };
                let mut h = [0u8; 32];
                h[..8].copy_from_slice(&slot.to_le_bytes());
                e.hash = h.into();
                e
            })
            .collect()
    }
    fn slot_hash(slot: u64) -> [u8; 32] {
        let mut h = [0u8; 32];
        h[..8].copy_from_slice(&slot.to_le_bytes());
        h
    }

    #[test]
    fn roll_hashes_the_first_32_produced_slots_in_order() {
        // Produced 90..=140; target 100.
        let all: Vec<u64> = (90..=140).rev().collect();
        let e = entries(&all);
        let want: Vec<[u8; 32]> = (100..132).map(slot_hash).collect();
        let refs: Vec<&[u8]> = want.iter().map(|h| h.as_ref()).collect();
        assert_eq!(roll_from_entries(&e, 100), RollLookup::Ready(100, hashv(&refs).to_bytes()));
    }

    #[test]
    fn skipped_slots_are_passed_over() {
        // 100-103 skipped (one producer's four slots): the roll starts at 104 and
        // takes the next 32 produced slots, skipping 110 too.
        let produced: Vec<u64> = (90..=150).rev().filter(|s| !(100..=103).contains(s) && *s != 110).collect();
        let e = entries(&produced);
        let used: Vec<u64> = (104..=150).filter(|s| *s != 110).take(32).collect();
        assert_eq!(used.len(), 32);
        let want: Vec<[u8; 32]> = used.iter().map(|&s| slot_hash(s)).collect();
        let refs: Vec<&[u8]> = want.iter().map(|h| h.as_ref()).collect();
        assert_eq!(roll_from_entries(&e, 100), RollLookup::Ready(104, hashv(&refs).to_bytes()));
    }

    #[test]
    fn waits_for_all_32_slots() {
        // Only 31 produced at or after the target.
        let e = entries(&(90..=130).rev().collect::<Vec<u64>>());
        assert_eq!(roll_from_entries(&e, 100), RollLookup::NotYetAvailable);
        let e = entries(&(90..=99).rev().collect::<Vec<u64>>());
        assert_eq!(roll_from_entries(&e, 100), RollLookup::NotYetAvailable);
    }

    #[test]
    fn expires_when_history_no_longer_reaches_the_target() {
        let e = entries(&(110..=200).rev().collect::<Vec<u64>>());
        assert_eq!(roll_from_entries(&e, 100), RollLookup::Expired);
    }

    #[test]
    fn roll_count_is_32() {
        assert_eq!(OUTCOME_ROLL_SLOTS, 32);
    }
}
