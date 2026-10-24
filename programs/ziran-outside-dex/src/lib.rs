//! ziran-outside-dex - an outside market for practice chains (decisions 46C, 47A; dev
//! 2026-10-16). NEVER deployed on mainnet: there the outside markets are the real ones
//! (Raydium, Orca, ...), which the protocol neither runs nor knows about.
//!
//! Why it exists. On mainnet, ZIRAN will also trade in pools the protocol doesn't own.
//! When their prices drift from the protocol's pools, arbitrage brings trades - and fees
//! - through the protocol's pools, and part of those fees pays its operators. A practice
//! chain has no other market, so this program is one: the simulator's outside liquidity
//! providers and traders use it, and its arbitrageur trades it against the protocol.
//!
//! What it is:
//! - Plain constant-product pools (x * y = k) for any two tokens, one pool per pair,
//!   made by anyone (`create_pool`).
//! - A 0.25% swap fee, rounded up, that stays in the pool: all of it belongs to the
//!   pool's liquidity providers. Nothing goes to the protocol or anyone else.
//! - Liquidity in and out by share (LP tokens), every rounding in the pool's favour; the
//!   first deposit locks 1,000 LP units for good, so a pool can't be emptied to zero.
//! - No admin, no settings, no way to move a pool's tokens except a swap or a withdrawal
//!   by share.
//! - Not built for adversaries: it isn't reviewed for real money, and won't hold any.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};

declare_id!("EeiWD2eM9LPEdj8yQM5odAeDhGp9fBTzPwAARdCPnKVo");

pub const POOL_SEED: &[u8] = b"pool";
pub const VAULT_X_SEED: &[u8] = b"vault_x";
pub const VAULT_Y_SEED: &[u8] = b"vault_y";
pub const LP_MINT_SEED: &[u8] = b"lp_mint";
/// 0.25%.
pub const FEE_BPS: u64 = 25;
pub const BPS: u64 = 10_000;
pub const MINIMUM_LIQUIDITY: u64 = 1_000;
pub const LP_DECIMALS: u8 = 9;

pub mod math {
    use super::{BPS, FEE_BPS, MINIMUM_LIQUIDITY};

    /// The fee on `amount_in`, rounded up.
    pub fn fee(amount_in: u64) -> u64 {
        ((u128::from(amount_in) * u128::from(FEE_BPS)).div_ceil(u128::from(BPS))) as u64
    }

    /// What a swap of `amount_in` pays out, the fee kept in the pool: rounded down.
    pub fn swap_out(amount_in: u64, reserve_in: u64, reserve_out: u64) -> Option<u64> {
        let net = u128::from(amount_in.checked_sub(fee(amount_in))?);
        let out = u128::from(reserve_out).checked_mul(net)? / u128::from(reserve_in).checked_add(net)?;
        u64::try_from(out).ok()
    }

    pub fn isqrt(n: u128) -> u128 {
        if n < 2 {
            return n;
        }
        let mut x = 1u128 << (128 - n.leading_zeros()).div_ceil(2);
        loop {
            let y = (x + n / x) / 2;
            if y >= x {
                return x;
            }
            x = y;
        }
    }

    /// LP units for a pool's first deposit (the locked 1,000 not among them).
    pub fn first_lp(x: u64, y: u64) -> Option<u64> {
        let root = u64::try_from(isqrt(u128::from(x) * u128::from(y))).ok()?;
        let lp = root.checked_sub(MINIMUM_LIQUIDITY)?;
        (lp > 0).then_some(lp)
    }

    /// For a later deposit of at most (max_x, max_y): the LP units it earns and what it
    /// actually takes of each token - rounded up, so a depositor never pays less than its
    /// share is worth. `supply` counts the locked units.
    pub fn deposit(max_x: u64, max_y: u64, rx: u64, ry: u64, supply: u64) -> Option<(u64, u64, u64)> {
        let s = u128::from(supply);
        let by_x = u128::from(max_x) * s / u128::from(rx);
        let by_y = u128::from(max_y) * s / u128::from(ry);
        let lp = by_x.min(by_y);
        if lp == 0 {
            return None;
        }
        let take_x = (lp * u128::from(rx)).div_ceil(s);
        let take_y = (lp * u128::from(ry)).div_ceil(s);
        if take_x > u128::from(max_x) || take_y > u128::from(max_y) {
            return None;
        }
        Some((u64::try_from(lp).ok()?, take_x as u64, take_y as u64))
    }

