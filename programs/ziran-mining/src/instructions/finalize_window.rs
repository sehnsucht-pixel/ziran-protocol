use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::{FACT_REPORTING_GRACE_SLOTS, LOTTERY_DELAY_SLOTS, PROOF_GRACE_SLOTS, TOTAL_CHARACTERS};
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::rewards::{reward_for_character, split_reward, treasury_allocation};
use crate::state::{MiningWindow, ProtocolConfig, WindowStatus};
use crate::token::{mint_ziran, notify_settlement, revoke_mint_authority, MINT_AUTHORITY_SEED, TREASURY_NOTIFIER_SEED};

/// Locks in a closed window's rewards (ARCHITECTURE.md §1.6), once the reporting
/// deadline has passed and every confirmed fact is resolved against the window's
/// outcome roll (decisions KKKKK-MMMMM). Keeper-triggered.
///
/// - Computes the window's character reward and splits it into pools from the
///   running tallies (hash winners, participants, participation score).
/// - Mints the treasury's share (plus any pool with nobody eligible) right away.
/// - With participants: sets the lottery's future slot; `draw_lottery`, then
///   per-wallet `distribute_reward` calls, pay everyone automatically.
/// - With no participants: the whole reward went to the treasury - settled now.
#[derive(Accounts)]
pub struct FinalizeWindow<'info> {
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
    pub config: Box<Account<'info, ProtocolConfig>>,

    #[account(
        mut,
        seeds = [b"window", window.window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,

    #[account(mut, address = config.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,

    #[account(mut, address = config.treasury_ziran)]
    pub treasury_ziran: Box<Account<'info, TokenAccount>>,

    /// CHECK: PDA; signs ZIRAN mints.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,

    /// CHECK: ziran-treasury's record; validated by ziran-treasury (settlement notice).
    #[account(mut)]
    pub treasury: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs settlement notices.
    #[account(seeds = [TREASURY_NOTIFIER_SEED], bump)]
    pub treasury_notifier: UncheckedAccount<'info>,
    pub treasury_program: Program<'info, ziran_treasury::program::ZiranTreasury>,
}

pub fn finalize_window_handler(ctx: Context<FinalizeWindow>) -> Result<()> {
    let accounts = ctx.accounts;
    require_active_keeper(&accounts.keeper_operator)?;
    let window = &mut accounts.window;
    require!(window.status == WindowStatus::Closed, MiningError::WindowNotClosed);
    let clock = Clock::get()?;
    // After the reporting deadline (no fact can change after it), and once every
    // confirmed fact is resolved against the window's roll (KKKKK) - a window
    // with no confirmed facts needs no roll.
    require!(
        clock.slot > window.closed_at_slot.saturating_add(FACT_REPORTING_GRACE_SLOTS),
        MiningError::FinalizeNotYetDue
    );
    require!(
        window.facts_resolved == window.facts_confirmed
            && (window.facts_confirmed == 0 || window.roll_captured),
        MiningError::OutcomesPending
    );
    // 67D: a window confirmed by wallet tallies waits for its roll (if anyone took part)
    // and then PROOF_GRACE_SLOTS more, so its winners can be proven before it pays.
    if window.tallies && window.participants > 0 {
        require!(window.roll_captured, MiningError::OutcomesPending);
        require!(
            clock.slot > window.roll_captured_at_slot.saturating_add(PROOF_GRACE_SLOTS),
            MiningError::ProofsPending
        );
    }

    // Ceremonial (Eternal Journey) windows mint and pay nothing (XXXX).
    let reward = if window.ceremonial { 0 } else { reward_for_character(window.target_character_index) };
    let non_winners = window
        .participants
        .checked_sub(window.hash_winners)
        .ok_or(MiningError::Overflow)?;
    let pools = split_reward(reward, window.hash_winners, non_winners, window.participants);
    window.reward_total = reward;
    window.hash_pool = pools.hash;
    window.participation_pool = pools.participation;
    window.lottery_pool = pools.lottery;

    let config = &mut accounts.config;
    mint_ziran(
        config,
        &accounts.token_program.to_account_info(),
        &accounts.ziran_mint.to_account_info(),
        &accounts.treasury_ziran.to_account_info(),
        &accounts.mint_authority.to_account_info(),
        ctx.bumps.mint_authority,
        pools.treasury,
    )?;
    window.minted = pools.treasury;
    let allocation = treasury_allocation(reward);
    config.treasury_ziran_allocation = config
        .treasury_ziran_allocation
        .checked_add(allocation)
        .ok_or(MiningError::Overflow)?;
    config.treasury_ziran_unclaimed = config
        .treasury_ziran_unclaimed
        .checked_add(pools.treasury - allocation)
        .ok_or(MiningError::Overflow)?;

    if window.participants == 0 {
        window.status = WindowStatus::Settled;
        config.windows_settled = config
            .windows_settled
            .checked_add(1)
            .ok_or(MiningError::Overflow)?;
        if !window.ceremonial {
            config.genesis_windows_settled = config.genesis_windows_settled.checked_add(1).ok_or(MiningError::Overflow)?;
        }
        if !window.ceremonial && config.genesis_windows_settled == TOTAL_CHARACTERS {
            revoke_mint_authority(
                &accounts.token_program.to_account_info(),
                &accounts.ziran_mint.to_account_info(),
                &accounts.mint_authority.to_account_info(),
                ctx.bumps.mint_authority,
            )?;
            msg!("All 5,288 windows settled - ZIRAN mint authority destroyed");
        }
        msg!("Window {} had no participants: full reward to treasury", window.window_index);
        notify_settlement(
            &accounts.treasury_program.to_account_info(),
            &accounts.treasury.to_account_info(),
            &accounts.treasury_notifier.to_account_info(),
            ctx.bumps.treasury_notifier,
        )?;
    } else {
        window.status = WindowStatus::Finalized;
        window.lottery_target_slot = clock
            .slot
            .checked_add(LOTTERY_DELAY_SLOTS)
            .ok_or(MiningError::Overflow)?;
        msg!(
            "Finalized window {}: {} participants, {} hash winners; lottery at slot >= {}",
            window.window_index,
            window.participants,
            window.hash_winners,
            window.lottery_target_slot
        );
    }
    Ok(())
}
