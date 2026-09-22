use anchor_lang::prelude::*;
use anchor_lang::solana_program::hash::hash;
use solana_sysvar::slot_hashes::PodSlotHashes;

use crate::constants::{RESOLUTION_DELAY_SLOTS, SLOT_HASHES_MAX_ENTRIES, TOTAL_CHARACTERS};
use crate::errors::MiningError;
use crate::state::{MiningFact, ProtocolConfig};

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
#[derive(Accounts)]
pub struct ResolveOutcome<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,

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
    require!(clock.slot >= target_slot, MiningError::ResolutionNotYetDue);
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
    let mut preimage = Vec::with_capacity(64 + 32);
    preimage.extend_from_slice(&fact.tx_signature);
    preimage.extend_from_slice(future_blockhash.as_ref());
    let outcome_hash = hash(&preimage);
    let last_byte = *outcome_hash.as_ref().last().unwrap();

    // TODO(confirm against TAO-Technical-Architecture-v2.md): the exact win
    // threshold/probability function over `last_byte` is not yet specified in the
    // docs brought into this session. Placeholder below assumes a uniform-odds
    // scheme calibrated so remaining unrevealed characters are drawn down over the
    // protocol's designed mining lifetime; DO NOT treat this threshold as final.
    let config = &mut ctx.accounts.config;
    let remaining = TOTAL_CHARACTERS.saturating_sub(config.characters_revealed);
    let won = remaining > 0 && (last_byte as u32) < win_threshold_placeholder();

    fact.outcome_resolved = true;
    fact.won = won;

    if won {
        fact.revealed_character_index = config.characters_revealed;
        config.characters_revealed = config
            .characters_revealed
            .checked_add(1)
            .ok_or(MiningError::Overflow)?;
        msg!(
            "Wallet {} won: revealed character index {}",
            fact.wallet,
            fact.revealed_character_index
        );
    } else {
        msg!("Wallet {} did not win this fact", fact.wallet);
    }

    Ok(())
}

/// Placeholder win-probability threshold over a uniformly distributed byte (0-255).
/// See TODO above - must be replaced with the real formula once the technical
/// architecture doc is available in this repo.
fn win_threshold_placeholder() -> u32 {
    26 // ~10% placeholder odds per attempt
}
