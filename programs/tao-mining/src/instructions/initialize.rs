use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::constants::{
    DEFAULT_ROTATION_SIZE, GENESIS_COUNTDOWN_SECS, MEDITATION_DURATION_SECS, FACT_REPORTING_GRACE_SLOTS, OUTCOME_ROLL_SLOTS,
    TAO_DECIMALS,
    WINDOW_DURATION_SECS,
};
use crate::state::{ProtocolConfig, ProtocolPhase};
use crate::token::MINT_AUTHORITY_SEED;

/// Creates the protocol: its config, the TAO mint and the treasury's TAO account.
///
/// The TAO mint (classic SPL Token, 9 decimals, no freeze authority) is a PDA whose
/// mint authority is another PDA of this program - no person holds a key that can
/// mint TAO, and nothing is minted here: every TAO ever created is a mining reward
/// minted by finalize_window / distribute_reward, capped at 100,000,000 TAO.
#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = 8 + ProtocolConfig::INIT_SPACE,
        seeds = [b"config"],
        bump,
    )]
    pub config: Box<Account<'info, ProtocolConfig>>,

    #[account(
        init,
        payer = payer,
        seeds = [b"tao_mint"],
        bump,
        mint::decimals = TAO_DECIMALS,
        mint::authority = mint_authority,
    )]
    pub tao_mint: Box<Account<'info, Mint>>,

    /// CHECK: PDA used only as the TAO mint authority; holds no data.
    #[account(seeds = [MINT_AUTHORITY_SEED], bump)]
    pub mint_authority: UncheckedAccount<'info>,

    #[account(
        init,
        payer = payer,
        seeds = [b"treasury_tao"],
        bump,
        token::mint = tao_mint,
        token::authority = treasury_authority,
    )]
    pub treasury_tao: Box<Account<'info, TokenAccount>>,

    /// CHECK: tao-treasury's `authority` PDA, which owns the treasury's TAO account
    /// (step 4a, decision Q). This program can mint into the account but never
    /// signs for it, so only tao-treasury could ever move the TAO.
    #[account(seeds = [tao_treasury::AUTHORITY_SEED], bump, seeds::program = tao_treasury::ID)]
    pub treasury_authority: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_handler(ctx: Context<Initialize>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    config.initializer = ctx.accounts.payer.key();
    config.characters_revealed = 0;
    config.blessed_wallet_count = 0;
    config.next_window_index = 0;
    config.phase = ProtocolPhase::PreGenesis;
    config.genesis_starts_at = 0;
    config.window_open = false;
    config.blessing_lamports_collected = 0;
    config.acceleration_lamports_collected = 0;
    config.tao_mint = ctx.accounts.tao_mint.key();
    config.treasury_tao = ctx.accounts.treasury_tao.key();
    config.tao_minted = 0;
    config.treasury_tao_allocation = 0;
    config.treasury_tao_unmatured = 0;
    config.treasury_tao_unclaimed = 0;
    config.treasury_tao_dust = 0;
    config.windows_settled = 0;
    config.paused = false;
    config.paused_at = 0;
    config.pause_epoch = 0;
    config.pause_signals = 0;
    config.next_window_earliest_at = 0;
    config.reporting_grace_slots = FACT_REPORTING_GRACE_SLOTS;
    config.outcome_roll_slots = OUTCOME_ROLL_SLOTS as u64;
    config.window_duration_secs = WINDOW_DURATION_SECS;
    config.meditation_duration_secs = MEDITATION_DURATION_SECS;
    config.genesis_countdown_secs = GENESIS_COUNTDOWN_SECS;
    config.bump = ctx.bumps.config;
    config.rotation_size = DEFAULT_ROTATION_SIZE;
    config.wound_down_at = 0;
    config.wind_down_reason = 0;
    config.wind_down_signals = 0;
    config.genesis_windows_settled = 0;
    config.eternal_journey_at = 0;
    config.open_challenges = 0;

    #[cfg(feature = "test-timing")]
    msg!("WARNING: test-timing build - short windows, NOT for deployment");

    msg!("tao-mining protocol initialized; ZIRAN mint {}", config.tao_mint);
    Ok(())
}
