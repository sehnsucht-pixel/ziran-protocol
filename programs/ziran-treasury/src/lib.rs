//! ziran-treasury - custody of the protocol's own assets (ARCHITECTURE.md §1.11, §1.14).
//!
//! The treasury holds:
//! - the SOL reserve and USDC reserve - what backs ZIRAN. They receive the treasury's
//!   50% of the AMM's operations fees and can be drained only by a sunset (governance
//!   wind-down -> burn-to-claim, 4d). The SOL reserve is wrapped SOL (decision UU).
//! - pending SOL (decision TT): blessing gifts, acceleration payments and slashed
//!   stake, waiting to be paired into the pools. A plain system account, so wallets
//!   can pay into it directly.
//! - the ZIRAN waiting room: the protocol's ZIRAN (10% allocation, unmatured
//!   remainders, unclaimed pools, rounding dust, the ZIRAN half of the treasury's fee
//!   share). ZIRAN is not a reserve - it only lives in the AMM. The account is created
//!   by ziran-mining (which owns the mint) at `[b"treasury_ziran"]`, owned by this
//!   program's `authority` PDA.
//! - the operator fee pools (decision VV): keeper and indexer pools, one token
//!   account per mint (SOL, USDC, ZIRAN). Payouts arrive in step 4c-ii.
//! - the USDC side's queue: 40% of each pairing's SOL and ZIRAN, set aside for the
//!   ZIRAN/USDC pool, plus the USDC that keepers deliver for that SOL (step 4c-i-b).
//!
//! Every way anything leaves is a coded rule, and there is no admin key:
//! - `pair_liquidity` (decisions GG, HH, XX): once per settled window, anyone may
//!   pair ALL pending SOL and waiting-room ZIRAN - 60% into the ZIRAN/SOL pool now, 40%
//!   into the USDC queue. Only ever into the protocol's own pool, never to a person.
//! - `begin_usdc_conversion` / `finish_usdc_conversion` (decisions NN, ZZ, AAA,
//!   BBB): Jupiter's "flash-fill" pattern. In ONE transaction, queued SOL is lent to
//!   whoever runs it, they swap it (through Jupiter), and at least 99% of its Pyth
//!   SOL/USD value must come back as USDC - or the whole transaction reverts.
//! - `pair_usdc_liquidity` (decision DDD): all converted USDC with all queued ZIRAN
//!   into the ZIRAN/USDC pool.
//! - `open_payout_day` / `roll_call` / `pay_operator` (step 4c-ii-a): each day, 80%
//!   of the keeper and indexer pools is paid to the operators who operated that
//!   day, in proportion to the periods they were present (see payouts.rs).
//! - Nothing else moves funds. The sunset (4d) arrives as its own coded rule.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token::{self, Burn, CloseAccount, InitializeAccount3, Mint, SyncNative, Token, TokenAccount, Transfer};
use ziran_amm::program::ZiranAmm;

pub mod payouts;
pub mod pyth;
pub mod stake;
pub mod terminal;
pub mod eternal;
pub mod prices;
pub mod float;

use anchor_spl::associated_token::AssociatedToken;
use payouts::{ChoreTally, PayoutDay, PayoutEntry, CHORES_SEED, INDEXER_ROLE, KEEPER_ROLE, PAYOUT_DAY_SEED, PAYOUT_ENTRY_SEED};

declare_id!("6fSWMNx5js8J21BHLycRGEtTsazUAd7VvJn6YLXiVXWK");

// 41B: a devnet build has production timing; a test timing on top of it would be a
// test build that looks deployable.
#[cfg(all(feature = "devnet", any(feature = "test-timing", feature = "sim-timing")))]
compile_error!("the `devnet` build has production timing: build it without `test-timing` or `sim-timing`");

/// ziran-mining's program ID, hardcoded (ziran-mining depends on this crate, so the
/// reverse dependency would be a cycle - same pattern as ziran-keeper).
pub const ZIRAN_MINING_ID: Pubkey = pubkey!("Fve1ehBmJbPb3gYt14n7KwrFUPXv8q5oxwf5zr59ZZtE");

