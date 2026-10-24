//! ziran-practice-exchange - SOL for stand-in USDC, on practice chains and devnet only
//! (decisions 13Q, 20A-20G). NEVER deployed on mainnet, and useless there: the real
//! treasury accepts only real USDC.
//!
//! Why it exists. The treasury turns part of its SOL into USDC by lending the SOL to
//! whoever runs the conversion, inside one transaction, and taking back at least 99% of
//! its value in USDC (ziran-treasury, `begin_usdc_conversion` / `finish_usdc_conversion`).
//! On mainnet a keeper swaps the borrowed SOL through Jupiter in the middle of that
//! transaction. A practice chain has no Jupiter and no real USDC, so until now the setup
//! handed each built-in keeper a pile of stand-in USDC to pay with - money from nowhere,
//! and nothing a keeper who joins later could do. This program is the market instead: a
//! keeper routes the borrowed SOL through it mid-transaction, exactly where the Jupiter
//! swap will go, and holds no USDC of its own.
//!
//! What it is:
//! - It creates the chain's stand-in USDC and is its ONLY mint authority (20B): stand-in
//!   USDC exists only because someone paid SOL for it here. It can't run dry.
//! - The price is Pyth's SOL/USD, read with the treasury's own reader, less 0.30% (20C) -
//!   about what a real route costs. So a keeper keeps roughly 0.7% of a conversion, not
//!   the whole 1% the treasury's check leaves room for.
//! - Anyone may use it (20D): the simulated users buy their stand-in USDC here too.
//! - The SOL it takes in stays in its vault for good (20G). There is no way out: no
//!   owner, no withdrawal, no instruction that moves it. From the protocol's side that is
//!   what selling SOL on a market looks like.
//! - It has no admin and no settings.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, Mint, MintTo, SyncNative, Token, TokenAccount, Transfer};
use ziran_treasury::pyth;

declare_id!("BGBgwJ918ZVbkt9RyPoXzA3AqS3fLK81DBrBD4TEWQJD");

// 41B: a devnet build has production timing; a test timing on top of it would be a
// test build that looks deployable.
#[cfg(all(feature = "devnet", any(feature = "test-timing", feature = "sim-timing")))]
compile_error!("the `devnet` build has production timing: build it without `test-timing` or `sim-timing`");

pub const EXCHANGE_SEED: &[u8] = b"exchange";
pub const USDC_MINT_SEED: &[u8] = b"usdc";
pub const SOL_VAULT_SEED: &[u8] = b"sol_vault";
pub const NATIVE_MINT: Pubkey = pubkey!("So11111111111111111111111111111111111111112");
pub const USDC_DECIMALS: u8 = 6;
/// What the exchange keeps: 0.30% of the value, like a real route's cost (20C).
pub const FEE_BPS: u128 = 30;

const LAMPORTS_PER_SOL: u128 = 1_000_000_000;
const BPS: u128 = 10_000;

/// Stand-in USDC units (6 decimals) paid for `lamports` of SOL when SOL is worth
/// `micro_usdc_per_sol`: the value less the fee, rounded down.
pub fn usdc_for(lamports: u64, micro_usdc_per_sol: u128) -> Option<u64> {
    let value = u128::from(lamports).checked_mul(micro_usdc_per_sol)?.checked_mul(BPS - FEE_BPS)?;
    u64::try_from(value / (LAMPORTS_PER_SOL * BPS)).ok()
}

/// Lamports asked for `usdc` units of stand-in USDC at that price: the least amount
/// `usdc_for` would pay that much for (rounded up, so the buyer never gets a unit free).
pub fn lamports_for(usdc: u64, micro_usdc_per_sol: u128) -> Option<u64> {
    if micro_usdc_per_sol == 0 {
        return None;
    }
    let num = u128::from(usdc).checked_mul(LAMPORTS_PER_SOL)?.checked_mul(BPS)?;
    let den = micro_usdc_per_sol.checked_mul(BPS - FEE_BPS)?;
    u64::try_from(num.div_ceil(den)).ok()
}

