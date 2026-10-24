//! Wind-down (step 4d-ii-a, ARCHITECTURE.md §1.10 and §1.19; decisions CCCC-HHHH).
//!
//! Three ways in, all final:
//! - **Voluntary** (`wind_down_by_governance`): a wind-down proposal passed in
//!   ziran-governance (60% of blessed wallets FOR); governance's signer PDA calls this.
//! - **Emergency** (`signal_wind_down`): 2/3 of active keepers, signalling during a
//!   pause (Claude's call: a keeper emergency is a pause first, which is immediate;
//!   the wind-down signals then count only within that pause, so stale signals from
//!   long-gone keepers can never add up).
//! - **Expired pause** (`wind_down_expired_pause`): a pause still in force after 14
//!   days lets anyone start it (EEEE).
//!
//! Winding down stops new blessings, accelerations, windows, pause rounds and
//! resumes, and keeps the AMM paused for good (no swaps or new liquidity; LP
//! withdrawals always work). The window already open still closes, settles and pays.
//! Once every opened window is settled, anyone can end ZIRAN minting for good
//! (`retire_mint_authority`, HHHH). Each way in also tells ziran-treasury, whose
//! terminal state and burn-to-claim follow 7 days later (step 4d-ii-b).

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token};

use crate::constants::{KEEPER_CONSENSUS_DENOMINATOR, KEEPER_CONSENSUS_NUMERATOR, SIGNAL_ROUND_SECS};
use crate::errors::MiningError;
use crate::instructions::emergency_pause::{pause_expired, AMM_PAUSER_SEED};
use crate::keepers::require_seasoned_keeper;
use crate::state::{ProtocolConfig, WindDownSignal};
use crate::token::{revoke_mint_authority, MINT_AUTHORITY_SEED, TREASURY_NOTIFIER_SEED};

pub const WIND_DOWN_BY_VOTE: u8 = 1;
pub const WIND_DOWN_BY_KEEPERS: u8 = 2;
pub const WIND_DOWN_EXPIRED_PAUSE: u8 = 3;

/// The accounts every way into the wind-down passes on: the AMM relay (it stays
/// paused) and the treasury's wind-down notice (its 7-day LP withdrawal period starts;
/// step 4d-ii-b).
struct Relay<'a, 'info> {
    amm_program: &'a AccountInfo<'info>,
    amm_config: &'a AccountInfo<'info>,
    amm_pauser: &'a AccountInfo<'info>,
    amm_pauser_bump: u8,
    treasury_program: &'a AccountInfo<'info>,
    treasury: &'a AccountInfo<'info>,
    treasury_notifier: &'a AccountInfo<'info>,
    treasury_notifier_bump: u8,
}

/// Marks the protocol as winding down, keeps the AMM paused (the same relay the
/// keepers' pause uses) and tells the treasury.
fn start_wind_down(config: &mut ProtocolConfig, reason: u8, r: Relay) -> Result<()> {
    require!(config.wound_down_at == 0, MiningError::WoundDown);
    let now = Clock::get()?.unix_timestamp;
    config.wound_down_at = now;
    config.wind_down_reason = reason;
    let seeds: &[&[u8]] = &[AMM_PAUSER_SEED, &[r.amm_pauser_bump]];
    ziran_amm::cpi::set_paused(
        CpiContext::new_with_signer(
            r.amm_program.clone(),
            ziran_amm::cpi::accounts::SetPaused { pauser: r.amm_pauser.clone(), config: r.amm_config.clone() },
            &[seeds],
        ),
        true,
    )?;
    let notifier_seeds: &[&[u8]] = &[TREASURY_NOTIFIER_SEED, &[r.treasury_notifier_bump]];
    ziran_treasury::cpi::record_wind_down(CpiContext::new_with_signer(
        r.treasury_program.clone(),
        ziran_treasury::cpi::accounts::RecordSettlement { notifier: r.treasury_notifier.clone(), treasury: r.treasury.clone() },
        &[notifier_seeds],
    ))?;
    msg!("Protocol WINDING DOWN (reason {}) at {}", reason, now);
    Ok(())
}

// --- Voluntary: a passed governance vote ----------------------------------------------

