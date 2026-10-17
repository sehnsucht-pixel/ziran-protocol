//! tao-amm - the protocol's own AMM (ARCHITECTURE.md §1.13, step 4b).
//!
//! Two independent constant-product pools (decision Y): TAO/SOL and TAO/USDC. SOL is
//! held as wrapped SOL (the native mint), so both pools run the same code. Every
//! swap uses the pool the trader picks; arbitrage keeps the two prices aligned.
//!
//! Fees (decisions Z, AA, BB; 25A-25D, 26A-26D): one rate for both pools, default 0.30%,
//! bounded 0.10%-0.50% in code, changeable only by tao-governance. The whole fee goes
//! into the pool, so every liquidity provider earns their share of it automatically;
//! outside LPs keep 100% of what their liquidity earns. Of the part of each fee earned
//! by protocol-owned liquidity:
//!   - SOL/USDC fees (buys), in both phases: 60% stays in the pool, 40% is carved out
//!     and paid as SOL/USDC to tao-treasury - 50% its reserve, 40% the keepers' pool,
//!     10% the indexers' pool (`collect_protocol_fees`);
//!   - fees paid in the protocol's token (sells): in Genesis all of it stays in the
//!     pool; in the Eternal Journey 40% is carved out into the treasury's burn vault,
//!     burned at each chapter's end (60% stays).
//! A carve-out is taken out of the pool in its own token and paid for by burning just
//! enough of the protocol's OWN LP units that no other unit loses (math.rs
//! `single_sided_settle`). The pool learns the Eternal Journey has begun from
//! tao-treasury (`set_eternal_journey`).
//!
//! Positions (decision CC): standard LP tokens per pool. The protocol's LP tokens are
//! held in an AMM account that no instruction lets anyone withdraw from; they count
//! as treasury assets. Pools open to outside LPs and traders only after the
//! protocol's first deposit, which sets the starting price (decision FF). Every swap
//! and withdrawal carries a minimum-out (decision DD). A time-weighted price
//! accumulator is kept for protocol decisions; spot price is for display (EE).

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount, Transfer};

pub mod math;

use math::*;

declare_id!("EZ7aTNrpgeSUN65q8Sfj6sFZyFqTmmjPyiBVwJuMvXWf");

// 41B: a devnet build has production timing; a test timing on top of it would be a
// test build that looks deployable.
#[cfg(all(feature = "devnet", any(feature = "test-timing", feature = "sim-timing")))]
compile_error!("the `devnet` build has production timing: build it without `test-timing` or `sim-timing`");

/// Program IDs this AMM trusts, hardcoded (tao-treasury will depend on this crate in
/// 4c, so depending back on it would be a cycle - same pattern as tao-keeper).
pub const TAO_MINING_ID: Pubkey = pubkey!("D3PmhNbVJKh8v1WpcQgaGGcdhQtP7Eab8PxmT4kxvL2W");
pub const TAO_TREASURY_ID: Pubkey = pubkey!("FG5g6SejuRtJX6AiwmjG5GfgC5abQ6ojh8tQS6eL3wcm");
pub const TAO_GOVERNANCE_ID: Pubkey = pubkey!("5W3HqGMrKCa7rHJypbdFk6qK8rpEZjyNsSwFXTsa3FM7");

/// Wrapped SOL (the SPL Token native mint) and Circle's mainnet USDC.
pub const NATIVE_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
/// tao-practice-exchange (practice chains and devnet only): its stand-in USDC mint is its
/// PDA `[b"usdc"]`, the only quote mint besides SOL a 10x practice build accepts (39F).
/// Held equal to tao-treasury's copy by a unit test there.
pub const PRACTICE_EXCHANGE_ID: Pubkey = pubkey!("Br2majF95xPHubkwM1XdxZpZ1GUjbDin2CbMaJSgyUNm");
pub const TAO_DECIMALS: u8 = 9;
pub const USDC_DECIMALS: u8 = 6;

pub const CONFIG_SEED: &[u8] = b"amm_config";
pub const POOL_SEED: &[u8] = b"pool";
pub const TAO_VAULT_SEED: &[u8] = b"tao_vault";
pub const QUOTE_VAULT_SEED: &[u8] = b"quote_vault";
pub const LP_MINT_SEED: &[u8] = b"lp_mint";
pub const PROTOCOL_LP_SEED: &[u8] = b"protocol_lp";
/// tao-governance's signer PDA (step 4d) - the only key that can change the fee.
pub const GOVERNANCE_AUTHORITY_SEED: &[u8] = b"governance_authority";
/// tao-mining's PDA that relays the keepers' emergency pause to the AMM (step
/// 4c-ii-b, decision MMM/QQQ).
pub const MINING_AMM_PAUSER_SEED: &[u8] = b"amm_pauser";
/// tao-treasury's authority PDA - the protocol's depositor (step 4c pairing).
pub const TREASURY_AUTHORITY_SEED: &[u8] = b"authority";
pub const TREASURY_SOL_RESERVE_SEED: &[u8] = b"sol_reserve";
pub const TREASURY_USDC_RESERVE_SEED: &[u8] = b"usdc_reserve";
/// tao-treasury's operator fee pools, one token account per mint (decision VV).
pub const TREASURY_KEEPER_POOL_SEED: &[u8] = b"keeper_pool";
pub const TREASURY_INDEXER_POOL_SEED: &[u8] = b"indexer_pool";
/// tao-mining's seed for the treasury's TAO waiting room.
pub const TREASURY_TAO_SEED: &[u8] = b"treasury_tao";
/// tao-treasury's chapter burn vault (25B, 26C).
pub const TREASURY_BURN_VAULT_SEED: &[u8] = b"burn_vault";

#[program]
pub mod tao_amm {
    use super::*;

