//! tao-treasury - custody of the protocol's own assets (ARCHITECTURE.md §1.11, §1.14).
//!
//! The treasury holds:
//! - the SOL reserve and USDC reserve - what backs TAO. They receive the treasury's
//!   50% of the AMM's operations fees and can be drained only by a sunset (governance
//!   wind-down -> burn-to-claim, 4d). The SOL reserve is wrapped SOL (decision UU).
//! - pending SOL (decision TT): blessing gifts, acceleration payments and slashed
//!   stake, waiting to be paired into the pools. A plain system account, so wallets
//!   can pay into it directly.
//! - the TAO waiting room: the protocol's TAO (10% allocation, unmatured
//!   remainders, unclaimed pools, rounding dust, the TAO half of the treasury's fee
//!   share). TAO is not a reserve - it only lives in the AMM. The account is created
//!   by tao-mining (which owns the mint) at `[b"treasury_tao"]`, owned by this
//!   program's `authority` PDA.
//! - the operator fee pools (decision VV): keeper and indexer pools, one token
//!   account per mint (SOL, USDC, TAO). Payouts arrive in step 4c-ii.
//! - the USDC side's queue: 40% of each pairing's SOL and TAO, set aside for the
//!   TAO/USDC pool until step 4c-i-b converts the SOL to USDC through Jupiter.
//!
//! Every way anything leaves is a coded rule, and there is no admin key:
//! - `pair_liquidity` (decisions GG, HH, XX): once per settled window, anyone may
//!   pair ALL pending SOL and waiting-room TAO - 60% into the TAO/SOL pool now, 40%
//!   into the USDC queue. Only ever into the protocol's own pool, never to a person.
//! - Nothing else moves funds yet. Operator payouts (4c-ii), the USDC conversion
//!   (4c-i-b) and the sunset (4d) arrive as their own coded rules.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, Mint, SyncNative, Token, TokenAccount, Transfer};
use tao_amm::program::TaoAmm;

declare_id!("C5iYBAyKZpgoMdVpnkFV7cRZK28EoAeHBf4zH4VS6cYD");

/// tao-mining's program ID, hardcoded (tao-mining depends on this crate, so the
/// reverse dependency would be a cycle - same pattern as tao-keeper).
pub const TAO_MINING_ID: Pubkey = pubkey!("6pj1z6JmSLa4zFujiv532MgEAd9vc8KWRCoDviA3BQWK");

/// The real USDC mint on Solana mainnet (Circle). Decision R: the treasury can only
/// ever hold this USDC. Only a `test-timing` build (local tests, never deployed)
/// accepts a stand-in mint, because a local validator has no real USDC.
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
pub const USDC_DECIMALS: u8 = 6;
/// Wrapped SOL (the SPL Token native mint).
pub const NATIVE_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");

/// The PDA that owns every treasury token account and signs its coded transfers.
pub const AUTHORITY_SEED: &[u8] = b"authority";
pub const TREASURY_SEED: &[u8] = b"treasury";
pub const SOL_RESERVE_SEED: &[u8] = b"sol_reserve";
pub const USDC_RESERVE_SEED: &[u8] = b"usdc_reserve";
pub const PENDING_SOL_SEED: &[u8] = b"pending_sol";
pub const PAIRING_SOL_SEED: &[u8] = b"pairing_sol";
pub const USDC_QUEUE_SOL_SEED: &[u8] = b"usdc_queue_sol";
pub const USDC_QUEUE_TAO_SEED: &[u8] = b"usdc_queue_tao";
pub const KEEPER_POOL_SEED: &[u8] = b"keeper_pool";
pub const INDEXER_POOL_SEED: &[u8] = b"indexer_pool";
/// tao-mining's seed for the treasury's TAO waiting room.
pub const TREASURY_TAO_SEED: &[u8] = b"treasury_tao";
/// tao-mining's PDA that signs settlement notices (`record_settlement`).
pub const MINING_NOTIFIER_SEED: &[u8] = b"treasury_notifier";

/// Share of each pairing that goes into the TAO/SOL pool now; the rest is queued for
/// the TAO/USDC pool (§1.5: 60% TAO/SOL, 40% TAO/USDC).
pub const SOL_POOL_SHARE_PCT: u64 = 60;
/// Pairing is refused while the pool's spot price is more than this far from its
/// time-weighted average since the last pairing - protection against someone
/// pushing the price just before the crank's zap swap (Claude's call, 2026-09-24).
pub const MAX_PAIRING_DEVIATION_BPS: u128 = 500; // 5%