    /// What `lp` units take out: their share of each side, rounded down.
    pub fn withdraw(lp: u64, rx: u64, ry: u64, supply: u64) -> (u64, u64) {
        let s = u128::from(supply);
        ((u128::from(lp) * u128::from(rx) / s) as u64, (u128::from(lp) * u128::from(ry) / s) as u64)
    }
}

#[program]
pub mod ziran_outside_dex {
    use super::*;

    /// By anyone: a pool for two tokens, `mint_x` the one whose address sorts first.
    pub fn create_pool(ctx: Context<CreatePool>) -> Result<()> {
        let (x, y) = (ctx.accounts.mint_x.key(), ctx.accounts.mint_y.key());
        require!(x.to_bytes() < y.to_bytes(), DexError::MintOrder);
        let p = &mut ctx.accounts.pool;
        p.mint_x = x;
        p.mint_y = y;
        p.vault_x = ctx.accounts.vault_x.key();
        p.vault_y = ctx.accounts.vault_y.key();
        p.lp_mint = ctx.accounts.lp_mint.key();
        p.locked_lp = 0;
        p.swaps = 0;
        p.volume_x = 0;
        p.volume_y = 0;
        p.fees_x = 0;
        p.fees_y = 0;
        p.bump = ctx.bumps.pool;
        msg!("Outside pool {} / {} made", x, y);
        Ok(())
    }

    /// Adds liquidity: at most `max_x` and `max_y`, for at least `min_lp` LP units. The
    /// first deposit sets the price; later ones take both sides in the pool's proportion.
    pub fn add_liquidity(ctx: Context<Liquidity>, max_x: u64, max_y: u64, min_lp: u64) -> Result<()> {
        let a = &ctx.accounts;
        let (rx, ry) = (a.vault_x.amount, a.vault_y.amount);
        let supply = a.lp_mint.supply + a.pool.locked_lp;
        let (lp, take_x, take_y, first) = if supply == 0 {
            (math::first_lp(max_x, max_y).ok_or(DexError::TooSmall)?, max_x, max_y, true)
        } else {
            require!(rx > 0 && ry > 0, DexError::Empty);
            let (lp, tx, ty) = math::deposit(max_x, max_y, rx, ry, supply).ok_or(DexError::TooSmall)?;
            (lp, tx, ty, false)
        };
        require!(lp >= min_lp, DexError::Slippage);
        token::transfer(CpiContext::new(a.token_program.to_account_info(), Transfer { from: a.user_x.to_account_info(), to: a.vault_x.to_account_info(), authority: a.user.to_account_info() }), take_x)?;
        token::transfer(CpiContext::new(a.token_program.to_account_info(), Transfer { from: a.user_y.to_account_info(), to: a.vault_y.to_account_info(), authority: a.user.to_account_info() }), take_y)?;
        let pool = &a.pool;
        let seeds: &[&[u8]] = &[POOL_SEED, pool.mint_x.as_ref(), pool.mint_y.as_ref(), &[pool.bump]];
        token::mint_to(CpiContext::new_with_signer(a.token_program.to_account_info(), MintTo { mint: a.lp_mint.to_account_info(), to: a.user_lp.to_account_info(), authority: a.pool.to_account_info() }, &[seeds]), lp)?;
        if first {
            ctx.accounts.pool.locked_lp = MINIMUM_LIQUIDITY;
        }
        msg!("Outside pool: added {} + {} for {} LP units", take_x, take_y, lp);
        Ok(())
    }