    /// One-time, permissionless setup: records the TAO mint and the 0.30% default fee.
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let mint = &ctx.accounts.tao_mint;
        require!(mint.decimals == TAO_DECIMALS, AmmError::WrongMint);
        // Always the real TAO mint - tests included, since step 4c-i-a pairs real
        // TAO from the treasury's waiting room.
        let (tao_mint, _) = Pubkey::find_program_address(&[b"tao_mint"], &TAO_MINING_ID);
        require_keys_eq!(mint.key(), tao_mint, AmmError::WrongMint);
        let c = &mut ctx.accounts.config;
        c.tao_mint = mint.key();
        c.fee_bps = DEFAULT_FEE_BPS;
        c.paused = false;
        c.bump = ctx.bumps.config;
        Ok(())
    }

    /// Creates one pool (TAO/SOL or TAO/USDC) with its vaults, LP mint and the
    /// protocol's LP account. Permissionless; each
    /// pool can exist once. It stays closed until the protocol's first deposit.
    pub fn create_pool(ctx: Context<CreatePool>) -> Result<()> {
        let q = &ctx.accounts.quote_mint;
        let allowed = q.key() == NATIVE_MINT || q.key() == USDC_MINT;
        // The 60-second test build: a local validator has no real USDC, so any 6-decimal
        // mint stands in for it (the same rule as tao-treasury's USDC reserve).
        #[cfg(feature = "test-timing")]
        let allowed = allowed || q.decimals == USDC_DECIMALS;
        // 39F: the 10x practice build takes only the practice exchange's stand-in; so does
        // the devnet build (41B).
        #[cfg(any(feature = "sim-timing", feature = "devnet"))]
        let allowed = allowed || q.key() == Pubkey::find_program_address(&[b"usdc"], &PRACTICE_EXCHANGE_ID).0;
        require!(allowed, AmmError::WrongMint);

        let quote_mint = q.key();
        let bump = ctx.bumps.pool;
        let a = ctx.accounts;
        let keys = (a.tao_vault.key(), a.quote_vault.key(), a.lp_mint.key(), a.protocol_lp.key());
        let p = &mut a.pool;
        p.quote_mint = quote_mint;
        (p.tao_vault, p.quote_vault, p.lp_mint, p.protocol_lp) = keys;
        p.bump = bump;
        msg!("Pool created: ZIRAN/{}", p.quote_mint);
        Ok(())
    }

    /// The protocol adds liquidity - tao-treasury pairing its TAO waiting room with
    /// blessing SOL (step 4c-i-a). Only the protocol's depositor may call it.
    /// - The first deposit sets the pool's starting price and opens it (decision FF).
    /// - Later deposits pair EVERYTHING (decision HH): the part that matches the
    ///   pool's ratio goes in directly; the excess side is "zapped" - just enough of
    ///   it swapped inside the pool that the rest matches the new ratio - and
    ///   deposited too. The swap moves the price like any trade (a window with TAO
    ///   but no new SOL pushes the TAO price down). Its fee stays in the pool and
    ///   owes no operations share. Rounding dust stays with the depositor.
    pub fn add_protocol_liquidity(ctx: Context<AddProtocolLiquidity>, tao_amount: u64, quote_amount: u64, min_lp: u64) -> Result<()> {
        require_protocol_depositor(&ctx.accounts.depositor.key())?;
        require!(!ctx.accounts.config.paused, AmmError::Paused);
        let now = Clock::get()?.unix_timestamp;
        let fee_bps = ctx.accounts.config.fee_bps;
        let pool = &mut ctx.accounts.pool;
        accrue_price(pool, now);

        let (lp, tao_in, quote_in) = if !pool.open {
            let lp = first_deposit_lp(tao_amount, quote_amount).ok_or(AmmError::DepositTooSmall)?;
            pool.lp_supply = lp + MINIMUM_LIQUIDITY;
            pool.tao_reserve = tao_amount;
            pool.quote_reserve = quote_amount;
            pool.open = true;
            pool.last_update = now;
            (lp, tao_amount, quote_amount)
        } else {
            let (lp, t, q) = protocol_deposit_all(pool, tao_amount, quote_amount, fee_bps)?;
            if lp == 0 {
                // Too little to mint even one LP unit: take nothing, so a tiny pairing
                // never blocks the treasury's crank. It carries over to next time.
                msg!("Protocol liquidity: too small to deposit, carried over");
                return Ok(());
            }
            (lp, t, q)
        };
        require!(lp > 0, AmmError::DepositTooSmall);
        require!(lp >= min_lp, AmmError::SlippageExceeded);

        let a = &ctx.accounts;
        pay_in(&a.token_program, &a.depositor_tao, &a.tao_vault, &a.depositor, tao_in)?;
        pay_in(&a.token_program, &a.depositor_quote, &a.quote_vault, &a.depositor, quote_in)?;
        mint_lp(&a.token_program, &a.lp_mint, &a.protocol_lp, &a.pool, lp)?;
        msg!("Protocol liquidity: {} ZIRAN units + {} quote units -> {} LP", tao_in, quote_in, lp);
        emit!(ProtocolLiquidityAdded { pool: ctx.accounts.pool.key(), tao_in, quote_in, lp });
        Ok(())
    }

    /// Anyone adds liquidity to an open pool at its current ratio, for `lp_amount`
    /// LP units, paying at most `max_tao` / `max_quote` (rounded up in the pool's
    /// favour). They keep 100% of the fees their liquidity earns.
    pub fn add_liquidity(ctx: Context<AddLiquidity>, lp_amount: u64, max_tao: u64, max_quote: u64) -> Result<()> {
        require!(!ctx.accounts.config.paused, AmmError::Paused);
        let now = Clock::get()?.unix_timestamp;
        let pool = &mut ctx.accounts.pool;
        require!(pool.open, AmmError::PoolNotOpen);
        require!(lp_amount > 0, AmmError::DepositTooSmall);
        accrue_price(pool, now);
        let t = deposit_for_lp(lp_amount, pool.tao_reserve, pool.lp_supply).ok_or(AmmError::MathOverflow)?;
        let q = deposit_for_lp(lp_amount, pool.quote_reserve, pool.lp_supply).ok_or(AmmError::MathOverflow)?;
        require!(t <= max_tao && q <= max_quote, AmmError::SlippageExceeded);
        pool.tao_reserve = pool.tao_reserve.checked_add(t).ok_or(AmmError::MathOverflow)?;
        pool.quote_reserve = pool.quote_reserve.checked_add(q).ok_or(AmmError::MathOverflow)?;
        pool.lp_supply = pool.lp_supply.checked_add(lp_amount).ok_or(AmmError::MathOverflow)?;

        let a = &ctx.accounts;
        pay_in(&a.token_program, &a.user_tao, &a.tao_vault, &a.user, t)?;
        pay_in(&a.token_program, &a.user_quote, &a.quote_vault, &a.user, q)?;
        mint_lp(&a.token_program, &a.lp_mint, &a.user_lp, &a.pool, lp_amount)?;
        Ok(())
    }

    /// Burns `lp_amount` of the caller's LP units for their share of both reserves
    /// (rounded down), fees included. The protocol's own LP account can't be used
    /// here: only the pool itself could sign for it, and this never does.
    pub fn remove_liquidity(ctx: Context<RemoveLiquidity>, lp_amount: u64, min_tao: u64, min_quote: u64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let pool = &mut ctx.accounts.pool;
        require!(lp_amount > 0, AmmError::DepositTooSmall);
        accrue_price(pool, now);
        let t = withdraw_for_lp(lp_amount, pool.tao_reserve, pool.lp_supply).ok_or(AmmError::MathOverflow)?;
        let q = withdraw_for_lp(lp_amount, pool.quote_reserve, pool.lp_supply).ok_or(AmmError::MathOverflow)?;
        require!(t >= min_tao && q >= min_quote, AmmError::SlippageExceeded);
        pool.tao_reserve -= t;
        pool.quote_reserve -= q;
        pool.lp_supply -= lp_amount; // the locked MINIMUM_LIQUIDITY is never burnable

        let a = &ctx.accounts;
        token::burn(
            CpiContext::new(
                a.token_program.to_account_info(),
                Burn { mint: a.lp_mint.to_account_info(), from: a.user_lp.to_account_info(), authority: a.user.to_account_info() },
            ),
            lp_amount,
        )?;
        pay_out(&a.token_program, &a.tao_vault, &a.user_tao, &a.pool, t)?;
        pay_out(&a.token_program, &a.quote_vault, &a.user_quote, &a.pool, q)?;
        Ok(())
    }

    /// Swaps `amount_in` (fee included) for at least `min_out`. `tao_in` = true sells
    /// TAO for the quote token; false buys TAO.
    pub fn swap(ctx: Context<Swap>, amount_in: u64, min_out: u64, tao_in: bool) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(!ctx.accounts.config.paused, AmmError::Paused);
        let fee_bps = ctx.accounts.config.fee_bps;
        let eternal = ctx.accounts.config.eternal_journey;
        let protocol_lp = ctx.accounts.protocol_lp.amount;
        let pool = &mut ctx.accounts.pool;
        require!(pool.open, AmmError::PoolNotOpen);
        require!(amount_in > 0, AmmError::DepositTooSmall);
        accrue_price(pool, now);

        let (r_in, r_out) = if tao_in { (pool.tao_reserve, pool.quote_reserve) } else { (pool.quote_reserve, pool.tao_reserve) };
        let (out, fee) = swap_out(amount_in, r_in, r_out, fee_bps).ok_or(AmmError::MathOverflow)?;
        require!(out > 0 && out < r_out, AmmError::DepositTooSmall);
        require!(out >= min_out, AmmError::SlippageExceeded);
        let new_in = r_in.checked_add(amount_in).ok_or(AmmError::MathOverflow)?;
        if tao_in {
            pool.tao_reserve = new_in;
            pool.quote_reserve = r_out - out;
            pool.tao_fees_total = pool.tao_fees_total.saturating_add(fee);
            // 25B: in the Eternal Journey, 40% of the protocol-owned part of a fee paid in
            // the protocol's token is owed to the burn vault; in Genesis it all stays.
            if eternal {
                let owed = ops_owed(fee, protocol_lp, pool.lp_supply);
                pool.burn_owed_tao = pool.burn_owed_tao.checked_add(owed).ok_or(AmmError::MathOverflow)?;
            }
        } else {
            pool.quote_reserve = new_in;
            pool.tao_reserve = r_out - out;
            pool.quote_fees_total = pool.quote_fees_total.saturating_add(fee);
            let owed = ops_owed(fee, protocol_lp, pool.lp_supply);
            pool.ops_owed_quote = pool.ops_owed_quote.checked_add(owed).ok_or(AmmError::MathOverflow)?;
        }

        let a = &ctx.accounts;
        let (vault_in, vault_out) = if tao_in { (&a.tao_vault, &a.quote_vault) } else { (&a.quote_vault, &a.tao_vault) };
        pay_in(&a.token_program, &a.user_source, vault_in, &a.user, amount_in)?;
        pay_out(&a.token_program, vault_out, &a.user_destination, &a.pool, out)?;
        Ok(())
    }

    /// Permissionless crank (25A-25D, 26A-26D): pays out what protocol-owned liquidity owes.
    /// - The SOL/USDC carve-out (40% of the protocol-owned part of every SOL/USDC fee) is
    ///   taken out of the pool as SOL/USDC and split 50% to the treasury's reserve, 40%
    ///   to the keepers' pool, 10% to the indexers' pool.
    /// - In the Eternal Journey, the ZIRAN carve-out (40% of the protocol-owned part of
    ///   every fee paid in the protocol's token) is taken out as ZIRAN into the treasury's
    ///   burn vault, burned at each chapter's end. (Waits while the vault doesn't exist.)
    /// Each is paid for by burning just enough of the protocol's OWN LP units that no
    /// other LP unit loses (`single_sided_settle`).
    pub fn collect_protocol_fees(ctx: Context<CollectProtocolFees>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let protocol_lp = ctx.accounts.protocol_lp.amount;
        let vault_ready = ctx.accounts.treasury_burn_vault.owner == &anchor_spl::token::ID && !ctx.accounts.treasury_burn_vault.data_is_empty();
        let pool = &mut ctx.accounts.pool;
        accrue_price(pool, now);
        let (burn_q, q) = single_sided_settle(pool.ops_owed_quote, pool.quote_reserve, pool.lp_supply, protocol_lp);
        pool.quote_reserve -= q;
        pool.lp_supply -= burn_q;
        pool.ops_owed_quote -= q;
        pool.ops_settled_quote = pool.ops_settled_quote.saturating_add(q);
        let (burn_t, t) = if vault_ready {
            single_sided_settle(pool.burn_owed_tao, pool.tao_reserve, pool.lp_supply, protocol_lp - burn_q)
        } else {
            (0, 0)
        };
        pool.tao_reserve -= t;
        pool.lp_supply -= burn_t;
        pool.burn_owed_tao -= t;
        pool.burn_settled_tao = pool.burn_settled_tao.saturating_add(t);
        require!(burn_q + burn_t > 0, AmmError::NothingToCollect);

        let a = &ctx.accounts;
        let seeds: &[&[u8]] = &[POOL_SEED, a.pool.quote_mint.as_ref(), &[a.pool.bump]];
        token::burn(
            CpiContext::new_with_signer(
                a.token_program.to_account_info(),
                Burn { mint: a.lp_mint.to_account_info(), from: a.protocol_lp.to_account_info(), authority: a.pool.to_account_info() },
                &[seeds],
            ),
            burn_q + burn_t,
        )?;
        let (qt, qi, qk) = split_ops(q);
        pay_out(&a.token_program, &a.quote_vault, &a.treasury_quote_reserve, &a.pool, qt)?;
        pay_out(&a.token_program, &a.quote_vault, &a.indexer_pool_quote, &a.pool, qi)?;
        pay_out(&a.token_program, &a.quote_vault, &a.keeper_pool_quote, &a.pool, qk)?;
        if t > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    Transfer { from: a.tao_vault.to_account_info(), to: a.treasury_burn_vault.to_account_info(), authority: a.pool.to_account_info() },
                    &[seeds],
                ),
                t,
            )?;
        }
        msg!("Protocol fees collected: {} LP -> {} quote units to operations, {} units to the burn vault", burn_q + burn_t, q, t);
        Ok(())
    }

    /// Only tao-treasury's authority (26B): the Eternal Journey has begun - from now on
    /// the ZIRAN carve-out is owed to the burn vault. Once; it never goes back.
    pub fn set_eternal_journey(ctx: Context<SetEternalJourney>) -> Result<()> {
        require_protocol_depositor(&ctx.accounts.depositor.key())?;
        let c = &mut ctx.accounts.config;
        if !c.eternal_journey {
            c.eternal_journey = true;
            msg!("The pools know the Eternal Journey has begun");
        }
        Ok(())
    }

    /// The terminal state (step 4d-ii-b, decision IIII): tao-treasury's authority - the
    /// protocol's depositor, the only key that ever added protocol liquidity - takes
    /// ALL of the protocol's own LP units out of this pool: their share of both
    /// reserves (rounded down) goes to the depositor's accounts. Works while paused,
    /// like any withdrawal. tao-treasury only does this once its 7-day LP withdrawal
    /// period after a wind-down is over.
    pub fn withdraw_protocol_liquidity(ctx: Context<WithdrawProtocolLiquidity>) -> Result<()> {
        require_protocol_depositor(&ctx.accounts.depositor.key())?;
        let now = Clock::get()?.unix_timestamp;
        let lp = ctx.accounts.protocol_lp.amount;
        let pool = &mut ctx.accounts.pool;
        if lp == 0 {
            msg!("No protocol liquidity in this pool");
            return Ok(());
        }
        accrue_price(pool, now);
        let t = withdraw_for_lp(lp, pool.tao_reserve, pool.lp_supply).ok_or(AmmError::MathOverflow)?;
        let q = withdraw_for_lp(lp, pool.quote_reserve, pool.lp_supply).ok_or(AmmError::MathOverflow)?;
        pool.tao_reserve -= t;
        pool.quote_reserve -= q;
        pool.lp_supply -= lp;
        // 39X: the protocol's carve-outs were owed by its own LP, which is gone now: any
        // remainder left the pool in this withdrawal (ZIRAN to be burned, SOL/USDC to
        // the claim vaults), so nothing stays owed on the books.
        pool.ops_owed_quote = 0;
        pool.burn_owed_tao = 0;

        let a = &ctx.accounts;
        let seeds: &[&[u8]] = &[POOL_SEED, a.pool.quote_mint.as_ref(), &[a.pool.bump]];
        token::burn(
            CpiContext::new_with_signer(
                a.token_program.to_account_info(),
                Burn { mint: a.lp_mint.to_account_info(), from: a.protocol_lp.to_account_info(), authority: a.pool.to_account_info() },
                &[seeds],
            ),
            lp,
        )?;
        pay_out(&a.token_program, &a.tao_vault, &a.depositor_tao, &a.pool, t)?;
        pay_out(&a.token_program, &a.quote_vault, &a.depositor_quote, &a.pool, q)?;
        msg!("Protocol liquidity withdrawn: {} LP -> {} ZIRAN units + {} quote units", lp, t, q);
        Ok(())
    }

    /// The keepers' emergency pause, relayed by tao-mining (step 4c-ii-b, decisions
    /// MMM/QQQ). While paused: no swaps, no new liquidity (outside or protocol). LP
    /// withdrawals and fee collection always keep working, so no funds are trapped.
    pub fn set_paused(ctx: Context<SetPaused>, paused: bool) -> Result<()> {
        ctx.accounts.config.paused = paused;
        msg!("AMM {}", if paused { "PAUSED" } else { "resumed" });
        Ok(())
    }

    /// Changes the swap fee for both pools, within 0.10%-0.50%. Only tao-governance's
    /// signer PDA can call this (step 4d).
    pub fn set_fee(ctx: Context<SetFee>, fee_bps: u16) -> Result<()> {
        require!(fee_in_bounds(fee_bps), AmmError::FeeOutOfBounds);
        ctx.accounts.config.fee_bps = fee_bps;
        msg!("Swap fee set to {} bps", fee_bps);
        Ok(())
    }

    /// Read-only (decision V): asset backing per TAO from the pools' spot prices -
    /// treasury SOL/USDC reserves plus the SOL/USDC side of the protocol's LP
    /// positions, over TAO supply. TAO itself is not counted. For display.
    pub fn quote_backing(ctx: Context<QuoteBacking>) -> Result<BackingQuote> {
        let a = &ctx.accounts;
        let (sp, up) = (&a.sol_pool, &a.usdc_pool);
        require!(sp.open && up.open, AmmError::PoolNotOpen);
        const ONE: u128 = 1_000_000_000; // one SOL (lamports) / one TAO (units)

        let protocol_sol = mul_div(u128::from(sp.quote_reserve), u128::from(a.sol_protocol_lp.amount), u128::from(sp.lp_supply)).ok_or(AmmError::MathOverflow)?;
        let protocol_usdc = mul_div(u128::from(up.quote_reserve), u128::from(a.usdc_protocol_lp.amount), u128::from(up.lp_supply)).ok_or(AmmError::MathOverflow)?;
        let reserve_sol = u128::from(a.treasury_sol_reserve.amount);
        let reserve_usdc = u128::from(a.treasury_usdc_reserve.amount);

        // SOL price in micro-USDC per SOL, via TAO: (USDC per TAO) / (SOL per TAO).
        let sol_price = mul_div(
            u128::from(up.quote_reserve) * u128::from(sp.tao_reserve),
            ONE,
            u128::from(up.tao_reserve) * u128::from(sp.quote_reserve),
        )
        .ok_or(AmmError::MathOverflow)?;
        let tao_price = mul_div(u128::from(up.quote_reserve), ONE, u128::from(up.tao_reserve)).ok_or(AmmError::MathOverflow)?;
        let total_sol = protocol_sol + reserve_sol;
        let total_value = protocol_usdc + reserve_usdc + mul_div(total_sol, sol_price, ONE).ok_or(AmmError::MathOverflow)?;
        let supply = u128::from(a.tao_mint.supply);
        let backing = if supply == 0 { 0 } else { mul_div(total_value, ONE, supply).ok_or(AmmError::MathOverflow)? };

        let q = BackingQuote {
            sol_price_micro_usdc: sol_price as u64,
            tao_price_micro_usdc: tao_price as u64,
            protocol_lp_sol: protocol_sol as u64,
            protocol_lp_usdc: protocol_usdc as u64,
            reserve_sol: reserve_sol as u64,
            reserve_usdc: reserve_usdc as u64,
            total_value_micro_usdc: total_value as u64,
            tao_supply: a.tao_mint.supply,
            backing_micro_usdc_per_tao: backing as u64,
        };
        msg!("Backing per ZIRAN: {} micro-USDC (assets {} micro-USDC, supply {})", q.backing_micro_usdc_per_tao, q.total_value_micro_usdc, q.tao_supply);
        Ok(q)
    }
}

