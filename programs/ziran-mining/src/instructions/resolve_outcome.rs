use anchor_lang::prelude::*;
use solana_sha256_hasher::hash;
use solana_sysvar::slot_hashes::PodSlotHash;

use crate::character_hex_table::CHARACTER_HEX;
use crate::errors::MiningError;
use crate::rewards::participation_score;
use crate::state::{MiningFact, MiningWindow, Participation, WindowStatus};

/// Permissionless by design: once a fact has consensus and its window's outcome
/// roll is captured, *anyone* can trigger resolution and get the same, deterministic
/// answer, because the program computes the outcome itself from on-chain data. This
/// is the second half of the anti-grinding fix (ARCHITECTURE.md §1.3) - no keeper or
/// indexer input is trusted for the outcome itself, only for the
/// (wallet, signature, landing_slot) fact that consensus already finalized.
///
/// outcome_hash = SHA256(tx_signature ‖ window roll), where the roll comes from
/// blocks after the window's reporting deadline (decisions KKKKK-MMMMM,
/// capture_outcome_roll.rs). There's no time limit: the roll is stored on the window.
///
/// A match makes the wallet one of the window's hash winners (counted once per
/// wallet, however many of its attempts match): it moves from the participation
/// tally to the hash-winner tally that finalize_window uses to split rewards
/// (ARCHITECTURE.md §1.6). `finalize_window` waits until every confirmed fact in the
/// window is resolved, so no one can settle a window with winners left unresolved.
/// Permissionless: computes confirmed facts' outcomes on-chain, many in one transaction
/// (batch voting, decision ZZZZZZZZ). `remaining_accounts` holds two writable accounts per
/// fact: the fact record and its wallet's participation record for the window. A fact
/// already resolved is skipped; if every one was, the transaction fails (no fee).
#[derive(Accounts)]
#[instruction(window_index: u64)]
pub struct ResolveOutcomes<'info> {
    #[account(
        mut,
        seeds = [b"window", window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,
    // remaining_accounts: [fact, participation] per fact, both writable.

    /// Counted work (decision 17A), both or neither: a keeper that signs as `worker`
    /// and passes its own work record has this transaction counted toward its fee
    /// refund. Anyone else leaves both out and the step runs just the same.
    pub worker: Option<Signer<'info>>,
    #[account(mut)]
    pub work: Option<Account<'info, crate::instructions::keeper_work::KeeperWork>>,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum OutcomeSlotLookup {
    /// Index into the SlotHashes entries of the resolving slot.
    Found(usize),
    /// No block has been produced at or after the target slot yet.
    NotYetAvailable,
    /// The target slot has aged out of SlotHashes, so the first block at or after it
    /// can no longer be proven - the fact can never be resolved.
    Expired,
}

/// Find the FIRST produced slot at or after `target_slot` - used for the window's
/// outcome roll (capture_outcome_roll.rs), the rotation draw and the lottery.
///
/// Why not exactly `target_slot`: Solana leaders sometimes skip their slot (no block,
/// so no hash is ever recorded for it - a few percent of mainnet slots). Requiring the
/// exact slot would make every fact whose target happened to be skipped permanently
/// unresolvable. The first produced slot at or after the target is just as
/// unknowable at signing time, so the anti-grinding property (ARCHITECTURE.md §1.3)
/// is unchanged. The dev's decision, 2026-09-22.
///
/// `entries` is the SlotHashes sysvar as stored: sorted by slot, newest first, and
/// holding only *produced* slots (the most recent 512 of them).
pub(crate) fn find_outcome_slot(entries: &[PodSlotHash], target_slot: u64) -> OutcomeSlotLookup {
    // The history must still reach back to the target slot. If even the oldest
    // retained entry is newer than the target, a produced slot between the target
    // and that entry may already have been evicted, so we can no longer prove which
    // slot was "first at or after the target".
    match entries.last() {
        None => return OutcomeSlotLookup::NotYetAvailable,
        Some(oldest) if oldest.slot > target_slot => return OutcomeSlotLookup::Expired,
        Some(_) => {}
    }

    // Newest-first ordering means every entry with slot >= target_slot is a prefix of
    // the slice; the last element of that prefix is the earliest such slot.
    let at_or_after = entries.partition_point(|e| e.slot >= target_slot);
    match at_or_after {
        0 => OutcomeSlotLookup::NotYetAvailable,
        n => OutcomeSlotLookup::Found(n - 1),
    }
}