    /// Takes `lp` units out for their share of each side, at least `min_x` and `min_y`.
    pub fn remove_liquidity(ctx: Context<Liquidity>, lp: u64, min_x: u64, min_y: u64) -> Result<()> {
        let a = &ctx.accounts;
        require!(lp > 0, DexError::TooSmall);
        let supply = a.lp_mint.supply + a.pool.locked_lp;
        let (out_x, out_y) = math::withdraw(lp, a.vault_x.amount, a.vault_y.amount, supply);
        require!(out_x >= min_x && out_y >= min_y, DexError::Slippage);
        token::burn(CpiContext::new(a.token_program.to_account_info(), Burn { mint: a.lp_mint.to_account_info(), from: a.user_lp.to_account_info(), authority: a.user.to_account_info() }), lp)?;
        let pool = &a.pool;
        let seeds: &[&[u8]] = &[POOL_SEED, pool.mint_x.as_ref(), pool.mint_y.as_ref(), &[pool.bump]];
        token::transfer(CpiContext::new_with_signer(a.token_program.to_account_info(), Transfer { from: a.vault_x.to_account_info(), to: a.user_x.to_account_info(), authority: a.pool.to_account_info() }, &[seeds]), out_x)?;
        token::transfer(CpiContext::new_with_signer(a.token_program.to_account_info(), Transfer { from: a.vault_y.to_account_info(), to: a.user_y.to_account_info(), authority: a.pool.to_account_info() }, &[seeds]), out_y)?;
        msg!("Outside pool: removed {} LP units for {} + {}", lp, out_x, out_y);
        Ok(())
    }

    /// Swaps `amount_in` of one side for at least `min_out` of the other (`x_to_y`: x in).
    pub fn swap(ctx: Context<SwapX>, amount_in: u64, min_out: u64, x_to_y: bool) -> Result<()> {
        let a = &ctx.accounts;
        let (rx, ry) = (a.vault_x.amount, a.vault_y.amount);
        require!(rx > 0 && ry > 0, DexError::Empty);
        let (r_in, r_out) = if x_to_y { (rx, ry) } else { (ry, rx) };
        let out = math::swap_out(amount_in, r_in, r_out).ok_or(DexError::Overflow)?;
        require!(out > 0, DexError::TooSmall);
        require!(out >= min_out, DexError::Slippage);
        let (src, vin, vout, dst) = if x_to_y {
            (&a.user_x, &a.vault_x, &a.vault_y, &a.user_y)
        } else {
            (&a.user_y, &a.vault_y, &a.vault_x, &a.user_x)
        };
        token::transfer(CpiContext::new(a.token_program.to_account_info(), Transfer { from: src.to_account_info(), to: vin.to_account_info(), authority: a.user.to_account_info() }), amount_in)?;
        let pool = &a.pool;
        let seeds: &[&[u8]] = &[POOL_SEED, pool.mint_x.as_ref(), pool.mint_y.as_ref(), &[pool.bump]];
        token::transfer(CpiContext::new_with_signer(a.token_program.to_account_info(), Transfer { from: vout.to_account_info(), to: dst.to_account_info(), authority: a.pool.to_account_info() }, &[seeds]), out)?;
        let fee = math::fee(amount_in);
        let p = &mut ctx.accounts.pool;
        p.swaps = p.swaps.saturating_add(1);
        if x_to_y {
            p.volume_x = p.volume_x.saturating_add(amount_in);
            p.fees_x = p.fees_x.saturating_add(fee);
        } else {
            p.volume_y = p.volume_y.saturating_add(amount_in);
            p.fees_y = p.fees_y.saturating_add(fee);
        }
        msg!("Outside pool swap: {} in ({}), {} out, fee {}", amount_in, if x_to_y { "x" } else { "y" }, out, fee);
        Ok(())
    }
}

/// PDA [b"pool", mint_x, mint_y]: owns its two vaults and is its LP mint's authority.
#[account]
#[derive(InitSpace)]
pub struct Pool {
    pub mint_x: Pubkey,
    pub mint_y: Pubkey,
    pub vault_x: Pubkey,
    pub vault_y: Pubkey,
    pub lp_mint: Pubkey,
    /// LP units locked by the first deposit (counted in the supply, never minted).
    pub locked_lp: u64,
    /// Public running totals: swaps, what came in on each side, and the fees kept.
    pub swaps: u64,
    pub volume_x: u64,
    pub volume_y: u64,
    pub fees_x: u64,
    pub fees_y: u64,
    pub bump: u8,
}

