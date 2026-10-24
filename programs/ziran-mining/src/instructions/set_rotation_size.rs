use anchor_lang::prelude::*;

use crate::constants::{MAX_ROTATION_SIZE, MIN_ROTATION_SIZE};
use crate::errors::MiningError;
use crate::state::ProtocolConfig;

/// Changes how many keepers are drawn per window, within 3-11 (step 4d-i-b, decision
/// TTT). Only ziran-governance's signer PDA can call this: it applies a passed proposal.
/// Takes effect from the next rotation drawn; a window already drawn keeps its own.
/// ziran-mining never depends on ziran-governance, so the governance program id and its
/// signer seed are the ones ziran-amm hardcodes for `set_fee`.
#[derive(Accounts)]
pub struct SetRotationSize<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    /// ziran-governance's signer PDA - nobody else can produce this signature.
    #[account(
        seeds = [ziran_amm::GOVERNANCE_AUTHORITY_SEED],
        bump,
        seeds::program = ziran_amm::ZIRAN_GOVERNANCE_ID,
    )]
    pub governance_authority: Signer<'info>,
}

pub fn set_rotation_size_handler(ctx: Context<SetRotationSize>, size: u8) -> Result<()> {
    require!(
        (MIN_ROTATION_SIZE..=MAX_ROTATION_SIZE).contains(&size),
        MiningError::RotationSizeOutOfBounds
    );
    ctx.accounts.config.rotation_size = size;
    msg!("Keeper rotation size set to {}", size);
    Ok(())
}