/// The real USDC mint on Solana mainnet (Circle). Decision R: the treasury can only
/// ever hold this USDC. Only a `test-timing` build (local tests, never deployed)
/// accepts a stand-in mint, because a local validator has no real USDC.
pub const USDC_MINT: Pubkey = pubkey!("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
/// ziran-practice-exchange (practice chains and devnet only, 13Q). Its stand-in USDC mint
/// is its PDA `[b"usdc"]`; the 10x practice build accepts only that mint (39F). Held
/// equal to the exchange's own id by a unit test in ziran-practice-exchange.
pub const PRACTICE_EXCHANGE_ID: Pubkey = pubkey!("BGBgwJ918ZVbkt9RyPoXzA3AqS3fLK81DBrBD4TEWQJD");
/// The practice exchange's stand-in USDC mint (39F).
pub fn practice_usdc_mint() -> Pubkey {
    Pubkey::find_program_address(&[b"usdc"], &PRACTICE_EXCHANGE_ID).0
}
/// 39C: a USDC conversion takes the whole queue or at least this much (0.1 SOL).
pub const MIN_CONVERSION_LAMPORTS: u64 = 100_000_000;
/// 39C: Eternal Journey routing needs at least one whole ZIRAN waiting.
pub const MIN_ROUTE_UNITS: u64 = 1_000_000_000;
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
pub const USDC_QUEUE_ZIRAN_SEED: &[u8] = b"usdc_queue_ziran";
pub const USDC_QUEUE_USDC_SEED: &[u8] = b"usdc_queue_usdc";
pub const KEEPER_POOL_SEED: &[u8] = b"keeper_pool";
/// The wrapped-SOL account a keeper's fee refund passes through for the length of one
/// payout, to arrive as plain SOL (35A). PDA [b"unwrap", payout entry].
pub const UNWRAP_SEED: &[u8] = b"unwrap";
/// The Eternal Journey's chapter burn vault (ZIRAN; step 4e-ii).
pub const BURN_VAULT_SEED: &[u8] = b"burn_vault";
pub const INDEXER_POOL_SEED: &[u8] = b"indexer_pool";
/// ziran-mining's seed for the treasury's ZIRAN waiting room.
pub const TREASURY_ZIRAN_SEED: &[u8] = b"treasury_ziran";
/// ziran-mining's PDA that signs settlement notices (`record_settlement`).
pub const MINING_NOTIFIER_SEED: &[u8] = b"treasury_notifier";

/// Share of each pairing that goes into the ZIRAN/SOL pool now; the rest is queued for
/// the ZIRAN/USDC pool (§1.5: 60% ZIRAN/SOL, 40% ZIRAN/USDC).
pub const SOL_POOL_SHARE_PCT: u64 = 60;
/// Pairing is refused while the pool's spot price is more than this far from its
/// time-weighted average since the last pairing - protection against someone
/// pushing the price just before the crank's zap swap (Claude's call, 2026-09-24).
pub const MAX_PAIRING_DEVIATION_BPS: u128 = 500; // 5%

#[program]
pub mod ziran_treasury {
    use super::*;

    /// One-time setup, permissionless (decision W). Records the treasury's
    /// accounts, creates the USDC and (wrapped) SOL reserves and opens the pending-SOL
    /// account. Must run after ziran-mining's `initialize`, which creates the ZIRAN mint
    /// and the waiting room.
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let usdc_mint = &ctx.accounts.usdc_mint;
        require!(usdc_mint.decimals == USDC_DECIMALS, TreasuryError::NotUsdc);
        // Practice chains (test and 10x sim builds) and devnet have no real USDC: a stand-in mint.
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing", feature = "devnet")))]
        require_keys_eq!(usdc_mint.key(), USDC_MINT, TreasuryError::NotUsdc);
        // 39F: the 10x practice build takes only the practice exchange's stand-in, so on a
        // chain others can reach, whoever initializes first can't name a mint they own.
        // (The 60-second test build still takes any 6-decimal mint: the test suite mints
        // its own, on a local validator nobody else reaches.)
        // 41B: devnet is reachable by anyone too, so the devnet build carries the same pin.
        #[cfg(any(feature = "sim-timing", feature = "devnet"))]
        require_keys_eq!(usdc_mint.key(), practice_usdc_mint(), TreasuryError::NotUsdc);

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
        t.ziran_mint = ctx.accounts.ziran_account.mint;
        t.ziran_account = ctx.accounts.ziran_account.key();
        t.usdc_mint = usdc_mint.key();
        t.usdc_reserve = ctx.accounts.usdc_reserve.key();
        t.sol_reserve = ctx.accounts.sol_reserve.key();
        t.pending_sol = pending.key();
        t.pending_sol_rent_floor = rent_floor;
        t.authority_bump = ctx.bumps.authority;
        t.pending_sol_bump = ctx.bumps.pending_sol;
        t.bump = ctx.bumps.treasury;
        t.keeper_stake_rate_bps = stake::KEEPER_RATE_BPS as u16;
        t.indexer_stake_rate_bps = stake::INDEXER_RATE_BPS as u16;
        t.keeper_uptime_bps = ziran_keeper::KEEPER_UPTIME_THRESHOLD_BPS;
        t.indexer_uptime_bps = ziran_indexer::INDEXER_UPTIME_THRESHOLD_BPS;
        t.keeper_refund_lamports = payouts::KEEPER_REFUND_LAMPORTS;
        msg!("Treasury initialized: waiting room {}, USDC reserve {}, SOL reserve {}", t.ziran_account, t.usdc_reserve, t.sol_reserve);
        Ok(())
    }

    /// One-time, permissionless: the keeper and indexer fee pools (decision VV), one
    /// token account per mint - SOL, USDC, ZIRAN.
    pub fn initialize_operator_pools(_ctx: Context<InitializeOperatorPools>) -> Result<()> {
        Ok(())
    }

    /// One-time, permissionless: the accounts pairing works through - wrapped SOL
    /// on its way into the ZIRAN/SOL pool, and the USDC side's SOL and ZIRAN queue.
    pub fn initialize_pairing_accounts(ctx: Context<InitializePairingAccounts>) -> Result<()> {
        let a = &ctx.accounts;
        let (p, qs, qt, qu) = (a.pairing_sol.key(), a.usdc_queue_sol.key(), a.usdc_queue_ziran.key(), a.usdc_queue_usdc.key());
        let t = &mut ctx.accounts.treasury;
        t.pairing_sol = p;
        t.usdc_queue_sol = qs;
        t.usdc_queue_ziran = qt;
        t.usdc_queue_usdc = qu;
        Ok(())
    }

    /// ziran-mining tells the treasury a window has fully settled (all its ZIRAN minted).
    /// Only ziran-mining's notifier PDA can sign this. Each settlement allows one
    /// pairing (decision XX).
    pub fn record_settlement(ctx: Context<RecordSettlement>) -> Result<()> {
        let t = &mut ctx.accounts.treasury;
        t.settlements_recorded = t.settlements_recorded.checked_add(1).ok_or(TreasuryError::Overflow)?;
        Ok(())
    }

    /// One-time, permissionless (MMMMMMMM): creates the deposit float's book. The float
    /// itself is a plain SOL account at its PDA; pairing fills it.
    pub fn initialize_deposit_float(ctx: Context<InitializeDepositFloat>) -> Result<()> {
        let b = &mut ctx.accounts.float_book;
        b.bump = ctx.bumps.float_book;
        b.float_bump = ctx.bumps.deposit_float;
        Ok(())
    }

    /// Only ziran-mining's notifier PDA (MMMMMMMM): pays `amount` from the deposit float to
    /// `recipient` - the rent `recipient` just paid for a record ziran-mining created in the
    /// same instruction, which ziran-mining marks as paid by the float so its refund comes
    /// back here. ziran-mining checks `float::can_cover` first; refused if it can't.
    pub fn reimburse_deposit(ctx: Context<ReimburseDeposit>, window_index: u64, amount: u64) -> Result<()> {
        require!(float::can_cover(ctx.accounts.deposit_float.lamports(), amount), TreasuryError::FloatShort);
        let seeds: &[&[u8]] = &[float::DEPOSIT_FLOAT_SEED, &[ctx.accounts.float_book.float_bump]];
        system_program::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.system_program.to_account_info(),
                system_program::Transfer { from: ctx.accounts.deposit_float.to_account_info(), to: ctx.accounts.recipient.to_account_info() },
                &[seeds],
            ),
            amount,
        )?;
        let b = &mut ctx.accounts.float_book;
        b.note_demand(window_index, amount);
        b.reimbursed = b.reimbursed.saturating_add(amount);
        Ok(())
    }

    /// Only ziran-mining's notifier PDA (PPPPPPPP): records the float couldn't cover (their
    /// keeper paid, and gets their refunds). Their rent still counts towards the window's
    /// need, so the target grows to fit; and once the float has been funded at all (before
    /// the first pairing it's empty by design, not short), it's counted for the alarm.
    /// `records`: how many records the batch created (batch voting, XXXXXXXX).
    pub fn record_float_shortfall(ctx: Context<RecordFloatShortfall>, window_index: u64, amount: u64, records: u32) -> Result<()> {
        let b = &mut ctx.accounts.float_book;
        b.note_demand(window_index, amount);
        if b.topped_up > 0 {
            b.shortfalls = b.shortfalls.saturating_add(u64::from(records));
        }
        Ok(())
    }

    /// Only ziran-mining's notifier PDA (step 4d-ii-b): the wind-down has begun. Starts
    /// the 7-day LP withdrawal period; the terminal state follows it.
    pub fn record_wind_down(ctx: Context<RecordSettlement>) -> Result<()> {
        let t = &mut ctx.accounts.treasury;
        if t.wound_down_at == 0 {
            t.wound_down_at = Clock::get()?.unix_timestamp;
            msg!("Wind-down recorded; terminal state from {}", t.wound_down_at + terminal::LP_WITHDRAWAL_SECS);
        }
        Ok(())
    }

    /// One-time, permissionless (step 4e-ii): creates the chapter burn vault (ZIRAN,
    /// owned by the treasury's authority).
    pub fn initialize_burn_vault(ctx: Context<InitializeBurnVault>) -> Result<()> {
        ctx.accounts.treasury.burn_vault = ctx.accounts.burn_vault.key();
        Ok(())
    }

    /// Permissionless, Eternal Journey only (step 4e-ii; 26C): earmarks the ZIRAN that
    /// has reached the waiting room since the last routing for the pools
    /// (`pair_liquidity` pairs it). The burn itself comes straight from the pools'
    /// carve-out (ziran-amm `collect_protocol_fees`), not from here.
    pub fn route_eternal_ziran(ctx: Context<RouteEternalZiran>) -> Result<()> {
        let a = &ctx.accounts;
        require!(a.treasury.eternal_journey_at != 0, TreasuryError::NotEternalJourney);
        require!(a.treasury.wound_down_at == 0, TreasuryError::TerminalState);
        let new_ziran = a.waiting_room.amount.saturating_sub(a.treasury.ej_ziran_for_pools);
        // 39C: at least one whole ZIRAN, so a dust donation can't make a counted chore.
        require!(new_ziran >= MIN_ROUTE_UNITS, TreasuryError::NothingToRoute);
        let (to_burn, to_pools) = eternal::split_route(new_ziran, a.ziran_mint.supply, eternal::BURN_FLOOR_UNITS);
        if to_burn > 0 {
            let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
            token::transfer(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    Transfer { from: a.waiting_room.to_account_info(), to: a.burn_vault.to_account_info(), authority: a.authority.to_account_info() },
                    &[auth_seeds],
                ),
                to_burn,
            )?;
        }
        let t = &mut ctx.accounts.treasury;
        t.ej_ziran_for_pools = t.ej_ziran_for_pools.checked_add(to_pools).ok_or(TreasuryError::Overflow)?;
        t.ziran_to_burn_vault = t.ziran_to_burn_vault.checked_add(to_burn).ok_or(TreasuryError::Overflow)?;
        msg!("Routed {} ZIRAN units: {} to the burn vault, {} for the pools", new_ziran, to_burn, to_pools);
        Ok(())
    }

    /// Permissionless, once per Eternal Journey chapter end (step 4e-ii, ZZZZ): burns
    /// the whole burn vault - but never below the 10M floor; anything it can't burn is
    /// earmarked for the pools instead.
    pub fn burn_chapter(ctx: Context<BurnChapter>) -> Result<()> {
        let a = &ctx.accounts;
        require!(a.treasury.wound_down_at == 0, TreasuryError::TerminalState);
        require!(a.treasury.chapters_ended > a.treasury.chapters_burned, TreasuryError::NoChapterToBurn);
        let (burn, excess) = eternal::burnable(a.burn_vault.amount, a.ziran_mint.supply, eternal::BURN_FLOOR_UNITS);
        let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
        if burn > 0 {
            token::burn(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    Burn { mint: a.ziran_mint.to_account_info(), from: a.burn_vault.to_account_info(), authority: a.authority.to_account_info() },
                    &[auth_seeds],
                ),
                burn,
            )?;
        }
        if excess > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    Transfer { from: a.burn_vault.to_account_info(), to: a.waiting_room.to_account_info(), authority: a.authority.to_account_info() },
                    &[auth_seeds],
                ),
                excess,
            )?;
        }
        let t = &mut ctx.accounts.treasury;
        t.chapters_burned = t.chapters_burned.checked_add(1).ok_or(TreasuryError::Overflow)?;
        t.ziran_burned_chapters = t.ziran_burned_chapters.checked_add(burn).ok_or(TreasuryError::Overflow)?;
        t.ej_ziran_for_pools = t.ej_ziran_for_pools.checked_add(excess).ok_or(TreasuryError::Overflow)?;
        emit!(ChapterBurned { chapter_end: t.chapters_burned, burned: burn, returned_to_pools: excess });
        msg!("Chapter burn {}: burned {} ZIRAN units, {} back to the pools", t.chapters_burned, burn, excess);
        Ok(())
    }

    /// Permissionless, once (26B): tells the pools the Eternal Journey has begun, so the
    /// ZIRAN carve-out of protocol-owned fees goes to the burn vault from now on. Signed
    /// by the treasury's authority - the only key ziran-amm takes this from.
    pub fn tell_amm_eternal(ctx: Context<TellAmmEternal>) -> Result<()> {
        let a = &ctx.accounts;
        require!(a.treasury.eternal_journey_at != 0, TreasuryError::NotEternalJourney);
        let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
        ziran_amm::cpi::set_eternal_journey(CpiContext::new_with_signer(
            a.amm_program.to_account_info(),
            ziran_amm::cpi::accounts::SetEternalJourney { depositor: a.authority.to_account_info(), config: a.amm_config.to_account_info() },
            &[auth_seeds],
        ))
    }

    /// Only ziran-mining's notifier PDA (step 4e-i): the 5,288th character has been
    /// revealed and the Eternal Journey has begun. From here the treasury's ZIRAN goes
    /// to the chapter burn vault instead of being paired (AAAAA; built in 4e-ii).
    pub fn record_eternal_journey(ctx: Context<RecordSettlement>) -> Result<()> {
        let t = &mut ctx.accounts.treasury;
        if t.eternal_journey_at == 0 {
            t.eternal_journey_at = Clock::get()?.unix_timestamp;
            msg!("Eternal Journey recorded");
        }
        Ok(())
    }

    /// Only ziran-mining's notifier PDA (step 4e-i): an Eternal Journey chapter has
    /// ended. Each one allows one chapter burn (ZZZZ; built in 4e-ii).
    pub fn record_chapter_end(ctx: Context<RecordSettlement>) -> Result<()> {
        let t = &mut ctx.accounts.treasury;
        t.chapters_ended = t.chapters_ended.checked_add(1).ok_or(TreasuryError::Overflow)?;
        msg!("Eternal Journey chapter end {} recorded", t.chapters_ended);
        Ok(())
    }

    /// Terminal state, step 1 (permissionless, IIII): takes ALL of the protocol's LP
    /// out of one pool - ZIRAN into the waiting room (to be burned), SOL or USDC into
    /// the matching reserve.
    pub fn withdraw_protocol_lp(ctx: Context<WithdrawProtocolLp>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(terminal::terminal_begun(ctx.accounts.treasury.wound_down_at, now), TreasuryError::NotTerminal);
        let a = &ctx.accounts;
        let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
        ziran_amm::cpi::withdraw_protocol_liquidity(CpiContext::new_with_signer(
            a.amm_program.to_account_info(),
            ziran_amm::cpi::accounts::WithdrawProtocolLiquidity {
                depositor: a.authority.to_account_info(),
                pool: a.pool.to_account_info(),
                ziran_vault: a.ziran_vault.to_account_info(),
                quote_vault: a.quote_vault.to_account_info(),
                lp_mint: a.lp_mint.to_account_info(),
                protocol_lp: a.protocol_lp.to_account_info(),
                depositor_ziran: a.waiting_room.to_account_info(),
                depositor_quote: a.quote_reserve.to_account_info(),
                token_program: a.token_program.to_account_info(),
            },
            &[auth_seeds],
        ))?;
        let bit = if a.pool.quote_mint == NATIVE_MINT { terminal::LP_SOL_POOL } else { terminal::LP_USDC_POOL };
        ctx.accounts.treasury.lp_withdrawn |= bit;
        Ok(())
    }

    /// Terminal state, step 2 (permissionless, IIII): empties one treasury token
    /// account (any account the treasury's authority owns), once both pools' protocol
    /// LP is out:
    /// - wrapped SOL: the account is closed into pending SOL, the SOL claim vault
    ///   (plain SOL);
    /// - USDC: moved into the USDC reserve, the USDC claim vault;
    /// - ZIRAN: burned - protocol ZIRAN never takes a share of the claims.
    pub fn sweep(ctx: Context<Sweep>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(terminal::terminal_begun(ctx.accounts.treasury.wound_down_at, now), TreasuryError::NotTerminal);
        require!(ctx.accounts.treasury.lp_withdrawn == terminal::LP_BOTH, TreasuryError::LpNotWithdrawn);
        let a = &ctx.accounts;
        let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
        let mint = a.source.mint;
        let amount = a.source.amount;
        if mint == NATIVE_MINT {
            let lamports = a.source.to_account_info().lamports();
            token::close_account(CpiContext::new_with_signer(
                a.token_program.to_account_info(),
                CloseAccount {
                    account: a.source.to_account_info(),
                    destination: a.pending_sol.to_account_info(),
                    authority: a.authority.to_account_info(),
                },
                &[auth_seeds],
            ))?;
            msg!("Swept {} lamports of SOL into the claim vault", lamports);
        } else if mint == a.treasury.usdc_mint {
            if a.source.key() != a.usdc_reserve.key() && amount > 0 {
                token::transfer(
                    CpiContext::new_with_signer(
                        a.token_program.to_account_info(),
                        Transfer { from: a.source.to_account_info(), to: a.usdc_reserve.to_account_info(), authority: a.authority.to_account_info() },
                        &[auth_seeds],
                    ),
                    amount,
                )?;
            }
            msg!("Swept {} USDC units into the claim vault", amount);
        } else if mint == a.treasury.ziran_mint {
            if amount > 0 {
                token::burn(
                    CpiContext::new_with_signer(
                        a.token_program.to_account_info(),
                        Burn { mint: a.ziran_mint.to_account_info(), from: a.source.to_account_info(), authority: a.authority.to_account_info() },
                        &[auth_seeds],
                    ),
                    amount,
                )?;
            }
            let t = &mut ctx.accounts.treasury;
            t.protocol_ziran_burned = t.protocol_ziran_burned.checked_add(amount).ok_or(TreasuryError::Overflow)?;
            msg!("Burned {} units of protocol ZIRAN", amount);
        } else {
            return err!(TreasuryError::UnknownMint);
        }
        Ok(())
    }

    /// Terminal state, step 3 (permissionless): opens burn-to-claim once ZIRAN minting
    /// has ended for good (ziran-mining's `retire_mint_authority`) and every treasury
    /// account is swept - no protocol ZIRAN left, all SOL and USDC in the claim vaults -
    /// so the first claimer and the last get the same share.
    pub fn open_claims(ctx: Context<OpenClaims>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = &ctx.accounts;
        require!(terminal::terminal_begun(a.treasury.wound_down_at, now), TreasuryError::NotTerminal);
        require!(a.treasury.lp_withdrawn == terminal::LP_BOTH, TreasuryError::LpNotWithdrawn);
        require!(a.ziran_mint.mint_authority.is_none(), TreasuryError::MintingNotEnded);
        for info in [
            &a.waiting_room, &a.usdc_queue_ziran, &a.keeper_pool_ziran, &a.indexer_pool_ziran,
            &a.sol_reserve, &a.pairing_sol, &a.usdc_queue_sol, &a.keeper_pool_sol, &a.indexer_pool_sol,
            &a.usdc_queue_usdc, &a.keeper_pool_usdc, &a.indexer_pool_usdc, &a.burn_vault,
        ] {
            let empty = info.lamports() == 0 || terminal::raw_token_amount(&info.try_borrow_data()?) == 0;
            require!(empty, TreasuryError::NotAllSwept);
        }
        let sol = a.pending_sol.lamports().saturating_sub(a.treasury.pending_sol_rent_floor);
        let usdc = a.usdc_reserve.amount;
        let supply = a.ziran_mint.supply;
        let t = &mut ctx.accounts.treasury;
        t.claims_open = true;
        emit!(ClaimsOpened { sol_lamports: sol, usdc_units: usdc, ziran_supply: supply });
        msg!("Burn-to-claim open: {} lamports + {} USDC units against {} ZIRAN units", sol, usdc, supply);
        Ok(())
    }

    /// Anyone burns `amount` of their ZIRAN for amount / supply of each claim vault, in
    /// kind (JJJJ): plain SOL and USDC. No deadline (MMMM); the 10M burn floor doesn't
    /// apply to exits (KKKK).
    pub fn burn_to_claim(ctx: Context<BurnToClaim>, amount: u64) -> Result<()> {
        let a = &ctx.accounts;
        require!(a.treasury.claims_open, TreasuryError::ClaimsNotOpen);
        require!(amount > 0, TreasuryError::NothingToClaim);
        let supply = a.ziran_mint.supply;
        let sol_vault = a.pending_sol.lamports().saturating_sub(a.treasury.pending_sol_rent_floor);
        let sol_out = terminal::claim_share(amount, sol_vault, supply);
        let usdc_out = terminal::claim_share(amount, a.usdc_reserve.amount, supply);
        require!(sol_out > 0 || usdc_out > 0, TreasuryError::NothingToClaim);

        token::burn(
            CpiContext::new(
                a.token_program.to_account_info(),
                Burn { mint: a.ziran_mint.to_account_info(), from: a.user_ziran.to_account_info(), authority: a.user.to_account_info() },
            ),
            amount,
        )?;
        if sol_out > 0 {
            let pending_seeds: &[&[u8]] = &[PENDING_SOL_SEED, &[a.treasury.pending_sol_bump]];
            system_program::transfer(
                CpiContext::new_with_signer(
                    a.system_program.to_account_info(),
                    system_program::Transfer { from: a.pending_sol.to_account_info(), to: a.user.to_account_info() },
                    &[pending_seeds],
                ),
                sol_out,
            )?;
        }
        if usdc_out > 0 {
            let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
            token::transfer(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    Transfer { from: a.usdc_reserve.to_account_info(), to: a.user_usdc.to_account_info(), authority: a.authority.to_account_info() },
                    &[auth_seeds],
                ),
                usdc_out,
            )?;
        }
        let t = &mut ctx.accounts.treasury;
        t.ziran_burned_by_claims = t.ziran_burned_by_claims.checked_add(amount).ok_or(TreasuryError::Overflow)?;
        t.sol_claimed = t.sol_claimed.checked_add(sol_out).ok_or(TreasuryError::Overflow)?;
        t.usdc_claimed = t.usdc_claimed.checked_add(usdc_out).ok_or(TreasuryError::Overflow)?;
        emit!(Claimed { user: ctx.accounts.user.key(), ziran_burned: amount, sol_lamports: sol_out, usdc_units: usdc_out });
        Ok(())
    }

    /// Permissionless crank, once per settled window (decisions GG, HH, XX): pairs
    /// ALL pending SOL and ALL waiting-room ZIRAN.
    /// - 60% of each goes into the ZIRAN/SOL pool now. The first pairing opens the pool
    ///   at whatever ratio came in (decision FF); later ones pair everything at the
    ///   pool's ratio, zapping the excess side.
    /// - 40% of each is queued for the ZIRAN/USDC pool (converted in step 4c-i-b).
    /// - Refused while the pool's price is more than 5% off its time-weighted average
    ///   over about the last 30 minutes (anti-manipulation; try again later). Since
    ///   LLLLLLLL (2026-10-01) the average comes from the pool's price log; it was
    ///   "since the last pairing", which a steady trend could block for good.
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

        // Manipulation guard: spot vs. the recent time-weighted average (LLLLLLLL).
        recent_price_guard(&a.sol_pool, &a.sol_price_log.to_account_info(), now)?;

        // 0. The deposit float first (NNNNNNNN): blessing SOL tops it up towards its target
        //    (three times the busiest window's deposits, at least the minimum - CCCCCCCCC),
        //    with at most half of the SOL about to be paired (DDDDDDDDD); the rest is
        //    paired. It only ever pays the rent of mining records, which refund to it.
        let spare = a.pending_sol.lamports().saturating_sub(a.treasury.pending_sol_rent_floor);
        let top_up = float::top_up_amount(a.float_book.target(), a.deposit_float.lamports(), spare);
        if top_up > 0 {
            system_program::transfer(
                CpiContext::new_with_signer(
                    a.system_program.to_account_info(),
                    system_program::Transfer { from: a.pending_sol.to_account_info(), to: a.deposit_float.to_account_info() },
                    &[pending_seeds],
                ),
                top_up,
            )?;
            ctx.accounts.float_book.topped_up = ctx.accounts.float_book.topped_up.saturating_add(top_up);
            msg!("Deposit float topped up by {} lamports (target {})", top_up, ctx.accounts.float_book.target());
        }
        let a = &ctx.accounts;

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

        // 2. Waiting-room ZIRAN: 40% into the USDC queue, 60% paired now. In the Eternal
        //    Journey only the ZIRAN earmarked for the pools is paired; the rest waits to be
        //    routed (all of it earmarked for the pools since 26C) by `route_eternal_ziran` (4e-ii).
        let eternal = a.treasury.eternal_journey_at != 0;
        let ziran_total = eternal::pairable_ziran(a.waiting_room.amount, a.treasury.ej_ziran_for_pools, eternal);
        let waiting_before_deposit = a.waiting_room.amount - (ziran_total - ziran_total * SOL_POOL_SHARE_PCT / 100);
        let ziran_now = ziran_total * SOL_POOL_SHARE_PCT / 100;
        let ziran_queue = ziran_total - ziran_now;
        if ziran_queue > 0 {
            token::transfer(
                CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    Transfer { from: a.waiting_room.to_account_info(), to: a.usdc_queue_ziran.to_account_info(), authority: a.authority.to_account_info() },
                    &[auth_seeds],
                ),
                ziran_queue,
            )?;
        }

        // 3. Into the ZIRAN/SOL pool: everything in the pairing account (this window's
        //    share plus any dust left last time) with this window's ZIRAN share.
        ctx.accounts.pairing_sol.reload()?;
        let a = &ctx.accounts;
        let sol_in = a.pairing_sol.amount;
        let opens = !a.sol_pool.open;
        if (opens && sol_in > 0 && ziran_now > 0) || (!opens && (sol_in > 0 || ziran_now > 0)) {
            let cpi = ziran_amm::cpi::accounts::AddProtocolLiquidity {
                depositor: a.authority.to_account_info(),
                config: a.amm_config.to_account_info(),
                pool: a.sol_pool.to_account_info(),
                ziran_vault: a.ziran_vault.to_account_info(),
                quote_vault: a.quote_vault.to_account_info(),
                lp_mint: a.lp_mint.to_account_info(),
                protocol_lp: a.protocol_lp.to_account_info(),
                depositor_ziran: a.waiting_room.to_account_info(),
                depositor_quote: a.pairing_sol.to_account_info(),
                token_program: a.token_program.to_account_info(),
            };
            ziran_amm::cpi::add_protocol_liquidity(
                CpiContext::new_with_signer(a.amm_program.to_account_info(), cpi, &[auth_seeds]),
                ziran_now,
                sol_in,
                0,
            )?;
        }

        // 4. Record a fresh price observation for the next pairing's guard.
        ctx.accounts.sol_pool.reload()?;
        ctx.accounts.pairing_sol.reload()?;
        ctx.accounts.waiting_room.reload()?;
        let (open, cum, last) = (ctx.accounts.sol_pool.open, ctx.accounts.sol_pool.price_cumulative_q64, ctx.accounts.sol_pool.last_update);
        let (sol_left, waiting_after) = (ctx.accounts.pairing_sol.amount, ctx.accounts.waiting_room.amount);
        let ziran_used = waiting_before_deposit - waiting_after;
        let t = &mut ctx.accounts.treasury;
        if eternal {
            t.ej_ziran_for_pools = t.ej_ziran_for_pools.saturating_sub(ziran_queue + ziran_used);
        }
        if open && last == now {
            t.observed_cumulative = cum;
            t.observed_at = now;
        }
        t.sol_paired = t.sol_paired.saturating_add(sol_in - sol_left);
        t.ziran_paired = t.ziran_paired.saturating_add(ziran_used);
        t.sol_queued_for_usdc = t.sol_queued_for_usdc.saturating_add(sol_queue);
        t.ziran_queued_for_usdc = t.ziran_queued_for_usdc.saturating_add(ziran_queue);
        msg!(
            "Paired {} lamports + {} ZIRAN units into ZIRAN/SOL; queued {} lamports + {} ZIRAN units for ZIRAN/USDC",
            sol_in - sol_left,
            ziran_used,
            sol_queue,
            ziran_queue
        );
        Ok(())
    }

    /// Step 1 of a USDC conversion (decisions NN, ZZ, AAA, BBB). Anyone may run
    /// it. Lends `amount` of the queued SOL (wrapped) to the caller, who swaps it
    /// however they like - normally through Jupiter - within the same transaction.
    /// Only allowed if `finish_usdc_conversion` comes later in this same
    /// transaction; that step takes back at least 99% of the SOL's value at Pyth's
    /// SOL/USD price, in USDC. If it can't, the whole transaction - this loan
    /// included - is undone. Any surplus stays with the caller as their pay.
    pub fn begin_usdc_conversion(ctx: Context<BeginUsdcConversion>, amount: u64) -> Result<()> {
        let a = &ctx.accounts;
        // Decision QQQ: no conversions while the keepers' emergency pause is on.
        require!(!a.amm_config.paused, TreasuryError::Paused);
        require!(!a.treasury.conversion_active, TreasuryError::ConversionActive);
        require!(amount > 0 && amount <= a.usdc_queue_sol.amount, TreasuryError::NothingToConvert);
        // 39C: the whole queue, or at least MIN_CONVERSION_LAMPORTS - a token conversion
        // can't stand as a counted chore or unlock a ZIRAN/USDC pairing (39D).
        require!(amount == a.usdc_queue_sol.amount || amount >= MIN_CONVERSION_LAMPORTS, TreasuryError::ConversionTooSmall);

        // The finishing step must be a later top-level instruction of this program.
        let ix_sysvar = a.instructions.to_account_info();
        let here = solana_instructions_sysvar::load_current_index_checked(&ix_sysvar)? as usize;
        let mut finished = false;
        let mut i = here + 1;
        while let Ok(ix) = solana_instructions_sysvar::load_instruction_at_checked(i, &ix_sysvar) {
            if ix.program_id == crate::ID && ix.data.get(..8) == Some(instruction::FinishUsdcConversion::DISCRIMINATOR) {
                finished = true;
                break;
            }
            i += 1;
        }
        require!(finished, TreasuryError::FinishMissing);

        // Decision BBB: Pyth's sponsored SOL/USD price, fully verified, fresh, tight.
        let now = Clock::get()?.unix_timestamp;
        let data = a.pyth_sol_usd.try_borrow_data()?;
        let price = pyth::read_sol_usd(&data, now).map_err(|r| {
            msg!("Pyth price refused: {:?}", r);
            error!(TreasuryError::PriceRefused)
        })?;
        drop(data);
        let min_usdc = pyth::min_usdc_for(amount, &price).ok_or(TreasuryError::Overflow)?;
        require!(min_usdc > 0, TreasuryError::NothingToConvert);

        let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
        token::transfer(
            CpiContext::new_with_signer(
                a.token_program.to_account_info(),
                Transfer { from: a.usdc_queue_sol.to_account_info(), to: a.converter_sol.to_account_info(), authority: a.authority.to_account_info() },
                &[auth_seeds],
            ),
            amount,
        )?;
        let converter = a.converter.key();
        let t = &mut ctx.accounts.treasury;
        t.conversion_active = true;
        t.conversion_converter = converter;
        t.conversion_lamports = amount;
        t.conversion_min_usdc = min_usdc;
        msg!("USDC conversion: {} lamports lent at ${}e{}; at least {} USDC units due", amount, price.price, price.exponent, min_usdc);
        Ok(())
    }

    /// Step 3 of a USDC conversion: the same caller hands over at least the minimum
    /// USDC (exactly the minimum is taken) into the treasury's USDC queue.
    pub fn finish_usdc_conversion(ctx: Context<FinishUsdcConversion>) -> Result<()> {
        let a = &ctx.accounts;
        require!(a.treasury.conversion_active, TreasuryError::NoConversion);
        require_keys_eq!(a.converter.key(), a.treasury.conversion_converter, TreasuryError::NoConversion);
        let due = a.treasury.conversion_min_usdc;
        token::transfer(
            CpiContext::new(
                a.token_program.to_account_info(),
                Transfer { from: a.converter_usdc.to_account_info(), to: a.usdc_queue_usdc.to_account_info(), authority: a.converter.to_account_info() },
            ),
            due,
        )?;
        let t = &mut ctx.accounts.treasury;
        t.sol_converted = t.sol_converted.saturating_add(t.conversion_lamports);
        t.conversions_done = t.conversions_done.saturating_add(1);
        t.usdc_received = t.usdc_received.saturating_add(due);
        t.conversion_active = false;
        t.conversion_lamports = 0;
        t.conversion_min_usdc = 0;
        msg!("USDC conversion finished: {} USDC units received", due);
        Ok(())
    }

    /// Permissionless crank (decisions DDD, FFF): pairs the converted USDC and the
    /// queued ZIRAN into the ZIRAN/USDC pool.
    /// - Opening (FFF, dev 2026-09-25): the first deposit is priced at the ZIRAN/SOL
    ///   pool's time-weighted price x Pyth's SOL/USD, not by the queue's own ratio,
    ///   so the protocol doesn't hand arbitrageurs a gap between its two pools. Only
    ///   what matches that price goes in; the rest waits for later pairings.
    /// - After that, once per completed conversion: everything at the pool's ratio,
    ///   zapping the excess side, behind the same 5% price guard as ZIRAN/SOL.
    pub fn pair_usdc_liquidity(ctx: Context<PairUsdcLiquidity>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let a = &ctx.accounts;
        let (mut usdc_in, mut ziran_in) = (a.usdc_queue_usdc.amount, a.usdc_queue_ziran.amount);
        let opens = !a.usdc_pool.open;
        if opens {
            require!(usdc_in > 0 && ziran_in > 0, TreasuryError::NothingToPair);
            // 39A: ZIRAN/SOL's time-weighted price (lamports per ZIRAN unit, Q64.64) over
            // its price log's settled reference - at least LOOKBACK_SECS (30 minutes in
            // production) - never spot, and never "since the last pairing", whose length
            // the caller controls. No such reading yet: the opening waits. ZIRAN/SOL's
            // spot must also be within 5% of that average at this moment.
            let sp = &a.sol_pool;
            require!(sp.open, TreasuryError::SolPoolNotReady);
            let sol_log = prices::load(&a.sol_price_log.to_account_info(), &crate::ID)?;
            let sol_per_ziran = prices::settled_average(sp, &sol_log, now).ok_or(TreasuryError::NoSettledPrice)?;
            let spot = ziran_amm::math::price_q64(sp.quote_reserve, sp.ziran_reserve).ok_or(TreasuryError::Overflow)?;
            require!(within_deviation(spot, sol_per_ziran), TreasuryError::PriceDeviates);
            let data = a.pyth_sol_usd.try_borrow_data()?;
            let sol_usd = pyth::read_sol_usd(&data, now).map_err(|r| {
                msg!("Pyth price refused: {:?}", r);
                error!(TreasuryError::PriceRefused)
            })?;
            drop(data);
            let target = pyth::usdc_per_ziran_q64(sol_per_ziran, &sol_usd).ok_or(TreasuryError::Overflow)?;
            let (t, u) = pyth::amounts_at_price(ziran_in, usdc_in, target).ok_or(TreasuryError::Overflow)?;
            require!(t > 0 && u > 0, TreasuryError::NothingToPair);
            msg!("Opening ZIRAN/USDC at {} (Q64 USDC units per ZIRAN unit): {} ZIRAN units + {} USDC units", target, t, u);
            (ziran_in, usdc_in) = (t, u);
        } else {
            require!(a.treasury.conversions_done > a.treasury.conversions_paired, TreasuryError::NothingToPair);
            require!(usdc_in > 0 || ziran_in > 0, TreasuryError::NothingToPair);
            // 39D: right after the opening the log has nothing to compare with; until it
            // holds a reading at least LOOKBACK_SECS old, pairings into ZIRAN/USDC wait.
            let usdc_log = prices::load(&a.usdc_price_log.to_account_info(), &crate::ID)?;
            require!(usdc_log.settled_reference(now).is_some(), TreasuryError::NoSettledPrice);
            recent_price_guard(&a.usdc_pool, &a.usdc_price_log.to_account_info(), now)?;
        }

        // What the queues held before the deposit: at opening only the part that matches
        // the opening price goes in, so "used" is before minus after, never the matched
        // amount minus what's left (found 2026-10-01: that underflowed whenever more was
        // left over than went in).
        let (usdc_before, ziran_before) = (a.usdc_queue_usdc.amount, a.usdc_queue_ziran.amount);
        let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
        let cpi = ziran_amm::cpi::accounts::AddProtocolLiquidity {
            depositor: a.authority.to_account_info(),
            config: a.amm_config.to_account_info(),
            pool: a.usdc_pool.to_account_info(),
            ziran_vault: a.ziran_vault.to_account_info(),
            quote_vault: a.quote_vault.to_account_info(),
            lp_mint: a.lp_mint.to_account_info(),
            protocol_lp: a.protocol_lp.to_account_info(),
            depositor_ziran: a.usdc_queue_ziran.to_account_info(),
            depositor_quote: a.usdc_queue_usdc.to_account_info(),
            token_program: a.token_program.to_account_info(),
        };
        ziran_amm::cpi::add_protocol_liquidity(CpiContext::new_with_signer(a.amm_program.to_account_info(), cpi, &[auth_seeds]), ziran_in, usdc_in, 0)?;

        ctx.accounts.usdc_pool.reload()?;
        ctx.accounts.usdc_queue_usdc.reload()?;
        ctx.accounts.usdc_queue_ziran.reload()?;
        let (open, cum, last) = (ctx.accounts.usdc_pool.open, ctx.accounts.usdc_pool.price_cumulative_q64, ctx.accounts.usdc_pool.last_update);
        let usdc_used = usdc_before.saturating_sub(ctx.accounts.usdc_queue_usdc.amount);
        let ziran_used = ziran_before.saturating_sub(ctx.accounts.usdc_queue_ziran.amount);
        let t = &mut ctx.accounts.treasury;
        if open && last == now {
            t.usdc_observed_cumulative = cum;
            t.usdc_observed_at = now;
        }
        t.conversions_paired = t.conversions_done;
        t.usdc_paired = t.usdc_paired.saturating_add(usdc_used);
        t.ziran_paired_usdc = t.ziran_paired_usdc.saturating_add(ziran_used);
        msg!("Paired {} USDC units + {} ZIRAN units into ZIRAN/USDC", usdc_used, ziran_used);
        Ok(())
    }

    /// Permissionless crank (LLLLLLLL, dev 2026-10-01): adds a reading of one of the
    /// protocol's two pools to its price log, at most once per `OBS_INTERVAL_SECS`
    /// (5 minutes in production). The pairing guard compares spot with the average since
    /// the newest reading at least about 30 minutes old. Keepers crank it as a chore; the
    /// first call for a pool creates its log (paid once by the caller, about 0.004 SOL).
    pub fn observe_price(ctx: Context<ObservePrice>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let pool = &ctx.accounts.pool;
        let log = &mut ctx.accounts.price_log;
        if log.pool == Pubkey::default() {
            log.pool = pool.key();
            log.bump = ctx.bumps.price_log;
        }
        // 39C: a pool that isn't open has nothing to read, and a reading that does nothing
        // must not stand as a counted chore.
        require!(pool.open, TreasuryError::PoolNotOpen);
        let cum = prices::cumulative_now(pool, now).ok_or(TreasuryError::Overflow)?;
        require!(log.record(now, cum), TreasuryError::TooSoon);
        Ok(())
    }

    /// Step 4c-ii-a, step 1 of a payout day (permissionless): once `day` is over
    /// (it must be the day just ended, during its roll call), sets aside 80% of what
    /// the role's pool holds beyond what earlier days already set aside, in each of
    /// SOL, USDC and ZIRAN. The other 20% rolls on as the runway reserve (III).
    pub fn open_payout_day(ctx: Context<OpenPayoutDay>, role: u8, day: i64) -> Result<()> {
        require!(role == KEEPER_ROLE || role == INDEXER_ROLE, TreasuryError::BadRole);
        let now = Clock::get()?.unix_timestamp;
        let period = ziran_keeper::period_of(now);
        require!(day == payouts::day_of_period(period) - 1, TreasuryError::NotPayoutDay);
        require!(now < day_end(day) + payouts::ROLL_CALL_SECS, TreasuryError::RollCallOver);
        // Operator payouts end with the terminal state (step 4d-ii-b, IIII).
        require!(!terminal::terminal_begun(ctx.accounts.treasury.wound_down_at, now), TreasuryError::TerminalState);

        let a = &ctx.accounts;
        let balances = [a.pool_sol.amount, a.pool_usdc.amount, a.pool_ziran.amount];
        let payer = a.payer.key();
        let t = &mut ctx.accounts.treasury;
        let committed = if role == KEEPER_ROLE { &mut t.keeper_committed } else { &mut t.indexer_committed };
        let mut available = [0u64; 3];
        for i in 0..3 {
            let free = balances[i].saturating_sub(committed[i]);
            available[i] = free * payouts::PAYOUT_PCT / 100;
            committed[i] += available[i];
        }
        let pd = &mut ctx.accounts.payout_day;
        pd.role = role;
        pd.day = day;
        pd.available = available;
        pd.settled = [0; 3];
        pd.total_weight = 0;
        pd.entries = 0;
        pd.entries_settled = 0;
        pd.opener = payer;
        pd.bump = ctx.bumps.payout_day;
        pd.work_total = 0;
        pd.refund_lamports = if role == KEEPER_ROLE { ctx.accounts.treasury.keeper_refund_lamports } else { 0 };
        msg!("Payout day {} (role {}): set aside {:?} [SOL, USDC, ZIRAN units]", day, role, available);
        Ok(())
    }

    /// Step 2 (permissionless crank, during the roll call): puts one operator on the
    /// day's roll - if it's active, (a keeper) seasoned, met its 7-day uptime threshold as of the day's
    /// end, and was present for at least one of the day's 8 periods. Its weight is
    /// the number of those periods (the dev's (c)).
    pub fn roll_call(ctx: Context<RollCall>, role: u8, day: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let end = day_end(day);
        require!(now >= end && now < end + payouts::ROLL_CALL_SECS, TreasuryError::NotRollCall);
        let authority = ctx.accounts.operator_authority.key();
        let op = operator_state(role, &ctx.accounts.operator.to_account_info(), &authority, end).ok_or(TreasuryError::NotEligible)?;
        let (_, last) = payouts::day_periods(day);
        let uptime = payouts::uptime_bps_as_of(op.bits, op.last_period, op.registered_period, last, ziran_keeper::UPTIME_PERIODS);
        // The governed threshold as it stands at the roll call (step 4d-i-b).
        let t = &ctx.accounts.treasury;
        let threshold = if role == KEEPER_ROLE { t.keeper_uptime_bps } else { t.indexer_uptime_bps };
        require!(op.active && uptime >= threshold, TreasuryError::NotEligible);
        // Pay follows duty (28B): a keeper still seasoning isn't drawn, so isn't paid.
        require!(op.seasoned, TreasuryError::NotSeasoned);
        // Decision PPP: past its 14-day stake grace (as of the day's end), no pay.
        require!(!op.grace_expired_at_day_end, TreasuryError::StakeGraceExpired);
        let weight = payouts::periods_present_in_day(op.bits, op.last_period, day);
        require!(weight > 0, TreasuryError::NotPresent);

        let payout_day = ctx.accounts.payout_day.key();
        let payer = ctx.accounts.payer.key();
        let e = &mut ctx.accounts.entry;
        e.payout_day = payout_day;
        e.authority = authority;
        e.weight = weight;
        e.rent_payer = payer;
        e.bump = ctx.bumps.entry;
        // Decisions 17A, 32B: a keeper's counted transactions in the day, for its fee
        // refund - what ziran-mining tallied for it, the chores tallied here, and one for
        // each period's heartbeat.
        e.work = if role == KEEPER_ROLE {
            let w = &ctx.accounts.work;
            let tallied = if *w.owner == ZIRAN_MINING_ID { payouts::read_work(&w.try_borrow_data()?, &authority, day) } else { 0 };
            tallied.saturating_add(chores_in_day(&ctx.accounts.chores, &authority, day)).saturating_add(u32::from(weight))
        } else {
            0
        };
        let pd = &mut ctx.accounts.payout_day;
        pd.work_total += u64::from(e.work);
        pd.total_weight += u32::from(weight);
        pd.entries += 1;
        msg!("Roll call day {}: {} present {}/8 periods (uptime {} bps)", day, authority, weight, uptime);
        Ok(())
    }

    /// Step 3 (permissionless crank, after the roll call): pays one operator its
    /// share - weight / total weight of each set-aside token - straight to the token
    /// accounts of its cold key (decision JJJJJ, J3), read from its registration at
    /// payment time. A keeper's fee refund goes instead to its signing key - the key
    /// that paid the fees - as plain SOL (32A, 35A). If it's no longer active, nothing
    /// is paid and its share stays in the pool for future days (JJJ). The entry is
    /// closed, refunding its rent.
    pub fn pay_operator(ctx: Context<PayOperator>, role: u8, day: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now >= day_end(day) + payouts::ROLL_CALL_SECS, TreasuryError::RollCallNotOver);
        let a = &ctx.accounts;
        let authority = a.entry.authority;
        // The program review (2026-10-12): the registration passed must be this operator's
        // own. Any other account read as "no registration", and the operator's whole day
        // was forfeit (JJJ) on a stranger's say-so. Now only its real address will do;
        // "gone" means that address holds no registration.
        let role_program = if role == KEEPER_ROLE { ziran_keeper::ID } else { ziran_indexer::ID };
        let (expected, _) = Pubkey::find_program_address(&[ziran_keeper::OPERATOR_SEED, authority.as_ref()], &role_program);
        require_keys_eq!(a.operator.key(), expected, TreasuryError::WrongOperator);
        let op = operator_state(role, &a.operator.to_account_info(), &authority, now);
        if let Some(o) = &op {
            require_keys_eq!(a.payee.key(), o.withdraw_authority, TreasuryError::WrongPayee);
        }
        let active = op.map(|o| o.active).unwrap_or(false);
        let (w, total) = (a.entry.weight, a.payout_day.total_weight);
        let mut shares: Vec<u64> = (0..3).map(|i| payouts::share(a.payout_day.available[i], w, total)).collect();
        // Decisions 17C/32C: a keeper's SOL is its fee refund first, then its share of the rest.
        let pd = &a.payout_day;
        let (refund, rest) = payouts::keeper_sol_parts(pd.available[0], w, total, a.entry.work, pd.work_total, pd.refund_lamports);
        shares[0] = rest;

        if active {
            let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
            if refund > 0 {
                // 32A/35A: the refund leaves the pool as wrapped SOL into an account that
                // exists only for this payout; closing it turns it into plain SOL, which
                // goes on to the signing key. The cranker lends that account's deposit
                // and has it back before this instruction ends.
                let entry_key = a.entry.key();
                let unwrap_seeds: &[&[u8]] = &[UNWRAP_SEED, entry_key.as_ref(), &[ctx.bumps.unwrap]];
                // 39B: made even if someone already sent SOL to its address (a plain
                // `create_account` refuses an address that holds any, which blocked the
                // payment and the day's close for good). Top up to the deposit, then
                // allocate and assign it; whatever was there leaves with the deposit, to
                // whoever runs the payout.
                create_or_adopt(
                    &a.payer.to_account_info(),
                    &a.unwrap.to_account_info(),
                    &a.system_program.to_account_info(),
                    Rent::get()?.minimum_balance(TokenAccount::LEN),
                    TokenAccount::LEN as u64,
                    &token::ID,
                    unwrap_seeds,
                )?;
                token::initialize_account3(CpiContext::new(
                    a.token_program.to_account_info(),
                    InitializeAccount3 { account: a.unwrap.to_account_info(), mint: a.native_mint.to_account_info(), authority: a.authority.to_account_info() },
                ))?;
                token::transfer(
                    CpiContext::new_with_signer(
                        a.token_program.to_account_info(),
                        Transfer { from: a.pool_sol.to_account_info(), to: a.unwrap.to_account_info(), authority: a.authority.to_account_info() },
                        &[auth_seeds],
                    ),
                    refund,
                )?;
                token::close_account(CpiContext::new_with_signer(
                    a.token_program.to_account_info(),
                    CloseAccount { account: a.unwrap.to_account_info(), destination: a.payer.to_account_info(), authority: a.authority.to_account_info() },
                    &[auth_seeds],
                ))?;
                if a.payer.key() != a.signing_key.key() {
                    system_program::transfer(
                        CpiContext::new(a.system_program.to_account_info(), system_program::Transfer { from: a.payer.to_account_info(), to: a.signing_key.to_account_info() }),
                        refund,
                    )?;
                }
            }
            let pairs = [(&a.pool_sol, &a.dest_sol), (&a.pool_usdc, &a.dest_usdc), (&a.pool_ziran, &a.dest_ziran)];
            for (i, (from, to)) in pairs.into_iter().enumerate() {
                if shares[i] == 0 {
                    continue;
                }
                token::transfer(
                    CpiContext::new_with_signer(
                        a.token_program.to_account_info(),
                        Transfer { from: from.to_account_info(), to: to.to_account_info(), authority: a.authority.to_account_info() },
                        &[auth_seeds],
                    ),
                    shares[i],
                )?;
            }
        }
        let t = &mut ctx.accounts.treasury;
        let committed = if role == KEEPER_ROLE { &mut t.keeper_committed } else { &mut t.indexer_committed };
        let pd = &mut ctx.accounts.payout_day;
        for i in 0..3 {
            let settled = shares[i] + if i == 0 { refund } else { 0 };
            committed[i] = committed[i].saturating_sub(settled);
            pd.settled[i] += settled;
        }
        pd.entries_settled += 1;
        msg!("Payout day {}: {} {} [SOL, USDC, ZIRAN units] {:?} + fee refund {} lamports to its signing key", day, authority, if active { "paid" } else { "inactive, share kept in pool:" }, shares, refund);
        Ok(())
    }

    /// A registered keeper opens its chore tally, once (32B, 35B; it pays the record's
    /// deposit, and has it back when it closes the record after leaving).
    pub fn open_chore_tally(ctx: Context<OpenChoreTally>) -> Result<()> {
        let keeper = ctx.accounts.keeper.key();
        let op = operator_state(KEEPER_ROLE, &ctx.accounts.keeper_operator.to_account_info(), &keeper, 0).ok_or(TreasuryError::NotEligible)?;
        require!(op.active, TreasuryError::NotEligible);
        let t = &mut ctx.accounts.tally;
        t.keeper = keeper;
        t.day = 0;
        t.now = 0;
        t.prev = 0;
        t.bump = ctx.bumps.tally;
        Ok(())
    }

    /// A keeper that has left (or been slashed) closes its chore tally and takes the
    /// deposit back to its signing key. Refused while it is still an active keeper.
    pub fn close_chore_tally(ctx: Context<CloseChoreTally>) -> Result<()> {
        let keeper = ctx.accounts.keeper.key();
        let active = operator_state(KEEPER_ROLE, &ctx.accounts.keeper_operator.to_account_info(), &keeper, 0).map(|o| o.active).unwrap_or(false);
        require!(!active, TreasuryError::StillAKeeper);
        Ok(())
    }

    /// Counts one transaction of chores for the keeper that signs it (32B). It stands
    /// only in a transaction that also holds at least one chore from the list
    /// (`chore_kind`) - each of which fails when it has nothing to do, taking this
    /// count down with it - and only once per transaction: one fee, one count. Who is
    /// paid for the count is settled at the roll call (active, seasoned keepers only).
    pub fn count_chore(ctx: Context<CountChore>) -> Result<()> {
        let ix_sysvar = ctx.accounts.instructions.to_account_info();
        let mut kinds = Vec::new();
        let mut i = 0;
        while let Ok(ix) = solana_instructions_sysvar::load_instruction_at_checked(i, &ix_sysvar) {
            kinds.push(chore_kind(&ix.program_id, &ix.data));
            i += 1;
        }
        match payouts::chore_check(kinds.into_iter()) {
            payouts::ChoreCheck::Counted => {}
            payouts::ChoreCheck::NoChore => return err!(TreasuryError::NoChoreToCount),
            payouts::ChoreCheck::CountedTwice => return err!(TreasuryError::ChoreCountedTwice),
        }
        let period = ziran_keeper::period_of(Clock::get()?.unix_timestamp);
        let t = &mut ctx.accounts.tally;
        let (day, now, prev) = payouts::work_add(t.day, t.now, t.prev, period, 1);
        t.day = day;
        t.now = now;
        t.prev = prev;
        Ok(())
    }

    /// Permissionless, once every entry is settled: closes the day, returning its
    /// rounding remainder to the pool's free balance and its rent to the opener.
    pub fn close_payout_day(ctx: Context<ClosePayoutDay>, role: u8, day: i64) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(now >= day_end(day) + payouts::ROLL_CALL_SECS, TreasuryError::RollCallNotOver);
        let pd = &ctx.accounts.payout_day;
        require!(pd.entries_settled == pd.entries, TreasuryError::PayoutsPending);
        let rest: Vec<u64> = (0..3).map(|i| pd.available[i] - pd.settled[i]).collect();
        let t = &mut ctx.accounts.treasury;
        let committed = if role == KEEPER_ROLE { &mut t.keeper_committed } else { &mut t.indexer_committed };
        for i in 0..3 {
            committed[i] = committed[i].saturating_sub(rest[i]);
        }
        Ok(())
    }

    /// Step 4c-ii-b (decisions LL, KKK, NNN, OOO), permissionless, at most once per
    /// payout day: values protocol assets - the SOL/USDC reserves plus the SOL/USDC
    /// side of the protocol's LP positions - with Pyth's averaged SOL/USD price, and
    /// pushes the operator stake requirements:
    ///   required = max(floor, min(cap, assets x rate / SOL price))
    /// (keepers 0.10%, 1-5 SOL; indexers 0.05%, 0.5-2.5 SOL - 31A).
    /// Only ziran-governance (applying a passed proposal, step 4d-i-b): sets an operator
    /// stake rate or uptime threshold, within its bounds (`stake::governed_bounds`).
    /// Takes effect at the next stake refresh / roll call.
    pub fn set_governed_param(ctx: Context<SetGovernedParam>, param: u8, value: u64) -> Result<()> {
        let (lo, hi) = stake::governed_bounds(param).ok_or(TreasuryError::UnknownGovernedParam)?;
        require!((lo..=hi).contains(&value), TreasuryError::GovernedParamOutOfBounds);
        let t = &mut ctx.accounts.treasury;
        match param {
            stake::PARAM_KEEPER_STAKE_RATE_BPS => t.keeper_stake_rate_bps = value as u16,
            stake::PARAM_INDEXER_STAKE_RATE_BPS => t.indexer_stake_rate_bps = value as u16,
            stake::PARAM_KEEPER_UPTIME_BPS => t.keeper_uptime_bps = value as u32,
            stake::PARAM_KEEPER_REFUND_LAMPORTS => t.keeper_refund_lamports = value,
            _ => t.indexer_uptime_bps = value as u32,
        }
        msg!("Governed operator setting {} set to {}", param, value);
        Ok(())
    }

    pub fn refresh_stake_requirements(ctx: Context<RefreshStakeRequirements>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let today = payouts::day_of_period(ziran_keeper::period_of(now));
        require!(today > ctx.accounts.treasury.last_stake_refresh_day, TreasuryError::AlreadyRefreshed);

        let a = &ctx.accounts;
        let data = a.pyth_sol_usd.try_borrow_data()?;
        let ema = pyth::read_sol_usd_ema(&data, now).map_err(|r| {
            msg!("Pyth EMA price refused: {:?}", r);
            error!(TreasuryError::PriceRefused)
        })?;
        drop(data);
        let sol_micro = pyth::micro_usdc_per_sol(&ema).ok_or(TreasuryError::Overflow)?;
        // 39E: the protocol's LP is valued at each pool's settled average price, not at
        // spot, so a swap just before the refresh can't move the requirement.
        let sol_log = prices::load(&a.sol_price_log.to_account_info(), &crate::ID)?;
        let usdc_log = prices::load(&a.usdc_price_log.to_account_info(), &crate::ID)?;
        let sol_side = stake::lp_quote_side(&a.sol_pool, a.sol_protocol_lp.amount, prices::settled_average(&a.sol_pool, &sol_log, now)).ok_or(TreasuryError::Overflow)?;
        let usdc_side = stake::lp_quote_side(&a.usdc_pool, a.usdc_protocol_lp.amount, prices::settled_average(&a.usdc_pool, &usdc_log, now)).ok_or(TreasuryError::Overflow)?;
        let sol_total = u128::from(a.sol_reserve.amount) + sol_side;
        let usdc_total = u128::from(a.usdc_reserve.amount) + usdc_side;
        let assets = usdc_total + ziran_amm::math::mul_div(sol_total, sol_micro, 1_000_000_000).ok_or(TreasuryError::Overflow)?;

        let keeper_req = stake::required_lamports(assets, u128::from(a.treasury.keeper_stake_rate_bps), sol_micro, ziran_keeper::KEEPER_STAKE_FLOOR_LAMPORTS, ziran_keeper::KEEPER_STAKE_CAP_LAMPORTS)
            .ok_or(TreasuryError::Overflow)?;
        let indexer_req = stake::required_lamports(assets, u128::from(a.treasury.indexer_stake_rate_bps), sol_micro, ziran_indexer::INDEXER_STAKE_FLOOR_LAMPORTS, ziran_indexer::INDEXER_STAKE_CAP_LAMPORTS)
            .ok_or(TreasuryError::Overflow)?;

        let auth_seeds: &[&[u8]] = &[AUTHORITY_SEED, &[a.treasury.authority_bump]];
        ziran_keeper::cpi::set_required_stake(
            CpiContext::new_with_signer(
                a.keeper_program.to_account_info(),
                ziran_keeper::cpi::accounts::SetRequiredStake { treasury_authority: a.authority.to_account_info(), registry: a.keeper_registry.to_account_info() },
                &[auth_seeds],
            ),
            keeper_req,
        )?;
        ziran_indexer::cpi::set_required_stake(
            CpiContext::new_with_signer(
                a.indexer_program.to_account_info(),
                ziran_indexer::cpi::accounts::SetRequiredStake { treasury_authority: a.authority.to_account_info(), registry: a.indexer_registry.to_account_info() },
                &[auth_seeds],
            ),
            indexer_req,
        )?;
        let t = &mut ctx.accounts.treasury;
        t.last_stake_refresh_day = today;
        t.protocol_assets_micro_usdc = u64::try_from(assets).unwrap_or(u64::MAX);
        t.keeper_required_stake = keeper_req;
        t.indexer_required_stake = indexer_req;
        msg!("Protocol assets {} micro-USDC at SOL {} micro-USDC: keeper stake {} lamports, indexer {}", assets, sol_micro, keeper_req, indexer_req);
        Ok(())
    }
}