#[program]
pub mod ziran_practice_exchange {
    use super::*;

    /// Once, by anyone: creates the stand-in USDC (this program its only mint authority)
    /// and the vault the SOL goes into.
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let e = &mut ctx.accounts.exchange;
        e.usdc_mint = ctx.accounts.usdc_mint.key();
        e.sol_vault = ctx.accounts.sol_vault.key();
        e.sol_taken = 0;
        e.usdc_minted = 0;
        e.swaps = 0;
        e.bump = ctx.bumps.exchange;
        msg!("Practice exchange ready: stand-in USDC mint {}", e.usdc_mint);
        Ok(())
    }

    /// Sells `lamports` of WRAPPED SOL for stand-in USDC at Pyth's price less the fee.
    /// This is the step a keeper puts in the middle of a treasury conversion, where the
    /// Jupiter swap goes on mainnet.
    pub fn swap(ctx: Context<Swap>, lamports: u64) -> Result<()> {
        let a = &ctx.accounts;
        let micro = price(&a.pyth_sol_usd)?;
        let usdc = usdc_for(lamports, micro).ok_or(ExchangeError::Overflow)?;
        require!(lamports > 0 && usdc > 0, ExchangeError::TooSmall);
        token::transfer(
            CpiContext::new(
                a.token_program.to_account_info(),
                Transfer { from: a.user_sol.to_account_info(), to: a.sol_vault.to_account_info(), authority: a.user.to_account_info() },
            ),
            lamports,
        )?;
        pay_out(&a.exchange, &a.usdc_mint, &a.user_usdc, &a.token_program, usdc)?;
        ctx.accounts.exchange.note(lamports, usdc);
        msg!("Practice exchange: {} lamports (wrapped) for {} stand-in USDC units", lamports, usdc);
        Ok(())
    }

    /// Buys exactly `usdc` units of stand-in USDC with plain SOL from the payer, into any
    /// stand-in USDC account. How a wallet (or the simulator, for its users) gets
    /// stand-in USDC to trade with.
    pub fn buy(ctx: Context<Buy>, usdc: u64) -> Result<()> {
        let a = &ctx.accounts;
        let micro = price(&a.pyth_sol_usd)?;
        let lamports = lamports_for(usdc, micro).ok_or(ExchangeError::Overflow)?;
        require!(usdc > 0 && lamports > 0, ExchangeError::TooSmall);
        // Plain SOL into the wrapped-SOL vault, then the vault's count brought up to date.
        system_program::transfer(
            CpiContext::new(
                a.system_program.to_account_info(),
                system_program::Transfer { from: a.payer.to_account_info(), to: a.sol_vault.to_account_info() },
            ),
            lamports,
        )?;
        token::sync_native(CpiContext::new(a.token_program.to_account_info(), SyncNative { account: a.sol_vault.to_account_info() }))?;
        pay_out(&a.exchange, &a.usdc_mint, &a.to_usdc, &a.token_program, usdc)?;
        ctx.accounts.exchange.note(lamports, usdc);
        msg!("Practice exchange: {} lamports for {} stand-in USDC units", lamports, usdc);
        Ok(())
    }
}

/// Pyth's SOL/USD price in micro-USDC per SOL, with every check the treasury makes.
fn price(pyth_sol_usd: &UncheckedAccount) -> Result<u128> {
    let now = Clock::get()?.unix_timestamp;
    let data = pyth_sol_usd.try_borrow_data()?;
    let p = pyth::read_sol_usd(&data, now).map_err(|r| {
        msg!("Pyth price refused: {:?}", r);
        error!(ExchangeError::PriceRefused)
    })?;
    pyth::micro_usdc_per_sol(&p).filter(|m| *m > 0).ok_or(error!(ExchangeError::PriceRefused))
}