#[program]
pub mod tao_treasury {
    use super::*;

    /// One-time setup, permissionless (decision W). Records the treasury's
    /// accounts, creates the USDC and (wrapped) SOL reserves and opens the pending-SOL
    /// account. Must run after tao-mining's `initialize`, which creates the TAO mint
    /// and the waiting room.
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let usdc_mint = &ctx.accounts.usdc_mint;
        require!(usdc_mint.decimals == USDC_DECIMALS, TreasuryError::NotUsdc);
        #[cfg(not(feature = "test-timing"))]
        require_keys_eq!(usdc_mint.key(), USDC_MINT, TreasuryError::NotUsdc);

        // Pending SOL is a plain system account owned by a PDA of this program, so
        // wallets can pay blessing gifts into it directly. It is opened with the
        // rent-exempt minimum for an empty account (paid by whoever initializes;
        // ~0.00089 SOL) so it always exists. That floor is never paired out.
        let rent_floor = Rent::get()?.minimum_balance(0);
        let pending = &ctx.accounts.pending_sol;
        let top_up = rent_floor.saturating_sub(pending.lamports());
        if top_up > 0 {
            system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.to_account_info(),
                    system_program::Transfer { from: ctx.accounts.payer.to_account_info(), to: pending.to_account_info() },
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
        t.sol_reserve = ctx.accounts.sol_reserve.key();
        t.pending_sol = pending.key();
        t.pending_sol_rent_floor = rent_floor;
        t.authority_bump = ctx.bumps.authority;
        t.pending_sol_bump = ctx.bumps.pending_sol;
        t.bump = ctx.bumps.treasury;
        msg!("Treasury initialized: waiting room {}, USDC reserve {}, SOL reserve {}", t.tao_account, t.usdc_reserve, t.sol_reserve);
        Ok(())
    }

    /// One-time, permissionless: the keeper and indexer fee pools (decision VV), one
    /// token account per mint - SOL, USDC, TAO.
    pub fn initialize_operator_pools(_ctx: Context<InitializeOperatorPools>) -> Result<()> {
        Ok(())
    }

    /// One-time, permissionless: the accounts pairing works through - wrapped SOL
    /// on its way into the TAO/SOL pool, and the USDC side's SOL and TAO queue.
    pub fn initialize_pairing_accounts(ctx: Context<InitializePairingAccounts>) -> Result<()> {
        let a = &ctx.accounts;
        let (p, qs, qt) = (a.pairing_sol.key(), a.usdc_queue_sol.key(), a.usdc_queue_tao.key());
        let t = &mut ctx.accounts.treasury;
        t.pairing_sol = p;
        t.usdc_queue_sol = qs;
        t.usdc_queue_tao = qt;
        Ok(())
    }

    /// tao-mining tells the treasury a window has fully settled (all its TAO minted).
    /// Only tao-mining's notifier PDA can sign this. Each settlement allows one
    /// pairing (decision XX).
    pub fn record_settlement(ctx: Context<RecordSettlement>) -> Result<()> {
        let t = &mut ctx.accounts.treasury;
        t.settlements_recorded = t.settlements_recorded.checked_add(1).ok_or(TreasuryError::Overflow)?;
        Ok(())
    }

