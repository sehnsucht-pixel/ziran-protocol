//! tao-governance
//!
//! STUB — scoped for a later build-order step (see ARCHITECTURE.md §6 "Build Order").
//! Per the passover handoff, tao-mining (step 2) is built and signed off on first;
//! this program is filled in during steps 3-4. Do not add logic here yet without
//! updating ARCHITECTURE.md first.

use anchor_lang::prelude::*;

declare_id!("FcRV921q2L1dWh9fgkbLanNVKBmLKu1ftEMU6SXdeAiF");

#[program]
pub mod tao_governance {
    use super::*;

    pub fn initialize(_ctx: Context<Initialize>) -> Result<()> {
        Ok(())
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub system_program: Program<'info, System>,
}
