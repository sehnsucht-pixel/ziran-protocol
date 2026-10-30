use anchor_lang::prelude::*;
use anchor_lang::system_program;

use crate::constants::{
    FACT_REPORTING_GRACE_SLOTS, KEEPER_CONSENSUS_DENOMINATOR, KEEPER_CONSENSUS_NUMERATOR,
    MAX_ATTEMPTS_PER_WINDOW, MAX_FACT_VOTES,
};
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::maturation::maturation;
use crate::rewards::participation_score;
use crate::state::{
    BlessingRecord, Committee, MiningFact, MiningWindow, Participation, ProtocolConfig,
    WindowStatus,
};

/// One transaction as a keeper reports it: its signature and the slot it landed in.
/// The wallet comes from the blessing record passed with it.
#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct FactReport {
    pub tx_signature: [u8; 64],
    pub landing_slot: u64,
}

/// Keepers vote on the *fact* `(wallet, signature, landing_slot)` only - many facts in
/// one transaction (batch voting, decisions XXXXXXXX-BBBBBBBBB, dev 2026-10-01).
///
/// CRITICAL (ARCHITECTURE.md §1.3): this instruction must never accept a win/loss
/// result or a precomputed outcome hash as input, from a keeper or anyone else. The
/// only thing keepers attest to is "this transaction, from this wallet, landed at
/// this slot" - something only off-chain observation can establish. The outcome is
/// computed later, on-chain, in `resolve_outcomes`, from data this program reads
/// itself. Accepting a keeper-supplied outcome here would silently reopen the exact
/// grinding vulnerability this whole design exists to close.
///
/// The batch (XXXXXXXX: records and rules unchanged, only how many votes one
/// transaction carries): `remaining_accounts` holds three accounts per fact, all
/// writable - the fact record, the wallet's participation record for the window, and
/// the wallet's blessing record. The first `reports.len()` facts come with their
/// details (YYYYYYYY): that creates the record if it doesn't exist, and is checked
/// against it if it does. The facts after those carry no details: the keeper votes
/// "this record is right as written" (it has checked it against the chain; a record's
/// details never change once written). Either way the vote is the keeper's signature
/// on that record, so a keeper vouching for a false record is slashable as before.
///
/// AAAAAAAAA: a fact that is already confirmed, or that this keeper already voted on,
/// is skipped and the rest go through (keepers race each other constantly). Anything
/// actually wrong fails the whole transaction. If nothing in the batch could be voted
/// on, it fails with the last skipped fact's reason, so it costs no fee.
#[derive(Accounts)]
#[instruction(window_index: u64)]
pub struct SubmitFacts<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    /// The keeper attesting to these facts. Must sign, and must be an active, staked
    /// keeper in ziran-keeper.
    pub keeper: Signer<'info>,

    /// The keeper's staked registration in ziran-keeper; must be Active (keepers.rs).
    #[account(
        seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, ziran_keeper::KeeperOperator>>,
    /// CHECK: this keeper's work record (decision 17A; keeper_work.rs) - pinned to its
    /// address. It may not exist: then this transaction just isn't counted.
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
    /// CHECK: the float's book, pinned by seeds under ziran-treasury (it may not exist yet:
    /// then the keeper pays, as before the float).
    #[account(mut, seeds = [ziran_treasury::float::FLOAT_BOOK_SEED], bump, seeds::program = ziran_treasury::ID)]
    pub float_book: UncheckedAccount<'info>,
    pub treasury_program: Program<'info, ziran_treasury::program::ZiranTreasury>,

    pub system_program: Program<'info, System>,
    // remaining_accounts: [fact, participation, blessing_record] per fact, all writable.
}