/// Creates a program-derived account, or adopts it if someone already sent SOL to its
/// address (39B): a plain `create_account` refuses any address holding lamports, so a
/// stranger's transfer could block it for good. Tops the balance up to `lamports`, then
/// allocates and assigns it; only this program can sign for the address, so nothing
/// else about it can have been set.
fn create_or_adopt<'info>(
    payer: &AccountInfo<'info>,
    target: &AccountInfo<'info>,
    system: &AccountInfo<'info>,
    lamports: u64,
    space: u64,
    owner: &Pubkey,
    seeds: &[&[u8]],
) -> Result<()> {
    let have = target.lamports();
    if have == 0 {
        return system_program::create_account(
            CpiContext::new_with_signer(system.clone(), system_program::CreateAccount { from: payer.clone(), to: target.clone() }, &[seeds]),
            lamports,
            space,
            owner,
        );
    }
    if have < lamports {
        system_program::transfer(
            CpiContext::new(system.clone(), system_program::Transfer { from: payer.clone(), to: target.clone() }),
            lamports - have,
        )?;
    }
    system_program::allocate(
        CpiContext::new_with_signer(system.clone(), system_program::Allocate { account_to_allocate: target.clone() }, &[seeds]),
        space,
    )?;
    system_program::assign(
        CpiContext::new_with_signer(system.clone(), system_program::Assign { account_to_assign: target.clone() }, &[seeds]),
        owner,
    )
}