// --- helpers --------------------------------------------------------------------

/// Decision HH: deposit everything into an open pool - the matching part directly,
/// then the excess side zapped (swapped in just enough, inside the pool, that the rest
/// matches the new ratio) and deposited. Updates reserves and LP supply; returns
/// (LP minted, TAO taken, quote taken). Whatever rounding leaves over is not taken.
fn protocol_deposit_all(pool: &mut Pool, tao: u64, quote: u64, fee_bps: u16) -> Result<(u64, u64, u64)> {
    let ovf = || error!(AmmError::MathOverflow);
    // 1. The part that matches the pool's ratio.
    let by_tao = u128::from(tao) * u128::from(pool.lp_supply) / u128::from(pool.tao_reserve);
    let by_quote = u128::from(quote) * u128::from(pool.lp_supply) / u128::from(pool.quote_reserve);
    let mut lp = u64::try_from(by_tao.min(by_quote)).map_err(|_| ovf())?;
    let (mut t, mut q) = (0u64, 0u64);
    if lp > 0 {
        t = deposit_for_lp(lp, pool.tao_reserve, pool.lp_supply).ok_or_else(ovf)?.min(tao);
        q = deposit_for_lp(lp, pool.quote_reserve, pool.lp_supply).ok_or_else(ovf)?.min(quote);
        pool.tao_reserve = pool.tao_reserve.checked_add(t).ok_or_else(ovf)?;
        pool.quote_reserve = pool.quote_reserve.checked_add(q).ok_or_else(ovf)?;
        pool.lp_supply = pool.lp_supply.checked_add(lp).ok_or_else(ovf)?;
    }
    // 2. Zap the excess side.
    let (tao_left, quote_left) = (tao - t, quote - q);
    let tao_excess = tao_left > 0 && (quote_left == 0 || u128::from(tao_left) * u128::from(pool.quote_reserve) > u128::from(quote_left) * u128::from(pool.tao_reserve));
    let (x, r_in, r_out) = if tao_excess { (tao_left, pool.tao_reserve, pool.quote_reserve) } else { (quote_left, pool.quote_reserve, pool.tao_reserve) };
    let s = zap_swap_amount(x, r_in, fee_bps);
    if s > 0 {
        if let Some((out, _fee)) = swap_out(s, r_in, r_out, fee_bps) {
            if out > 0 && out < r_out {
                let (r_in2, r_out2) = (r_in + s, r_out - out);
                // Deposit (x - s) of the input side with `out` of the other side.
                let by_in = u128::from(x - s) * u128::from(pool.lp_supply) / u128::from(r_in2);
                let by_out = u128::from(out) * u128::from(pool.lp_supply) / u128::from(r_out2);
                let mut lp2 = u64::try_from(by_in.min(by_out)).map_err(|_| ovf())?;
                let mut need_in = deposit_for_lp(lp2, r_in2, pool.lp_supply).ok_or_else(ovf)?;
                while lp2 > 0 && need_in > x - s {
                    lp2 -= 1;
                    need_in = deposit_for_lp(lp2, r_in2, pool.lp_supply).ok_or_else(ovf)?;
                }
                if lp2 > 0 {
                    // The swapped-out tokens never leave the vault: they're deposited
                    // straight back (any sub-unit remainder stays in the reserve).
                    // Net: the input side grows by s + need_in; the other side is
                    // unchanged.
                    let used = s + need_in;
                    if tao_excess {
                        pool.tao_reserve = pool.tao_reserve.checked_add(used).ok_or_else(ovf)?;
                        t += used;
                    } else {
                        pool.quote_reserve = pool.quote_reserve.checked_add(used).ok_or_else(ovf)?;
                        q += used;
                    }
                    pool.lp_supply = pool.lp_supply.checked_add(lp2).ok_or_else(ovf)?;
                    lp += lp2;
                }
            }
        }
    }
    Ok((lp, t, q))
}

