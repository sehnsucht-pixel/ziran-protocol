use anchor_lang::prelude::*;

use crate::constants::{
    FACT_REPORTING_GRACE_SLOTS, KEEPER_CONSENSUS_DENOMINATOR, KEEPER_CONSENSUS_NUMERATOR,
    MAX_ATTEMPTS_PER_WINDOW, MAX_FACT_VOTES,
};
use crate::errors::MiningError;
use crate::instructions::submit_facts::create_record;
use crate::keepers::require_active_keeper;
use crate::maturation::maturation;
use crate::rewards::participation_score;
use crate::state::{
    tally_seed, BlessingRecord, Committee, MiningWindow, Participation, ProtocolConfig, WalletTally,
    WindowStatus,
};

/// One wallet's window as a keeper reports it (67A): how many of its transactions count,
/// the fingerprint of them, and the first and last of their landing slots.
#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct TallyReport {
    pub attempts: u32,
    pub root: [u8; 32],
    pub first_slot: u64,
    pub last_slot: u64,
}

/// Keepers vote on each wallet's window once (66A-66C), many wallets in one transaction
/// (67C), after the window closes and until its reporting deadline (67B).
///
/// CRITICAL (ARCHITECTURE.md §1.3, as for facts): this never takes a win/loss result. A
/// keeper vouches only for "these are the wallet's counted transactions in the window";
/// whether any of them matched is computed on-chain from the window's roll, which comes
/// from blocks after the deadline, in `prove_wins`.
///
/// `remaining_accounts` holds three writable accounts per wallet: its tally record, its
/// participation record for the window, and its blessing record. The first
/// `reports.len()` come with their details (creating the record, or checked against it);
/// the rest carry none - the keeper votes "this record is right as written". A tally
/// already confirmed, or already voted by this keeper, is skipped and the rest go on; if
/// nothing could be voted, the transaction fails with the last reason (no fee).
#[derive(Accounts)]
#[instruction(window_index: u64)]
pub struct SubmitTallies<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub keeper: Signer<'info>,
    #[account(
        seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, ziran_keeper::KeeperOperator>>,
    /// CHECK: this keeper's work record (17A) - pinned to its address; may not exist.
    #[account(mut, seeds = [ziran_treasury::payouts::WORK_SEED, keeper.key().as_ref()], bump)]
    pub work: UncheckedAccount<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,
    #[account(
        mut,
        seeds = [b"window", window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,
    /// CHECK: ziran-mining's notifier PDA - signs the treasury's reimbursement (MMMMMMMM).
    #[account(seeds = [crate::token::TREASURY_NOTIFIER_SEED], bump)]
    pub treasury_notifier: UncheckedAccount<'info>,
    /// CHECK: the treasury's deposit float, pinned by seeds under ziran-treasury.
    #[account(mut, seeds = [ziran_treasury::float::DEPOSIT_FLOAT_SEED], bump, seeds::program = ziran_treasury::ID)]
    pub deposit_float: UncheckedAccount<'info>,
    /// CHECK: the float's book, pinned by seeds under ziran-treasury (may not exist yet).
    #[account(mut, seeds = [ziran_treasury::float::FLOAT_BOOK_SEED], bump, seeds::program = ziran_treasury::ID)]
    pub float_book: UncheckedAccount<'info>,
    pub treasury_program: Program<'info, ziran_treasury::program::ZiranTreasury>,
    pub system_program: Program<'info, System>,
    // remaining_accounts: [tally, participation, blessing_record] per wallet, all writable.
}

/// What a tally's own details must satisfy, whoever reports it (67A): 1 to 50 attempts,
/// slots in order, a single attempt's first and last slot the same, all strictly inside
/// the window (opened < first, last < closed) and after the wallet's blessing.
pub(crate) fn tally_shape_ok(r: &TallyReport, opened_at_slot: u64, closed_at_slot: u64, blessed_at_slot: u64) -> bool {
    r.attempts >= 1
        && r.attempts <= MAX_ATTEMPTS_PER_WINDOW
        && r.first_slot <= r.last_slot
        && (r.attempts > 1 || r.first_slot == r.last_slot)
        && r.first_slot > opened_at_slot
        && r.last_slot < closed_at_slot
        && r.first_slot > blessed_at_slot
}

