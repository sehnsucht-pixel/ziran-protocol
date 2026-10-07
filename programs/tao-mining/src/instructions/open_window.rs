use anchor_lang::prelude::*;

use crate::constants::{
    LIVENESS_FALLBACK_SECS, MAX_FACT_VOTES, MIN_ACTIVE_KEEPERS, ROTATION_DELAY_SLOTS, TOTAL_CHARACTERS,
};
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::state::{MiningWindow, ProtocolConfig, ProtocolPhase, WindowStatus};
use crate::timing::{blessing_slots_for_chapter, chapter_position, window_target};

/// Opens the next mining window (ARCHITECTURE.md §1.8). Window i mines character i.
///
/// Who may open it (§1.9, decisions D/K/L, dev 2026-09-22):
/// - window 0: any active, staked keeper;
/// - afterwards: a keeper on duty for the previous window - the outgoing keepers
///   open the next window and stay on duty in it until its own rotation is drawn,
///   then pass the mantle;
/// - liveness fallback: once the window is 30 minutes overdue, any active keeper.
///
/// Not while fewer than MIN_ACTIVE_KEEPERS (3) keepers are active (decisions 13G, 14D):
/// with one or two, "2/3 of the keepers" is a single operator's say. Windows already
/// open still close, settle and pay - only opening a new one waits for a third keeper.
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
    /// CHECK: this keeper's work record (decision 17A; keeper_work.rs) - pinned to its
    /// address. It may not exist: then this transaction just isn't counted.
    #[account(mut, seeds = [tao_treasury::payouts::WORK_SEED, keeper.key().as_ref()], bump)]
    pub work: UncheckedAccount<'info>,

    /// tao-keeper's registry: how many keepers are active (the 3-keeper floor, 13G).
    #[account(
        seeds = [tao_keeper::REGISTRY_SEED],
        bump = keeper_registry.bump,
        seeds::program = tao_keeper::ID,
    )]
    pub keeper_registry: Box<Account<'info, tao_keeper::KeeperRegistry>>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    /// The previous window (required for every window after window 0): its on-duty
    /// keepers are who may open this one, and who carry over into it.
    #[account(
        seeds = [b"window", config.next_window_index.saturating_sub(1).to_le_bytes().as_ref()],
        bump = previous_window.bump,
    )]
    pub previous_window: Option<Box<Account<'info, MiningWindow>>>,

    #[account(
        init,
        payer = payer,
        space = 8 + MiningWindow::INIT_SPACE,
        seeds = [b"window", config.next_window_index.to_le_bytes().as_ref()],
        bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,

    pub system_program: Program<'info, System>,
}

pub fn open_window_handler(ctx: Context<OpenWindow>) -> Result<()> {
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    require!(
        ctx.accounts.keeper_registry.active_count >= MIN_ACTIVE_KEEPERS,
        MiningError::TooFewKeepers
    );
    let config = &mut ctx.accounts.config;
    require!(!config.paused, MiningError::ProtocolPaused);
    require!(config.wound_down_at == 0, MiningError::WoundDown);
    // Genesis, then the Eternal Journey's ceremonial windows forever (step 4e-i).
    let eternal = config.phase == ProtocolPhase::EternalJourney;
    require!(config.phase == ProtocolPhase::Genesis || eternal, MiningError::NotInGenesis);
    require!(!config.window_open, MiningError::WindowAlreadyOpen);
    require!(
        eternal || config.characters_revealed < TOTAL_CHARACTERS,
        MiningError::AllCharactersRevealed
    );

    let clock = Clock::get()?;
    require!(
        clock.unix_timestamp >= config.next_window_earliest_at,
        MiningError::NextWindowNotYetDue
    );

    // Duty: who may open, and who carries over.
    let mut inherited = [Pubkey::default(); MAX_FACT_VOTES];
    let mut inherited_len = 0u8;
    if config.next_window_index > 0 {
        let previous = ctx
            .accounts
            .previous_window
            .as_ref()
            .ok_or(MiningError::PreviousWindowRequired)?;
        let on_duty = previous.on_duty();
        let overdue = clock.unix_timestamp
            >= config.next_window_earliest_at.saturating_add(LIVENESS_FALLBACK_SECS);
        require!(
            on_duty.contains(&ctx.accounts.keeper.key()) || overdue,
            MiningError::NotOnDuty
        );
        inherited[..on_duty.len()].copy_from_slice(on_duty);
        inherited_len = on_duty.len() as u8;
    }

    // Window i mines character i in Genesis; the Eternal Journey cycles the text.
    let target = window_target(config.next_window_index);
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
    // No blessings after Genesis (YYYY).
    window.blessing_slots = if eternal { 0 } else { blessing_slots_for_chapter(chapter) };
    window.ceremonial = eternal;
    window.blessings_used = 0;
    window.closed_at_slot = 0;
    window.closed_at = 0;
    window.inherited_rotation = inherited;
    window.inherited_len = inherited_len;
    window.rotation_len = 0;
    window.rotation_drawn = false;
    window.rotation_target_slot = clock
        .slot
        .checked_add(ROTATION_DELAY_SLOTS)
        .ok_or(MiningError::Overflow)?;
    // Snapshot the mining target now - see MiningWindow::target_character_index.
    window.target_character_index = target;
    window.bump = ctx.bumps.window;

    config.window_open = true;
    config.next_window_index = config
        .next_window_index
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;

    msg!(
        "Opened mining window {} (chapter {}, character {}), closes at {}; {} keepers carried over, rotation at slot >= {}",
        window.window_index,
        chapter,
        target,
        window.closes_at,
        inherited_len,
        window.rotation_target_slot
    );
    Ok(())
}