    /// Permissionless crank, once per settled window (decisions GG, HH, XX): pairs
    /// ALL pending SOL and ALL waiting-room TAO.
    /// - 60% of each goes into the TAO/SOL pool now. The first pairing opens the pool
    ///   at whatever ratio came in (decision FF); later ones pair everything at the
    ///   pool's ratio, zapping the excess side.
    /// - 40% of each is queued for the TAO/USDC pool (converted in step 4c-i-b).
    /// - Refused while the pool's price is more than 5% off its time-weighted average
    ///   since the last pairing (anti-manipulation; try again later).
    /// Several settlements since the last pairing are caught up in one go.
    pub fn pair_liquidity(ctx: Context<PairLiquidity>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        {
            let t = &mut ctx.accounts.treasury;
            require!(t.settlements_recorded > t.settlements_paired, TreasuryError::NoNewSettlement);
            t.settlements_paired = t.settlements_recorded;
        }
        let a = &ctx.accounts;
        let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
        let pending_seeds: &[&[u8]] = &[PENDING_SOL_SEED, &[a.treasury.pending_sol_bump]];

        // Manipulation guard: spot vs. the time-weighted average since last pairing.
        let pool = &a.sol_pool;
        if pool.open && a.treasury.observed_at > 0 && now > a.treasury.observed_at {
            let spot = tao_amm::math::price_q64(pool.quote_reserve, pool.tao_reserve).ok_or(TreasuryError::Overflow)?;
            let cum_now = pool.price_cumulative_q64.wrapping_add(spot.wrapping_mul((now - pool.last_update).max(0) as u128));
            let twap = cum_now.wrapping_sub(a.treasury.observed_cumulative) / ((now - a.treasury.observed_at) as u128);
            require!(within_deviation(spot, twap), TreasuryError::PriceDeviates);
        }

        // 1. Pending SOL: 60% into the pairing account, 40% into the USDC queue (both
        //    wrapped SOL). The pending account keeps its rent floor.
        let pending = a.pending_sol.lamports().saturating_sub(a.treasury.pending_sol_rent_floor);
        let sol_now = pending * SOL_POOL_SHARE_PCT / 100;
        let sol_queue = pending - sol_now;
        for (to, amount) in [(&a.pairing_sol, sol_now), (&a.usdc_queue_sol, sol_queue)] {
            if amount == 0 {
                continue;
            }
            system_program::transfer(
                CpiContext::new_with_signer(
                    a.system_program.to_account_info(),
                    system_program::Transfer { from: a.pending_sol.to_account_info(), to: to.to_account_info() },
                    &[pending_seeds],
                ),
                amount,
            )?;
            token::sync_native(CpiContext::new(a.token_program.to_account_info(), SyncNative { account: to.to_account_info() }))?;
        }

        // 2. Waiting-room TAO: 40% into the USDC queue, 60% paired now.
        let tao_total = a.waiting_room.amount;
        let tao_now = tao_total * SOL_POOL_SHARE_PCT / 100;
        let tao_queue = tao_total - tao_now;
        if tao_queue > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    Transfer { from: a.waiting_room.to_account_info(), to: a.usdc_queue_tao.to_account_info(), authority: a.authority.to_account_info() },
                    &[auth_seeds],
                ),
                tao_queue,
            )?;
        }

        // 3. Into the TAO/SOL pool: everything in the pairing account (this window's
        //    share plus any dust left last time) with this window's TAO share.
        ctx.accounts.pairing_sol.reload()?;
        let a = &ctx.accounts;
        let sol_in = a.pairing_sol.amount;
        let opens = !a.sol_pool.open;
        if (opens && sol_in > 0 && tao_now > 0) || (!opens && (sol_in > 0 || tao_now > 0)) {
            let cpi = tao_amm::cpi::accounts::AddProtocolLiquidity {
                depositor: a.authority.to_account_info(),
                config: a.amm_config.to_account_info(),
                pool: a.sol_pool.to_account_info(),
                tao_vault: a.tao_vault.to_account_info(),
                quote_vault: a.quote_vault.to_account_info(),
                lp_mint: a.lp_mint.to_account_info(),
                protocol_lp: a.protocol_lp.to_account_info(),
                depositor_tao: a.waiting_room.to_account_info(),
                depositor_quote: a.pairing_sol.to_account_info(),
                token_program: a.token_program.to_account_info(),
            };
            tao_amm::cpi::add_protocol_liquidity(
                CpiContext::new_with_signer(a.amm_program.to_account_info(), cpi, &[auth_seeds]),
                tao_now,
                sol_in,
                0,
            )?;
        }

        // 4. Record a fresh price observation for the next pairing's guard.
        ctx.accounts.sol_pool.reload()?;
        ctx.accounts.pairing_sol.reload()?;
        ctx.accounts.waiting_room.reload()?;
        let (open, cum, last) = (ctx.accounts.sol_pool.open, ctx.accounts.sol_pool.price_cumulative_q64, ctx.accounts.sol_pool.last_update);
        let (sol_left, tao_left) = (ctx.accounts.pairing_sol.amount, ctx.accounts.waiting_room.amount);
        let t = &mut ctx.accounts.treasury;
        if open && last == now {
            t.observed_cumulative = cum;
            t.observed_at = now;
        }
        t.sol_paired = t.sol_paired.saturating_add(sol_in - sol_left);
        t.tao_paired = t.tao_paired.saturating_add(tao_now - (tao_left.min(tao_now)));
        t.sol_queued_for_usdc = t.sol_queued_for_usdc.saturating_add(sol_queue);
        t.tao_queued_for_usdc = t.tao_queued_for_usdc.saturating_add(tao_queue);
        msg!(
            "Paired {} lamports + {} TAO units into TAO/SOL; queued {} lamports + {} TAO units for TAO/USDC",
            sol_in - sol_left,
            tao_now - tao_left.min(tao_now),
            sol_queue,
            tao_queue
        );
        Ok(())
    }
}

