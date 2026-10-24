//! False facts are punished (decisions 28C, 36A-36I; dev 2026-10-11) - the lean way:
//! nothing is checked, voted or paid for while every fact is true.
//!
//! The chain can't see whether a transaction exists; that is why keepers vote on facts
//! at all. So a confirmed fact that isn't true - no such transaction, another wallet's,
//! another slot - can only be found false by more keepers than the ones who vouched:
//!
//! - **Anyone** may challenge a confirmed fact while its record stands, putting up a
//!   bond (`challenge_fact`; 36A, 36B). In practice: an honest keeper that was drawn for
//!   the window and looked the transaction up, or an indexer that never saw it (36I).
//! - **The jury** is every seasoned keeper on the duty list except the keepers who
//!   vouched for the fact (36D). Each looks the one transaction up and, if the record
//!   is false, says so (`vote_challenge`).
//! - **At 2/3 of the jury** the challenge is upheld: the bond goes back, and every
//!   keeper that vouched loses its whole stake and is barred for good
//!   (`slash_false_voucher`, one keeper a call; 36E, 36F). No bounty (36G).
//! - **Not upheld in time** (the window it was opened in and the two after): the bond
//!   is forfeit to the treasury's pending SOL and nothing happens to anyone.
//!
//! Nothing is undone (36E): the fact stays counted and its reward stays paid. And
//! nothing waits (36C): windows settle exactly as before. What does change is that a
//! fact's record can't be closed until one window's length after its window ended
//! (`facts_closable`), so the evidence can't be cleared away before anyone can point
//! at it.

use anchor_lang::prelude::*;
use anchor_lang::system_program;
use ziran_keeper::program::ZiranKeeper;

use crate::constants::{CHALLENGE_BOND_LAMPORTS, CHALLENGE_OPEN_WINDOWS, FACT_CHALLENGE_SECS, MAX_FACT_VOTES, MIN_JURY};
use crate::errors::MiningError;
use crate::instructions::indexer_conduct::two_thirds;
use crate::instructions::slash_double_report::SLASHER_SEED;
use crate::keepers::require_seasoned_keeper;
use crate::state::{Challenge, JuryVote, MiningFact, ProtocolConfig};

pub const CHALLENGE_SEED: &[u8] = b"challenge";
pub const JURY_VOTE_SEED: &[u8] = b"jury_vote";

/// A window's fact records may be closed only once this long has passed since the
/// window's scheduled end: the time anyone has to challenge one.
pub fn facts_closable(now: i64, window_closes_at: i64) -> bool {
    now >= window_closes_at.saturating_add(FACT_CHALLENGE_SECS)
}

/// How many keepers judge a challenge: the seasoned keepers on the duty list, less the
/// keepers who vouched for the fact and are still on it (they don't judge their own vote).
pub fn jury_size(seasoned: u32, vouchers: usize) -> u32 {
    seasoned.saturating_sub(vouchers as u32)
}

impl Challenge {
    pub fn vouchers(&self) -> &[Pubkey] {
        &self.vouchers[..self.vouchers_len as usize]
    }
    /// Not upheld in time: opened more than CHALLENGE_OPEN_WINDOWS windows ago.
    /// 39L: or JUDGING_MAX_SECS after it was opened, whichever comes first - no
    /// windows open during a pause or after a wind-down, so a window count alone could
    /// leave it open for good.
    pub fn lapsed(&self, newest_window: u64, now: i64) -> bool {
        !self.upheld
            && (newest_window > self.opened_in_window.saturating_add(CHALLENGE_OPEN_WINDOWS)
                || now >= self.opened_at.saturating_add(crate::constants::JUDGING_MAX_SECS))
    }
    /// Every keeper that vouched has been dealt with (slashed, or found already gone).
    pub fn all_handled(&self) -> bool {
        self.handled.count_ones() as u8 >= self.vouchers_len
    }
}

// --- opening -----------------------------------------------------------------------

