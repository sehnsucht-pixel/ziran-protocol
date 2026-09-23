use anchor_lang::prelude::*;

use crate::constants::{GENESIS_COUNTDOWN_SECS, MEDITATION_DURATION_SECS, WINDOW_DURATION_SECS};
use crate::state::{ProtocolConfig, ProtocolPhase};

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
    config.phase = ProtocolPhase::PreGenesis;
    config.genesis_starts_at = 0;
    config.window_open = false;
    config.blessing_lamports_collected = 0;
    config.acceleration_lamports_collected = 0;
    config.next_window_earliest_at = 0;
    config.window_duration_secs = WINDOW_DURATION_SECS;
    config.meditation_duration_secs = MEDITATION_DURATION_SECS;
    config.genesis_countdown_secs = GENESIS_COUNTDOWN_SECS;
    config.bump = ctx.bumps.config;

    #[cfg(feature = "test-timing")]
    msg!("WARNING: test-timing build - short windows, NOT for deployment");

    msg!("tao-mining protocol initialized");
    Ok(())
}