fn pay_out<'info>(
    exchange: &Account<'info, Exchange>,
    mint: &Account<'info, Mint>,
    to: &Account<'info, TokenAccount>,
    token_program: &Program<'info, Token>,
    usdc: u64,
) -> Result<()> {
    let seeds: &[&[u8]] = &[EXCHANGE_SEED, &[exchange.bump]];
    token::mint_to(
        CpiContext::new_with_signer(
            token_program.to_account_info(),
            MintTo { mint: mint.to_account_info(), to: to.to_account_info(), authority: exchange.to_account_info() },
            &[seeds],
        ),
        usdc,
    )
}

/// PDA [b"exchange"]: the stand-in USDC's mint authority and the vault's owner. It signs
/// two things only - minting on a paid swap, nothing else.
#[account]
#[derive(InitSpace)]
pub struct Exchange {
    pub usdc_mint: Pubkey,
    pub sol_vault: Pubkey,
    /// Public running totals.
    pub sol_taken: u64,
    pub usdc_minted: u64,
    pub swaps: u64,
    pub bump: u8,
}

impl Exchange {
    fn note(&mut self, lamports: u64, usdc: u64) {
        self.sol_taken = self.sol_taken.saturating_add(lamports);
        self.usdc_minted = self.usdc_minted.saturating_add(usdc);
        self.swaps = self.swaps.saturating_add(1);
    }
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = 8 + Exchange::INIT_SPACE, seeds = [EXCHANGE_SEED], bump)]
    pub exchange: Account<'info, Exchange>,
    #[account(init, payer = payer, seeds = [USDC_MINT_SEED], bump, mint::decimals = USDC_DECIMALS, mint::authority = exchange)]
    pub usdc_mint: Account<'info, Mint>,
    #[account(address = NATIVE_MINT)]
    pub native_mint: Account<'info, Mint>,
    #[account(init, payer = payer, seeds = [SOL_VAULT_SEED], bump, token::mint = native_mint, token::authority = exchange)]
    pub sol_vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Swap<'info> {
    pub user: Signer<'info>,
    #[account(mut, seeds = [EXCHANGE_SEED], bump = exchange.bump)]
    pub exchange: Account<'info, Exchange>,
    #[account(mut, address = exchange.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,
    #[account(mut, address = exchange.sol_vault)]
    pub sol_vault: Account<'info, TokenAccount>,
    /// The seller's wrapped SOL.
    #[account(mut, token::mint = NATIVE_MINT, token::authority = user)]
    pub user_sol: Account<'info, TokenAccount>,
    /// Where the stand-in USDC goes (the seller's, normally).
    #[account(mut, token::mint = usdc_mint)]
    pub user_usdc: Account<'info, TokenAccount>,
    /// CHECK: Pyth's sponsored SOL/USD price account (address- and owner-checked here;
    /// the data is checked in ziran-treasury's pyth::read_sol_usd).
    #[account(address = pyth::SOL_USD_PRICE_ACCOUNT, owner = pyth::PYTH_RECEIVER_ID)]
    pub pyth_sol_usd: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Buy<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [EXCHANGE_SEED], bump = exchange.bump)]
    pub exchange: Account<'info, Exchange>,
    #[account(mut, address = exchange.usdc_mint)]
    pub usdc_mint: Account<'info, Mint>,
    #[account(mut, address = exchange.sol_vault)]
    pub sol_vault: Account<'info, TokenAccount>,
    /// Any stand-in USDC account: the payer's own, or someone the payer is funding.
    #[account(mut, token::mint = usdc_mint)]
    pub to_usdc: Account<'info, TokenAccount>,
    /// CHECK: as in `Swap`.
    #[account(address = pyth::SOL_USD_PRICE_ACCOUNT, owner = pyth::PYTH_RECEIVER_ID)]
    pub pyth_sol_usd: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum ExchangeError {
    #[msg("Pyth's SOL/USD price was refused (stale, uncertain, or not the real account).")]
    PriceRefused,
    #[msg("Too small an amount: it would buy nothing.")]
    TooSmall,
    #[msg("Arithmetic overflow.")]
    Overflow,
}