/// Creates one of this program's record accounts at its PDA, paid by `payer`. Returns
/// what the payer paid: the rent minimum, less anything already sitting at the address
/// (someone can send SOL to an address before its record exists; the record still gets
/// created, and that SOL becomes part of its refund).
pub(crate) fn create_record<'info>(
    payer: &AccountInfo<'info>,
    target: &AccountInfo<'info>,
    system: &AccountInfo<'info>,
    space: usize,
    rent_minimum: u64,
    seeds: &[&[u8]],
) -> Result<u64> {
    let signer = &[seeds];
    if target.lamports() == 0 {
        system_program::create_account(
            CpiContext::new_with_signer(
                system.clone(),
                system_program::CreateAccount { from: payer.clone(), to: target.clone() },
                signer,
            ),
            rent_minimum,
            space as u64,
            &crate::ID,
        )?;
        return Ok(rent_minimum);
    }
    let short = rent_minimum.saturating_sub(target.lamports());
    if short > 0 {
        system_program::transfer(
            CpiContext::new(system.clone(), system_program::Transfer { from: payer.clone(), to: target.clone() }),
            short,
        )?;
    }
    system_program::allocate(
        CpiContext::new_with_signer(system.clone(), system_program::Allocate { account_to_allocate: target.clone() }, signer),
        space as u64,
    )?;
    system_program::assign(
        CpiContext::new_with_signer(system.clone(), system_program::Assign { account_to_assign: target.clone() }, signer),
        &crate::ID,
    )?;
    Ok(short)
}