/// |spot - twap| <= 5% of twap.
pub fn within_deviation(spot: u128, twap: u128) -> bool {
    if twap == 0 {
        return true;
    }
    // 5% of the average, via a 256-bit intermediate so Q64.64 prices can't overflow.
    let limit = tao_amm::math::mul_div(twap, MAX_PAIRING_DEVIATION_BPS, 10_000).unwrap_or(u128::MAX);
    spot.abs_diff(twap) <= limit
}

/// The treasury's public record. Singleton PDA `[b"treasury"]`. The accounts' own
/// balances are the authoritative figures.
#[account]
#[derive(InitSpace)]
pub struct Treasury {
    /// Whoever paid for setup. Provenance only - it has no authority over anything.
    pub initializer: Pubkey,
    pub tao_mint: Pubkey,
    /// The TAO waiting room (created by tao-mining, owned by `authority`).
    pub tao_account: Pubkey,
    pub usdc_mint: Pubkey,
    /// USDC reserve (backing). Owned by `authority`.
    pub usdc_reserve: Pubkey,
    /// SOL reserve (backing), wrapped SOL. Owned by `authority`.
    pub sol_reserve: Pubkey,
    /// Blessing / acceleration / slashed SOL waiting to be paired (system account).
    pub pending_sol: Pubkey,
    /// Lamports pending SOL keeps only to exist on-chain; never paired out.
    pub pending_sol_rent_floor: u64,
    pub pairing_sol: Pubkey,
    pub usdc_queue_sol: Pubkey,
    pub usdc_queue_tao: Pubkey,
    /// Windows fully settled (notified by tao-mining) and paired so far.
    pub settlements_recorded: u32,
    pub settlements_paired: u32,
    /// The TAO/SOL pool's price accumulator and time at the last pairing.
    pub observed_cumulative: u128,
    pub observed_at: i64,
    /// Public running totals.
    pub sol_paired: u64,
    pub tao_paired: u64,
    pub sol_queued_for_usdc: u64,
    pub tao_queued_for_usdc: u64,
    pub authority_bump: u8,
    pub pending_sol_bump: u8,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(init, payer = payer, space = 8 + Treasury::INIT_SPACE, seeds = [TREASURY_SEED], bump)]
    pub treasury: Box<Account<'info, Treasury>>,

    /// CHECK: PDA with no data; the token authority of every treasury token account.
    #[account(seeds = [AUTHORITY_SEED], bump)]
    pub authority: UncheckedAccount<'info>,

    /// The TAO waiting room: must be tao-mining's `[b"treasury_tao"]` PDA and must
    /// already belong to this program's authority (decision Q).
    #[account(seeds = [TREASURY_TAO_SEED], bump, seeds::program = TAO_MINING_ID, token::authority = authority)]
    pub tao_account: Box<Account<'info, TokenAccount>>,

    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(address = NATIVE_MINT)]
    pub native_mint: Box<Account<'info, Mint>>,

    #[account(init, payer = payer, seeds = [USDC_RESERVE_SEED], bump, token::mint = usdc_mint, token::authority = authority)]
    pub usdc_reserve: Box<Account<'info, TokenAccount>>,

    #[account(init, payer = payer, seeds = [SOL_RESERVE_SEED], bump, token::mint = native_mint, token::authority = authority)]
    pub sol_reserve: Box<Account<'info, TokenAccount>>,

    #[account(mut, seeds = [PENDING_SOL_SEED], bump)]
    pub pending_sol: SystemAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitializeOperatorPools<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(address = treasury.tao_mint)]
    pub tao_mint: Box<Account<'info, Mint>>,
    #[account(address = treasury.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(address = NATIVE_MINT)]
    pub native_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = payer, seeds = [KEEPER_POOL_SEED, native_mint.key().as_ref()], bump, token::mint = native_mint, token::authority = authority)]
    pub keeper_pool_sol: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [KEEPER_POOL_SEED, usdc_mint.key().as_ref()], bump, token::mint = usdc_mint, token::authority = authority)]
    pub keeper_pool_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [KEEPER_POOL_SEED, tao_mint.key().as_ref()], bump, token::mint = tao_mint, token::authority = authority)]
    pub keeper_pool_tao: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [INDEXER_POOL_SEED, native_mint.key().as_ref()], bump, token::mint = native_mint, token::authority = authority)]
    pub indexer_pool_sol: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [INDEXER_POOL_SEED, usdc_mint.key().as_ref()], bump, token::mint = usdc_mint, token::authority = authority)]
    pub indexer_pool_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [INDEXER_POOL_SEED, tao_mint.key().as_ref()], bump, token::mint = tao_mint, token::authority = authority)]
    pub indexer_pool_tao: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct InitializePairingAccounts<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(address = treasury.tao_mint)]
    pub tao_mint: Box<Account<'info, Mint>>,
    #[account(address = NATIVE_MINT)]
    pub native_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = payer, seeds = [PAIRING_SOL_SEED], bump, token::mint = native_mint, token::authority = authority)]
    pub pairing_sol: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [USDC_QUEUE_SOL_SEED], bump, token::mint = native_mint, token::authority = authority)]
    pub usdc_queue_sol: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [USDC_QUEUE_TAO_SEED], bump, token::mint = tao_mint, token::authority = authority)]
    pub usdc_queue_tao: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RecordSettlement<'info> {
    /// tao-mining's notifier PDA - only tao-mining can produce this signature.
    #[account(seeds = [MINING_NOTIFIER_SEED], bump, seeds::program = TAO_MINING_ID)]
    pub notifier: Signer<'info>,
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
}

