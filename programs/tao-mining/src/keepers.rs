//! Keeper checks against tao-keeper's registry (ARCHITECTURE.md §1.9).
//!
//! Every keeper-only instruction takes the keeper's `Operator` account from
//! tao-keeper, constrained to the PDA `[b"operator", keeper]` under tao-keeper's
//! program ID - so it can only be that signer's own registration - and Anchor checks
//! it's genuinely owned by tao-keeper. A keeper who never registered fails with
//! AccountNotInitialized; one who is unstaking fails here.

use anchor_lang::prelude::*;
use tao_keeper::KeeperOperator;

use crate::errors::MiningError;

pub fn require_active_keeper(operator: &KeeperOperator) -> Result<()> {
    require!(operator.is_active(), MiningError::NotAKeeper);
    Ok(())
}
