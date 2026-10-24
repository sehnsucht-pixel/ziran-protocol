use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::{BLESSING_COST_LAMPORTS, MAX_BLESSED_WALLETS};
use crate::errors::MiningError;
use crate::state::{BlessingRecord, MiningWindow, ProtocolConfig, ProtocolPhase, WindowStatus};

/// Blesses the signing wallet (ARCHITECTURE.md §1.5).
///
/// - The wallet blesses itself: it signs and pays the 0.1 SOL (plus the rent for its
///   BlessingRecord). Permissionless, no KYC, and nobody can bless a wallet without
///   its owner's signature.
/// - Only while a mining window is open - never during the Genesis countdown,
///   between windows, or during a chapter's meditation.
/// - Each window has `82 - chapter` blessing slots; when they're taken, blessing
///   waits for the next window. Untaken slots are lost when the window closes.
/// - The 0.1 SOL blessing gift goes to ziran-treasury's pending SOL, which is paired
///   into the protocol's own AMM pools at each window's settlement (step 4c-i-a).
///
/// - It also creates the wallet's ZIRAN token account (if it doesn't already have
///   one), paid by the wallet: ~0.002 SOL of Solana rent, refundable to the wallet if
///   it ever closes that account. This is where its mining rewards will arrive.
///
/// Blessing is a one-time wallet action; it is NOT a mining action. Mining stays
/// passive: after blessing, any ordinary transaction the wallet sends is an attempt.
#[derive(Accounts)]
pub struct BlessWallet<'info> {
    /// The wallet being blessed, paying for its own blessing.
    #[account(mut)]
    pub wallet: Signer<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,

    /// The currently open window, whose blessing slot this takes.
    #[account(
        mut,
        seeds = [b"window", window.window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Account<'info, MiningWindow>,

    #[account(
        init,
        payer = wallet,
        space = 8 + BlessingRecord::INIT_SPACE,
        seeds = [b"blessing", wallet.key().as_ref()],
        bump,
    )]
    pub blessing_record: Account<'info, BlessingRecord>,

    /// ziran-treasury's pending SOL (step 4c-i-a, decision TT): blessing gifts and
    /// acceleration payments wait there to be paired into the protocol's pools.
    #[account(mut, seeds = [ziran_treasury::PENDING_SOL_SEED], bump, seeds::program = ziran_treasury::ID)]
    pub pending_sol: SystemAccount<'info>,

    #[account(address = config.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,

    /// The wallet's ZIRAN account (its associated token account), where rewards land.
    #[account(
        init_if_needed,
        payer = wallet,
        associated_token::mint = ziran_mint,
        associated_token::authority = wallet,
    )]
    pub wallet_ziran: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

pub fn bless_wallet_handler(ctx: Context<BlessWallet>) -> Result<()> {
    require!(!ctx.accounts.config.paused, MiningError::ProtocolPaused);
    require!(ctx.accounts.config.wound_down_at == 0, MiningError::WoundDown);
    // Blessing ends with Genesis (YYYY): the blessed set is fixed forever.
    require!(ctx.accounts.config.phase != ProtocolPhase::EternalJourney, MiningError::BlessingEnded);
    let window = &mut ctx.accounts.window;
    require!(window.status == WindowStatus::Open, MiningError::WindowNotOpen);
    require!(
        window.blessings_used < window.blessing_slots,
        MiningError::BlessingSlotsFull
    );
    let config = &mut ctx.accounts.config;
    require!(
        config.blessed_wallet_count < MAX_BLESSED_WALLETS,
        MiningError::BlessedWalletCapReached
    );

    system_program::transfer(
        CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            system_program::Transfer {
                from: ctx.accounts.wallet.to_account_info(),
                to: ctx.accounts.pending_sol.to_account_info(),
            },
        ),
        BLESSING_COST_LAMPORTS,
    )?;

    let clock = Clock::get()?;
    let record = &mut ctx.accounts.blessing_record;
    record.wallet = ctx.accounts.wallet.key();
    record.blessed_at_slot = clock.slot;
    record.blessed_at = clock.unix_timestamp;
    record.blessed_in_window = window.window_index;
    record.accelerations = 0;
    record.last_acceleration_at = 0;
    record.last_mined_at = 0;
    record.bump = ctx.bumps.blessing_record;

    window.blessings_used = window
        .blessings_used
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;
    config.blessed_wallet_count = config
        .blessed_wallet_count
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;
    config.blessing_lamports_collected = config
        .blessing_lamports_collected
        .checked_add(BLESSING_COST_LAMPORTS)
        .ok_or(MiningError::Overflow)?;

    msg!(
        "Blessed wallet {} in window {} ({}/{} slots)",
        record.wallet,
        window.window_index,
        window.blessings_used,
        window.blessing_slots
    );
    Ok(())
}
