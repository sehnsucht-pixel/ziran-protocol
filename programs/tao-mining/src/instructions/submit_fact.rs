
use anchor_lang::prelude::*;
use solana_sha256_hasher::hash;

use crate::constants::{
    FACT_REPORTING_GRACE_SLOTS, KEEPER_CONSENSUS_DENOMINATOR, KEEPER_CONSENSUS_NUMERATOR,
    MAX_FACT_VOTES,
};
use crate::errors::MiningError;
use crate::keepers::require_active_keeper;
use crate::maturation::maturation;
use crate::rewards::participation_score;
use crate::state::{
    BlessingRecord, Committee, MiningFact, MiningWindow, Participation, ProtocolConfig,
    WindowStatus,
};

/// Keepers vote on the *fact* `(wallet, signature, landing_slot)` only.
///
/// CRITICAL (ARCHITECTURE.md §1.3): this instruction must never accept a win/loss
/// result or a precomputed outcome hash as input, from a keeper or anyone else. The
/// only thing keepers attest to is "this transaction, from this wallet, landed at
/// this slot" - something only off-chain observation can establish. The outcome is
/// computed later, on-chain, in `resolve_outcome`, from data this program reads
/// itself. Accepting a keeper-supplied outcome here would silently reopen the exact
/// grinding vulnerability this whole design exists to close.
#[derive(Accounts)]
#[instruction(window_index: u64, wallet: Pubkey, tx_signature: [u8; 64], landing_slot: u64, fact_seed: [u8; 32])]
pub struct SubmitFact<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,

    /// The keeper attesting to this fact. Must sign, and must be an active, staked
    /// keeper in tao-keeper.
    pub keeper: Signer<'info>,

    /// The keeper's staked registration in tao-keeper; must be Active (keepers.rs).
    #[account(
        seeds = [tao_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = tao_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, tao_keeper::KeeperOperator>>,


    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, ProtocolConfig>,

    #[account(
        mut,
        seeds = [b"window", window_index.to_le_bytes().as_ref()],
        bump = window.bump,
    )]
    pub window: Box<Account<'info, MiningWindow>>,

    /// Proof the reported wallet is blessed: its BlessingRecord PDA must exist.
    /// Keepers are reporters, never trusted deciders (ARCHITECTURE.md §1.2/§1.3), so
    /// the chain itself refuses facts about unblessed wallets rather than relying on
    /// keepers to filter them. A missing record fails here with Anchor's
    /// AccountNotInitialized.
    /// Mutable: reaching consensus stamps its `last_mined_at` (step 4d-i, RRR).
    #[account(
        mut,
        seeds = [b"blessing", wallet.as_ref()],
        bump = blessing_record.bump,
    )]
    pub blessing_record: Account<'info, BlessingRecord>,

    #[account(
        init_if_needed,
        payer = payer,
        space = 8 + MiningFact::INIT_SPACE,
        // `fact_seed` must equal sha256(tx_signature) - checked in the handler below,
        // not here. Any expression touching `tx_signature` itself (indexing it,
        // calling hash() on it, anything beyond a bare identifier) trips a known
        // anchor-syn idl-build codegen bug where the instruction arg silently drops
        // out of scope during `anchor build`'s separate IDL-generation pass, even
        // though the real program build compiles fine. Passing a plain, already-hashed
        // [u8; 32] and validating it on-chain sidesteps the bug entirely. See state.rs.
        seeds = [b"fact", window_index.to_le_bytes().as_ref(), fact_seed.as_ref()],
        bump,
    )]
    pub fact: Box<Account<'info, MiningFact>>,

    /// The wallet's participation record for this window (created by the first vote
    /// on any of its facts here; see state.rs::Participation).
    #[account(
        init_if_needed,
        payer = payer,
        space = 8 + Participation::INIT_SPACE,
        seeds = [b"participation", window_index.to_le_bytes().as_ref(), wallet.as_ref()],
        bump,
    )]
    pub participation: Box<Account<'info, Participation>>,

    /// CHECK: tao-mining's notifier PDA - signs the treasury's reimbursement (MMMMMMMM).
    #[account(seeds = [crate::token::TREASURY_NOTIFIER_SEED], bump)]
    pub treasury_notifier: UncheckedAccount<'info>,
    /// CHECK: the treasury's deposit float, pinned by seeds under tao-treasury.
    #[account(mut, seeds = [tao_treasury::float::DEPOSIT_FLOAT_SEED], bump, seeds::program = tao_treasury::ID)]
    pub deposit_float: UncheckedAccount<'info>,
    /// CHECK: the float's book, pinned by seeds under tao-treasury (it may not exist yet:
    /// then the keeper pays, as before the float).
    #[account(mut, seeds = [tao_treasury::float::FLOAT_BOOK_SEED], bump, seeds::program = tao_treasury::ID)]
    pub float_book: UncheckedAccount<'info>,
    pub treasury_program: Program<'info, tao_treasury::program::TaoTreasury>,

    pub system_program: Program<'info, System>,
}

