use anchor_lang::prelude::*;
use ziran_keeper::program::ZiranKeeper;

use crate::errors::MiningError;
use crate::state::MiningFact;

pub const SLASHER_SEED: &[u8] = b"slasher";

/// Slashes a keeper proven to have double-reported (ARCHITECTURE.md §1.9 decision G,
/// dev 2026-09-22). Permissionless: anyone can submit the evidence.
///
/// The proof: two different fact records for the same transaction signature, and the
/// keeper's vote on both. A real transaction lands exactly once, in one slot, so two
/// facts for the same signature (necessarily in different windows) can't both be
/// true - a keeper who vouched for both vouched for something false. The chain checks
/// this entirely from its own records.
///
/// The keeper's whole stake goes to ziran-treasury's pending SOL (protocol-owned; no reporter
/// bounty - dev, 2026-09-22) and it is barred for good, via ziran-keeper's `slash`,
/// which only accepts calls signed by this program's `slasher` PDA.
///
/// Evidence must be submitted while both facts still exist (they can be closed for
/// their rent once their windows are settled).
#[derive(Accounts)]
pub struct SlashDoubleReport<'info> {
    pub fact_a: Box<Account<'info, MiningFact>>,
    pub fact_b: Box<Account<'info, MiningFact>>,

    /// CHECK: the accused keeper's key; its registration is checked below.
    pub keeper: UncheckedAccount<'info>,

    #[account(
        mut,
        seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, ziran_keeper::KeeperOperator>>,

    /// CHECK: validated by ziran-keeper's `slash` (PDA seeds + owner).
    #[account(mut)]
    pub keeper_registry: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-keeper's `slash`.
    #[account(mut)]
    pub keeper_list: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-keeper's `slash` (the keeper last in the list, if needed).
    #[account(mut)]
    pub moved_operator: Option<UncheckedAccount<'info>>,

    /// CHECK: this program's PDA that signs the slash.
    #[account(seeds = [SLASHER_SEED], bump)]
    pub slasher: UncheckedAccount<'info>,

    /// Receives the slashed stake: ziran-treasury's pending SOL (protocol-owned
    /// liquidity, paired into the pools - step 4c-i-a).
    #[account(mut, seeds = [ziran_treasury::PENDING_SOL_SEED], bump, seeds::program = ziran_treasury::ID)]
    pub pending_sol: SystemAccount<'info>,

    pub ziran_keeper_program: Program<'info, ZiranKeeper>,
}

pub fn slash_double_report_handler(ctx: Context<SlashDoubleReport>) -> Result<()> {
    let a = &ctx.accounts.fact_a;
    let b = &ctx.accounts.fact_b;
    let accused = ctx.accounts.keeper.key();
    require!(
        ctx.accounts.fact_a.key() != ctx.accounts.fact_b.key()
            && a.tx_signature == b.tx_signature
            && a.votes.contains(&accused)
            && b.votes.contains(&accused),
        MiningError::NotDoubleReport
    );

    let seeds: &[&[u8]] = &[SLASHER_SEED, &[ctx.bumps.slasher]];
    let accounts = ziran_keeper::cpi::accounts::Slash {
        slasher: ctx.accounts.slasher.to_account_info(),
        registry: ctx.accounts.keeper_registry.to_account_info(),
        keeper_list: ctx.accounts.keeper_list.to_account_info(),
        operator: ctx.accounts.keeper_operator.to_account_info(),
        moved_operator: ctx.accounts.moved_operator.as_ref().map(|m| m.to_account_info()),
        pending_sol: ctx.accounts.pending_sol.to_account_info(),
    };
    ziran_keeper::cpi::slash(CpiContext::new_with_signer(
        ctx.accounts.ziran_keeper_program.to_account_info(),
        accounts,
        &[seeds],
    ))?;
    msg!(
        "Keeper {} slashed for double-reporting transaction (windows {} and {})",
        accused,
        a.window_index,
        b.window_index
    );
    Ok(())
}