fn require_protocol_depositor(key: &Pubkey) -> Result<()> {
    let (treasury_authority, _) = Pubkey::find_program_address(&[TREASURY_AUTHORITY_SEED], &TAO_TREASURY_ID);
    // Only tao-treasury's authority - in tests too, since step 4c-i-b (the treasury
    // now opens both pools itself).
    require_keys_eq!(*key, treasury_authority, AmmError::NotProtocolDepositor);
    Ok(())
}

/// Time-weighted price (decision EE): adds price x seconds since the last update to
/// the running total, before reserves change. Wraps by design (consumers take
/// differences between two readings).
fn accrue_price(pool: &mut Pool, now: i64) {
    if pool.open && now > pool.last_update {
        if let Some(p) = price_q64(pool.quote_reserve, pool.tao_reserve) {
            let dt = (now - pool.last_update) as u128;
            pool.price_cumulative_q64 = pool.price_cumulative_q64.wrapping_add(p.wrapping_mul(dt));
        }
        pool.last_update = now;
    }
}

fn pay_in<'info>(tp: &Program<'info, Token>, from: &Account<'info, TokenAccount>, to: &Account<'info, TokenAccount>, owner: &Signer<'info>, amount: u64) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    token::transfer(
        CpiContext::new(tp.to_account_info(), Transfer { from: from.to_account_info(), to: to.to_account_info(), authority: owner.to_account_info() }),
        amount,
    )
}

