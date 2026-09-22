use anchor_lang::prelude::*;

use crate::constants::MAX_BLESSED_WALLETS;
use crate::errors::MiningError;
use crate::state::{BlessingRecord, ProtocolConfig};

#[derive(Accounts)]
pub struct BlessWallet<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    /// The wallet being blessed. Does not need to sign - blessing is something done
    /// *to* a wallet (e.g. by the protocol's fair-launch distribution flow), not an
    /// action the wallet itself takes. See ARCHITECTURE.md §1.2: blessed wallets never
    /// call a special instruction to mine: any ordinary transaction they send is what
    /// makes them eligible, observed off-chain.
    /// CHECK: no data is read from this account; it is only used to derive the PDA
    /// and stored as a pubkey.
    pub wallet: UncheckedAccount<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,

    #[account(
        init,
        payer = payer,
        space = 8 + BlessingRecord::INIT_SPACE,
        seeds = [b"blessing", wallet.key().as_ref()],
        bump,
    )]
    pub blessing_record: Account<'info, BlessingRecord>,

    pub system_program: Program<'info, System>,
}

pub fn bless_wallet_handler(ctx: Context<BlessWallet>) -> Result<()> {
    let config = &mut ctx.accounts.config;
    require!(
        config.blessed_wallet_count < MAX_BLESSED_WALLETS,
        MiningError::BlessedWalletCapReached
    );

    let clock = Clock::get()?;
    let record = &mut ctx.accounts.blessing_record;
    record.wallet = ctx.accounts.wallet.key();
    record.blessed_at_slot = clock.slot;
    record.accelerations = 0;
    record.last_acceleration_slot = 0;
    record.bump = ctx.bumps.blessing_record;

    config.blessed_wallet_count = config
        .blessed_wallet_count
        .checked_add(1)
        .ok_or(MiningError::Overflow)?;

    msg!("Blessed wallet {}", record.wallet);
    Ok(())
}
