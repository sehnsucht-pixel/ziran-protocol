//! tao-treasury - custody of the protocol's own assets (ARCHITECTURE.md §1.11).
//!
//! Step 4a (the dev, 2026-09-23, decisions P-W): the treasury holds
//! - the SOL reserve and USDC reserve - what backs TAO. They receive the
//!   treasury's share of AMM fees once tao-amm exists (4b/4c), and can be drained
//!   only by a sunset (governance wind-down -> burn-to-claim, 4d);
//! - the TAO waiting room: the protocol's TAO (10% allocation, unmatured
//!   remainders, unclaimed pools, rounding dust) waiting to be paired into the
//!   protocol's pools. TAO is not a reserve - it only lives in the AMM - and its only
//!   way out is into the pools (4c: all of it, at each window's settlement). The
//!   account is created by tao-mining (which owns the mint) at PDA
//!   `[b"treasury_tao"]`, but its token authority is this program's `authority` PDA,
//!   so only this program could ever move it.
//!
//! In 4a there is deliberately NO instruction that moves anything out, and there is
//! no admin key: `initialize` can be run once, by anyone, and stores no key with any
//! power.

use anchor_lang::prelude::*;
use anchor_lang::system_program::{transfer, Transfer};
use anchor_spl::token::{Mint, Token, TokenAccount};

declare_id!("C5iYBAyKZpgoMdVpnkFV7cRZK28EoAeHBf4zH4VS6cYD");

/// tao-mining's program ID, hardcoded (tao-mining depends on this crate, so the
/// reverse dependency would be a cycle - same pattern as tao-keeper).
pub const TAO_MINING_ID: Pubkey = pubkey!("6pj1z6JmSLa4zFujiv532MgEAd9vc8KWRCoDviA3BQWK");

/// The real USDC mint on Solana mainnet (Circle). Decision R: the treasury can only
/// ever hold this USDC. Only a `test-timing` build (local tests, never deployed)
/// accepts a stand-in mint, because a local validator has no real USDC.
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
pub const USDC_DECIMALS: u8 = 6;

/// The PDA that owns every treasury token account. No instruction signs with it yet.
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const TREASURY_SEED: &[u8] = b"treasury";
pub const SOL_RESERVE_SEED: &[u8] = b"sol_reserve";
pub const USDC_RESERVE_SEED: &[u8] = b"usdc_reserve";
/// tao-mining's seed for the treasury's TAO account.
pub const TREASURY_TAO_SEED: &[u8] = b"treasury_tao";

#[program]
pub mod tao_treasury {
    use super::*;

    /// One-time setup, permissionless (decision W). Records the treasury's
    /// accounts, creates the USDC reserve and opens the SOL reserve. Must run after
    /// tao-mining's `initialize`, which creates the TAO mint and the treasury's TAO
    /// account.
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let usdc_mint = &ctx.accounts.usdc_mint;
        require!(usdc_mint.decimals == USDC_DECIMALS, TreasuryError::NotUsdc);
        #[cfg(not(feature = "test-timing"))]
        require_keys_eq!(usdc_mint.key(), USDC_MINT, TreasuryError::NotUsdc);

        // The SOL reserve is a plain system account owned by a PDA of this program.
        // It is opened with the rent-exempt minimum for an empty account (paid by
        // whoever initializes; ~0.00089 SOL) so that deposits of any size can land
        // in it later. That floor is recorded and is not counted as reserves.
        let rent_floor = Rent::get()?.minimum_balance(0);
        let reserve = &ctx.accounts.sol_reserve;
        let top_up = rent_floor.saturating_sub(reserve.lamports());
        if top_up > 0 {
            transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    Transfer {
                        from: ctx.accounts.payer.to_account_info(),
                        to: reserve.to_account_info(),
                    },
                ),
                top_up,
            )?;
        }

        let t = &mut ctx.accounts.treasury;
        t.initializer = ctx.accounts.payer.key();
        t.tao_mint = ctx.accounts.tao_account.mint;
        t.tao_account = ctx.accounts.tao_account.key();
        t.usdc_mint = usdc_mint.key();
        t.usdc_reserve = ctx.accounts.usdc_reserve.key();
        t.sol_reserve = reserve.key();
        t.sol_reserve_rent_floor = rent_floor;
        t.authority_bump = ctx.bumps.authority;
        t.sol_reserve_bump = ctx.bumps.sol_reserve;
        t.bump = ctx.bumps.treasury;
        msg!(
            "Treasury initialized: TAO {}, USDC reserve {}, SOL reserve {}",
            t.tao_account,
            t.usdc_reserve,
            t.sol_reserve
        );
        Ok(())
    }
}

/// The treasury's public record of where its assets are. Singleton PDA
/// `[b"treasury"]`. The accounts' own balances are the authoritative figures.
#[account]
#[derive(InitSpace)]
pub struct Treasury {
    /// Whoever paid for setup. Provenance only - it has no authority over anything.
    pub initializer: Pubkey,
    pub tao_mint: Pubkey,
    /// The TAO waiting room (created by tao-mining, owned by `authority`): protocol
    /// TAO waiting to be paired into the pools. Not a reserve.
    pub tao_account: Pubkey,
    pub usdc_mint: Pubkey,
    /// USDC reserve: fee income (from step 4b/4c). Owned by `authority`.
    pub usdc_reserve: Pubkey,
    /// SOL reserve: fee income (from step 4b/4c). A system account at PDA
    /// `[b"sol_reserve"]`.
    pub sol_reserve: Pubkey,
    /// Lamports the SOL reserve holds only to exist on-chain; not reserves.
    pub sol_reserve_rent_floor: u64,
    pub authority_bump: u8,
    pub sol_reserve_bump: u8,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = 8 + Treasury::INIT_SPACE,
        seeds = [TREASURY_SEED],
        bump,
    )]
    pub treasury: Box<Account<'info, Treasury>>,

    /// CHECK: PDA with no data; the token authority of every treasury token account.
    #[account(seeds = [AUTHORITY_SEED], bump)]
    pub authority: UncheckedAccount<'info>,

    /// The treasury's TAO account: must be tao-mining's `[b"treasury_tao"]` PDA and
    /// must already belong to this program's authority (decision Q).
    #[account(
        seeds = [TREASURY_TAO_SEED],
        bump,
        seeds::program = TAO_MINING_ID,
        token::authority = authority,
    )]
    pub tao_account: Box<Account<'info, TokenAccount>>,

    pub usdc_mint: Box<Account<'info, Mint>>,

    #[account(
        init,
        payer = payer,
        seeds = [USDC_RESERVE_SEED],
        bump,
        token::mint = usdc_mint,
        token::authority = authority,
    )]
    pub usdc_reserve: Box<Account<'info, TokenAccount>>,

    #[account(mut, seeds = [SOL_RESERVE_SEED], bump)]
    pub sol_reserve: SystemAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum TreasuryError {
    #[msg("Not the USDC mint")]
    NotUsdc,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usdc_mint_is_circles_mainnet_mint() {
        assert_eq!(USDC_MINT.to_string(), "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
    }

    #[test]
    fn mining_id_matches_tao_mining() {
        assert_eq!(TAO_MINING_ID.to_string(), "6pj1z6JmSLa4zFujiv532MgEAd9vc8KWRCoDviA3BQWK");
    }
}