fn pay_out<'info>(tp: &Program<'info, Token>, from: &Account<'info, TokenAccount>, to: &Account<'info, TokenAccount>, pool: &Account<'info, Pool>, amount: u64) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    let seeds: &[&[u8]] = &[POOL_SEED, pool.quote_mint.as_ref(), &[pool.bump]];
    token::transfer(
        CpiContext::new_with_signer(tp.to_account_info(), Transfer { from: from.to_account_info(), to: to.to_account_info(), authority: pool.to_account_info() }, &[seeds]),
        amount,
    )
}

fn mint_lp<'info>(tp: &Program<'info, Token>, mint: &Account<'info, Mint>, to: &Account<'info, TokenAccount>, pool: &Account<'info, Pool>, amount: u64) -> Result<()> {
    let seeds: &[&[u8]] = &[POOL_SEED, pool.quote_mint.as_ref(), &[pool.bump]];
    token::mint_to(
        CpiContext::new_with_signer(tp.to_account_info(), MintTo { mint: mint.to_account_info(), to: to.to_account_info(), authority: pool.to_account_info() }, &[seeds]),
        amount,
    )
}

// --- state ----------------------------------------------------------------------

#[account]
#[derive(InitSpace)]
pub struct AmmConfig {
    pub tao_mint: Pubkey,
    /// Swap fee for both pools, in basis points (30 = 0.30%), 10..=50.
    pub fee_bps: u16,
    /// The keepers' emergency pause, relayed by tao-mining (step 4c-ii-b).
    pub paused: bool,
    pub bump: u8,
    /// Set once by tao-treasury when the Eternal Journey begins (26B): from then on the
    /// ZIRAN carve-out of protocol-owned fees is owed to the burn vault.
    pub eternal_journey: bool,
}

