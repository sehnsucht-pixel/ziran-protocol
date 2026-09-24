use anchor_lang::prelude::*;

use crate::constants::{KEEPER_CONSENSUS_DENOMINATOR, KEEPER_CONSENSUS_NUMERATOR, PAUSE_MAX_SECS};
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::state::{PauseSignal, ProtocolConfig};

/// Keeper emergency pause (ARCHITECTURE.md §1.9 decision J, the dev 2026-09-22).
///
/// - `signal_pause`: an active keeper votes to pause. When 2/3 of active keepers have
///   signalled, the protocol pauses: no new windows, blessings, fact reports or
///   accelerations. Windows already running can still close, resolve, finalize and
///   pay out, so nobody's earned rewards are frozen.
/// - `signal_resume`: while paused, the same 2/3 of active keepers lift it.
/// - A pause still in force after 7 days is "expired" (`pause_expired`); from there
///   step 4's governance wind-down takes over. It must never sit paused forever.
///
/// Each keeper signals at most once per round; a round ends when the state flips, and
/// signals from an earlier round no longer count.
#[derive(Accounts)]
pub struct SignalPause<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,

    #[account(
        seeds = [tao_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = tao_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, tao_keeper::KeeperOperator>>,

    #[account(
        seeds = [tao_keeper::REGISTRY_SEED],
        bump = keeper_registry.bump,
        seeds::program = tao_keeper::ID,
    )]
    pub keeper_registry: Box<Account<'info, tao_keeper::KeeperRegistry>>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    #[account(
        init_if_needed,
        payer = keeper,
        space = 8 + PauseSignal::INIT_SPACE,
        seeds = [b"pause_signal", keeper.key().as_ref()],
        bump,
    )]
    pub signal: Box<Account<'info, PauseSignal>>,

    pub system_program: Program<'info, System>,
}

/// Whether a pause has outlasted its 7-day limit (for step 4's governance wind-down).
pub fn pause_expired(config: &ProtocolConfig, now: i64) -> bool {
    config.paused && now >= config.paused_at.saturating_add(PAUSE_MAX_SECS)
}

fn signal(ctx: Context<SignalPause>, want_paused_now: bool) -> Result<()> {
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    let config = &mut ctx.accounts.config;
    // signal_pause only while running; signal_resume only while paused.
    if want_paused_now {
        require!(!config.paused, MiningError::ProtocolPaused);
    } else {
        require!(config.paused, MiningError::NotPaused);
    }

    let signal = &mut ctx.accounts.signal;
    signal.keeper = ctx.accounts.keeper.key();
    signal.bump = ctx.bumps.signal;
    let this_round = config.pause_epoch.checked_add(1).ok_or(MiningError::Overflow)?;
    require!(signal.signalled_epoch_plus_one != this_round, MiningError::AlreadySignalled);
    signal.signalled_epoch_plus_one = this_round;

    config.pause_signals = config.pause_signals.checked_add(1).ok_or(MiningError::Overflow)?;
    let active = u64::from(ctx.accounts.keeper_registry.active_count);
    let threshold_met = u64::from(config.pause_signals) * KEEPER_CONSENSUS_DENOMINATOR
        >= active * KEEPER_CONSENSUS_NUMERATOR;
    msg!(
        "{} signal {}/{} active keepers",
        if want_paused_now { "Pause" } else { "Resume" },
        config.pause_signals,
        active
    );
    if threshold_met && active > 0 {
        config.paused = want_paused_now;
        config.paused_at = if want_paused_now { Clock::get()?.unix_timestamp } else { 0 };
        config.pause_epoch = this_round;
        config.pause_signals = 0;
        msg!("Protocol {}", if want_paused_now { "PAUSED" } else { "resumed" });
    }
    Ok(())
}

pub fn signal_pause_handler(ctx: Context<SignalPause>) -> Result<()> {
    signal(ctx, true)
}

pub fn signal_resume_handler(ctx: Context<SignalPause>) -> Result<()> {
    signal(ctx, false)
}