#[derive(Accounts)]
pub struct WindDownByGovernance<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,
    /// ziran-governance's signer PDA (the id and seed ziran-amm hardcodes for `set_fee`).
    #[account(seeds = [ziran_amm::GOVERNANCE_AUTHORITY_SEED], bump, seeds::program = ziran_amm::ZIRAN_GOVERNANCE_ID)]
    pub governance_authority: Signer<'info>,
    /// CHECK: validated by ziran-amm (PDA seeds).
    #[account(mut)]
    pub amm_config: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs the relay.
    #[account(seeds = [AMM_PAUSER_SEED], bump)]
    pub amm_pauser: UncheckedAccount<'info>,
    pub amm_program: Program<'info, ziran_amm::program::ZiranAmm>,
    /// CHECK: ziran-treasury's record; validated by ziran-treasury (wind-down notice).
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs notices to ziran-treasury.
    #[account(seeds = [TREASURY_NOTIFIER_SEED], bump)]
    pub treasury_notifier: UncheckedAccount<'info>,
    pub treasury_program: Program<'info, ziran_treasury::program::ZiranTreasury>,
}

pub fn wind_down_by_governance_handler(ctx: Context<WindDownByGovernance>) -> Result<()> {
    let a = ctx.accounts;
    // 39U: ziran-governance refuses the proposal in the first year; checked here as well.
    require!(!crate::state::in_first_year(a.config.genesis_starts_at, Clock::get()?.unix_timestamp), MiningError::FirstYear);
    start_wind_down(
        &mut a.config,
        WIND_DOWN_BY_VOTE,
        Relay {
            amm_program: &a.amm_program.to_account_info(),
            amm_config: &a.amm_config.to_account_info(),
            amm_pauser: &a.amm_pauser.to_account_info(),
            amm_pauser_bump: ctx.bumps.amm_pauser,
            treasury_program: &a.treasury_program.to_account_info(),
            treasury: &a.treasury.to_account_info(),
            treasury_notifier: &a.treasury_notifier.to_account_info(),
            treasury_notifier_bump: ctx.bumps.treasury_notifier,
        },
    )
}

// --- Emergency: 2/3 of active keepers, during a pause --------------------------------

#[derive(Accounts)]
pub struct SignalWindDown<'info> {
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
        space = 8 + WindDownSignal::INIT_SPACE,
        seeds = [b"wind_down_signal", keeper.key().as_ref()],
        bump,
    )]
    pub signal: Box<Account<'info, WindDownSignal>>,
    /// CHECK: validated by ziran-amm (PDA seeds).
    #[account(mut)]
    pub amm_config: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs the relay.
    #[account(seeds = [AMM_PAUSER_SEED], bump)]
    pub amm_pauser: UncheckedAccount<'info>,
    pub amm_program: Program<'info, ziran_amm::program::ZiranAmm>,
    /// CHECK: ziran-treasury's record; validated by ziran-treasury (wind-down notice).
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs notices to ziran-treasury.
    #[account(seeds = [TREASURY_NOTIFIER_SEED], bump)]
    pub treasury_notifier: UncheckedAccount<'info>,
    pub treasury_program: Program<'info, ziran_treasury::program::ZiranTreasury>,
    pub system_program: Program<'info, System>,
}

pub fn signal_wind_down_handler(ctx: Context<SignalWindDown>) -> Result<()> {
    // 28E: as for the pause - seasoned keepers only, 2/3 of them.
    require_seasoned_keeper(&ctx.accounts.keeper_operator)?;
    let a = ctx.accounts;
    require!(a.config.wound_down_at == 0, MiningError::WoundDown);
    require!(a.config.paused, MiningError::NotPaused);
    // 39U (D1): not in the first 12 months after Genesis starts.
    require!(!crate::state::in_first_year(a.config.genesis_starts_at, Clock::get()?.unix_timestamp), MiningError::FirstYear);

    // 39K: as for the pause - a round lasts at most SIGNAL_ROUND_SECS from its first
    // signal, so signals from keepers that have since left can't pile up.
    let now = Clock::get()?.unix_timestamp;
    let config = &mut a.config;
    if crate::state::round_over(config.wind_down_signals, config.wind_down_round_started_at, now, SIGNAL_ROUND_SECS) {
        config.wind_down_round = config.wind_down_round.checked_add(1).ok_or(MiningError::Overflow)?;
        config.wind_down_round_started_at = now;
        config.wind_down_signals = 0;
    }
    let signal = &mut a.signal;
    require!(signal.signalled_pause_plus_one != config.wind_down_round, MiningError::AlreadySignalled);
    signal.keeper = a.keeper.key();
    signal.signalled_pause_plus_one = config.wind_down_round;
    signal.bump = ctx.bumps.signal;

    config.wind_down_signals = config.wind_down_signals.checked_add(1).ok_or(MiningError::Overflow)?;
    let active = u64::from(a.keeper_registry.seasoned_count);
    msg!("Wind-down signal {}/{} seasoned keepers", config.wind_down_signals, active);
    if active > 0
        && u64::from(config.wind_down_signals) * KEEPER_CONSENSUS_DENOMINATOR >= active * KEEPER_CONSENSUS_NUMERATOR
    {
        start_wind_down(
            config,
            WIND_DOWN_BY_KEEPERS,
            Relay {
                amm_program: &a.amm_program.to_account_info(),
                amm_config: &a.amm_config.to_account_info(),
                amm_pauser: &a.amm_pauser.to_account_info(),
                amm_pauser_bump: ctx.bumps.amm_pauser,
                treasury_program: &a.treasury_program.to_account_info(),
                treasury: &a.treasury.to_account_info(),
                treasury_notifier: &a.treasury_notifier.to_account_info(),
                treasury_notifier_bump: ctx.bumps.treasury_notifier,
            },
        )?;
    }
    Ok(())
}