#[cfg(test)]
mod tests {
    use super::*;
    use ziran_treasury::pyth::{min_usdc_for, PythPrice};

    const MICRO_150: u128 = 150_000_000; // SOL at $150.00

    #[test]
    fn the_treasury_and_pools_know_this_exchange_and_its_mint() {
        // 39F: the 10x practice builds of ziran-treasury and ziran-amm accept only this
        // exchange's stand-in USDC; their copies of its address must be this one.
        assert_eq!(ziran_treasury::PRACTICE_EXCHANGE_ID, crate::ID);
        let (mint, _) = Pubkey::find_program_address(&[USDC_MINT_SEED], &crate::ID);
        assert_eq!(ziran_treasury::practice_usdc_mint(), mint);
    }

    #[test]
    fn the_price_is_pyths_less_30_hundredths_of_a_percent() {
        // 1 SOL at $150: $149.55.
        assert_eq!(usdc_for(1_000_000_000, MICRO_150), Some(149_550_000));
        // 0.4 SOL at $150: $60 less 0.3% = $59.82.
        assert_eq!(usdc_for(400_000_000, MICRO_150), Some(59_820_000));
        // Rounded down, never up; dust buys nothing.
        assert_eq!(usdc_for(1, MICRO_150), Some(0));
        assert_eq!(usdc_for(6_687, MICRO_150), Some(1_000));
        assert_eq!(usdc_for(6_686, MICRO_150), Some(999));
        assert_eq!(usdc_for(0, MICRO_150), Some(0));
        // The largest amounts don't overflow silently.
        assert_eq!(usdc_for(u64::MAX, u128::MAX), None);
    }

    #[test]
    fn buying_an_exact_amount_never_costs_less_than_selling_would_pay() {
        for &(usdc, micro) in &[(1u64, MICRO_150), (1_000, MICRO_150), (59_820_000, MICRO_150), (250_000_000, 237_410_000), (1, 1), (999_999, 12_345_678)] {
            let lamports = lamports_for(usdc, micro).unwrap();
            // What that many lamports would be paid is at least what was asked for...
            assert!(usdc_for(lamports, micro).unwrap() >= usdc, "{usdc} at {micro}");
            // ...and one lamport fewer would not have been enough.
            assert!(lamports == 0 || usdc_for(lamports - 1, micro).unwrap() < usdc, "{usdc} at {micro}");
        }
        assert_eq!(lamports_for(149_550_000, MICRO_150), Some(1_000_000_000));
        assert_eq!(lamports_for(1, 0), None, "no price, no sale");
    }

    /// A keeper that sells the SOL the treasury lent it here always has enough to hand
    /// back what the treasury asks (99% of the value), and keeps the difference - about
    /// 0.7%, never the whole 1%.
    #[test]
    fn a_conversion_through_here_clears_the_treasurys_check_with_about_07_percent_over() {
        for &(price, exponent) in &[(15_000_000_000i64, -8), (23_741_000_000, -8), (9_876, -2), (150, 0)] {
            let p = PythPrice { price, conf: 0, exponent, publish_time: 0 };
            let micro = pyth::micro_usdc_per_sol(&p).unwrap();
            for &lamports in &[10_000_000u64, 400_000_000, 1_000_000_000, 123_456_789_012] {
                let got = usdc_for(lamports, micro).unwrap();
                let due = min_usdc_for(lamports, &p).unwrap();
                assert!(got >= due, "{lamports} lamports at {price}e{exponent}: got {got}, due {due}");
                let kept_bps = (u128::from(got - due) * 10_000) / u128::from(due.max(1));
                assert!((60..=80).contains(&kept_bps), "kept {kept_bps} bps");
            }
        }
    }

    #[test]
    fn it_is_its_own_program() {
        assert_ne!(ID, ziran_treasury::ID);
        assert_eq!(FEE_BPS, 30);
        assert_eq!(USDC_DECIMALS, 6);
    }
}