/// One pool, PDA `[b"pool", quote_mint]`. It is the authority of its vaults, LP
/// mint, the protocol's LP account and its fee vaults.
#[account]
#[derive(InitSpace, Default)]
pub struct Pool {
    pub quote_mint: Pubkey,
    pub tao_vault: Pubkey,
    pub quote_vault: Pubkey,
    pub lp_mint: Pubkey,
    /// The protocol-owned LP position (counted as treasury assets). No instruction
    /// withdraws from it; `collect_protocol_fees` only cashes in the operations cut.
    pub protocol_lp: Pubkey,
    /// Reserves as accounted by the pool (fees included). Tokens sent to a vault
    /// directly are not reserves.
    pub tao_reserve: u64,
    pub quote_reserve: u64,
    /// All LP units, including MINIMUM_LIQUIDITY locked forever at the first deposit.
    pub lp_supply: u64,
    /// False until the protocol's first deposit (decision FF).
    pub open: bool,
    /// Operations fees owed by protocol-owned liquidity, in quote units.
    pub ops_owed_quote: u64,
    /// Operations fees settled so far (public running total).
    pub ops_settled_quote: u64,
    /// Eternal Journey (25B): the ZIRAN carve-out owed to the burn vault, and what has
    /// gone there so far.
    pub burn_owed_tao: u64,
    pub burn_settled_tao: u64,
    /// All swap fees ever charged, by token (public running totals).
    pub quote_fees_total: u64,
    pub tao_fees_total: u64,
    /// Sum of (Q64.64 quote-per-TAO price x seconds) - the time-weighted average
    /// between two readings is their difference over the elapsed time.
    pub price_cumulative_q64: u128,
    pub last_update: i64,
    pub bump: u8,
}