/// When payout `day` ends, in on-chain seconds.
fn day_end(day: i64) -> i64 {
    let (_, last) = payouts::day_periods(day);
    (last + 1) * ziran_keeper::HEARTBEAT_PERIOD_SECS
}

struct OperatorState {
    active: bool,
    /// A keeper on the duty list (28B); always true for an indexer.
    seasoned: bool,
    /// The operator's cold key (decision JJJJJ): where its pay goes.
    withdraw_authority: Pubkey,
    grace_expired_at_day_end: bool,
    bits: u64,
    last_period: i64,
    registered_period: i64,
}

/// Reads a keeper's or indexer's registration (checked to be the real PDA, owned by
/// the right program). None if it doesn't exist (e.g. withdrawn) or doesn't match.
fn operator_state(role: u8, info: &AccountInfo, authority: &Pubkey, day_end: i64) -> Option<OperatorState> {
    let program = if role == KEEPER_ROLE { ziran_keeper::ID } else if role == INDEXER_ROLE { ziran_indexer::ID } else { return None };
    let (pda, _) = Pubkey::find_program_address(&[ziran_keeper::OPERATOR_SEED, authority.as_ref()], &program);
    if info.key() != pda || *info.owner != program {
        return None;
    }
    let data = info.try_borrow_data().ok()?;
    if role == KEEPER_ROLE {
        let o = ziran_keeper::KeeperOperator::try_deserialize(&mut &data[..]).ok()?;
        Some(OperatorState {
            active: o.is_active(),
            seasoned: o.is_seasoned(),
            withdraw_authority: o.withdraw_authority,
            grace_expired_at_day_end: o.grace_expired(day_end),
            bits: o.presence_bits,
            last_period: o.last_heartbeat_period,
            registered_period: o.registered_period,
        })
    } else {
        let o = ziran_indexer::IndexerOperator::try_deserialize(&mut &data[..]).ok()?;
        // An indexer is present for pay only in periods where it both sent its heartbeat
        // and was reached by a majority of the keepers on duty (decision 13M).
        let (bits, last_period) = o.pay_presence();
        Some(OperatorState {
            active: o.is_active(),
            seasoned: true,
            withdraw_authority: o.withdraw_authority,
            grace_expired_at_day_end: o.grace_expired(day_end),
            bits,
            last_period,
            registered_period: o.registered_period,
        })
    }
}