pub fn resolve_outcomes_handler<'info>(
    mut ctx: Context<'_, '_, 'info, 'info, ResolveOutcomes<'info>>,
    window_index: u64,
) -> Result<()> {
    let rem = ctx.remaining_accounts;
    require!(!rem.is_empty() && rem.len() % 2 == 0, MiningError::BadBatch);
    let window = &mut ctx.accounts.window;
    require!(
        matches!(window.status, WindowStatus::Open | WindowStatus::Closed),
        MiningError::WindowAlreadyFinalized
    );
    let roll_captured = window.roll_captured;
    let roll = window.roll;
    let roll_first_slot = window.roll_first_slot;
    let mut resolved = 0u32;

    for pair in rem.chunks(2) {
        let mut fact: Account<MiningFact> = Account::try_from(&pair[0])?;
        require_eq!(fact.window_index, window_index, MiningError::WindowMismatch);
        if fact.outcome_resolved {
            continue; // someone else got to it first
        }
        require!(fact.consensus_finalized, MiningError::ConsensusNotReached);
        require!(roll_captured, MiningError::OutcomeRollNotYetDue);
        // (Only this program creates participation records, each at its wallet's own
        // address for the window - so matching wallet and window identifies it.)
        let mut participation: Account<Participation> = Account::try_from(&pair[1])?;
        require_keys_eq!(participation.wallet, fact.wallet, MiningError::WindowMismatch);
        require_eq!(participation.window_index, window_index, MiningError::WindowMismatch);

        // outcome = sha256(signature || the window's roll); the last nibble is the guess.
        let mut preimage = [0u8; 64 + 32];
        preimage[..64].copy_from_slice(&fact.tx_signature);
        preimage[64..].copy_from_slice(&roll);
        let your_guess = hash(&preimage).to_bytes()[31] & 0x0F;
        let expected_hex = CHARACTER_HEX
            .get(fact.target_character_index as usize)
            .copied()
            .ok_or(MiningError::AllCharactersRevealed)?;

        fact.outcome_resolved = true;
        fact.outcome_slot = roll_first_slot;
        fact.won = your_guess == expected_hex;
        window.facts_resolved = window.facts_resolved.checked_add(1).ok_or(MiningError::Overflow)?;

        if fact.won && !participation.won {
            // The wallet becomes a hash winner (once per window, however many of its
            // attempts matched) and leaves the participation pool's score.
            participation.won = true;
            window.hash_winners = window.hash_winners.checked_add(1).ok_or(MiningError::Overflow)?;
            window.total_score = window
                .total_score
                .checked_sub(u128::from(participation_score(participation.attempts)))
                .ok_or(MiningError::Overflow)?;
            participation.exit(&crate::ID)?;
        }
        // Written back before the next fact is read (two facts can share a wallet).
        fact.exit(&crate::ID)?;
        resolved += 1;
    }
    require!(resolved > 0, MiningError::OutcomeAlreadyResolved);
    msg!("Window {}: resolved {} outcome(s)", window_index, resolved);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a SlotHashes-shaped slice (newest first) from produced slots.
    fn entries(produced_slots_newest_first: &[u64]) -> Vec<PodSlotHash> {
        produced_slots_newest_first
            .iter()
            .map(|&slot| PodSlotHash { slot, ..Default::default() })
            .collect()
    }

    fn found_slot(e: &[PodSlotHash], target: u64) -> Option<u64> {
        match find_outcome_slot(e, target) {
            OutcomeSlotLookup::Found(i) => Some(e[i].slot),
            _ => None,
        }
    }

    #[test]
    fn exact_target_slot_when_it_was_produced() {
        let e = entries(&[45, 44, 43, 42, 41, 40]);
        assert_eq!(found_slot(&e, 42), Some(42));
    }

    #[test]
    fn skipped_target_uses_first_produced_slot_after_it() {
        // 42 and 43 were skipped by their leaders.
        let e = entries(&[46, 45, 44, 41, 40]);
        assert_eq!(found_slot(&e, 42), Some(44));
    }

    #[test]
    fn not_yet_available_when_nothing_produced_at_or_after_target() {
        // Chain has only reached 41 (or 42.. were all skipped so far).
        let e = entries(&[41, 40, 39]);
        assert_eq!(find_outcome_slot(&e, 42), OutcomeSlotLookup::NotYetAvailable);
        assert_eq!(find_outcome_slot(&[], 42), OutcomeSlotLookup::NotYetAvailable);
    }

    #[test]
    fn expired_when_history_no_longer_reaches_the_target() {
        // Oldest retained entry is 50: whatever was first at/after 42 may be gone.
        let e = entries(&[60, 55, 50]);
        assert_eq!(find_outcome_slot(&e, 42), OutcomeSlotLookup::Expired);
    }

    #[test]
    fn oldest_entry_exactly_at_target_is_still_valid() {
        let e = entries(&[44, 43, 42]);
        assert_eq!(found_slot(&e, 42), Some(42));
    }

    #[test]
    fn oldest_entry_before_skipped_target_proves_first_produced_slot() {
        // History reaches back to 40, so nothing between 42 and 47 was evicted.
        let e = entries(&[49, 47, 40]);
        assert_eq!(found_slot(&e, 42), Some(47));
    }
}