#[derive(Accounts)]
pub struct ChallengeFact<'info> {
    /// Anyone (36A). Pays the record's deposit and the bond; both are in the record
    /// until it is decided.
    #[account(mut)]
    pub challenger: Signer<'info>,

    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    /// The confirmed fact said to be false. (Only this program makes fact records.)
    pub fact: Box<Account<'info, MiningFact>>,

    #[account(seeds = [ziran_keeper::REGISTRY_SEED], bump = keeper_registry.bump, seeds::program = ziran_keeper::ID)]
    pub keeper_registry: Box<Account<'info, ziran_keeper::KeeperRegistry>>,

    /// One challenge per fact.
    #[account(init, payer = challenger, space = 8 + Challenge::INIT_SPACE, seeds = [CHALLENGE_SEED, fact.key().as_ref()], bump)]
    pub challenge: Box<Account<'info, Challenge>>,

    pub system_program: Program<'info, System>,
}

/// Item 14 (36D as meant): how many of the fact's vouchers are still on the duty list.
/// `records` are their registrations, one per voucher in order, each at its address; a
/// registration that no longer exists (the keeper has left) counts as off the list.
/// A voucher that has left can't judge anyway, so only those still on the list come off
/// the jury - otherwise the jury shrank by keepers who weren't in it.
pub fn seasoned_vouchers(vouchers: &[Pubkey], records: &[AccountInfo]) -> Result<usize> {
    require!(records.len() == vouchers.len(), MiningError::VoucherRecordsMismatch);
    let mut n = 0;
    for (voucher, record) in vouchers.iter().zip(records) {
        let (address, _) = Pubkey::find_program_address(&[ziran_keeper::OPERATOR_SEED, voucher.as_ref()], &ziran_keeper::ID);
        require_keys_eq!(record.key(), address, MiningError::VoucherRecordsMismatch);
        if *record.owner != ziran_keeper::ID || record.data_is_empty() {
            continue;
        }
        let data = record.try_borrow_data()?;
        let op = ziran_keeper::KeeperOperator::try_deserialize(&mut &data[..])?;
        if op.is_seasoned() {
            n += 1;
        }
    }
    Ok(n)
}

pub fn challenge_fact_handler<'info>(ctx: Context<'_, '_, 'info, 'info, ChallengeFact<'info>>) -> Result<()> {
    let fact = &ctx.accounts.fact;
    require!(fact.initialized && fact.consensus_finalized, MiningError::FactNotConfirmed);
    let on_list = seasoned_vouchers(&fact.votes, ctx.remaining_accounts)?;
    let jury = jury_size(ctx.accounts.keeper_registry.seasoned_count, on_list);
    // With too few other keepers to judge, a challenge could never be decided (or one
    // keeper alone could take the others' stakes): refused, and no bond is taken.
    require!(jury >= MIN_JURY, MiningError::TooFewToJudge);

    system_program::transfer(
        CpiContext::new(
            ctx.accounts.system_program.to_account_info(),
            system_program::Transfer { from: ctx.accounts.challenger.to_account_info(), to: ctx.accounts.challenge.to_account_info() },
        ),
        CHALLENGE_BOND_LAMPORTS,
    )?;

    let mut vouchers = [Pubkey::default(); MAX_FACT_VOTES];
    vouchers[..fact.votes.len()].copy_from_slice(&fact.votes);
    let c = &mut ctx.accounts.challenge;
    c.fact = fact.key();
    c.challenger = ctx.accounts.challenger.key();
    c.window_index = fact.window_index;
    c.wallet = fact.wallet;
    c.tx_signature = fact.tx_signature;
    c.landing_slot = fact.landing_slot;
    c.opened_in_window = ctx.accounts.config.next_window_index.saturating_sub(1);
    c.opened_at = Clock::get()?.unix_timestamp;
    c.vouchers = vouchers;
    c.vouchers_len = fact.votes.len() as u8;
    c.handled = 0;
    c.jury = jury;
    c.votes = 0;
    c.upheld = false;
    c.bond = CHALLENGE_BOND_LAMPORTS;
    c.bump = ctx.bumps.challenge;
    let config = &mut ctx.accounts.config;
    config.open_challenges = config.open_challenges.saturating_add(1);
    let c = &ctx.accounts.challenge;
    msg!("Fact {} (window {}) challenged by {}: {} keepers vouched, {} judge", c.fact, c.window_index, c.challenger, c.vouchers_len, jury);
    Ok(())
}

