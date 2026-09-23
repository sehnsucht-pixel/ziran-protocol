use anchor_lang::prelude::*;
use solana_sha256_hasher::hash;
use solana_sysvar::slot_hashes::PodSlotHashes;

use crate::character_hex_table::CHARACTER_HEX;
use crate::constants::{RESOLUTION_DELAY_SLOTS, SLOT_HASHES_MAX_ENTRIES};
use crate::errors::MiningError;
use crate::state::MiningFact;

/// Permissionless by design: once a fact has consensus and its target slot exists,
/// *anyone* can trigger resolution and get the same, deterministic answer, because
/// the program computes the outcome itself from on-chain data it reads directly.
/// This is the second half of the anti-grinding fix (ARCHITECTURE.md §1.3) - no
/// keeper or indexer input is trusted for the outcome itself, only for the
/// (wallet, signature, landing_slot) fact that consensus already finalized.
///
/// No `SlotHashes` account needs to be passed in: `PodSlotHashes::fetch()` uses the
/// `sol_get_sysvar` syscall to read a single entry's worth of the sysvar directly,
/// rather than requiring the ~20KB SlotHashes account in the transaction's account
/// list and bincode-deserializing all of it (the old pattern, and needlessly
/// compute-expensive for what is a single lookup).
///
/// This only determines win/loss for one fact (ARCHITECTURE.md open items /
/// state.rs::MiningFact.won doc comment: it does not distribute rewards or advance
/// `characters_revealed` - that's the not-yet-built `finalize_window`, which needs
/// to aggregate every fact in a window per TAO-Technical-Architecture-v2.md's
/// `mining_phase()` before paying anyone).
#[derive(Accounts)]
pub struct ResolveOutcome<'info> {
    #[account(mut)]
    pub fact: Account<'info, MiningFact>,
}

pub fn resolve_outcome_handler(ctx: Context<ResolveOutcome>) -> Result<()> {
    let fact = &mut ctx.accounts.fact;
    require!(fact.consensus_finalized, MiningError::ConsensusNotReached);
    require!(!fact.outcome_resolved, MiningError::OutcomeAlreadyResolved);

    let clock = Clock::get()?;
    let target_slot = fact
        .landing_slot
        .checked_add(RESOLUTION_DELAY_SLOTS)
        .ok_or(MiningError::Overflow)?;
    // Strictly greater: the SlotHashes sysvar a bank at slot N sees holds entries for
    // slots < N only (each new bank appends its *parent's* hash). At clock.slot ==
    // target_slot the target's hash does not exist yet, and the lookup below would
    // fail with a misleading SlotHashExpired instead of "not yet due".
    require!(clock.slot > target_slot, MiningError::ResolutionNotYetDue);
    require!(
        clock.slot.saturating_sub(target_slot) < SLOT_HASHES_MAX_ENTRIES,
        MiningError::SlotHashExpired
    );

    let pod_slot_hashes =
        PodSlotHashes::fetch().map_err(|_| error!(MiningError::SlotHashExpired))?;
    let future_blockhash = pod_slot_hashes
        .get(&target_slot)
        .map_err(|_| error!(MiningError::SlotHashExpired))?
        .ok_or(error!(MiningError::SlotHashExpired))?;

    // outcome_hash = SHA256(tx_signature_bytes ‖ future_blockhash_bytes)
    // your_guess   = outcome_hash's last hex nibble (low 4 bits of the last byte -
    //                the same nibble a hex-string `digest[-1]` would print).
    // TAO-Technical-Architecture-v2.md "Hash Matching Algorithm" / "Appendix: Key
    // Formulas" - this is the exact 1/16 (6.25%) mechanic, not an approximation.
    let mut preimage = Vec::with_capacity(64 + 32);
    preimage.extend_from_slice(&fact.tx_signature);
    preimage.extend_from_slice(future_blockhash.as_ref());
    let outcome_hash = hash(&preimage);
    let last_byte = *outcome_hash.as_ref().last().unwrap();
    let your_guess = last_byte & 0x0F;

    let expected_hex = CHARACTER_HEX
        .get(fact.target_character_index as usize)
        .copied()
        .ok_or(MiningError::AllCharactersRevealed)?;

    fact.outcome_resolved = true;
    fact.won = your_guess == expected_hex;

    if fact.won {
        msg!(
            "Wallet {} matched (nibble {:x}) for character index {} - hash winner candidate, pending finalize_window",
            fact.wallet,
            your_guess,
            fact.target_character_index
        );
    } else {
        msg!(
            "Wallet {} did not match (got {:x}, needed {:x}) for character index {}",
            fact.wallet,
            your_guess,
            expected_hex,
            fact.target_character_index
        );
    }

    Ok(())
}