pub fn submit_facts_handler<'info>(
    mut ctx: Context<'_, '_, 'info, 'info, SubmitFacts<'info>>,
    window_index: u64,
    reports: Vec<FactReport>,
) -> Result<()> {
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    require!(!ctx.accounts.config.paused, MiningError::ProtocolPaused);
    require_eq!(
        ctx.accounts.window.window_index,
        window_index,
        MiningError::WindowMismatch
    );
    require!(!ctx.accounts.window.tallies, MiningError::WindowUsesTallies);
    let rem = ctx.remaining_accounts;
    require!(
        !rem.is_empty() && rem.len() % 3 == 0 && reports.len() <= rem.len() / 3,
        MiningError::BadBatch
    );

    // Votes for a closed window are accepted only until its reporting deadline
    // (`closed_at_slot + FACT_REPORTING_GRACE_SLOTS`, decision LLLLL) - every vote,
    // not just a fact's first: the window's outcome roll comes from blocks after the
    // deadline, so no fact can be started or completed once any of it can be known
    // (decision O's principle, applied once per window - KKKKK).
    let clock = Clock::get()?;
    let (opened_at_slot, closed) = {
        let window = &ctx.accounts.window;
        match window.status {
            WindowStatus::Open => (window.opened_at_slot, None),
            WindowStatus::Closed => {
                require!(
                    clock.slot <= window.closed_at_slot.saturating_add(FACT_REPORTING_GRACE_SLOTS),
                    MiningError::FactSubmissionClosed
                );
                (window.opened_at_slot, Some(window.closed_at_slot))
            }
            _ => return err!(MiningError::WindowAlreadyFinalized),
        }
    };
    // Only transactions that landed while this window was open count: strictly after
    // the slot it opened in, and - once closed - strictly before the slot it closed
    // in (same-slot ordering can't be determined, so it's excluded). This stops a
    // keeper from reporting an old transaction into a new window. A landing slot in
    // the future is impossible and rejected too. ARCHITECTURE.md §1.8.
    let in_window = |landing_slot: u64| {
        landing_slot > opened_at_slot
            && match closed {
                None => landing_slot <= clock.slot,
                Some(closed_at_slot) => landing_slot < closed_at_slot,
            }
    };

    // The deposit float (MMMMMMMM-PPPPPPPP): the records this batch creates - a fact on
    // its first vote, a wallet's payout record on its first fact in the window - are
    // paid for by the payer; the treasury's float then reimburses exactly that rent, and
    // the records are marked as paid by the float, so their refunds go back to it when
    // they close. Only records created in THIS instruction are reimbursed, so no vote
    // can draw on the float twice. If the float can't cover the whole batch (or isn't
    // set up), the payer pays and gets the refunds, as before the float.
    let rent = Rent::get()?;
    let fact_space = 8 + MiningFact::INIT_SPACE;
    let part_space = 8 + Participation::INIT_SPACE;
    let fact_rent = rent.minimum_balance(fact_space);
    let part_rent = rent.minimum_balance(part_space);
    let mut need = 0u64;
    let mut new_records = 0u32;
    let mut seen: Vec<Pubkey> = Vec::new();
    for triple in rem.chunks(3) {
        for (info, min) in [(&triple[0], fact_rent), (&triple[1], part_rent)] {
            if info.owner == &system_program::ID && !seen.contains(info.key) {
                seen.push(*info.key);
                need = need.saturating_add(min.saturating_sub(info.lamports()));
                new_records += 1;
            }
        }
    }
    let book = &ctx.accounts.float_book;
    let float_ready = book.owner == &ziran_treasury::ID && !book.data_is_empty();
    let float_pays = need > 0
        && float_ready
        && ziran_treasury::float::can_cover(ctx.accounts.deposit_float.lamports(), need);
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
        let (fact_info, part_info, record_info) = (&triple[0], &triple[1], &triple[2]);
        let report = reports.get(k);

        // Proof the reported wallet is blessed: its BlessingRecord must exist. Keepers
        // are reporters, never trusted deciders (ARCHITECTURE.md §1.2/§1.3), so the
        // chain itself refuses facts about unblessed wallets. (Only `bless_wallet`
        // creates these records, each at its wallet's own address.)
        let mut record: Account<BlessingRecord> = Account::try_from(record_info)?;
        let wallet = record.wallet;

        // 49A: a wallet's confirmed transactions in a window stop at the cap. Once it has
        // that many, no fact of its is started or voted on here - skipped, the rest of the
        // batch goes on. Only confirmed facts count, so a false report (which is never
        // confirmed) can't use up a wallet's places.
        if part_info.owner == &crate::ID {
            let p: Account<Participation> = Account::try_from(part_info)?;
            if p.wallet == wallet && p.window_index == window_index && p.attempts >= MAX_ATTEMPTS_PER_WINDOW {
                skipped = Some(MiningError::AttemptCapReached);
                continue;
            }
        }

        let mut fact: Account<MiningFact> = if fact_info.owner == &system_program::ID {
            // A new fact needs its details: nobody can "agree" with a record that isn't there.
            let r = report.ok_or(MiningError::FactNotReported)?;
            require!(in_window(r.landing_slot), MiningError::FactOutsideWindow);
            // The wallet must have been blessed before the reported transaction landed -
            // a transaction from before its blessing is not a mining attempt. Strictly
            // before: a blessing and a transaction in the same slot can't be ordered here.
            require!(record.blessed_at_slot < r.landing_slot, MiningError::NotBlessedAtLandingSlot);
            // One record per version of a transaction: its address comes from the window
            // and the hash of the signature, the wallet and the landing slot (39I), so a
            // false version can't take the true one's place.
            let seed = crate::state::fact_seed(&r.tx_signature, &wallet, r.landing_slot);
            let (address, bump) = Pubkey::find_program_address(&[b"fact", &index_bytes, &seed], &crate::ID);
            require_keys_eq!(address, fact_info.key(), MiningError::InvalidFactSeed);
            paid += create_record(&payer_info, fact_info, &system_info, fact_space, fact_rent, &[b"fact", &index_bytes, &seed, &[bump]])?;
            // 33B: the window's record can't be retired while a fact of its is open.
            window.facts_open = window.facts_open.checked_add(1).ok_or(MiningError::Overflow)?;
            let mut f: Account<MiningFact> = Account::try_from_unchecked(fact_info)?;
            f.initialized = true;
            f.window_index = window_index;
            f.wallet = wallet;
            f.tx_signature = r.tx_signature;
            f.landing_slot = r.landing_slot;
            f.consensus_finalized = false;
            f.outcome_resolved = false;
            f.won = false;
            f.outcome_slot = 0;
            f.target_character_index = window.target_character_index;
            f.rent_payer = rent_payer;
            // Judged by whichever keeper group is on duty at its first vote (§1.9 K).
            f.committee = if window.rotation_drawn { Committee::Drawn } else { Committee::Inherited };
            f.bump = bump;
            f
        } else {
            let f: Account<MiningFact> = Account::try_from(fact_info)?;
            require!(f.initialized, MiningError::WindowMismatch);
            require_eq!(f.window_index, window_index, MiningError::WindowMismatch);
            require!(in_window(f.landing_slot), MiningError::FactOutsideWindow);
            // 39I: a record that isn't the version this vote is for - another wallet, or
            // other details than those reported - is skipped; the rest of the batch goes on.
            let differs = f.wallet != wallet
                || report.is_some_and(|r| f.tx_signature != r.tx_signature || f.landing_slot != r.landing_slot);
            if differs {
                skipped = Some(MiningError::WindowMismatch);
                continue;
            }
            f
        };

        // AAAAAAAAA: nothing to do on this one - skip it, the rest of the batch goes on.
        if fact.consensus_finalized {
            skipped = Some(MiningError::FactAlreadyFinalized);
            continue;
        }
        if fact.votes.contains(&keeper) {
            skipped = Some(MiningError::DuplicateVote);
            continue;
        }

        // The wallet's participation record for this window (created by the first vote
        // on any of its facts here; see state.rs::Participation).
        let mut participation: Account<Participation> = if part_info.owner == &system_program::ID {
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

        // Only the fact's committee votes on it; consensus is 2/3 of that committee
        // (5 of a 7-keeper rotation; all keepers serve while there are 7 or fewer).
        let (keeper_count, on_committee) = {
            let committee = window.committee(fact.committee);
            (committee.len() as u64, committee.contains(&keeper))
        };
        require!(keeper_count > 0, MiningError::RotationNotDrawn);
        require!(on_committee, MiningError::NotInRotation);
        require!(fact.votes.len() < MAX_FACT_VOTES, MiningError::TooManyVotes);
        fact.votes.push(keeper);

        let votes = fact.votes.len() as u64;
        let threshold_met = votes
            .checked_mul(KEEPER_CONSENSUS_DENOMINATOR)
            .ok_or(MiningError::Overflow)?
            >= keeper_count
                .checked_mul(KEEPER_CONSENSUS_NUMERATOR)
                .ok_or(MiningError::Overflow)?;

        if threshold_met {
            fact.consensus_finalized = true;

            // The attempt is now confirmed: count it toward the wallet's participation
            // in this window (ARCHITECTURE.md §1.6). Every confirmed attempt counts,
            // whether or not its outcome later resolves in time (dev, 2026-09-22).
            window.facts_confirmed = window.facts_confirmed.checked_add(1).ok_or(MiningError::Overflow)?;
            if !participation.counted {
                participation.counted = true;
                participation.participant_index = window.participants;
                window.participants = window.participants.checked_add(1).ok_or(MiningError::Overflow)?;
            }
            let before = participation.attempts;
            participation.attempts = before.checked_add(1).ok_or(MiningError::Overflow)?;
            if !participation.won {
                window.total_score = window
                    .total_score
                    .checked_add(u128::from(
                        participation_score(participation.attempts) - participation_score(before),
                    ))
                    .ok_or(MiningError::Overflow)?;
            }
            // Payouts scale by maturation as of the wallet's latest confirmed attempt.
            participation.maturation = maturation(record.blessed_at, clock.unix_timestamp, record.accelerations);
            // Governance's activity vote: "mined in the last 30 days" means an attempt
            // reached consensus in that time, win or lose (step 4d-i, decision RRR).
            record.last_mined_at = clock.unix_timestamp;
            record.exit(&crate::ID)?;
        }
        // Written back before the next fact is read: two facts in a batch can share a
        // wallet's participation and blessing records.
        fact.exit(&crate::ID)?;
        participation.exit(&crate::ID)?;
        applied += 1;
    }

    if applied == 0 {
        return Err(skipped.unwrap_or(MiningError::BadBatch).into());
    }
    msg!("Window {}: voted on {} fact(s) of {} in the batch", window_index, applied, rem.len() / 3);

    // MMMMMMMM / PPPPPPPP: settle the new records' rent with the deposit float, once
    // for the whole batch.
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