// --- Expired pause: anyone, after 14 days paused --------------------------------------

#[derive(Accounts)]
pub struct WindDownExpiredPause<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,
    /// CHECK: validated by ziran-amm (PDA seeds).
    #[account(mut)]
    pub amm_config: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs the relay.
    #[account(seeds = [AMM_PAUSER_SEED], bump)]
    pub amm_pauser: UncheckedAccount<'info>,
    pub amm_program: Program<'info, ziran_amm::program::ZiranAmm>,
    /// CHECK: ziran-treasury's record; validated by ziran-treasury (wind-down notice).
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs notices to ziran-treasury.
    #[account(seeds = [TREASURY_NOTIFIER_SEED], bump)]
    pub treasury_notifier: UncheckedAccount<'info>,
    pub treasury_program: Program<'info, ziran_treasury::program::ZiranTreasury>,
}

pub fn wind_down_expired_pause_handler(ctx: Context<WindDownExpiredPause>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.config.wound_down_at == 0, MiningError::WoundDown);
    let now = Clock::get()?.unix_timestamp;
    require!(pause_expired(&a.config, now), MiningError::PauseNotExpired);
    // 39U (D1): in the first 12 months an expired pause just continues until the
    // keepers resume.
    require!(!crate::state::in_first_year(a.config.genesis_starts_at, now), MiningError::FirstYear);
    start_wind_down(
        &mut a.config,
        WIND_DOWN_EXPIRED_PAUSE,
        Relay {
            amm_program: &a.amm_program.to_account_info(),
            amm_config: &a.amm_config.to_account_info(),
            amm_pauser: &a.amm_pauser.to_account_info(),
            amm_pauser_bump: ctx.bumps.amm_pauser,
            treasury_program: &a.treasury_program.to_account_info(),
            treasury: &a.treasury.to_account_info(),
            treasury_notifier: &a.treasury_notifier.to_account_info(),
            treasury_notifier_bump: ctx.bumps.treasury_notifier,
        },
    )
}

// --- Minting ends for good (HHHH) ------------------------------------------------------

#[derive(Accounts)]
pub struct RetireMintAuthority<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,
    #[account(mut, address = config.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    /// CHECK: PDA with no data; the ZIRAN mint authority.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

/// Whether every window ever opened has fully settled (and none is open), so no
/// earned reward is still waiting to be minted.
pub fn all_windows_settled(config: &ProtocolConfig) -> bool {
    !config.window_open && u64::from(config.windows_settled) == config.next_window_index
}

/// Permissionless, once winding down and every opened window has settled: removes
/// the ZIRAN mint authority permanently. Reward ZIRAN that was never mined never exists,
/// so the supply is fixed for the terminal state's burn-to-claim.
pub fn retire_mint_authority_handler(ctx: Context<RetireMintAuthority>) -> Result<()> {
    let a = ctx.accounts;
    require!(a.config.wound_down_at != 0, MiningError::NotWoundDown);
    require!(all_windows_settled(&a.config), MiningError::WindowsNotSettled);
    require!(a.ziran_mint.mint_authority.is_some(), MiningError::MintAlreadyRetired);
    revoke_mint_authority(
        &a.token_program.to_account_info(),
        &a.ziran_mint.to_account_info(),
        &a.mint_authority.to_account_info(),
        ctx.bumps.mint_authority,
    )?;
    msg!("ZIRAN minting ended for good: supply fixed at {} units", a.ziran_mint.supply);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settled_means_every_opened_window() {
        let mut c: ProtocolConfig = unsafe { std::mem::zeroed() };
        assert!(all_windows_settled(&c), "nothing opened yet");
        c.next_window_index = 3;
        c.windows_settled = 2;
        assert!(!all_windows_settled(&c));
        c.windows_settled = 3;
        assert!(all_windows_settled(&c));
        c.window_open = true;
        assert!(!all_windows_settled(&c));
    }
}