/// A keeper's counted chore transactions in `day`, from its chore tally; 0 if the
/// account isn't that keeper's tally (it may never have opened one).
fn chores_in_day(info: &AccountInfo, keeper: &Pubkey, day: i64) -> u32 {
    if *info.owner != crate::ID {
        return 0;
    }
    let Ok(data) = info.try_borrow_data() else { return 0 };
    match ChoreTally::try_deserialize(&mut &data[..]) {
        Ok(t) if t.keeper == *keeper => payouts::work_in_day(t.day, t.now, t.prev, day),
        _ => 0,
    }
}

/// The chores that count toward a keeper's fee refund (32B): Some(true) for one of
/// them, Some(false) for the count itself, None for anything else. Each chore here
/// fails when it has nothing to do. ziran-mining's work is counted by ziran-mining, and
/// heartbeats by presence, so neither is on this list; nor are steps that succeed
/// whether or not they changed anything (marking operators below their stake).
pub fn chore_kind(program: &Pubkey, data: &[u8]) -> Option<bool> {
    use anchor_lang::Discriminator;
    let tag = data.get(..8)?;
    let any = |list: &[&[u8]]| list.iter().any(|d| *d == tag);
    if *program == crate::ID {
        if tag == instruction::CountChore::DISCRIMINATOR {
            return Some(false);
        }
        return any(&[
            instruction::PairLiquidity::DISCRIMINATOR,
            instruction::BeginUsdcConversion::DISCRIMINATOR,
            instruction::PairUsdcLiquidity::DISCRIMINATOR,
            instruction::ObservePrice::DISCRIMINATOR,
            instruction::OpenPayoutDay::DISCRIMINATOR,
            instruction::RollCall::DISCRIMINATOR,
            instruction::PayOperator::DISCRIMINATOR,
            instruction::ClosePayoutDay::DISCRIMINATOR,
            instruction::RefreshStakeRequirements::DISCRIMINATOR,
            instruction::RouteEternalZiran::DISCRIMINATOR,
            instruction::BurnChapter::DISCRIMINATOR,
        ])
        .then_some(true);
    }
    if *program == ziran_amm::ID {
        return any(&[ziran_amm::instruction::CollectProtocolFees::DISCRIMINATOR]).then_some(true);
    }
    if *program == ziran_keeper::ID {
        return any(&[
            ziran_keeper::instruction::Season::DISCRIMINATOR,
            ziran_keeper::instruction::StandDown::DISCRIMINATOR,
            ziran_keeper::instruction::ReturnToDuty::DISCRIMINATOR,
        ])
        .then_some(true);
    }
    if *program == payouts::ZIRAN_GOVERNANCE_ID {
        return any(&[&payouts::GOV_FINALIZE_PROPOSAL, &payouts::GOV_EXECUTE_PROPOSAL, &payouts::GOV_CLOSE_VOTE]).then_some(true);
    }
    None
}

