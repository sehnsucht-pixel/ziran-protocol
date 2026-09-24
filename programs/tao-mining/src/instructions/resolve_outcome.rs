use anchor_lang::prelude::*;
use solana_sha256_hasher::hash;
use solana_sysvar::slot_hashes::{PodSlotHash, PodSlotHashes};

use crate::character_hex_table::CHARACTER_HEX;
use crate::constants::RESOLUTION_DELAY_SLOTS;
use crate::errors::MiningError;
use crate::rewards::participation_score;
use crate::state::{MiningFact, MiningWindow, Participation, WindowStatus};

/// Permissionless by design: once a fact has consensus and its target slot exists,
/// *anyone* can trigger resolution and get the same, deterministic answer, because
/// the program computes the outcome itself from on-chain data it reads directly.
/// This is the second half of the anti-grinding fix (ARCHITECTURE.md §1.3) - no
/// keeper or indexer input is trusted for the outcome itself, only for the
/// (wallet, signature, landing_slot) fact that consensus already finalized.
///
/// No `SlotHashes` account needs to be passed in: `PodSlotHashes::fetch()` uses the
/// `sol_get_sysvar` syscall to read the sysvar directly, rather than requiring the
/// ~20KB SlotHashes account in the transaction's account list and
/// bincode-deserializing all of it.
///
/// A match makes the wallet one of the window's hash winners (counted once per
/// wallet, however many of its attempts match): it moves from the participation
/// tally to the hash-winner tally that finalize_window uses to split rewards
/// (ARCHITECTURE.md §1.6). Once a window is finalized, its outcomes are locked:
/// facts still unresolved then simply count as non-matching attempts.
#[derive(Accounts)]
pub struct ResolveOutcome<'info> {
    #[account(mut)]
    pub fact: Box<Account<'info, MiningFact>>,

    #[account(
        mut,
        seeds = [b"window", fact.window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,

    #[account(
        mut,
        seeds = [b"participation", fact.window_index.to_le_bytes().as_ref(), fact.wallet.as_ref()],
        bump = participation.bump,
    )]
    pub participation: Box<Account<'info, Participation>>,
}

/// Result of looking up which slot's hash resolves a fact.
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

/// Choose the slot whose hash resolves a fact: the FIRST produced slot at or after
/// `target_slot` (= landing_slot + RESOLUTION_DELAY_SLOTS).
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

pub fn resolve_outcome_handler(mut ctx: Context<ResolveOutcome>) -> Result<()> {
    let accounts = &mut ctx.accounts;
    require!(
        matches!(accounts.window.status, WindowStatus::Open | WindowStatus::Closed),
        MiningError::WindowAlreadyFinalized
    );
    let fact = &mut accounts.fact;
    require!(fact.consensus_finalized, MiningError::ConsensusNotReached);
    require!(!fact.outcome_resolved, MiningError::OutcomeAlreadyResolved);

    let clock = Clock::get()?;
    let target_slot = fact
        .landing_slot
        .checked_add(RESOLUTION_DELAY_SLOTS)
        .ok_or(MiningError::Overflow)?;
    // Strictly greater: the SlotHashes sysvar a bank at slot N sees holds entries for
    // slots < N only (each new bank appends its *parent's* hash), so no slot at or
    // after the target can be in it before then.
    require!(clock.slot > target_slot, MiningError::ResolutionNotYetDue);

    let pod_slot_hashes =
        PodSlotHashes::fetch().map_err(|_| error!(MiningError::SlotHashesUnavailable))?;
    let entries = pod_slot_hashes
        .as_slice()
        .map_err(|_| error!(MiningError::SlotHashesUnavailable))?;
    let resolving = match find_outcome_slot(entries, target_slot) {
        OutcomeSlotLookup::Found(i) => entries[i],
        OutcomeSlotLookup::NotYetAvailable => return err!(MiningError::ResolutionNotYetDue),
        OutcomeSlotLookup::Expired => return err!(MiningError::SlotHashExpired),
    };

    // outcome_hash = SHA256(tx_signature_bytes ‖ future_blockhash_bytes)
    // your_guess   = outcome_hash's last hex nibble (low 4 bits of the last byte -
    //                the same nibble a hex-string `digest[-1]` would print).
    // TAO-Technical-Architecture-v2.md "Hash Matching Algorithm" / "Appendix: Key
    // Formulas" - this is the exact 1/16 (6.25%) mechanic, not an approximation.
    let mut preimage = [0u8; 64 + 32];
    preimage[..64].copy_from_slice(&fact.tx_signature);
    preimage[64..].copy_from_slice(resolving.hash.as_ref());
    let outcome_hash = hash(&preimage);
    let your_guess = outcome_hash.to_bytes()[31] & 0x0F;

    let expected_hex = CHARACTER_HEX
        .get(fact.target_character_index as usize)
        .copied()
        .ok_or(MiningError::AllCharactersRevealed)?;

    fact.outcome_resolved = true;
    fact.outcome_slot = resolving.slot;
    fact.won = your_guess == expected_hex;

    if fact.won {
        let participation = &mut accounts.participation;
        if !participation.won {
            participation.won = true;
            let window = &mut accounts.window;
            window.hash_winners = window
                .hash_winners
                .checked_add(1)
                .ok_or(MiningError::Overflow)?;
            window.total_score = window
                .total_score
                .checked_sub(u128::from(participation_score(participation.attempts)))
                .ok_or(MiningError::Overflow)?;
        }
        msg!(
            "Wallet {} matched (nibble {:x}, slot {}) for character index {} - hash winner candidate, hash winner for this window",
            fact.wallet,
            your_guess,
            resolving.slot,
            fact.target_character_index
        );
    } else {
        msg!(
            "Wallet {} did not match (got {:x}, needed {:x}, slot {}) for character index {}",
            fact.wallet,
            your_guess,
            expected_hex,
            resolving.slot,
            fact.target_character_index
        );
    }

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
