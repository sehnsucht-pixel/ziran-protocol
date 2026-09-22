use anchor_lang::prelude::*;

use crate::constants::TOTAL_CHARACTERS;
use crate::errors::MiningError;
use crate::state::{MiningWindow, ProtocolConfig, WindowStatus};

#[derive(Accounts)]
pub struct OpenWindow<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,

    #[account(
        init,
        payer = payer,
        space = 8 + MiningWindow::INIT_SPACE,
        seeds = [b"window", config.next_window_index.to_le_bytes().as_ref()],
        bump,
    )]
    pub window: Account<'info, MiningWindow>,

    pub system_program: Program<'info, System>,
}

pub fn open_window_handler(ctx: Context<OpenWindow>) -> Result<()> {
    require!(
        ctx.accounts.config.characters_revealed < TOTAL_CHARACTERS,
        MiningError::AllCharactersRevealed
    );

    let clock = Clock::get()?;
    let config = &mut ctx.accounts.config;

    let window = &mut ctx.accounts.window;
    window.window_index = config.next_window_index;
    window.opened_at_slot = clock.slot;
    window.status = WindowStatus::Open;
    // Snapshot the mining target now - see MiningWindow::target_character_index.
    window.target_character_index = config.characters_revealed;
    window.bump = ctx.bumps.window;

    config.next_window_index = config
        .next_window_index
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;

    msg!("Opened mining window {}", window.window_index);
    Ok(())
}
