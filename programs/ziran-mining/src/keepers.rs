//! Keeper checks against ziran-keeper's registry (ARCHITECTURE.md §1.9).
//!
//! Every keeper-only instruction takes the keeper's `Operator` account from
//! ziran-keeper, constrained to the PDA `[b"operator", keeper]` under ziran-keeper's
//! program ID - so it can only be that signer's own registration - and Anchor checks
//! it's genuinely owned by ziran-keeper. A keeper who never registered fails with
//! AccountNotInitialized; one who is unstaking fails here.

use anchor_lang::prelude::*;
use ziran_keeper::KeeperOperator;

use crate::errors::MiningError;

pub fn require_active_keeper(operator: &KeeperOperator) -> Result<()> {
    require!(operator.is_active(), MiningError::NotAKeeper);
    Ok(())
}

/// For what only a keeper on the duty list may do - signal a pause, a resume or a
/// wind-down, mark indexers (decisions 28B, 28E): a founding keeper, or one that has
/// served its 14 days of seasoning.
pub fn require_seasoned_keeper(operator: &KeeperOperator) -> Result<()> {
    require!(operator.is_active(), MiningError::NotAKeeper);
    require!(operator.is_seasoned(), MiningError::KeeperNotSeasoned);
    Ok(())
}
