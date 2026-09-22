use anchor_lang::prelude::*;

use crate::state::ProtocolConfig;

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = 8 + ProtocolConfig::INIT_SPACE,
        seeds = [b"config"],
        bump,
    )]
    pub config: Account<'info, ProtocolConfig>,

    pub system_program: Program<'info, System>,
}

pub fn initialize_handler(ctx: Context<Initialize>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    config.initializer = ctx.accounts.payer.key();
    config.characters_revealed = 0;
    config.blessed_wallet_count = 0;
    config.next_window_index = 0;
    config.keepers = Vec::new();
    config.bump = ctx.bumps.config;

    msg!("tao-mining protocol initialized");
    Ok(())
}