pub fn submit_fact_handler(
    mut ctx: Context<SubmitFact>,
    window_index: u64,
    wallet: Pubkey,
    tx_signature: [u8; 64],
    landing_slot: u64,
    fact_seed: [u8; 32],
) -> Result<()> {
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    require!(!ctx.accounts.config.paused, MiningError::ProtocolPaused);
    require_eq!(
        ctx.accounts.window.window_index,
        window_index,
        MiningError::WindowMismatch
    );
    // fact_seed is only used to derive the fact PDA's address (see the Accounts
    // struct above for why it's a separate arg instead of hashing tx_signature
    // inline). Verify it's actually sha256(tx_signature) so a caller can't point
    // this instruction at an address unrelated to the signature it's attesting to.
    require!(
        hash(&tx_signature).to_bytes() == fact_seed,
        MiningError::InvalidFactSeed
    );

    // Only transactions that landed while this window was open count: strictly after
    // the slot it opened in, and - once closed - strictly before the slot it closed
    // in (same-slot ordering can't be determined, so it's excluded). This stops a
    // keeper from reporting an old transaction into a new window. A landing slot in
    // the future is impossible and rejected too. ARCHITECTURE.md §1.8.
    //
    // Votes for a closed window are accepted only until its reporting deadline
    // (`closed_at_slot + FACT_REPORTING_GRACE_SLOTS`, decision LLLLL) - every vote,
    // not just a fact's first: the window's outcome roll comes from blocks after the
    // deadline, so no fact can be started or completed once any of it can be known
    // (decision O's principle, applied once per window - KKKKK).
    let clock = Clock::get()?;
    let window = &ctx.accounts.window;
    let before_close = match window.status {
        WindowStatus::Open => landing_slot <= clock.slot,
        WindowStatus::Closed => {
            require!(
                clock.slot <= window.closed_at_slot.saturating_add(FACT_REPORTING_GRACE_SLOTS),
                MiningError::FactSubmissionClosed
            );
            landing_slot < window.closed_at_slot
        }
        _ => return err!(MiningError::WindowAlreadyFinalized),
    };
    require!(
        landing_slot > window.opened_at_slot && before_close,
        MiningError::FactOutsideWindow
    );

    // The wallet must have been blessed before the reported transaction landed -
    // a transaction from before its blessing is not a mining attempt. Strictly
    // before: a blessing and a transaction in the same slot can't be ordered here.
    require!(
        ctx.accounts.blessing_record.blessed_at_slot < landing_slot,
        MiningError::NotBlessedAtLandingSlot
    );

    // The deposit float (MMMMMMMM-PPPPPPPP): the records this vote creates - the fact on
    // its first vote, the wallet's payout record on its first fact in the window - are
    // paid for by the payer through Anchor's `init_if_needed` as before; the treasury's
    // float then reimburses exactly that rent, and the records are marked as paid by the
    // float, so their refunds go back to it when they close. Only records created in THIS
    // instruction are reimbursed (an existing record's fields are already set), so no
    // vote can draw on the float twice. If the float can't cover them (or isn't set up),
    // the payer keeps paying and gets the refunds, as before.
    let rent = Rent::get()?;
    let new_participation = ctx.accounts.participation.wallet == Pubkey::default();
    let new_fact = !ctx.accounts.fact.initialized;
    let mut deposit = 0u64;
    if new_participation {
        deposit += rent.minimum_balance(8 + Participation::INIT_SPACE);
    }
    if new_fact {
        deposit += rent.minimum_balance(8 + MiningFact::INIT_SPACE);
    }
    let book = &ctx.accounts.float_book;
    let float_ready = book.owner == &tao_treasury::ID && !book.data_is_empty();
    let float_pays = deposit > 0 && float_ready && tao_treasury::float::can_cover(ctx.accounts.deposit_float.lamports(), deposit);
    let rent_payer = if float_pays { ctx.accounts.deposit_float.key() } else { ctx.accounts.payer.key() };

    let accounts = &mut ctx.accounts;
    let fact = &mut accounts.fact;
    let participation = &mut accounts.participation;
    if participation.wallet == Pubkey::default() {
        participation.wallet = wallet;
        participation.window_index = window_index;
        participation.rent_payer = rent_payer;
        participation.bump = ctx.bumps.participation;
    }

    // First submission for this (window, signature) initializes the fact record.
    if !fact.initialized {
        fact.initialized = true;
        fact.window_index = window_index;
        fact.wallet = wallet;
        fact.tx_signature = tx_signature;
        fact.landing_slot = landing_slot;
        fact.consensus_finalized = false;
        fact.outcome_resolved = false;
        fact.won = false;
        fact.outcome_slot = 0;
        fact.target_character_index = accounts.window.target_character_index;
        fact.rent_payer = rent_payer;
        // Judged by whichever keeper group is on duty at its first vote (§1.9 K).
        fact.committee = if accounts.window.rotation_drawn {
            Committee::Drawn
        } else {
            Committee::Inherited
        };
        fact.bump = ctx.bumps.fact;
    } else {
        require_eq!(fact.wallet, wallet, MiningError::WindowMismatch);
        require_eq!(fact.landing_slot, landing_slot, MiningError::WindowMismatch);
        require!(!fact.consensus_finalized, MiningError::FactAlreadyFinalized);
    }

    require!(
        !fact.votes.contains(&accounts.keeper.key()),
        MiningError::DuplicateVote
    );
    // Only the fact's committee votes on it; consensus is 2/3 of that committee
    // (5 of a 7-keeper rotation; all keepers serve while there are 7 or fewer).
    let committee = accounts.window.committee(fact.committee);
    require!(!committee.is_empty(), MiningError::RotationNotDrawn);
    require!(
        committee.contains(&accounts.keeper.key()),
        MiningError::NotInRotation
    );
    require!(fact.votes.len() < MAX_FACT_VOTES, MiningError::TooManyVotes);
    fact.votes.push(accounts.keeper.key());

    let keeper_count = committee.len() as u64;
    let votes = fact.votes.len() as u64;
    let threshold_met = votes
        .checked_mul(KEEPER_CONSENSUS_DENOMINATOR)
        .ok_or(MiningError::Overflow)?
        >= keeper_count
            .checked_mul(KEEPER_CONSENSUS_NUMERATOR)
            .ok_or(MiningError::Overflow)?;

    if threshold_met && keeper_count > 0 {
        fact.consensus_finalized = true;

        // The attempt is now confirmed: count it toward the wallet's participation
        // in this window (ARCHITECTURE.md §1.6). Every confirmed attempt counts,
        // whether or not its outcome later resolves in time (dev, 2026-09-22).
        let window = &mut accounts.window;
        window.facts_confirmed = window
            .facts_confirmed
            .checked_add(1)
            .ok_or(MiningError::Overflow)?;
        if !participation.counted {
            participation.counted = true;
            participation.participant_index = window.participants;
            window.participants = window
                .participants
                .checked_add(1)
                .ok_or(MiningError::Overflow)?;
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
        let record = &mut accounts.blessing_record;
        participation.maturation =
            maturation(record.blessed_at, clock.unix_timestamp, record.accelerations);
        // Governance's activity vote: "mined in the last 30 days" means an attempt
        // reached consensus in that time, win or lose (step 4d-i, decision RRR).
        record.last_mined_at = clock.unix_timestamp;

        msg!(
            "Fact for window {} reached consensus ({}/{} keepers)",
            window_index,
            votes,
            keeper_count
        );
    }

    // MMMMMMMM / PPPPPPPP: settle the new records' rent with the deposit float.
    if deposit > 0 && float_ready {
        let seeds: &[&[u8]] = &[crate::token::TREASURY_NOTIFIER_SEED, &[ctx.bumps.treasury_notifier]];
        let a = &ctx.accounts;
        if float_pays {
            tao_treasury::cpi::reimburse_deposit(
                CpiContext::new_with_signer(
                    a.treasury_program.to_account_info(),
                    tao_treasury::cpi::accounts::ReimburseDeposit {
                        notifier: a.treasury_notifier.to_account_info(),
                        deposit_float: a.deposit_float.to_account_info(),
                        float_book: a.float_book.to_account_info(),
                        recipient: a.payer.to_account_info(),
                        system_program: a.system_program.to_account_info(),
                    },
                    &[seeds],
                ),
                window_index,
                deposit,
            )?;
        } else {
            tao_treasury::cpi::record_float_shortfall(CpiContext::new_with_signer(
                a.treasury_program.to_account_info(),
                tao_treasury::cpi::accounts::RecordFloatShortfall {
                    notifier: a.treasury_notifier.to_account_info(),
                    float_book: a.float_book.to_account_info(),
                },
                &[seeds],
            ), window_index, deposit)?;
        }
    }

    Ok(())
}