// --- judging -----------------------------------------------------------------------

#[derive(Accounts)]
pub struct VoteChallenge<'info> {
    /// A seasoned keeper that didn't vouch for the fact. Pays the small deposit of its
    /// vote's receipt (what stops it voting twice), which it takes back afterwards.
    #[account(mut)]
    pub keeper: Signer<'info>,

    #[account(seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()], bump = keeper_operator.bump, seeds::program = ziran_keeper::ID)]
    pub keeper_operator: Box<Account<'info, ziran_keeper::KeeperOperator>>,
    /// CHECK: this keeper's work record (17A) - pinned to its address. It may not
    /// exist: then this transaction just isn't counted.
    #[account(mut, seeds = [ziran_treasury::payouts::WORK_SEED, keeper.key().as_ref()], bump)]
    pub work: UncheckedAccount<'info>,

    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    #[account(mut, seeds = [CHALLENGE_SEED, challenge.fact.as_ref()], bump = challenge.bump)]
    pub challenge: Box<Account<'info, Challenge>>,

    #[account(init, payer = keeper, space = 8 + JuryVote::INIT_SPACE, seeds = [JURY_VOTE_SEED, challenge.key().as_ref(), keeper.key().as_ref()], bump)]
    pub receipt: Box<Account<'info, JuryVote>>,

    /// CHECK: the challenger, who gets the bond back if this vote decides it.
    #[account(mut, address = challenge.challenger)]
    pub challenger: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn vote_challenge_handler(ctx: Context<VoteChallenge>) -> Result<()> {
    require_seasoned_keeper(&ctx.accounts.keeper_operator)?;
    let keeper = ctx.accounts.keeper.key();
    let newest = ctx.accounts.config.next_window_index.saturating_sub(1);
    let c = &mut ctx.accounts.challenge;
    require!(!c.upheld, MiningError::ChallengeSettled);
    require!(!c.lapsed(newest, Clock::get()?.unix_timestamp), MiningError::ChallengeLapsed);
    require!(!c.vouchers().contains(&keeper), MiningError::VouchedForIt);
    c.votes = c.votes.checked_add(1).ok_or(MiningError::Overflow)?;

    let r = &mut ctx.accounts.receipt;
    r.challenge = c.key();
    r.keeper = keeper;
    r.bump = ctx.bumps.receipt;

    if two_thirds(c.votes as usize, c.jury as usize) {
        c.upheld = true;
        let bond = c.bond;
        c.bond = 0;
        c.sub_lamports(bond)?;
        ctx.accounts.challenger.add_lamports(bond)?;
        msg!("Challenge upheld: {} of {} keepers found fact {} false; the bond is returned", c.votes, c.jury, c.fact);
    }
    Ok(())
}

// --- the punishment ----------------------------------------------------------------

/// Permissionless, once a challenge is upheld: takes the whole stake of one keeper
/// that vouched for the false fact and bars it for good - the same end as for
/// double-reporting. A keeper already gone (its stake withdrawn before this, or
/// slashed for something else) is marked as dealt with.
#[derive(Accounts)]
pub struct SlashFalseVoucher<'info> {
    #[account(mut, seeds = [CHALLENGE_SEED, challenge.fact.as_ref()], bump = challenge.bump)]
    pub challenge: Box<Account<'info, Challenge>>,

    /// CHECK: the keeper that vouched; checked against the challenge's list.
    pub keeper: UncheckedAccount<'info>,
    /// CHECK: its registration, pinned to its address. It may no longer exist.
    #[account(mut, seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()], bump, seeds::program = ziran_keeper::ID)]
    pub keeper_operator: UncheckedAccount<'info>,

    /// CHECK: validated by ziran-keeper's `slash`.
    #[account(mut)]
    pub keeper_registry: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-keeper's `slash`.
    #[account(mut)]
    pub keeper_list: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-keeper's `slash` (the keeper last in the list, if needed).
    #[account(mut)]
    pub moved_operator: Option<UncheckedAccount<'info>>,
    /// CHECK: this program's PDA that signs the slash.
    #[account(seeds = [SLASHER_SEED], bump)]
    pub slasher: UncheckedAccount<'info>,
    #[account(mut, seeds = [ziran_treasury::PENDING_SOL_SEED], bump, seeds::program = ziran_treasury::ID)]
    pub pending_sol: SystemAccount<'info>,

    pub ziran_keeper_program: Program<'info, ZiranKeeper>,
}

