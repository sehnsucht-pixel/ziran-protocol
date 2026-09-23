use anchor_lang::prelude::*;

use crate::constants::TOTAL_CHARACTERS;
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::state::{MiningWindow, ProtocolConfig, ProtocolPhase, WindowStatus};
use crate::timing::{blessing_slots_for_chapter, chapter_position};

/// Opens the next mining window (ARCHITECTURE.md §1.8). Window i mines character i.
///
/// Opened by a keeper - in the full design, the keepers next up in rotation. Until
/// rotation exists (step 3b), any active, staked keeper may.
///
/// Allowed only during Genesis, when no window is open, and once
/// `next_window_earliest_at` has passed (end of the Genesis countdown, the previous
/// window's close, or the end of a chapter's 12h meditation).
#[derive(Accounts)]
pub struct OpenWindow<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    pub keeper: Signer<'info>,

    /// The keeper's staked registration in tao-keeper; must be Active (keepers.rs).
    #[account(
        seeds = [tao_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = tao_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, tao_keeper::KeeperOperator>>,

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
    let config = &mut ctx.accounts.config;
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    require!(config.phase == ProtocolPhase::Genesis, MiningError::NotInGenesis);
    require!(!config.window_open, MiningError::WindowAlreadyOpen);
    require!(
        config.characters_revealed < TOTAL_CHARACTERS,
        MiningError::AllCharactersRevealed
    );

    let clock = Clock::get()?;
    require!(
        clock.unix_timestamp >= config.next_window_earliest_at,
        MiningError::NextWindowNotYetDue
    );

    let target = config.characters_revealed;
    let (chapter, _) = chapter_position(target).ok_or(MiningError::AllCharactersRevealed)?;

    let window = &mut ctx.accounts.window;
    window.window_index = config.next_window_index;
    window.status = WindowStatus::Open;
    window.chapter = chapter;
    window.opened_at_slot = clock.slot;
    window.opened_at = clock.unix_timestamp;
    window.closes_at = clock
        .unix_timestamp
        .checked_add(config.window_duration_secs)
        .ok_or(MiningError::Overflow)?;
    window.blessing_slots = blessing_slots_for_chapter(chapter);
    window.blessings_used = 0;
    window.closed_at_slot = 0;
    window.closed_at = 0;
    // Snapshot the mining target now - see MiningWindow::target_character_index.
    window.target_character_index = target;
    window.bump = ctx.bumps.window;

    config.window_open = true;
    config.next_window_index = config
        .next_window_index
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;

    msg!(
        "Opened mining window {} (chapter {}, character {}), closes at {}",
        window.window_index,
        chapter,
        target,
        window.closes_at
    );
    Ok(())
}
