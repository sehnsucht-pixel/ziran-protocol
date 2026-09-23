use anchor_lang::prelude::*;

use crate::constants::LIVENESS_FALLBACK_SECS;
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::state::{MiningWindow, ProtocolConfig, ProtocolPhase, WindowStatus};
use crate::timing::next_window_earliest_at;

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
        mut,
        seeds = [b"window", window.window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Account<'info, MiningWindow>,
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

    config.window_open = false;
    config.characters_revealed = config
        .characters_revealed
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;

    match next_window_earliest_at(window.target_character_index, clock.unix_timestamp) {
        Some(at) => {
            config.next_window_earliest_at = at;
            if at > clock.unix_timestamp {
                msg!(
                    "Chapter {} complete - meditation until {}",
                    window.chapter,
                    at
                );
            }
        }
        None => {
            config.phase = ProtocolPhase::EternalJourney;
            msg!("All 5,288 characters revealed - entering the Eternal Journey");
        }
    }

    msg!(
        "Closed window {}: character {} revealed",
        window.window_index,
        window.target_character_index
    );
    Ok(())
}
