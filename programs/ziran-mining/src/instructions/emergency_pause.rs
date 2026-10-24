use anchor_lang::prelude::*;

use crate::constants::{KEEPER_CONSENSUS_DENOMINATOR, KEEPER_CONSENSUS_NUMERATOR, PAUSE_MAX_SECS, SIGNAL_ROUND_SECS};
use crate::errors::MiningError;
use crate::keepers::require_seasoned_keeper;
use crate::state::{PauseSignal, ProtocolConfig};

/// Keeper emergency pause (ARCHITECTURE.md §1.9 decision J, dev 2026-09-22).
///
/// - `signal_pause`: a seasoned keeper (one on the duty list - 28B, 28E) votes to
///   pause. When 2/3 of the seasoned keepers have signalled, the protocol pauses: no new windows, blessings, fact reports or
///   accelerations. Windows already running can still close, resolve, finalize and
///   pay out, so nobody's earned rewards are frozen.
/// - `signal_resume`: while paused, the same 2/3 of seasoned keepers lift it.
/// - Both are relayed to ziran-amm when they take effect (step 4c-ii-b): paused, the
///   AMM refuses swaps and new liquidity, and ziran-treasury refuses USDC conversions
///   and pairing; LP withdrawals and fee collection always keep working.
/// - A pause still in force after 14 days is "expired" (`pause_expired`): anyone can
///   then start the emergency wind-down (step 4d-ii-a, decision EEEE; the limit was 7
///   days until then) - after the first 12 months after Genesis starts (39U). In
///   them an expired pause just continues until the keepers resume.
///
/// Each keeper signals at most once per round; a round ends when the state flips or a
/// day after its first signal (39K), and signals from an earlier round no longer count.
#[derive(Accounts)]
pub struct SignalPause<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,

    #[account(
        seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, ziran_keeper::KeeperOperator>>,

    #[account(
        seeds = [ziran_keeper::REGISTRY_SEED],
        bump = keeper_registry.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_registry: Box<Account<'info, ziran_keeper::KeeperRegistry>>,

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

    /// ziran-amm's config: the pause is relayed to the AMM when it takes effect (step
    /// 4c-ii-b) - swaps and new liquidity stop; withdrawals never do.
    /// CHECK: validated by ziran-amm (PDA seeds).
    #[account(mut)]
    pub amm_config: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs the relay.
    #[account(seeds = [AMM_PAUSER_SEED], bump)]
    pub amm_pauser: UncheckedAccount<'info>,
    pub amm_program: Program<'info, ziran_amm::program::ZiranAmm>,

    pub system_program: Program<'info, System>,
}

pub const AMM_PAUSER_SEED: &[u8] = b"amm_pauser";

/// Whether a pause has outlasted its 14-day limit (then anyone can start the emergency
/// wind-down, `wind_down_expired_pause`).
pub fn pause_expired(config: &ProtocolConfig, now: i64) -> bool {
    config.paused && now >= config.paused_at.saturating_add(PAUSE_MAX_SECS)
}

fn signal(ctx: Context<SignalPause>, want_paused_now: bool) -> Result<()> {
    // 28E: only keepers on the duty list signal, and the 2/3 is of them - seats that
    // registered yesterday can neither pause the protocol nor dilute the count.
    require_seasoned_keeper(&ctx.accounts.keeper_operator)?;
    let config = &mut ctx.accounts.config;
    // Once winding down, the AMM stays paused for good (step 4d-ii-a): no more pause
    // rounds, and above all no resume.
    require!(config.wound_down_at == 0, MiningError::WoundDown);
    // signal_pause only while running; signal_resume only while paused.
    if want_paused_now {
        require!(!config.paused, MiningError::ProtocolPaused);
    } else {
        require!(config.paused, MiningError::NotPaused);
    }

    // 39K: a round lasts at most SIGNAL_ROUND_SECS from its first signal. Older signals
    // stop counting - signals from keepers that have since left can't pile up into a
    // pause nobody on duty now wants.
    let now = Clock::get()?.unix_timestamp;
    if crate::state::round_over(config.pause_signals, config.pause_round_started_at, now, SIGNAL_ROUND_SECS) {
        config.pause_round = config.pause_round.checked_add(1).ok_or(MiningError::Overflow)?;
        config.pause_round_started_at = now;
        config.pause_signals = 0;
    }
    let signal = &mut ctx.accounts.signal;
    signal.keeper = ctx.accounts.keeper.key();
    signal.bump = ctx.bumps.signal;
    let this_round = config.pause_epoch.checked_add(1).ok_or(MiningError::Overflow)?;
    require!(signal.signalled_epoch_plus_one != config.pause_round, MiningError::AlreadySignalled);
    signal.signalled_epoch_plus_one = config.pause_round;

    config.pause_signals = config.pause_signals.checked_add(1).ok_or(MiningError::Overflow)?;
    let active = u64::from(ctx.accounts.keeper_registry.seasoned_count);
    let threshold_met = u64::from(config.pause_signals) * KEEPER_CONSENSUS_DENOMINATOR
        >= active * KEEPER_CONSENSUS_NUMERATOR;
    msg!(
        "{} signal {}/{} seasoned keepers",
        if want_paused_now { "Pause" } else { "Resume" },
        config.pause_signals,
        active
    );
    if threshold_met && active > 0 {
        config.paused = want_paused_now;
        config.paused_at = if want_paused_now { Clock::get()?.unix_timestamp } else { 0 };
        config.pause_epoch = this_round;
        config.pause_signals = 0;
        // Wind-down signals only count within one pause (step 4d-ii-a).
        config.wind_down_signals = 0;
        msg!("Protocol {}", if want_paused_now { "PAUSED" } else { "resumed" });
        let seeds: &[&[u8]] = &[AMM_PAUSER_SEED, &[ctx.bumps.amm_pauser]];
        ziran_amm::cpi::set_paused(
            CpiContext::new_with_signer(
                ctx.accounts.amm_program.to_account_info(),
                ziran_amm::cpi::accounts::SetPaused {
                    pauser: ctx.accounts.amm_pauser.to_account_info(),
                    config: ctx.accounts.amm_config.to_account_info(),
                },
                &[seeds],
            ),
            want_paused_now,
        )?;
    }
    Ok(())
}

pub fn signal_pause_handler(ctx: Context<SignalPause>) -> Result<()> {
    signal(ctx, true)
}

pub fn signal_resume_handler(ctx: Context<SignalPause>) -> Result<()> {
    signal(ctx, false)
}