#[event]
pub struct ProtocolLiquidityAdded {
    pub pool: Pubkey,
    pub tao_in: u64,
    pub quote_in: u64,
    pub lp: u64,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct BackingQuote {
    pub sol_price_micro_usdc: u64,
    pub tao_price_micro_usdc: u64,
    pub protocol_lp_sol: u64,
    pub protocol_lp_usdc: u64,
    pub reserve_sol: u64,
    pub reserve_usdc: u64,
    pub total_value_micro_usdc: u64,
    pub tao_supply: u64,
    pub backing_micro_usdc_per_tao: u64,
}

// --- accounts -------------------------------------------------------------------

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + AmmConfig::INIT_SPACE, seeds = [CONFIG_SEED], bump)]
    pub config: Box<Account<'info, AmmConfig>>,
    pub tao_mint: Box<Account<'info, Mint>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CreatePool<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, AmmConfig>>,
    #[account(address = config.tao_mint)]
    pub tao_mint: Box<Account<'info, Mint>>,
    pub quote_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = payer, space = 8 + Pool::INIT_SPACE, seeds = [POOL_SEED, quote_mint.key().as_ref()], bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(init, payer = payer, seeds = [TAO_VAULT_SEED, pool.key().as_ref()], bump, token::mint = tao_mint, token::authority = pool)]
    pub tao_vault: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [QUOTE_VAULT_SEED, pool.key().as_ref()], bump, token::mint = quote_mint, token::authority = pool)]
    pub quote_vault: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [LP_MINT_SEED, pool.key().as_ref()], bump, mint::decimals = TAO_DECIMALS, mint::authority = pool)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = payer, seeds = [PROTOCOL_LP_SEED, pool.key().as_ref()], bump, token::mint = lp_mint, token::authority = pool)]
    pub protocol_lp: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AddProtocolLiquidity<'info> {
    pub depositor: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, AmmConfig>>,
    #[account(mut, seeds = [POOL_SEED, pool.quote_mint.as_ref()], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = pool.tao_vault)]
    pub tao_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.quote_vault)]
    pub quote_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.lp_mint)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = pool.protocol_lp)]
    pub protocol_lp: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::authority = depositor)]
    pub depositor_tao: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::authority = depositor)]
    pub depositor_quote: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct AddLiquidity<'info> {
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, AmmConfig>>,
    #[account(mut, seeds = [POOL_SEED, pool.quote_mint.as_ref()], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = pool.tao_vault)]
    pub tao_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.quote_vault)]
    pub quote_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.lp_mint)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::authority = user)]
    pub user_tao: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::authority = user)]
    pub user_quote: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = lp_mint)]
    pub user_lp: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct RemoveLiquidity<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [POOL_SEED, pool.quote_mint.as_ref()], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = pool.tao_vault)]
    pub tao_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.quote_vault)]
    pub quote_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.lp_mint)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, token::mint = lp_mint, token::authority = user)]
    pub user_lp: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = tao_vault.mint)]
    pub user_tao: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = quote_vault.mint)]
    pub user_quote: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Swap<'info> {
    pub user: Signer<'info>,
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, AmmConfig>>,
    #[account(mut, seeds = [POOL_SEED, pool.quote_mint.as_ref()], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = pool.tao_vault)]
    pub tao_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.quote_vault)]
    pub quote_vault: Box<Account<'info, TokenAccount>>,
    #[account(address = pool.protocol_lp)]
    pub protocol_lp: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::authority = user)]
    pub user_source: Box<Account<'info, TokenAccount>>,
    #[account(mut)]
    pub user_destination: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct CollectProtocolFees<'info> {
    #[account(mut, seeds = [POOL_SEED, pool.quote_mint.as_ref()], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = pool.tao_vault)]
    pub tao_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.quote_vault)]
    pub quote_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.lp_mint)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = pool.protocol_lp)]
    pub protocol_lp: Box<Account<'info, TokenAccount>>,
    /// The treasury's reserve for this pool's quote token: its SOL reserve for the
    /// TAO/SOL pool, its USDC reserve for the TAO/USDC pool.
    #[account(
        mut,
        seeds = [if pool.quote_mint == NATIVE_MINT { TREASURY_SOL_RESERVE_SEED } else { TREASURY_USDC_RESERVE_SEED }],
        bump,
        seeds::program = TAO_TREASURY_ID,
    )]
    pub treasury_quote_reserve: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [TREASURY_INDEXER_POOL_SEED, pool.quote_mint.as_ref()], bump, seeds::program = TAO_TREASURY_ID)]
    pub indexer_pool_quote: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [TREASURY_KEEPER_POOL_SEED, pool.quote_mint.as_ref()], bump, seeds::program = TAO_TREASURY_ID)]
    pub keeper_pool_quote: Box<Account<'info, TokenAccount>>,
    /// CHECK: tao-treasury's burn vault (`[b"burn_vault"]`), created when the Eternal
    /// Journey begins; used only once it exists (a token account the treasury owns).
    #[account(mut, seeds = [TREASURY_BURN_VAULT_SEED], bump, seeds::program = TAO_TREASURY_ID)]
    pub treasury_burn_vault: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct SetEternalJourney<'info> {
    /// tao-treasury's authority PDA - only tao-treasury can produce this signature.
    pub depositor: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, AmmConfig>>,
}