#[derive(Accounts)]
pub struct PairLiquidity<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA; signs the coded transfers.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [PENDING_SOL_SEED], bump = treasury.pending_sol_bump)]
    pub pending_sol: SystemAccount<'info>,
    #[account(mut, address = treasury.pairing_sol)]
    pub pairing_sol: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.usdc_queue_sol)]
    pub usdc_queue_sol: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.usdc_queue_tao)]
    pub usdc_queue_tao: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.tao_account)]
    pub waiting_room: Box<Account<'info, TokenAccount>>,

    /// CHECK: tao-amm validates its config.
    pub amm_config: UncheckedAccount<'info>,
    /// The protocol's TAO/SOL pool (checked by seeds under tao-amm's ID).
    #[account(mut, seeds = [tao_amm::POOL_SEED, NATIVE_MINT.as_ref()], bump = sol_pool.bump, seeds::program = tao_amm::ID)]
    pub sol_pool: Box<Account<'info, tao_amm::Pool>>,
    /// CHECK: validated by tao-amm (address = pool.tao_vault).
    #[account(mut)]
    pub tao_vault: UncheckedAccount<'info>,
    /// CHECK: validated by tao-amm.
    #[account(mut)]
    pub quote_vault: UncheckedAccount<'info>,
    /// CHECK: validated by tao-amm.
    #[account(mut)]
    pub lp_mint: UncheckedAccount<'info>,
    /// CHECK: validated by tao-amm (the protocol's LP account).
    #[account(mut)]
    pub protocol_lp: UncheckedAccount<'info>,

    pub amm_program: Program<'info, TaoAmm>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum TreasuryError {
    #[msg("Not the USDC mint")]
    NotUsdc,
    #[msg("No window has settled since the last pairing")]
    NoNewSettlement,
    #[msg("The pool's price is more than 5% off its time-weighted average; try again later")]
    PriceDeviates,
    #[msg("Math overflow")]
    Overflow,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn usdc_mint_is_circles_mainnet_mint() {
        assert_eq!(USDC_MINT.to_string(), "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
        assert_eq!(NATIVE_MINT.to_string(), "So11111111111111111111111111111111111111112");
    }

    #[test]
    fn mining_id_matches_tao_mining() {
        assert_eq!(TAO_MINING_ID.to_string(), "6pj1z6JmSLa4zFujiv532MgEAd9vc8KWRCoDviA3BQWK");
    }

    #[test]
    fn pairing_guard_allows_5_percent_and_refuses_more() {
        let twap = 1u128 << 64; // price 1.0 in Q64.64
        assert!(within_deviation(twap, twap));
        assert!(within_deviation(twap + twap / 20, twap)); // +5%
        assert!(within_deviation(twap - twap / 20, twap)); // -5%
        assert!(!within_deviation(twap + twap / 19, twap)); // +5.26%
        assert!(!within_deviation(twap - twap / 10, twap)); // -10%
        assert!(within_deviation(123, 0));
    }
}
