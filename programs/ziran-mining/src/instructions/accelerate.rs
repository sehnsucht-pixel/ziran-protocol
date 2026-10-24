use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::errors::MiningError;
use crate::maturation::{acceleration_cost, maturation, AccelerationRefusal};
use crate::state::{BlessingRecord, ProtocolConfig, ProtocolPhase};

/// A blessed wallet buys +5% maturation instantly (ARCHITECTURE.md §1.7).
///
/// - The wallet itself signs and pays: 0.1 SOL for the first acceleration, each one
///   after 1.5x the last (up to 7; about 3.217 SOL for all of them - 40A).
/// - No wait before the first; 3 days between each one after.
/// - Refused once the wallet is at 100%. A boost that would cross 100% is allowed
///   and simply capped there (maturation never exceeds 100%).
/// - The SOL goes to ziran-treasury's pending SOL, with the blessing gifts - the
///   protocol's grassroots liquidity, paired into its pools (step 4c-i-a).
///
/// Allowed at any time once blessed, including between windows and during
/// meditation: it doesn't take a window slot or touch mining.
#[derive(Accounts)]
pub struct Accelerate<'info> {
    #[account(mut)]
    pub wallet: Signer<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,

    #[account(
        mut,
        seeds = [b"blessing", wallet.key().as_ref()],
        bump = blessing_record.bump,
    )]
    pub blessing_record: Account<'info, BlessingRecord>,

    /// ziran-treasury's pending SOL (step 4c-i-a, decision TT): blessing gifts and
    /// acceleration payments wait there to be paired into the protocol's pools.
    #[account(mut, seeds = [ziran_treasury::PENDING_SOL_SEED], bump, seeds::program = ziran_treasury::ID)]
    pub pending_sol: SystemAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn accelerate_handler(ctx: Context<Accelerate>) -> Result<()> {
    require!(!ctx.accounts.config.paused, MiningError::ProtocolPaused);
    require!(ctx.accounts.config.wound_down_at == 0, MiningError::WoundDown);
    // No rewards after Genesis, so nothing left to mature (YYYY).
    require!(ctx.accounts.config.phase != ProtocolPhase::EternalJourney, MiningError::AccelerationEnded);
    let now = Clock::get()?.unix_timestamp;
    let record = &mut ctx.accounts.blessing_record;

    let cost = acceleration_cost(
        record.blessed_at,
        record.accelerations,
        record.last_acceleration_at,
        now,
    )
    .map_err(|refusal| match refusal {
        AccelerationRefusal::MaxReached => error!(MiningError::MaxAccelerationsReached),
        AccelerationRefusal::CooldownActive => error!(MiningError::AccelerationCooldown),
        AccelerationRefusal::FullyMatured => error!(MiningError::AlreadyFullyMatured),
    })?;

    system_program::transfer(
        CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            system_program::Transfer {
                from: ctx.accounts.wallet.to_account_info(),
                to: ctx.accounts.pending_sol.to_account_info(),
            },
        ),
        cost,
    )?;

    record.accelerations = record
        .accelerations
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;
    record.last_acceleration_at = now;

    let config = &mut ctx.accounts.config;
    config.acceleration_lamports_collected = config
        .acceleration_lamports_collected
        .checked_add(cost)
        .ok_or(MiningError::Overflow)?;

    msg!(
        "Wallet {} acceleration {}/{} for {} lamports; maturation now {} (1e9 = 100%)",
        record.wallet,
        record.accelerations,
        crate::constants::MAX_ACCELERATIONS,
        cost,
        maturation(record.blessed_at, now, record.accelerations)
    );
    Ok(())
}