pub fn slash_false_voucher_handler(ctx: Context<SlashFalseVoucher>) -> Result<()> {
    let keeper = ctx.accounts.keeper.key();
    let c = &mut ctx.accounts.challenge;
    require!(c.upheld, MiningError::ChallengeNotUpheld);
    let at = c.vouchers().iter().position(|k| *k == keeper).ok_or(MiningError::DidNotVouch)?;
    require!(c.handled & (1 << at) == 0, MiningError::AlreadyHandled);
    c.handled |= 1 << at;

    let info = ctx.accounts.keeper_operator.to_account_info();
    let standing = if *info.owner == ziran_keeper::ID {
        let data = info.try_borrow_data()?;
        ziran_keeper::KeeperOperator::try_deserialize(&mut &data[..]).ok().map(|o| o.status)
    } else {
        None
    };
    match standing {
        Some(status) if status != ziran_keeper::KeeperStatus::Slashed => {
            let seeds: &[&[u8]] = &[SLASHER_SEED, &[ctx.bumps.slasher]];
            ziran_keeper::cpi::slash(CpiContext::new_with_signer(
                ctx.accounts.ziran_keeper_program.to_account_info(),
                ziran_keeper::cpi::accounts::Slash {
                    slasher: ctx.accounts.slasher.to_account_info(),
                    registry: ctx.accounts.keeper_registry.to_account_info(),
                    keeper_list: ctx.accounts.keeper_list.to_account_info(),
                    operator: info.clone(),
                    moved_operator: ctx.accounts.moved_operator.as_ref().map(|m| m.to_account_info()),
                    pending_sol: ctx.accounts.pending_sol.to_account_info(),
                },
                &[seeds],
            ))?;
            msg!("Keeper {} slashed for vouching for false fact {} (window {})", keeper, c.fact, c.window_index);
        }
        _ => msg!("Keeper {} vouched for false fact {} but has no stake left to take", keeper, c.fact),
    }
    Ok(())
}

// --- closing -----------------------------------------------------------------------

/// Permissionless: closes a challenge that is finished, returning the record's deposit
/// to the challenger. Finished means upheld with every keeper that vouched dealt with,
/// or lapsed - and then the bond goes to the treasury's pending SOL.
#[derive(Accounts)]
pub struct CloseChallenge<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    #[account(mut, close = challenger, has_one = challenger, seeds = [CHALLENGE_SEED, challenge.fact.as_ref()], bump = challenge.bump)]
    pub challenge: Box<Account<'info, Challenge>>,

    /// CHECK: the challenger (checked against the record).
    #[account(mut)]
    pub challenger: UncheckedAccount<'info>,

    #[account(mut, seeds = [ziran_treasury::PENDING_SOL_SEED], bump, seeds::program = ziran_treasury::ID)]
    pub pending_sol: SystemAccount<'info>,
}

pub fn close_challenge_handler(ctx: Context<CloseChallenge>) -> Result<()> {
    let newest = ctx.accounts.config.next_window_index.saturating_sub(1);
    let c = &mut ctx.accounts.challenge;
    if c.upheld {
        require!(c.all_handled(), MiningError::VouchersNotHandled);
    } else {
        require!(c.lapsed(newest, Clock::get()?.unix_timestamp), MiningError::ChallengeStillOpen);
        let bond = c.bond;
        c.bond = 0;
        c.sub_lamports(bond)?;
        ctx.accounts.pending_sol.add_lamports(bond)?;
        msg!("Challenge of fact {} lapsed: the bond of {} lamports goes to the treasury's pending SOL", c.fact, bond);
    }
    let config = &mut ctx.accounts.config;
    config.open_challenges = config.open_challenges.saturating_sub(1);
    Ok(())
}