fn role_pool_seed(role: u8) -> &'static [u8] {
    if role == KEEPER_ROLE { KEEPER_POOL_SEED } else { INDEXER_POOL_SEED }
}

/// Refuses a pairing while a pool's spot price is more than 5% off its time-weighted
/// average since the price log's reference reading - the newest one at least about 30
/// minutes old (LLLLLLLL). With no usable reading yet (a pool only just opened, or no
/// readings taken), there's nothing to compare with and the pairing goes ahead.
fn recent_price_guard(pool: &ziran_amm::Pool, log: &AccountInfo, now: i64) -> Result<()> {
    if !pool.open {
        return Ok(());
    }
    let log = prices::load(log, &crate::ID)?;
    if let Some(o) = log.reference(now) {
        let spot = ziran_amm::math::price_q64(pool.quote_reserve, pool.ziran_reserve).ok_or(TreasuryError::Overflow)?;
        let cum_now = prices::cumulative_now(pool, now).ok_or(TreasuryError::Overflow)?;
        let twap = cum_now.wrapping_sub(o.cumulative) / ((now - o.at) as u128);
        require!(within_deviation(spot, twap), TreasuryError::PriceDeviates);
    }
    Ok(())
}

/// |spot - twap| <= 5% of twap.
pub fn within_deviation(spot: u128, twap: u128) -> bool {
    if twap == 0 {
        return true;
    }
    // 5% of the average, via a 256-bit intermediate so Q64.64 prices can't overflow.
    let limit = ziran_amm::math::mul_div(twap, MAX_PAIRING_DEVIATION_BPS, 10_000).unwrap_or(u128::MAX);
    spot.abs_diff(twap) <= limit
}

/// The treasury's public record. Singleton PDA `[b"treasury"]`. The accounts' own
/// balances are the authoritative figures.
#[account]
#[derive(InitSpace)]
pub struct Treasury {
    /// Whoever paid for setup. Provenance only - it has no authority over anything.
    pub initializer: Pubkey,
    pub ziran_mint: Pubkey,
    /// The ZIRAN waiting room (created by ziran-mining, owned by `authority`).
    pub ziran_account: Pubkey,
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
    pub usdc_queue_ziran: Pubkey,
    /// Windows fully settled (notified by ziran-mining) and paired so far.
    pub settlements_recorded: u32,
    pub settlements_paired: u32,
    /// The ZIRAN/SOL pool's price accumulator and time at the last pairing.
    pub observed_cumulative: u128,
    pub observed_at: i64,
    /// Public running totals.
    pub sol_paired: u64,
    pub ziran_paired: u64,
    pub sol_queued_for_usdc: u64,
    pub ziran_queued_for_usdc: u64,
    /// Converted USDC waiting to be paired into ZIRAN/USDC.
    pub usdc_queue_usdc: Pubkey,
    /// A conversion in progress (only ever within one transaction).
    pub conversion_active: bool,
    pub conversion_converter: Pubkey,
    pub conversion_lamports: u64,
    pub conversion_min_usdc: u64,
    /// The ZIRAN/USDC pool's price accumulator and time at the last USDC pairing.
    pub usdc_observed_cumulative: u128,
    pub usdc_observed_at: i64,
    /// Public running totals (USDC side).
    pub sol_converted: u64,
    pub usdc_received: u64,
    pub usdc_paired: u64,
    pub ziran_paired_usdc: u64,
    /// Conversions completed, and those whose USDC has been paired (after the pool
    /// opens, each conversion allows one pairing - decision FFF).
    pub conversions_done: u32,
    pub conversions_paired: u32,
    /// Operator pool amounts set aside for payout days not yet settled:
    /// [SOL, USDC, ZIRAN] (step 4c-ii-a).
    pub keeper_committed: [u64; 3],
    pub indexer_committed: [u64; 3],
    /// Stake requirements (step 4c-ii-b): last refresh day, the asset value used,
    /// and what was pushed to the registries.
    pub last_stake_refresh_day: i64,
    pub protocol_assets_micro_usdc: u64,
    pub keeper_required_stake: u64,
    pub indexer_required_stake: u64,
    pub authority_bump: u8,
    pub pending_sol_bump: u8,
    pub bump: u8,
    /// Governed settings (step 4d-i-b), changed only by ziran-governance applying a
    /// passed proposal (`set_governed_param`). Stake variable rates in bps of protocol
    /// assets (used by the next daily stake refresh); uptime thresholds in bps (used by
    /// the next roll call).
    pub keeper_stake_rate_bps: u16,
    pub indexer_stake_rate_bps: u16,
    pub keeper_uptime_bps: u32,
    pub indexer_uptime_bps: u32,
    /// Terminal state (step 4d-ii-b): when ziran-mining's wind-down began (0 =
    /// running); which pools' protocol LP is out (bits); whether burn-to-claim is open;
    /// public running totals.
    pub wound_down_at: i64,
    pub lp_withdrawn: u8,
    pub claims_open: bool,
    pub protocol_ziran_burned: u64,
    pub ziran_burned_by_claims: u64,
    pub sol_claimed: u64,
    pub usdc_claimed: u64,
    /// The Eternal Journey (step 4e-i): when it began (0 = still Genesis), and how many
    /// of its chapters have ended (each allows one chapter burn, 4e-ii).
    pub eternal_journey_at: i64,
    pub chapters_ended: u32,
    /// Chapter burns (step 4e-ii): the vault, how many chapter ends have been burned,
    /// ZIRAN earmarked for the pools (paired by `pair_liquidity`), and public totals.
    pub burn_vault: Pubkey,
    pub chapters_burned: u32,
    pub ej_ziran_for_pools: u64,
    pub ziran_to_burn_vault: u64,
    pub ziran_burned_chapters: u64,
    /// Governed (decision 17C): lamports refunded to a keeper per counted transaction
    /// of protocol work, out of the keepers' daily SOL (first, up to all of it - 32C).
    pub keeper_refund_lamports: u64,
}

#[event]
pub struct ChapterBurned {
    pub chapter_end: u32,
    pub burned: u64,
    pub returned_to_pools: u64,
}

#[event]
pub struct ClaimsOpened {
    pub sol_lamports: u64,
    pub usdc_units: u64,
    pub ziran_supply: u64,
}

#[event]
pub struct Claimed {
    pub user: Pubkey,
    pub ziran_burned: u64,
    pub sol_lamports: u64,
    pub usdc_units: u64,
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

    /// The ZIRAN waiting room: must be ziran-mining's `[b"treasury_ziran"]` PDA and must
    /// already belong to this program's authority (decision Q).
    #[account(seeds = [TREASURY_ZIRAN_SEED], bump, seeds::program = ZIRAN_MINING_ID, token::authority = authority)]
    pub ziran_account: Box<Account<'info, TokenAccount>>,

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
    #[account(address = treasury.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    #[account(address = treasury.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(address = NATIVE_MINT)]
    pub native_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = payer, seeds = [KEEPER_POOL_SEED, native_mint.key().as_ref()], bump, token::mint = native_mint, token::authority = authority)]
    pub keeper_pool_sol: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [KEEPER_POOL_SEED, usdc_mint.key().as_ref()], bump, token::mint = usdc_mint, token::authority = authority)]
    pub keeper_pool_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [KEEPER_POOL_SEED, ziran_mint.key().as_ref()], bump, token::mint = ziran_mint, token::authority = authority)]
    pub keeper_pool_ziran: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [INDEXER_POOL_SEED, native_mint.key().as_ref()], bump, token::mint = native_mint, token::authority = authority)]
    pub indexer_pool_sol: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [INDEXER_POOL_SEED, usdc_mint.key().as_ref()], bump, token::mint = usdc_mint, token::authority = authority)]
    pub indexer_pool_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [INDEXER_POOL_SEED, ziran_mint.key().as_ref()], bump, token::mint = ziran_mint, token::authority = authority)]
    pub indexer_pool_ziran: Box<Account<'info, TokenAccount>>,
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
    #[account(address = treasury.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    #[account(address = treasury.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(address = NATIVE_MINT)]
    pub native_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = payer, seeds = [USDC_QUEUE_USDC_SEED], bump, token::mint = usdc_mint, token::authority = authority)]
    pub usdc_queue_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [PAIRING_SOL_SEED], bump, token::mint = native_mint, token::authority = authority)]
    pub pairing_sol: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [USDC_QUEUE_SOL_SEED], bump, token::mint = native_mint, token::authority = authority)]
    pub usdc_queue_sol: Box<Account<'info, TokenAccount>>,
    #[account(init, payer = payer, seeds = [USDC_QUEUE_ZIRAN_SEED], bump, token::mint = ziran_mint, token::authority = authority)]
    pub usdc_queue_ziran: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RecordSettlement<'info> {
    /// ziran-mining's notifier PDA - only ziran-mining can produce this signature.
    #[account(seeds = [MINING_NOTIFIER_SEED], bump, seeds::program = ZIRAN_MINING_ID)]
    pub notifier: Signer<'info>,
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
}

