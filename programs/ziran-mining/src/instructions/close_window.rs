use anchor_lang::prelude::*;

use crate::constants::{FACT_REPORTING_GRACE_SLOTS, LIVENESS_FALLBACK_SECS};
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::state::{MiningWindow, ProtocolConfig, ProtocolPhase, WindowStatus};
use crate::timing::{chapter_position, next_window_earliest_at};
use crate::token::{notify_treasury, TreasuryNotice, TREASURY_NOTIFIER_SEED};
use crate::constants::TOTAL_CHARACTERS;

/// Closes the open mining window once its 3 hours are up, revealing its character
/// (ARCHITECTURE.md §1.8). Exactly one character is revealed per window, whether or
/// not anyone matched it.
///
/// Closed by a keeper on duty for this window (its drawn rotation, or the carried-over
/// keepers if it hasn't been drawn) - or, once it's 30 minutes overdue, any active,
/// staked keeper (liveness fallback, §1.9 decision D).
///
/// Sets when the next window may open: immediately, or after the 12h meditation if
/// this was the last character of a chapter. After the 5,288th character, Genesis
/// ends and the protocol enters the Eternal Journey.
///
/// Reward settlement for the closed window (`finalize_window`, not yet built) happens
/// after this, once its last facts have resolved; it does not hold up the next window.
#[derive(Accounts)]
pub struct CloseWindow<'info> {
    pub keeper: Signer<'info>,

    /// The keeper's staked registration in ziran-keeper; must be Active (keepers.rs).
    #[account(
        seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, ziran_keeper::KeeperOperator>>,
    /// CHECK: this keeper's work record (decision 17A; keeper_work.rs) - pinned to its
    /// address. It may not exist: then this transaction just isn't counted.
    #[account(mut, seeds = [ziran_treasury::payouts::WORK_SEED, keeper.key().as_ref()], bump)]
    pub work: UncheckedAccount<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,

    #[account(
        mut,
        seeds = [b"window", window.window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Account<'info, MiningWindow>,

    /// Eternal Journey notices to ziran-treasury (step 4e-i): the journey's start, and
    /// each of its chapter ends.
    /// CHECK: ziran-treasury's record; validated by ziran-treasury.
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs notices to ziran-treasury.
    #[account(seeds = [TREASURY_NOTIFIER_SEED], bump)]
    pub treasury_notifier: UncheckedAccount<'info>,
    pub treasury_program: Program<'info, ziran_treasury::program::ZiranTreasury>,
}

pub fn close_window_handler(ctx: Context<CloseWindow>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    let window = &mut ctx.accounts.window;
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    require!(window.status == WindowStatus::Open, MiningError::WindowNotOpen);

    let clock = Clock::get()?;
    require!(clock.unix_timestamp >= window.closes_at, MiningError::WindowStillOpen);
    let overdue =
        clock.unix_timestamp >= window.closes_at.saturating_add(LIVENESS_FALLBACK_SECS);
    require!(
        window.on_duty().contains(&ctx.accounts.keeper.key()) || overdue,
        MiningError::NotOnDuty
    );

    window.status = WindowStatus::Closed;
    window.closed_at_slot = clock.slot;
    window.closed_at = clock.unix_timestamp;
    // The outcome roll starts at the first slot after the reporting deadline
    // (decisions KKKKK-MMMMM, constants.rs): fixed here, so nobody picks its moment.
    // 72A-72D: a window confirmed by wallet tallies gets a deadline that grows with the
    // wallets blessed now, fixed here; the roll starts at the slot after it.
    let grace = if window.tallies {
        crate::timing::tally_reporting_grace_slots(config.blessed_wallet_count)
    } else {
        FACT_REPORTING_GRACE_SLOTS
    };
    window.reporting_deadline_slot = clock.slot.checked_add(grace).ok_or(MiningError::Overflow)?;
    window.roll_target_slot = window
        .reporting_deadline_slot
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;

    config.window_open = false;
    // In the Eternal Journey the text is already fully revealed; the ceremonial
    // windows cycle it without counting it again.
    if !window.ceremonial {
        config.characters_revealed = config
            .characters_revealed
            .checked_add(1)
            .ok_or(MiningError::Overflow)?;
    }

    let at = next_window_earliest_at(window.target_character_index, clock.unix_timestamp)
        .ok_or(MiningError::Overflow)?;
    config.next_window_earliest_at = at;
    if at > clock.unix_timestamp {
        msg!("Chapter {} complete - meditation until {}", window.chapter, at);
    }
    let (_, chapter_end) = chapter_position(window.target_character_index).ok_or(MiningError::Overflow)?;
    let notice = if !window.ceremonial && window.target_character_index + 1 == TOTAL_CHARACTERS {
        // The 5,288th character: Genesis is complete (AAAAA).
        config.phase = ProtocolPhase::EternalJourney;
        config.eternal_journey_at = clock.unix_timestamp;
        msg!("All 5,288 characters revealed - after the meditation, the Eternal Journey begins");
        Some(TreasuryNotice::EternalJourney)
    } else if window.ceremonial && chapter_end {
        Some(TreasuryNotice::ChapterEnd)
    } else {
        None
    };
    if let Some(notice) = notice {
        notify_treasury(
            notice,
            &ctx.accounts.treasury_program.to_account_info(),
            &ctx.accounts.treasury.to_account_info(),
            &ctx.accounts.treasury_notifier.to_account_info(),
            ctx.bumps.treasury_notifier,
        )?;
    }

    msg!(
        "Closed window {}: character {} revealed",
        window.window_index,
        window.target_character_index
    );
    Ok(())
}