/// A juror takes back its vote receipt's deposit once the challenge is finished
/// (upheld, lapsed, or already closed).
#[derive(Accounts)]
pub struct CloseJuryVote<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,

    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    #[account(mut, close = keeper, has_one = keeper, has_one = challenge, seeds = [JURY_VOTE_SEED, challenge.key().as_ref(), keeper.key().as_ref()], bump = receipt.bump)]
    pub receipt: Box<Account<'info, JuryVote>>,

    /// CHECK: the challenge the receipt names; it may already be closed.
    pub challenge: UncheckedAccount<'info>,
}

pub fn close_jury_vote_handler(ctx: Context<CloseJuryVote>) -> Result<()> {
    let info = ctx.accounts.challenge.to_account_info();
    if *info.owner == crate::ID && !info.data_is_empty() {
        let data = info.try_borrow_data()?;
        let c = Challenge::try_deserialize(&mut &data[..])?;
        let newest = ctx.accounts.config.next_window_index.saturating_sub(1);
        require!(c.upheld || c.lapsed(newest, Clock::get()?.unix_timestamp), MiningError::ChallengeStillOpen);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_facts_record_stands_for_one_windows_length_after_its_window() {
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        assert_eq!(FACT_CHALLENGE_SECS, crate::constants::WINDOW_DURATION_SECS);
        let ends = 1_000_000;
        assert!(!facts_closable(ends, ends));
        assert!(!facts_closable(ends + FACT_CHALLENGE_SECS - 1, ends));
        assert!(facts_closable(ends + FACT_CHALLENGE_SECS, ends));
        assert!(facts_closable(i64::MAX, i64::MAX), "no overflow");
    }

    #[test]
    fn the_jury_is_the_duty_list_less_the_keepers_who_vouched() {
        assert_eq!(jury_size(20, 5), 15);
        assert!(two_thirds(10, 15) && !two_thirds(9, 15));
        // Seven keepers in all, five vouched: two are left - too few to judge.
        assert_eq!(jury_size(7, 5), 2);
        assert!(jury_size(7, 5) < MIN_JURY);
        // Three founding keepers, two vouched: one left. Never a jury of one.
        assert!(jury_size(3, 2) < MIN_JURY);
        assert_eq!(jury_size(8, 5), 3);
        assert!(two_thirds(2, 3) && !two_thirds(1, 3));
        assert_eq!(jury_size(2, 5), 0);
        assert_eq!(CHALLENGE_BOND_LAMPORTS, 50_000_000);
    }

    #[test]
    fn a_challenge_lapses_two_windows_after_it_was_opened_and_closes_when_everyone_is_dealt_with() {
        let mut c = Challenge {
            fact: Pubkey::default(), challenger: Pubkey::default(), window_index: 9, wallet: Pubkey::default(),
            tx_signature: [0; 64], landing_slot: 0, opened_in_window: 10, opened_at: 1_000, vouchers: [Pubkey::default(); MAX_FACT_VOTES],
            vouchers_len: 5, handled: 0, jury: 15, votes: 0, upheld: false, bond: CHALLENGE_BOND_LAMPORTS, bump: 0,
        };
        let t = 1_000;
        assert!(!c.lapsed(10, t) && !c.lapsed(12, t) && c.lapsed(13, t));
        // 39L: or once JUDGING_MAX_SECS have passed, windows or not (a pause, a wind-down).
        assert!(!c.lapsed(10, t + crate::constants::JUDGING_MAX_SECS - 1));
        assert!(c.lapsed(10, t + crate::constants::JUDGING_MAX_SECS));
        c.upheld = true;
        assert!(!c.lapsed(99, i64::MAX), "an upheld challenge never lapses");
        assert!(!c.all_handled());
        c.handled = 0b01111;
        assert!(!c.all_handled());
        c.handled = 0b11111;
        assert!(c.all_handled());
    }
}