#[derive(Accounts)]
pub struct InitializeDepositFloat<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(init, payer = payer, space = float::FloatBook::SPACE, seeds = [float::FLOAT_BOOK_SEED], bump)]
    pub float_book: Box<Account<'info, float::FloatBook>>,
    /// CHECK: the float's address (a plain SOL account; nothing is created here).
    #[account(seeds = [float::DEPOSIT_FLOAT_SEED], bump)]
    pub deposit_float: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct ReimburseDeposit<'info> {
    /// ziran-mining's notifier PDA - only ziran-mining can produce this signature.
    #[account(seeds = [MINING_NOTIFIER_SEED], bump, seeds::program = ZIRAN_MINING_ID)]
    pub notifier: Signer<'info>,
    #[account(mut, seeds = [float::DEPOSIT_FLOAT_SEED], bump = float_book.float_bump)]
    pub deposit_float: SystemAccount<'info>,
    #[account(mut, seeds = [float::FLOAT_BOOK_SEED], bump = float_book.bump)]
    pub float_book: Box<Account<'info, float::FloatBook>>,
    /// CHECK: whoever paid the record's rent in this instruction (ziran-mining passes its payer).
    #[account(mut)]
    pub recipient: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RecordFloatShortfall<'info> {
    #[account(seeds = [MINING_NOTIFIER_SEED], bump, seeds::program = ZIRAN_MINING_ID)]
    pub notifier: Signer<'info>,
    #[account(mut, seeds = [float::FLOAT_BOOK_SEED], bump = float_book.bump)]
    pub float_book: Box<Account<'info, float::FloatBook>>,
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
    #[account(mut, address = treasury.usdc_queue_ziran)]
    pub usdc_queue_ziran: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.ziran_account)]
    pub waiting_room: Box<Account<'info, TokenAccount>>,

    /// CHECK: ziran-amm validates its config.
    pub amm_config: UncheckedAccount<'info>,
    /// The protocol's ZIRAN/SOL pool (checked by seeds under ziran-amm's ID).
    #[account(mut, seeds = [ziran_amm::POOL_SEED, NATIVE_MINT.as_ref()], bump = sol_pool.bump, seeds::program = ziran_amm::ID)]
    pub sol_pool: Box<Account<'info, ziran_amm::Pool>>,
    /// CHECK: the ZIRAN/SOL pool's price log (LLLLLLLL), pinned by seeds; it may not exist
    /// yet (no readings taken), which the guard reads as empty.
    #[account(seeds = [prices::PRICE_LOG_SEED, sol_pool.key().as_ref()], bump)]
    pub sol_price_log: UncheckedAccount<'info>,
    /// The deposit float (MMMMMMMM): topped up before pairing.
    #[account(mut, seeds = [float::DEPOSIT_FLOAT_SEED], bump = float_book.float_bump)]
    pub deposit_float: SystemAccount<'info>,
    #[account(mut, seeds = [float::FLOAT_BOOK_SEED], bump = float_book.bump)]
    pub float_book: Box<Account<'info, float::FloatBook>>,
    /// CHECK: validated by ziran-amm (address = pool.ziran_vault).
    #[account(mut)]
    pub ziran_vault: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm.
    #[account(mut)]
    pub quote_vault: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm.
    #[account(mut)]
    pub lp_mint: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm (the protocol's LP account).
    #[account(mut)]
    pub protocol_lp: UncheckedAccount<'info>,

    pub amm_program: Program<'info, ZiranAmm>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct BeginUsdcConversion<'info> {
    /// Whoever runs the conversion (normally a keeper with a Jupiter route).
    pub converter: Signer<'info>,
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA; signs the loan.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, address = treasury.usdc_queue_sol)]
    pub usdc_queue_sol: Box<Account<'info, TokenAccount>>,
    /// The converter's wrapped-SOL account, receiving the loan.
    #[account(mut, token::mint = NATIVE_MINT, token::authority = converter)]
    pub converter_sol: Box<Account<'info, TokenAccount>>,
    /// CHECK: Pyth's sponsored SOL/USD price account - pinned address and owner;
    /// the data is checked in pyth::read_sol_usd.
    #[account(address = pyth::SOL_USD_PRICE_ACCOUNT, owner = pyth::PYTH_RECEIVER_ID)]
    pub pyth_sol_usd: UncheckedAccount<'info>,
    /// CHECK: the instructions sysvar (address-checked).
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
    /// ziran-amm's config, read for the emergency pause.
    #[account(seeds = [ziran_amm::CONFIG_SEED], bump = amm_config.bump, seeds::program = ziran_amm::ID)]
    pub amm_config: Box<Account<'info, ziran_amm::AmmConfig>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct FinishUsdcConversion<'info> {
    pub converter: Signer<'info>,
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    #[account(mut, token::authority = converter)]
    pub converter_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.usdc_queue_usdc)]
    pub usdc_queue_usdc: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct ObservePrice<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// One of the protocol's two pools: ZIRAN/SOL or ZIRAN/USDC (seeds under ziran-amm).
    #[account(
        seeds = [ziran_amm::POOL_SEED, pool.quote_mint.as_ref()], bump = pool.bump, seeds::program = ziran_amm::ID,
        constraint = pool.quote_mint == NATIVE_MINT || pool.quote_mint == treasury.usdc_mint @ TreasuryError::NotProtocolPool
    )]
    pub pool: Box<Account<'info, ziran_amm::Pool>>,
    #[account(init_if_needed, payer = payer, space = prices::PriceLog::SPACE, seeds = [prices::PRICE_LOG_SEED, pool.key().as_ref()], bump)]
    pub price_log: Box<Account<'info, prices::PriceLog>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct PairUsdcLiquidity<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA; signs the deposit.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, address = treasury.usdc_queue_usdc)]
    pub usdc_queue_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.usdc_queue_ziran)]
    pub usdc_queue_ziran: Box<Account<'info, TokenAccount>>,
    /// CHECK: ziran-amm validates its config.
    pub amm_config: UncheckedAccount<'info>,
    /// The protocol's ZIRAN/USDC pool (seeds under ziran-amm, with the treasury's USDC mint).
    #[account(mut, seeds = [ziran_amm::POOL_SEED, treasury.usdc_mint.as_ref()], bump = usdc_pool.bump, seeds::program = ziran_amm::ID)]
    pub usdc_pool: Box<Account<'info, ziran_amm::Pool>>,
    /// CHECK: the ZIRAN/USDC pool's price log (LLLLLLLL), pinned by seeds; may not exist yet.
    #[account(seeds = [prices::PRICE_LOG_SEED, usdc_pool.key().as_ref()], bump)]
    pub usdc_price_log: UncheckedAccount<'info>,
    /// The ZIRAN/SOL pool, read for its time-weighted price when ZIRAN/USDC opens.
    #[account(seeds = [ziran_amm::POOL_SEED, NATIVE_MINT.as_ref()], bump = sol_pool.bump, seeds::program = ziran_amm::ID)]
    pub sol_pool: Box<Account<'info, ziran_amm::Pool>>,
    /// CHECK: the ZIRAN/SOL pool's price log, pinned by seeds; the opening price comes
    /// from it (39A). May not exist yet (then the opening waits).
    #[account(seeds = [prices::PRICE_LOG_SEED, sol_pool.key().as_ref()], bump)]
    pub sol_price_log: UncheckedAccount<'info>,
    /// CHECK: Pyth's sponsored SOL/USD price account (pinned address and owner).
    #[account(address = pyth::SOL_USD_PRICE_ACCOUNT, owner = pyth::PYTH_RECEIVER_ID)]
    pub pyth_sol_usd: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm.
    #[account(mut)]
    pub ziran_vault: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm.
    #[account(mut)]
    pub quote_vault: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm.
    #[account(mut)]
    pub lp_mint: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm.
    #[account(mut)]
    pub protocol_lp: UncheckedAccount<'info>,
    pub amm_program: Program<'info, ZiranAmm>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
#[instruction(role: u8, day: i64)]
pub struct OpenPayoutDay<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    #[account(init, payer = payer, space = 8 + PayoutDay::INIT_SPACE, seeds = [PAYOUT_DAY_SEED, role.to_le_bytes().as_ref(), day.to_le_bytes().as_ref()], bump)]
    pub payout_day: Box<Account<'info, PayoutDay>>,
    #[account(seeds = [role_pool_seed(role), NATIVE_MINT.as_ref()], bump)]
    pub pool_sol: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [role_pool_seed(role), treasury.usdc_mint.as_ref()], bump)]
    pub pool_usdc: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [role_pool_seed(role), treasury.ziran_mint.as_ref()], bump)]
    pub pool_ziran: Box<Account<'info, TokenAccount>>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(role: u8, day: i64)]
pub struct RollCall<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    /// For the governed uptime thresholds (step 4d-i-b).
    #[account(seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    #[account(mut, seeds = [PAYOUT_DAY_SEED, role.to_le_bytes().as_ref(), day.to_le_bytes().as_ref()], bump = payout_day.bump)]
    pub payout_day: Box<Account<'info, PayoutDay>>,
    /// CHECK: the operator's signing key (only its address is used).
    pub operator_authority: UncheckedAccount<'info>,
    /// CHECK: the operator's registration in ziran-keeper or ziran-indexer; its PDA,
    /// owner and contents are checked in `operator_state`.
    pub operator: UncheckedAccount<'info>,
    #[account(init, payer = payer, space = 8 + PayoutEntry::INIT_SPACE, seeds = [PAYOUT_ENTRY_SEED, payout_day.key().as_ref(), operator_authority.key().as_ref()], bump)]
    pub entry: Box<Account<'info, PayoutEntry>>,
    /// CHECK: the keeper's work tally in ziran-mining (decision 17A) - pinned to its
    /// address, so nobody can swap in another; it may not exist (then nothing was
    /// tallied), and for an indexer it is not read.
    #[account(seeds = [payouts::WORK_SEED, operator_authority.key().as_ref()], bump, seeds::program = ZIRAN_MINING_ID)]
    pub work: UncheckedAccount<'info>,
    /// CHECK: the keeper's chore tally here (32B) - pinned to its address the same way;
    /// it may not exist, and for an indexer it is not read.
    #[account(seeds = [CHORES_SEED, operator_authority.key().as_ref()], bump)]
    pub chores: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OpenChoreTally<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    /// CHECK: the keeper's registration in ziran-keeper; checked in `operator_state`.
    pub keeper_operator: UncheckedAccount<'info>,
    #[account(init, payer = keeper, space = 8 + ChoreTally::INIT_SPACE, seeds = [CHORES_SEED, keeper.key().as_ref()], bump)]
    pub tally: Account<'info, ChoreTally>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct CloseChoreTally<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    /// CHECK: the keeper's registration in ziran-keeper (checked in `operator_state`); it
    /// may no longer exist. If it does, it must not be active.
    pub keeper_operator: UncheckedAccount<'info>,
    #[account(mut, close = keeper, seeds = [CHORES_SEED, keeper.key().as_ref()], bump = tally.bump)]
    pub tally: Account<'info, ChoreTally>,
}

#[derive(Accounts)]
pub struct CountChore<'info> {
    pub keeper: Signer<'info>,
    #[account(mut, seeds = [CHORES_SEED, keeper.key().as_ref()], bump = tally.bump)]
    pub tally: Account<'info, ChoreTally>,
    /// CHECK: the instructions sysvar (address-checked).
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
#[instruction(role: u8, day: i64)]
pub struct PayOperator<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA; signs the payouts.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [PAYOUT_DAY_SEED, role.to_le_bytes().as_ref(), day.to_le_bytes().as_ref()], bump = payout_day.bump)]
    pub payout_day: Box<Account<'info, PayoutDay>>,
    #[account(mut, close = rent_payer, seeds = [PAYOUT_ENTRY_SEED, payout_day.key().as_ref(), entry.authority.as_ref()], bump = entry.bump)]
    pub entry: Box<Account<'info, PayoutEntry>>,
    /// CHECK: receives the entry's rent refund; must be whoever paid it.
    #[account(mut, address = entry.rent_payer)]
    pub rent_payer: UncheckedAccount<'info>,
    /// CHECK: the operator's registration (checked in `operator_state`; may no
    /// longer exist, in which case nothing is paid).
    pub operator: UncheckedAccount<'info>,
    /// CHECK: the operator's cold key (decision JJJJJ) - owner of the accounts paid
    /// into. Checked in the handler against the registration's `withdraw_authority`.
    pub payee: UncheckedAccount<'info>,
    /// CHECK: the operator's signing key - where a keeper's fee refund goes, as plain
    /// SOL (32A). Pinned to the entry.
    #[account(mut, address = entry.authority)]
    pub signing_key: UncheckedAccount<'info>,
    /// CHECK: the wrapped-SOL account the refund passes through (35A): created, filled
    /// and closed inside this instruction, only when there is a refund to pay.
    #[account(mut, seeds = [UNWRAP_SEED, entry.key().as_ref()], bump)]
    pub unwrap: UncheckedAccount<'info>,
    #[account(mut, seeds = [role_pool_seed(role), NATIVE_MINT.as_ref()], bump)]
    pub pool_sol: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [role_pool_seed(role), treasury.usdc_mint.as_ref()], bump)]
    pub pool_usdc: Box<Account<'info, TokenAccount>>,
    #[account(mut, seeds = [role_pool_seed(role), treasury.ziran_mint.as_ref()], bump)]
    pub pool_ziran: Box<Account<'info, TokenAccount>>,
    #[account(address = NATIVE_MINT)]
    pub native_mint: Box<Account<'info, Mint>>,
    #[account(address = treasury.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(address = treasury.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    /// The cold key's token accounts (created if missing, paid by the cranker).
    #[account(init_if_needed, payer = payer, associated_token::mint = native_mint, associated_token::authority = payee)]
    pub dest_sol: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = payer, associated_token::mint = usdc_mint, associated_token::authority = payee)]
    pub dest_usdc: Box<Account<'info, TokenAccount>>,
    #[account(init_if_needed, payer = payer, associated_token::mint = ziran_mint, associated_token::authority = payee)]
    pub dest_ziran: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(role: u8, day: i64)]
pub struct ClosePayoutDay<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    #[account(mut, close = opener, seeds = [PAYOUT_DAY_SEED, role.to_le_bytes().as_ref(), day.to_le_bytes().as_ref()], bump = payout_day.bump)]
    pub payout_day: Box<Account<'info, PayoutDay>>,
    /// CHECK: receives the day's rent refund; must be whoever opened it.
    #[account(mut, address = payout_day.opener)]
    pub opener: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct InitializeBurnVault<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(address = treasury.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    #[account(init, payer = payer, seeds = [BURN_VAULT_SEED], bump, token::mint = ziran_mint, token::authority = authority)]
    pub burn_vault: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct RouteEternalZiran<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, address = treasury.ziran_account)]
    pub waiting_room: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.burn_vault)]
    pub burn_vault: Box<Account<'info, TokenAccount>>,
    #[account(address = treasury.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct TellAmmEternal<'info> {
    #[account(seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA (signs the call to ziran-amm).
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// CHECK: ziran-amm's config; ziran-amm checks it.
    #[account(mut)]
    pub amm_config: UncheckedAccount<'info>,
    pub amm_program: Program<'info, ZiranAmm>,
}

