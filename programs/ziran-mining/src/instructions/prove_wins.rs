use anchor_lang::prelude::*;
use solana_sha256_hasher::hash;

use crate::character_hex_table::CHARACTER_HEX;
use crate::errors::MiningError;
use crate::merkle;
use crate::rewards::participation_score;
use crate::state::{MiningWindow, Participation, WalletTally, WindowStatus};

/// One entry of a wallet's confirmed tally, offered as a match (67D): where it sits in
/// the tally, the transaction's signature and landing slot, and the sibling hashes that
/// lead from it to the tally's fingerprint.
#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct WinProof {
    pub index: u32,
    pub tx_signature: [u8; 64],
    pub landing_slot: u64,
    pub siblings: Vec<[u8; 32]>,
}

/// The guess an attempt makes against a window's roll: the last nibble of
/// SHA-256(signature ‖ roll) (ARCHITECTURE.md §1.3; the same rule as resolve_outcomes).
pub(crate) fn guess(tx_signature: &[u8; 64], roll: &[u8; 32]) -> u8 {
    let mut preimage = [0u8; 64 + 32];
    preimage[..64].copy_from_slice(tx_signature);
    preimage[64..].copy_from_slice(roll);
    hash(&preimage).to_bytes()[31] & 0x0F
}

/// Permissionless (67D): once a window's outcome roll is captured, proves that wallets'
/// attempts matched the window's character - one entry per winning wallet, many in one
/// transaction. The program checks each entry is in the wallet's confirmed tally and
/// computes the match itself; nobody can hand it an outcome (§1.3).
///
/// `remaining_accounts` holds two writable accounts per proof: the wallet's tally record
/// and its participation record. A wallet already proven a winner is skipped; anything
/// else that doesn't hold fails the whole transaction. If nothing was proven, it fails
/// (no fee). Open from the roll's capture until the window is finalized; finalize waits
/// PROOF_GRACE_SLOTS after the capture so there is time.
#[derive(Accounts)]
#[instruction(window_index: u64)]
pub struct ProveWins<'info> {
    #[account(
        mut,
        seeds = [b"window", window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,
    /// Counted work (17A), both or neither (66D: proving is keeper work).
    pub worker: Option<Signer<'info>>,
    #[account(mut)]
    pub work: Option<Account<'info, crate::instructions::keeper_work::KeeperWork>>,
    // remaining_accounts: [tally, participation] per proof, both writable.
}

pub fn prove_wins_handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, ProveWins<'info>>,
    window_index: u64,
    proofs: Vec<WinProof>,
) -> Result<()> {
    let rem = ctx.remaining_accounts;
    require!(!proofs.is_empty() && rem.len() == proofs.len() * 2, MiningError::BadBatch);
    let window = &mut ctx.accounts.window;
    require!(window.tallies, MiningError::WindowUsesFacts);
    require!(window.status == WindowStatus::Closed, MiningError::WindowAlreadyFinalized);
    require!(window.roll_captured, MiningError::OutcomeRollNotYetDue);
    let roll = window.roll;
    let expected_hex = CHARACTER_HEX
        .get(window.target_character_index as usize)
        .copied()
        .ok_or(MiningError::AllCharactersRevealed)?;

    let mut proven = 0u32;
    let mut skipped: Option<MiningError> = None;
    for (proof, pair) in proofs.iter().zip(rem.chunks(2)) {
        let tally: Account<WalletTally> = Account::try_from(&pair[0])?;
        require_eq!(tally.window_index, window_index, MiningError::WindowMismatch);
        require!(tally.consensus_finalized, MiningError::ConsensusNotReached);
        let mut participation: Account<Participation> = Account::try_from(&pair[1])?;
        require_keys_eq!(participation.wallet, tally.wallet, MiningError::WindowMismatch);
        require_eq!(participation.window_index, window_index, MiningError::WindowMismatch);
        if participation.won {
            skipped = Some(MiningError::AlreadyWon);
            continue;
        }
        // The entry is the tally's, at a counted position, and inside its slot range
        // (which the vote already checked against the window and the blessing).
        require!(
            proof.landing_slot >= tally.first_slot
                && proof.landing_slot <= tally.last_slot
                && merkle::verify(
                    &tally.root,
                    merkle::leaf(&proof.tx_signature, proof.landing_slot),
                    proof.index,
                    tally.attempts,
                    &proof.siblings,
                ),
            MiningError::BadProof
        );
        require!(guess(&proof.tx_signature, &roll) == expected_hex, MiningError::NoMatch);
        // The wallet becomes a hash winner (once a window) and leaves the participation
        // pool's score - exactly as resolve_outcomes does for a matching fact.
        participation.won = true;
        window.hash_winners = window.hash_winners.checked_add(1).ok_or(MiningError::Overflow)?;
        window.total_score = window
            .total_score
            .checked_sub(u128::from(participation_score(participation.attempts)))
            .ok_or(MiningError::Overflow)?;
        participation.exit(&crate::ID)?;
        proven += 1;
    }
    if proven == 0 {
        return Err(skipped.unwrap_or(MiningError::BadBatch).into());
    }
    msg!("Window {}: proved {} hash winner(s)", window_index, proven);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_guess_is_the_last_nibble_of_signature_and_roll() {
        let sig = [3u8; 64];
        let roll = [9u8; 32];
        let mut pre = [0u8; 96];
        pre[..64].copy_from_slice(&sig);
        pre[64..].copy_from_slice(&roll);
        assert_eq!(guess(&sig, &roll), hash(&pre).to_bytes()[31] & 0x0F);
        assert!(guess(&sig, &roll) < 16);
    }
}