pub fn submit_tallies_handler<'info>(
    ctx: Context<'_, '_, 'info, 'info, SubmitTallies<'info>>,
    window_index: u64,
    reports: Vec<TallyReport>,
) -> Result<()> {
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    require!(!ctx.accounts.config.paused, MiningError::ProtocolPaused);
    require_eq!(ctx.accounts.window.window_index, window_index, MiningError::WindowMismatch);
    require!(ctx.accounts.window.tallies, MiningError::WindowUsesFacts);
    let rem = ctx.remaining_accounts;
    require!(
        !rem.is_empty() && rem.len() % 3 == 0 && reports.len() <= rem.len() / 3,
        MiningError::BadBatch
    );

    // 67B: only once the window has closed (a wallet's list is final then), and only
    // until its reporting deadline - the roll comes from blocks after it (KKKKK).
    let clock = Clock::get()?;
    let (opened_at_slot, closed_at_slot, closed_at) = {
        let w = &ctx.accounts.window;
        match w.status {
            WindowStatus::Open => return err!(MiningError::TallyBeforeClose),
            WindowStatus::Closed => {
                require!(
                    clock.slot <= w.closed_at_slot.saturating_add(FACT_REPORTING_GRACE_SLOTS),
                    MiningError::FactSubmissionClosed
                );
                (w.opened_at_slot, w.closed_at_slot, w.closed_at)
            }
            _ => return err!(MiningError::WindowAlreadyFinalized),
        }
    };

    // The deposit float pays for the records this batch creates (67E, as for facts).
    let rent = Rent::get()?;
    let tally_space = 8 + WalletTally::INIT_SPACE;
    let part_space = 8 + Participation::INIT_SPACE;
    let tally_rent = rent.minimum_balance(tally_space);
    let part_rent = rent.minimum_balance(part_space);
    let mut need = 0u64;
    let mut new_records = 0u32;
    let mut seen: Vec<Pubkey> = Vec::new();
    for triple in rem.chunks(3) {
        for (info, min) in [(&triple[0], tally_rent), (&triple[1], part_rent)] {
            if info.owner == &anchor_lang::system_program::ID && !seen.contains(info.key) {
                seen.push(*info.key);
                need = need.saturating_add(min.saturating_sub(info.lamports()));
                new_records += 1;
            }
        }
    }
    let book = &ctx.accounts.float_book;
    let float_ready = book.owner == &ziran_treasury::ID && !book.data_is_empty();
    let float_pays = need > 0 && float_ready && ziran_treasury::float::can_cover(ctx.accounts.deposit_float.lamports(), need);
    let rent_payer = if float_pays { ctx.accounts.deposit_float.key() } else { ctx.accounts.payer.key() };

    let keeper = ctx.accounts.keeper.key();
    let payer_info = ctx.accounts.payer.to_account_info();
    let system_info = ctx.accounts.system_program.to_account_info();
    let window = &mut ctx.accounts.window;
    let index_bytes = window_index.to_le_bytes();
    let mut paid = 0u64;
    let mut applied = 0u32;
    let mut skipped: Option<MiningError> = None;

    for (k, triple) in rem.chunks(3).enumerate() {
        let (tally_info, part_info, record_info) = (&triple[0], &triple[1], &triple[2]);
        let report = reports.get(k);
        // The wallet must be blessed: its BlessingRecord must exist (only bless_wallet
        // creates these, each at its wallet's own address).
        let mut record: Account<BlessingRecord> = Account::try_from(record_info)?;
        let wallet = record.wallet;

        let mut tally: Account<WalletTally> = if tally_info.owner == &anchor_lang::system_program::ID {
            let r = report.ok_or(MiningError::FactNotReported)?;
            require!(tally_shape_ok(r, opened_at_slot, closed_at_slot, record.blessed_at_slot), MiningError::BadTally);
            let seed = tally_seed(&wallet, r.attempts, &r.root, r.first_slot, r.last_slot);
            let (address, bump) = Pubkey::find_program_address(&[b"tally", &index_bytes, &seed], &crate::ID);
            require_keys_eq!(address, tally_info.key(), MiningError::InvalidFactSeed);
            paid += create_record(&payer_info, tally_info, &system_info, tally_space, tally_rent, &[b"tally", &index_bytes, &seed, &[bump]])?;
            window.tallies_open = window.tallies_open.checked_add(1).ok_or(MiningError::Overflow)?;
            let mut t: Account<WalletTally> = Account::try_from_unchecked(tally_info)?;
            t.initialized = true;
            t.window_index = window_index;
            t.wallet = wallet;
            t.attempts = r.attempts;
            t.root = r.root;
            t.first_slot = r.first_slot;
            t.last_slot = r.last_slot;
            t.consensus_finalized = false;
            // Judged by the keepers on duty at its first vote (§1.9 K); after the window
            // closes, that is its drawn rotation (or the inherited keepers if none was drawn).
            t.committee = if window.rotation_drawn { Committee::Drawn } else { Committee::Inherited };
            t.rent_payer = rent_payer;
            t.bump = bump;
            t
        } else {
            let t: Account<WalletTally> = Account::try_from(tally_info)?;
            require!(t.initialized, MiningError::WindowMismatch);
            require_eq!(t.window_index, window_index, MiningError::WindowMismatch);
            // A record that isn't the version this vote is for is skipped (39I).
            let differs = t.wallet != wallet
                || report.is_some_and(|r| {
                    t.attempts != r.attempts || t.root != r.root || t.first_slot != r.first_slot || t.last_slot != r.last_slot
                });
            if differs {
                skipped = Some(MiningError::WindowMismatch);
                continue;
            }
            t
        };

        if tally.consensus_finalized {
            skipped = Some(MiningError::FactAlreadyFinalized);
            continue;
        }
        if tally.votes.contains(&keeper) {
            skipped = Some(MiningError::DuplicateVote);
            continue;
        }

        let mut participation: Account<Participation> = if part_info.owner == &anchor_lang::system_program::ID {
            let (address, bump) = Pubkey::find_program_address(&[b"participation", &index_bytes, wallet.as_ref()], &crate::ID);
            require_keys_eq!(address, part_info.key(), MiningError::WindowMismatch);
            paid += create_record(&payer_info, part_info, &system_info, part_space, part_rent, &[b"participation", &index_bytes, wallet.as_ref(), &[bump]])?;
            window.participations_open = window.participations_open.checked_add(1).ok_or(MiningError::Overflow)?;
            let mut p: Account<Participation> = Account::try_from_unchecked(part_info)?;
            p.wallet = wallet;
            p.window_index = window_index;
            p.rent_payer = rent_payer;
            p.bump = bump;
            p
        } else {
            let p: Account<Participation> = Account::try_from(part_info)?;
            require_keys_eq!(p.wallet, wallet, MiningError::WindowMismatch);
            require_eq!(p.window_index, window_index, MiningError::WindowMismatch);
            p
        };
        // Only one version of a wallet's tally is ever confirmed.
        if participation.counted {
            skipped = Some(MiningError::TallyAlreadyConfirmed);
            continue;
        }

        let (keeper_count, on_committee) = {
            let committee = window.committee(tally.committee);
            (committee.len() as u64, committee.contains(&keeper))
        };
        require!(keeper_count > 0, MiningError::RotationNotDrawn);
        require!(on_committee, MiningError::NotInRotation);
        require!(tally.votes.len() < MAX_FACT_VOTES, MiningError::TooManyVotes);
        tally.votes.push(keeper);

        let votes = tally.votes.len() as u64;
        let threshold_met = votes.checked_mul(KEEPER_CONSENSUS_DENOMINATOR).ok_or(MiningError::Overflow)?
            >= keeper_count.checked_mul(KEEPER_CONSENSUS_NUMERATOR).ok_or(MiningError::Overflow)?;
        if threshold_met {
            tally.consensus_finalized = true;
            // The wallet's attempts are confirmed all at once: it becomes a participant
            // with this many attempts (ARCHITECTURE.md §1.6), scored as before.
            participation.counted = true;
            participation.participant_index = window.participants;
            window.participants = window.participants.checked_add(1).ok_or(MiningError::Overflow)?;
            participation.attempts = tally.attempts;
            window.total_score = window
                .total_score
                .checked_add(u128::from(participation_score(tally.attempts)))
                .ok_or(MiningError::Overflow)?;
            // Payouts scale by maturation as of the window's close - every attempt in a
            // tally landed before it (Claude's call, recorded with 67A-67G).
            participation.maturation = maturation(record.blessed_at, closed_at, record.accelerations);
            record.last_mined_at = clock.unix_timestamp;
            record.exit(&crate::ID)?;
        }
        tally.exit(&crate::ID)?;
        participation.exit(&crate::ID)?;
        applied += 1;
    }

    if applied == 0 {
        return Err(skipped.unwrap_or(MiningError::BadBatch).into());
    }
    msg!("Window {}: voted on {} wallet tally(ies) of {} in the batch", window_index, applied, rem.len() / 3);

    if paid > 0 && float_ready {
        let seeds: &[&[u8]] = &[crate::token::TREASURY_NOTIFIER_SEED, &[ctx.bumps.treasury_notifier]];
        let a = &ctx.accounts;
        if float_pays {
            ziran_treasury::cpi::reimburse_deposit(
                CpiContext::new_with_signer(
                    a.treasury_program.to_account_info(),
                    ziran_treasury::cpi::accounts::ReimburseDeposit {
                        notifier: a.treasury_notifier.to_account_info(),
                        deposit_float: a.deposit_float.to_account_info(),
                        float_book: a.float_book.to_account_info(),
                        recipient: a.payer.to_account_info(),
                        system_program: a.system_program.to_account_info(),
                    },
                    &[seeds],
                ),
                window_index,
                paid,
            )?;
        } else {
            ziran_treasury::cpi::record_float_shortfall(
                CpiContext::new_with_signer(
                    a.treasury_program.to_account_info(),
                    ziran_treasury::cpi::accounts::RecordFloatShortfall {
                        notifier: a.treasury_notifier.to_account_info(),
                        float_book: a.float_book.to_account_info(),
                    },
                    &[seeds],
                ),
                window_index,
                paid,
                new_records,
            )?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn r(attempts: u32, first: u64, last: u64) -> TallyReport {
        TallyReport { attempts, root: [7; 32], first_slot: first, last_slot: last }
    }

    #[test]
    fn a_tally_must_sit_inside_the_window_and_after_the_blessing() {
        // window opened at 100, closed at 200; blessed at 90
        assert!(tally_shape_ok(&r(1, 150, 150), 100, 200, 90));
        assert!(tally_shape_ok(&r(50, 101, 199), 100, 200, 90));
        assert!(!tally_shape_ok(&r(3, 100, 150), 100, 200, 90)); // the opening slot itself
        assert!(!tally_shape_ok(&r(3, 150, 200), 100, 200, 90)); // the closing slot itself
        assert!(!tally_shape_ok(&r(3, 120, 150), 100, 200, 120)); // blessed in the same slot
        assert!(!tally_shape_ok(&r(3, 160, 150), 100, 200, 90)); // slots out of order
    }

    #[test]
    fn a_tally_counts_one_to_fifty() {
        assert!(!tally_shape_ok(&r(0, 150, 150), 100, 200, 90));
        assert!(!tally_shape_ok(&r(51, 101, 199), 100, 200, 90));
        assert!(!tally_shape_ok(&r(1, 150, 160), 100, 200, 90)); // one attempt, two slots
        assert!(tally_shape_ok(&r(2, 150, 150), 100, 200, 90)); // two in one slot is fine
    }
}