#[derive(Accounts)]
pub struct BurnChapter<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, address = treasury.burn_vault)]
    pub burn_vault: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.ziran_account)]
    pub waiting_room: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct WithdrawProtocolLp<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA; the protocol's depositor in ziran-amm.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, seeds = [ziran_amm::POOL_SEED, pool.quote_mint.as_ref()], bump = pool.bump, seeds::program = ziran_amm::ID)]
    pub pool: Box<Account<'info, ziran_amm::Pool>>,
    /// CHECK: validated by ziran-amm (the pool's vault).
    #[account(mut)]
    pub ziran_vault: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm (the pool's vault).
    #[account(mut)]
    pub quote_vault: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm (the pool's LP mint).
    #[account(mut)]
    pub lp_mint: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-amm (the pool's protocol LP account).
    #[account(mut)]
    pub protocol_lp: UncheckedAccount<'info>,
    /// The waiting room: the LP's ZIRAN lands here, to be burned by `sweep`.
    #[account(mut, address = treasury.ziran_account)]
    pub waiting_room: Box<Account<'info, TokenAccount>>,
    /// The reserve for this pool's quote token.
    #[account(mut, address = if pool.quote_mint == NATIVE_MINT { treasury.sol_reserve } else { treasury.usdc_reserve })]
    pub quote_reserve: Box<Account<'info, TokenAccount>>,
    pub amm_program: Program<'info, ZiranAmm>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Sweep<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA; owns every account swept.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    /// Any token account the treasury's authority owns.
    #[account(mut, token::authority = authority)]
    pub source: Box<Account<'info, TokenAccount>>,
    /// The SOL claim vault.
    #[account(mut, seeds = [PENDING_SOL_SEED], bump = treasury.pending_sol_bump)]
    pub pending_sol: SystemAccount<'info>,
    /// The USDC claim vault.
    #[account(mut, address = treasury.usdc_reserve)]
    pub usdc_reserve: Box<Account<'info, TokenAccount>>,
    #[account(mut, address = treasury.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    pub token_program: Program<'info, Token>,
}

/// Every treasury account `sweep` must have emptied (checked by address; a closed
/// wrapped-SOL account counts as empty).
#[derive(Accounts)]
pub struct OpenClaims<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    #[account(address = treasury.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    #[account(seeds = [PENDING_SOL_SEED], bump = treasury.pending_sol_bump)]
    pub pending_sol: SystemAccount<'info>,
    #[account(address = treasury.usdc_reserve)]
    pub usdc_reserve: Box<Account<'info, TokenAccount>>,
    /// CHECK: address-checked; must be empty.
    #[account(address = treasury.ziran_account)]
    pub waiting_room: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be empty.
    #[account(address = treasury.usdc_queue_ziran)]
    pub usdc_queue_ziran: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be empty.
    #[account(seeds = [KEEPER_POOL_SEED, treasury.ziran_mint.as_ref()], bump)]
    pub keeper_pool_ziran: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be empty.
    #[account(seeds = [INDEXER_POOL_SEED, treasury.ziran_mint.as_ref()], bump)]
    pub indexer_pool_ziran: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be closed or empty.
    #[account(address = treasury.sol_reserve)]
    pub sol_reserve: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be closed or empty.
    #[account(address = treasury.pairing_sol)]
    pub pairing_sol: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be closed or empty.
    #[account(address = treasury.usdc_queue_sol)]
    pub usdc_queue_sol: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be closed or empty.
    #[account(seeds = [KEEPER_POOL_SEED, NATIVE_MINT.as_ref()], bump)]
    pub keeper_pool_sol: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be closed or empty.
    #[account(seeds = [INDEXER_POOL_SEED, NATIVE_MINT.as_ref()], bump)]
    pub indexer_pool_sol: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be empty.
    #[account(address = treasury.usdc_queue_usdc)]
    pub usdc_queue_usdc: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be empty.
    #[account(seeds = [KEEPER_POOL_SEED, treasury.usdc_mint.as_ref()], bump)]
    pub keeper_pool_usdc: UncheckedAccount<'info>,
    /// CHECK: address-checked; must be empty.
    #[account(seeds = [INDEXER_POOL_SEED, treasury.usdc_mint.as_ref()], bump)]
    pub indexer_pool_usdc: UncheckedAccount<'info>,
    /// The chapter burn vault (4e-ii) - or, if it was never created, any empty
    /// account at the default address (the system program).
    /// CHECK: address-checked; must be empty.
    #[account(address = treasury.burn_vault)]
    pub burn_vault: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct BurnToClaim<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA; signs the USDC payout.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(mut, token::mint = ziran_mint, token::authority = user)]
    pub user_ziran: Box<Account<'info, TokenAccount>>,
    /// The user's USDC account (created if missing, paid by the user).
    #[account(init_if_needed, payer = user, associated_token::mint = usdc_mint, associated_token::authority = user)]
    pub user_usdc: Box<Account<'info, TokenAccount>>,
    #[account(address = treasury.usdc_mint)]
    pub usdc_mint: Box<Account<'info, Mint>>,
    #[account(mut, address = treasury.ziran_mint)]
    pub ziran_mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [PENDING_SOL_SEED], bump = treasury.pending_sol_bump)]
    pub pending_sol: SystemAccount<'info>,
    #[account(mut, address = treasury.usdc_reserve)]
    pub usdc_reserve: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct SetGovernedParam<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// ziran-governance's signer PDA - nobody else can produce this signature. (The
    /// treasury never depends on ziran-governance; the id and seed are the ones ziran-amm
    /// hardcodes for `set_fee`.)
    #[account(seeds = [ziran_amm::GOVERNANCE_AUTHORITY_SEED], bump, seeds::program = ziran_amm::ZIRAN_GOVERNANCE_ID)]
    pub governance_authority: Signer<'info>,
}

#[derive(Accounts)]
pub struct RefreshStakeRequirements<'info> {
    #[account(mut, seeds = [TREASURY_SEED], bump = treasury.bump)]
    pub treasury: Box<Account<'info, Treasury>>,
    /// CHECK: the treasury's authority PDA; signs the requirement updates.
    #[account(seeds = [AUTHORITY_SEED], bump = treasury.authority_bump)]
    pub authority: UncheckedAccount<'info>,
    #[account(address = treasury.sol_reserve)]
    pub sol_reserve: Box<Account<'info, TokenAccount>>,
    #[account(address = treasury.usdc_reserve)]
    pub usdc_reserve: Box<Account<'info, TokenAccount>>,
    #[account(seeds = [ziran_amm::POOL_SEED, NATIVE_MINT.as_ref()], bump = sol_pool.bump, seeds::program = ziran_amm::ID)]
    pub sol_pool: Box<Account<'info, ziran_amm::Pool>>,
    #[account(seeds = [ziran_amm::POOL_SEED, treasury.usdc_mint.as_ref()], bump = usdc_pool.bump, seeds::program = ziran_amm::ID)]
    pub usdc_pool: Box<Account<'info, ziran_amm::Pool>>,
    #[account(address = sol_pool.protocol_lp)]
    pub sol_protocol_lp: Box<Account<'info, TokenAccount>>,
    #[account(address = usdc_pool.protocol_lp)]
    pub usdc_protocol_lp: Box<Account<'info, TokenAccount>>,
    /// CHECK: the two pools' price logs (39E), pinned by seeds; may not exist yet.
    #[account(seeds = [prices::PRICE_LOG_SEED, sol_pool.key().as_ref()], bump)]
    pub sol_price_log: UncheckedAccount<'info>,
    /// CHECK: as above.
    #[account(seeds = [prices::PRICE_LOG_SEED, usdc_pool.key().as_ref()], bump)]
    pub usdc_price_log: UncheckedAccount<'info>,
    /// CHECK: Pyth's sponsored SOL/USD price account (pinned address and owner).
    #[account(address = pyth::SOL_USD_PRICE_ACCOUNT, owner = pyth::PYTH_RECEIVER_ID)]
    pub pyth_sol_usd: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-keeper (registry PDA).
    #[account(mut)]
    pub keeper_registry: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-indexer (registry PDA).
    #[account(mut)]
    pub indexer_registry: UncheckedAccount<'info>,
    pub keeper_program: Program<'info, ziran_keeper::program::ZiranKeeper>,
    pub indexer_program: Program<'info, ziran_indexer::program::ZiranIndexer>,
}

#[error_code]
pub enum TreasuryError {
    #[msg("Not the USDC mint")]
    NotUsdc,
    #[msg("Not a governed operator setting")]
    UnknownGovernedParam,
    #[msg("The terminal state has not begun (7 days after the wind-down)")]
    NotTerminal,
    #[msg("Operator payouts ended with the terminal state")]
    TerminalState,
    #[msg("Take the protocol's LP out of both pools first")]
    LpNotWithdrawn,
    #[msg("Not every treasury account has been swept yet")]
    NotAllSwept,
    #[msg("ZIRAN minting must end first (ziran-mining's retire_mint_authority)")]
    MintingNotEnded,
    #[msg("Burn-to-claim is not open yet")]
    ClaimsNotOpen,
    #[msg("Nothing to claim for that amount")]
    NothingToClaim,
    #[msg("Not a SOL, USDC or ZIRAN account")]
    UnknownMint,
    #[msg("Only in the Eternal Journey")]
    NotEternalJourney,
    #[msg("No new ZIRAN to route")]
    NothingToRoute,
    #[msg("No chapter has ended since the last burn")]
    NoChapterToBurn,
    #[msg("Value is outside the setting's fixed bounds")]
    GovernedParamOutOfBounds,
    #[msg("No window has settled since the last pairing")]
    NoNewSettlement,
    #[msg("The pool's price is more than 5% off its time-weighted average; try again later")]
    PriceDeviates,
    #[msg("Math overflow")]
    Overflow,
    #[msg("A USDC conversion is already in progress in this transaction")]
    ConversionActive,
    #[msg("No USDC conversion in progress (or a different caller)")]
    NoConversion,
    #[msg("Nothing queued to convert (or amount too large)")]
    NothingToConvert,
    #[msg("finish_usdc_conversion must come later in the same transaction")]
    FinishMissing,
    #[msg("Pyth's SOL/USD price is missing, stale, unverified or too uncertain")]
    PriceRefused,
    #[msg("Nothing queued to pair")]
    NothingToPair,
    #[msg("The ZIRAN/SOL pool must be open and observed before ZIRAN/USDC can open")]
    SolPoolNotReady,
    #[msg("Role must be 0 (keepers) or 1 (indexers)")]
    BadRole,
    #[msg("Only the payout day that just ended can be opened")]
    NotPayoutDay,
    #[msg("This payout day's roll call is over")]
    RollCallOver,
    #[msg("Not during this payout day's roll call")]
    NotRollCall,
    #[msg("The roll call isn't over yet")]
    RollCallNotOver,
    #[msg("Operator isn't active or didn't meet its uptime threshold")]
    NotEligible,
    #[msg("Operator wasn't present for any of the day's periods")]
    NotPresent,
    #[msg("Some of this day's payouts are still pending")]
    PayoutsPending,
    #[msg("The protocol is paused (keepers' emergency pause)")]
    Paused,
    #[msg("Stake requirements were already refreshed today")]
    AlreadyRefreshed,
    #[msg("Stake has been below the requirement for longer than the 14-day grace")]
    StakeGraceExpired,
    #[msg("Operator pay goes only to the operator's cold (withdraw) key")]
    WrongPayee,
    #[msg("A price reading was taken less than the minimum interval ago")]
    TooSoon,
    #[msg("Not one of the protocol's two pools")]
    NotProtocolPool,
    #[msg("The deposit float can't cover this and keep its reserve")]
    FloatShort,
    #[msg("This keeper is still seasoning: it is paid once it is on the duty list")]
    NotSeasoned,
    #[msg("Still an active keeper: its chore tally stays open")]
    StillAKeeper,
    #[msg("A chore count needs a chore in the same transaction")]
    NoChoreToCount,
    #[msg("One count per transaction")]
    ChoreCountedTwice,
    #[msg("The pool's price log has no reading old enough yet (about 30 minutes): this waits")]
    NoSettledPrice,
    #[msg("Not this operator's registration")]
    WrongOperator,
    #[msg("A conversion takes the whole queue or at least 0.1 SOL")]
    ConversionTooSmall,
    #[msg("The pool isn't open: nothing to read")]
    PoolNotOpen,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_pools_and_the_treasury_name_the_same_practice_exchange() {
        // 39F: both hold its address (ziran-amm can't depend on the exchange crate).
        assert_eq!(ziran_amm::PRACTICE_EXCHANGE_ID, PRACTICE_EXCHANGE_ID);
    }

    #[test]
    fn usdc_mint_is_circles_mainnet_mint() {
        assert_eq!(USDC_MINT.to_string(), "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
        assert_eq!(NATIVE_MINT.to_string(), "So11111111111111111111111111111111111111112");
    }

    #[test]
    fn mining_id_matches_ziran_mining() {
        assert_eq!(ZIRAN_MINING_ID.to_string(), "Fve1ehBmJbPb3gYt14n7KwrFUPXv8q5oxwf5zr59ZZtE");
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