#[derive(Accounts)]
pub struct WithdrawProtocolLiquidity<'info> {
    pub depositor: Signer<'info>,
    #[account(mut, seeds = [POOL_SEED, pool.quote_mint.as_ref()], bump = pool.bump)]
    pub pool: Box<Account<'info, Pool>>,
    #[account(mut, address = pool.tao_vault)]
    pub tao_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.quote_vault)]
    pub quote_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = pool.lp_mint)]
    pub lp_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = pool.protocol_lp)]
    pub protocol_lp: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = tao_vault.mint, token::authority = depositor)]
    pub depositor_tao: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = quote_vault.mint, token::authority = depositor)]
    pub depositor_quote: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct SetPaused<'info> {
    /// tao-mining's pauser PDA - only tao-mining can produce this signature, and only
    /// when the keepers' 2/3 pause (or resume) takes effect.
    #[account(seeds = [MINING_AMM_PAUSER_SEED], bump, seeds::program = TAO_MINING_ID)]
    pub pauser: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, AmmConfig>>,
}

#[derive(Accounts)]
pub struct SetFee<'info> {
    /// tao-governance's signer PDA - nobody else can produce this signature.
    #[account(seeds = [GOVERNANCE_AUTHORITY_SEED], bump, seeds::program = TAO_GOVERNANCE_ID)]
    pub governance_authority: Signer<'info>,
    #[account(mut, seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, AmmConfig>>,
}

#[derive(Accounts)]
pub struct QuoteBacking<'info> {
    #[account(seeds = [CONFIG_SEED], bump = config.bump)]
    pub config: Box<Account<'info, AmmConfig>>,
    #[account(seeds = [POOL_SEED, NATIVE_MINT.as_ref()], bump = sol_pool.bump)]
    pub sol_pool: Box<Account<'info, Pool>>,
    #[account(constraint = usdc_pool.quote_mint != NATIVE_MINT @ AmmError::WrongMint, seeds = [POOL_SEED, usdc_pool.quote_mint.as_ref()], bump = usdc_pool.bump)]
    pub usdc_pool: Box<Account<'info, Pool>>,
    #[account(address = sol_pool.protocol_lp)]
    pub sol_protocol_lp: Box<Account<'info, TokenAccount>>,
    #[account(address = usdc_pool.protocol_lp)]
    pub usdc_protocol_lp: Box<Account<'info, TokenAccount>>,
    /// tao-treasury's SOL reserve (wrapped SOL, step 4c-i-a decision UU).
    #[account(seeds = [TREASURY_SOL_RESERVE_SEED], bump, seeds::program = TAO_TREASURY_ID)]
    pub treasury_sol_reserve: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [TREASURY_USDC_RESERVE_SEED], bump, seeds::program = TAO_TREASURY_ID)]
    pub treasury_usdc_reserve: Box<Account<'info, TokenAccount>>,
    #[account(address = config.tao_mint)]
    pub tao_mint: Box<Account<'info, Mint>>,
}

#[error_code]
pub enum AmmError {
    #[msg("Wrong mint for this pool")]
    WrongMint,
    #[msg("The pool opens with the protocol's first deposit")]
    PoolNotOpen,
    #[msg("Only the protocol's depositor (tao-treasury) may add protocol liquidity")]
    NotProtocolDepositor,
    #[msg("Amount too small")]
    DepositTooSmall,
    #[msg("Result is worse than the minimum you set")]
    SlippageExceeded,
    #[msg("Fee must be between 0.10% and 0.50%")]
    FeeOutOfBounds,
    #[msg("No protocol fees are owed yet")]
    NothingToCollect,
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("The protocol is paused (keepers' emergency pause)")]
    Paused,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hardcoded_ids_match_anchor_toml() {
        assert_eq!(TAO_MINING_ID.to_string(), "D3PmhNbVJKh8v1WpcQgaGGcdhQtP7Eab8PxmT4kxvL2W");
        assert_eq!(TAO_TREASURY_ID.to_string(), "FG5g6SejuRtJX6AiwmjG5GfgC5abQ6ojh8tQS6eL3wcm");
        assert_eq!(TAO_GOVERNANCE_ID.to_string(), "5W3HqGMrKCa7rHJypbdFk6qK8rpEZjyNsSwFXTsa3FM7");
        assert_eq!(USDC_MINT.to_string(), "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
        assert_eq!(NATIVE_MINT.to_string(), "So11111111111111111111111111111111111111112");
    }
}