#[derive(Accounts)]
pub struct CreatePool<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub mint_x: Box<Account<'info, Mint>>,
    pub mint_y: Box<Account<'info, Mint>>,
    #[account(init, payer = payer, space = 8 + Pool::INIT_SPACE, seeds = [POOL_SEED, mint_x.key().as_ref(), mint_y.key().as_ref()], bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(init, payer = payer, seeds = [VAULT_X_SEED, pool.key().as_ref()], bump, token::mint = mint_x, token::authority = pool)]
    pub vault_x: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [VAULT_Y_SEED, pool.key().as_ref()], bump, token::mint = mint_y, token::authority = pool)]
    pub vault_y: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [LP_MINT_SEED, pool.key().as_ref()], bump, mint::decimals = LP_DECIMALS, mint::authority = pool)]
    pub lp_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Liquidity<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [POOL_SEED, pool.mint_x.as_ref(), pool.mint_y.as_ref()], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = pool.vault_x)]
    pub vault_x: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.vault_y)]
    pub vault_y: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.lp_mint)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = pool.mint_x, token::authority = user)]
    pub user_x: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.mint_y, token::authority = user)]
    pub user_y: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.lp_mint, token::authority = user)]
    pub user_lp: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct SwapX<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [POOL_SEED, pool.mint_x.as_ref(), pool.mint_y.as_ref()], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = pool.vault_x)]
    pub vault_x: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.vault_y)]
    pub vault_y: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.mint_x, token::authority = user)]
    pub user_x: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = pool.mint_y, token::authority = user)]
    pub user_y: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[error_code]
pub enum DexError {
    #[msg("The two tokens must be given with the lower address first.")]
    MintOrder,
    #[msg("Too small an amount.")]
    TooSmall,
    #[msg("The pool is empty.")]
    Empty,
    #[msg("Less than the least asked for (the pool moved).")]
    Slippage,
    #[msg("Arithmetic overflow.")]
    Overflow,
}

#[cfg(test)]
mod tests {
    use super::math::*;
    use super::*;

    #[test]
    fn the_fee_is_a_quarter_percent_rounded_up_and_stays_in_the_pool() {
        assert_eq!(fee(10_000), 25);
        assert_eq!(fee(1), 1, "never zero on a real trade");
        assert_eq!(fee(0), 0);
        // 1 SOL into 100 SOL / 1,000,000 ZIRAN: net 0.9975 SOL.
        let out = swap_out(1_000_000_000, 100_000_000_000, 1_000_000_000_000_000).unwrap();
        assert_eq!(out, (1_000_000_000_000_000u128 * 997_500_000 / (100_000_000_000 + 997_500_000)) as u64);
        // The pool's x * y never shrinks after a swap.
        let (rx, ry) = (100_000_000_000u64, 1_000_000_000_000_000u64);
        for &a in &[1u64, 999, 1_000_000, 5_000_000_000, 90_000_000_000] {
            let o = swap_out(a, rx, ry).unwrap();
            assert!(u128::from(rx + a) * u128::from(ry - o) >= u128::from(rx) * u128::from(ry), "k shrank for {a}");
        }
    }

    #[test]
    fn deposits_never_pay_less_than_their_share_and_withdrawals_never_take_more() {
        assert_eq!(first_lp(1_000_000, 1_000_000), Some(999_000));
        assert_eq!(first_lp(1_000, 1_000), None, "too small to leave anything after the locked units");
        let (rx, ry, s) = (123_456_789u64, 987_654_321u64, 345_678_901u64);
        for &(mx, my) in &[(1_000u64, 1_000_000u64), (55_555, 444_444), (123_456_789, 987_654_321)] {
            if let Some((lp, tx, ty)) = deposit(mx, my, rx, ry, s) {
                assert!(tx <= mx && ty <= my);
                // Taking those LP units straight back out never returns more than was put in.
                let (bx, by) = withdraw(lp, rx + tx, ry + ty, s + lp);
                assert!(bx <= tx && by <= ty, "deposit {mx}/{my}: in {tx}/{ty}, out {bx}/{by}");
            }
        }
        assert_eq!(deposit(0, 5, rx, ry, s), None);
        assert_eq!(withdraw(s, rx, ry, s), (rx, ry), "all the units take everything");
    }

    #[test]
    fn it_is_its_own_program() {
        assert_eq!(FEE_BPS, 25);
        assert_eq!(MINIMUM_LIQUIDITY, 1_000);
    }
}
