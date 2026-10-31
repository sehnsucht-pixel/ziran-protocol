//! Holding indexers to account (decisions 13K-13M, 15A-15G; dev 2026-10-06).
//!
//! Since 13A an indexer signs what it reports. Two things follow:
//!
//! - **Reached (13M).** A keeper on duty that got a properly signed answer from an
//!   indexer marks it, once a period (`mark_indexers`). ziran-indexer counts the marks;
//!   more than half of the keepers on duty makes the period count for pay.
//! - **Bad facts (13K, 13L).** A report an indexer signed that isn't true is put on
//!   the chain as an accusation (`accuse_indexer`): the chain itself checks the
//!   indexer's signature, and the keepers on duty vote (`vote_accusation`). At 2/3 the
//!   indexer takes a strike in ziran-indexer; the third takes its stake.
//!
//! The chain can't see whether a transaction exists (that is why keepers vote on facts
//! at all), so "false" is the keepers' judgment, 2/3 of them. What the chain does
//! check is that the accused really signed the report - an honest indexer can't be
//! framed with something it never said.


use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;
use ziran_indexer::program::ZiranIndexer;

use crate::constants::{
    ACCUSATION_OPEN_WINDOWS, ACCUSE_WITHIN_WINDOWS, KEEPER_CONSENSUS_DENOMINATOR, KEEPER_CONSENSUS_NUMERATOR, MAX_FACT_VOTES,
};
use crate::errors::MiningError;
use crate::instructions::slash_double_report::SLASHER_SEED;
use crate::keepers::require_active_keeper;
use crate::instructions::submit_tallies::TallyReport;
use crate::state::{Accusation, MiningWindow, ProtocolConfig};

/// The first bytes of what an indexer signs for one report. Fixed, so the signature
/// can't be passed off as a signature over anything else.
pub const REPORT_DOMAIN: &[u8] = b"ZIRAN indexer report v1\n";
/// Its length (54I: the rename made it 24 bytes, so every position below follows from it).
const D: usize = REPORT_DOMAIN.len();
pub const REPORT_MESSAGE_LEN: usize = D + 8 + 8 + 32 + 64 + 8;

pub const ACCUSATION_SEED: &[u8] = b"accusation";

/// Solana's built-in signature check ("Ed25519SigVerify111111111111111111111111111").
pub const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");

/// Exactly what an indexer signs for one report: the fixed first bytes, the window
/// and the slot that window opened at (which ties the report to this chain and to the
/// window as the indexer saw it), the wallet, the transaction's signature and the
/// slot it says the transaction landed in.
pub fn report_message(
    window_index: u64,
    window_opened_at_slot: u64,
    wallet: &Pubkey,
    tx_signature: &[u8; 64],
    landing_slot: u64,
) -> [u8; REPORT_MESSAGE_LEN] {
    let mut m = [0u8; REPORT_MESSAGE_LEN];
    m[..D].copy_from_slice(REPORT_DOMAIN);
    m[D..D + 8].copy_from_slice(&window_index.to_le_bytes());
    m[D + 8..D + 16].copy_from_slice(&window_opened_at_slot.to_le_bytes());
    m[D + 16..D + 48].copy_from_slice(wallet.as_ref());
    m[D + 48..D + 112].copy_from_slice(tx_signature);
    m[D + 112..D + 120].copy_from_slice(&landing_slot.to_le_bytes());
    m
}

/// 68D: the first bytes of what an indexer signs for one wallet's window - its tally.
/// Fixed, and unlike the per-transaction report's, so neither signature can be passed
/// off as the other.
pub const TALLY_REPORT_DOMAIN: &[u8] = b"ZIRAN indexer tally v1\n";
const TD: usize = TALLY_REPORT_DOMAIN.len();
pub const TALLY_REPORT_MESSAGE_LEN: usize = TD + 8 + 8 + 32 + 4 + 32 + 8 + 8;
/// 68F: an accusation about a tally report is marked by this landing slot (no transaction
/// lands at u64::MAX); its `tx_signature` then holds the report's root (bytes 0-31),
/// attempts (32-35), first slot (36-43) and last slot (44-51) - so the keepers judging
/// it read the whole report from the record. (The record's layout is kept as it is, so
/// records already on the practice chain read the same.)
pub const TALLY_ACCUSATION: u64 = u64::MAX;

/// Exactly what an indexer signs for one wallet's window (68D): the fixed first bytes,
/// the window and the slot it opened at, the wallet, and the tally - attempts, root, and
/// the first and last landing slots.
pub fn tally_report_message(
    window_index: u64,
    window_opened_at_slot: u64,
    wallet: &Pubkey,
    report: &TallyReport,
) -> [u8; TALLY_REPORT_MESSAGE_LEN] {
    let mut m = [0u8; TALLY_REPORT_MESSAGE_LEN];
    m[..TD].copy_from_slice(TALLY_REPORT_DOMAIN);
    m[TD..TD + 8].copy_from_slice(&window_index.to_le_bytes());
    m[TD + 8..TD + 16].copy_from_slice(&window_opened_at_slot.to_le_bytes());
    m[TD + 16..TD + 48].copy_from_slice(wallet.as_ref());
    m[TD + 48..TD + 52].copy_from_slice(&report.attempts.to_le_bytes());
    m[TD + 52..TD + 84].copy_from_slice(&report.root);
    m[TD + 84..TD + 92].copy_from_slice(&report.first_slot.to_le_bytes());
    m[TD + 92..TD + 100].copy_from_slice(&report.last_slot.to_le_bytes());
    m
}

/// The tally report packed into an accusation record's signature field (TALLY_ACCUSATION).
pub fn pack_tally(report: &TallyReport) -> [u8; 64] {
    let mut b = [0u8; 64];
    b[..32].copy_from_slice(&report.root);
    b[32..36].copy_from_slice(&report.attempts.to_le_bytes());
    b[36..44].copy_from_slice(&report.first_slot.to_le_bytes());
    b[44..52].copy_from_slice(&report.last_slot.to_le_bytes());
    b
}

/// Whether this transaction carries Solana's built-in signature check of `message` by
/// `key`, in the plain form `signed_by` accepts.
pub fn signed_in_transaction(ix_sysvar: &AccountInfo, key: &Pubkey, message: &[u8]) -> bool {
    let mut i = 0usize;
    while let Ok(ix) = solana_instructions_sysvar::load_instruction_at_checked(i, ix_sysvar) {
        if ix.program_id == ED25519_PROGRAM_ID {
            if let Some((k, signed)) = signed_by(&ix.data) {
                if k == key.as_ref() && signed == message {
                    return true;
                }
            }
        }
        i += 1;
    }
    false
}

/// Reads one instruction for Solana's built-in signature check and returns the key and
/// the message it vouches for - only if it is the plain kind: one signature, with the
/// key, the signature and the message all inside that same instruction. (The check
/// also allows them to sit in other instructions; refusing that here means nothing in
/// the transaction can stand in for the message.) The runtime has already refused the
/// whole transaction if the signature isn't good.
pub fn signed_by(data: &[u8]) -> Option<(&[u8], &[u8])> {
    const SAME_INSTRUCTION: u16 = u16::MAX;
    if data.len() < 16 || data[0] != 1 {
        return None;
    }
    let at = |i: usize| u16::from_le_bytes([data[i], data[i + 1]]);
    let (sig_at, sig_in) = (at(2) as usize, at(4));
    let (key_at, key_in) = (at(6) as usize, at(8));
    let (msg_at, msg_len, msg_in) = (at(10) as usize, at(12) as usize, at(14));
    if sig_in != SAME_INSTRUCTION || key_in != SAME_INSTRUCTION || msg_in != SAME_INSTRUCTION {
        return None;
    }
    if sig_at.checked_add(64)? > data.len() {
        return None;
    }
    let key = data.get(key_at..key_at.checked_add(32)?)?;
    let message = data.get(msg_at..msg_at.checked_add(msg_len)?)?;
    Some((key, message))
}

/// Whether `votes` of `committee` keepers is the 2/3 that decides (as for a fact).
pub fn two_thirds(votes: usize, committee: usize) -> bool {
    committee > 0 && (votes as u64) * KEEPER_CONSENSUS_DENOMINATOR >= (committee as u64) * KEEPER_CONSENSUS_NUMERATOR
}

// --- reached ---------------------------------------------------------------------------

/// A keeper on duty marks the indexers it reached this period (13M). The indexers'
/// records are the remaining accounts (writable).
///
/// Never fails for a keeper that turns out not to be on duty, nor for a record that
/// isn't an indexer's: it does nothing instead, so that sending it in the same
/// transaction as the keeper's own heartbeat can't cost the keeper that heartbeat.
#[derive(Accounts)]
pub struct MarkIndexers<'info> {
    pub keeper: Signer<'info>,

    #[account(
        seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, ziran_keeper::KeeperOperator>>,

    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    /// The newest window: its keepers on duty are who may mark. Before any window
    /// exists (the Genesis countdown), and until window 0's keepers are drawn, nobody
    /// is on duty yet: then every active keeper may mark, and "more than half" is of
    /// all of them.
    ///
    /// Not tied to the newest window's address here: a window can open between a
    /// keeper building this and it landing, and that must not fail the transaction
    /// (its heartbeat rides along). A window that is no longer the newest marks nothing.
    pub window: Option<Box<Account<'info, MiningWindow>>>,

    #[account(
        seeds = [ziran_keeper::REGISTRY_SEED],
        bump = keeper_registry.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_registry: Box<Account<'info, ziran_keeper::KeeperRegistry>>,

    /// CHECK: this program's PDA that signs for ziran-indexer.
    #[account(seeds = [SLASHER_SEED], bump)]
    pub slasher: UncheckedAccount<'info>,

    pub ziran_indexer_program: Program<'info, ZiranIndexer>,
}

pub fn mark_indexers_handler<'info>(ctx: Context<'_, '_, 'info, 'info, MarkIndexers<'info>>) -> Result<()> {
    let keeper = ctx.accounts.keeper.key();
    // Only keepers on the duty list mark (28B): a keeper still seasoning has no say in
    // an indexer's pay.
    if !ctx.accounts.keeper_operator.is_seasoned() {
        msg!("Not a seasoned keeper: nothing marked");
        return Ok(());
    }
    let all_keepers = before_the_draw(ctx.accounts.keeper_registry.seasoned_count);
    let newest = ctx.accounts.config.next_window_index.checked_sub(1);
    // 39V: which duty group marks - the window whose draw chose it, plus one (a window
    // not yet drawn is served by the previous window's group); 0 before window 0's draw.
    let group = match ctx.accounts.window.as_ref() {
        Some(w) if w.rotation_drawn => w.window_index + 1,
        Some(w) => w.window_index,
        None => 0,
    };
    let count = match ctx.accounts.window.as_ref() {
        // Not the newest window any more (one opened meanwhile): nothing marked.
        Some(w) if Some(w.window_index) != newest => {
            msg!("Window {} is no longer the newest: nothing marked", w.window_index);
            return Ok(());
        }
        // A window exists and its keepers are known: only they mark.
        Some(w) if !w.on_duty().is_empty() => {
            if !w.on_duty().contains(&keeper) {
                msg!("Not on duty for window {}: nothing marked", w.window_index);
                return Ok(());
            }
            w.on_duty().len() as u8
        }
        // Window 0 before its keepers are drawn: every seasoned keeper.
        Some(_) => all_keepers,
        // No window yet (the Genesis countdown): every seasoned keeper. (Once windows
        // exist, the newest one must be given.)
        None => {
            if ctx.accounts.config.next_window_index > 0 {
                msg!("The newest window wasn't given: nothing marked");
                return Ok(());
            }
            all_keepers
        }
    };
    let seeds: &[&[u8]] = &[SLASHER_SEED, &[ctx.bumps.slasher]];
    let mut marked = 0u32;
    for record in ctx.remaining_accounts {
        if *record.owner != ziran_indexer::ID || !record.is_writable {
            continue;
        }
        ziran_indexer::cpi::mark_reached(
            CpiContext::new_with_signer(
                ctx.accounts.ziran_indexer_program.to_account_info(),
                ziran_indexer::cpi::accounts::MarkReached {
                    slasher: ctx.accounts.slasher.to_account_info(),
                    operator: record.clone(),
                },
                &[seeds],
            ),
            keeper,
            count,
            group,
        )?;
        marked += 1;
    }
    msg!("Keeper {} marked {} indexers reached", keeper, marked);
    Ok(())
}

/// 39P: how many keepers count as "on duty" before window 0's rotation is drawn - every
/// seasoned keeper, but at most MAX_MARKS: an indexer's record holds at most that many
/// marks, so with 22 or more founding keepers "more than half" could never be reached.
pub fn before_the_draw(seasoned: u32) -> u8 {
    seasoned.min(ziran_indexer::MAX_MARKS as u32) as u8
}

// --- bad facts -------------------------------------------------------------------------

/// The accounts ziran-indexer's `strike` needs, shared by accusing and voting (either
/// can be the vote that decides).
macro_rules! strike {
    ($ctx:expr, $window:expr) => {{
        let seeds: &[&[u8]] = &[SLASHER_SEED, &[$ctx.bumps.slasher]];
        ziran_indexer::cpi::strike(
            CpiContext::new_with_signer(
                $ctx.accounts.ziran_indexer_program.to_account_info(),
                ziran_indexer::cpi::accounts::Strike {
                    slasher: $ctx.accounts.slasher.to_account_info(),
                    registry: $ctx.accounts.indexer_registry.to_account_info(),
                    operator: $ctx.accounts.indexer_operator.to_account_info(),
                    pending_sol: $ctx.accounts.pending_sol.to_account_info(),
                },
                &[seeds],
            ),
            $window,
        )
    }};
}

/// A keeper on duty puts a report an indexer signed on the chain as false (13K).
///
/// The transaction must also carry Solana's built-in signature check over exactly
/// this report, by the accused indexer's signing key - that is the proof it said so.
/// The keepers on duty at this moment are the ones who judge it; the accuser's vote
/// is the first.
#[derive(Accounts)]
#[instruction(wallet: Pubkey, tx_signature: [u8; 64], landing_slot: u64, report_hash: [u8; 32])]
pub struct AccuseIndexer<'info> {
    /// Pays the accusation record's deposit, which returns when the record is closed.
    #[account(mut)]
    pub keeper: Signer<'info>,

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
    pub config: Box<Account<'info, ProtocolConfig>>,

    /// The window the report is about.
    #[account(seeds = [b"window", report_window.window_index.to_le_bytes().as_ref()], bump = report_window.bump)]
    pub report_window: Box<Account<'info, MiningWindow>>,

    /// The newest window: its keepers on duty judge the accusation.
    #[account(
        seeds = [b"window", config.next_window_index.saturating_sub(1).to_le_bytes().as_ref()],
        bump = duty_window.bump,
    )]
    pub duty_window: Box<Account<'info, MiningWindow>>,

    /// The accused indexer's record.
    #[account(
        mut,
        seeds = [ziran_indexer::OPERATOR_SEED, indexer_operator.authority.as_ref()],
        bump = indexer_operator.bump,
        seeds::program = ziran_indexer::ID,
    )]
    pub indexer_operator: Box<Account<'info, ziran_indexer::IndexerOperator>>,

    #[account(
        init,
        payer = keeper,
        space = 8 + Accusation::INIT_SPACE,
        seeds = [ACCUSATION_SEED, indexer_operator.authority.as_ref(), report_hash.as_ref()],
        bump,
    )]
    pub accusation: Box<Account<'info, Accusation>>,

    /// CHECK: validated by ziran-indexer's `strike`.
    #[account(mut)]
    pub indexer_registry: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-indexer's `strike`.
    #[account(mut)]
    pub pending_sol: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs for ziran-indexer.
    #[account(seeds = [SLASHER_SEED], bump)]
    pub slasher: UncheckedAccount<'info>,
    /// CHECK: the instructions sysvar (address-checked).
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,

    pub ziran_indexer_program: Program<'info, ZiranIndexer>,
    pub system_program: Program<'info, System>,
}

pub fn accuse_indexer_handler(
    ctx: Context<AccuseIndexer>,
    wallet: Pubkey,
    tx_signature: [u8; 64],
    landing_slot: u64,
    report_hash: [u8; 32],
) -> Result<()> {
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    let keeper = ctx.accounts.keeper.key();
    let indexer = ctx.accounts.indexer_operator.authority;
    require!(
        ctx.accounts.indexer_operator.status != ziran_indexer::IndexerStatus::Slashed,
        MiningError::IndexerAlreadySlashed
    );

    // Who judges: the keepers on duty now.
    let duty = ctx.accounts.duty_window.on_duty();
    require!(!duty.is_empty(), MiningError::RotationNotDrawn);
    require!(duty.contains(&keeper), MiningError::NotOnDuty);

    // The report, exactly as the indexer would have signed it - and proof that it did.
    let report = &ctx.accounts.report_window;
    // 39N: only a report about the current window or the two before - a report judged
    // once can't be brought back once its strike has aged out.
    require!(
        report.window_index.saturating_add(ACCUSE_WITHIN_WINDOWS) >= ctx.accounts.duty_window.window_index,
        MiningError::ReportTooOld
    );
    let message = report_message(report.window_index, report.opened_at_slot, &wallet, &tx_signature, landing_slot);
    require!(hashv(&[&message]).to_bytes() == report_hash, MiningError::ReportHashMismatch);
    let ix_sysvar = ctx.accounts.instructions.to_account_info();
    let mut proven = false;
    let mut i = 0usize;
    while let Ok(ix) = solana_instructions_sysvar::load_instruction_at_checked(i, &ix_sysvar) {
        if ix.program_id == ED25519_PROGRAM_ID {
            if let Some((key, signed)) = signed_by(&ix.data) {
                if key == indexer.as_ref() && signed == message.as_slice() {
                    proven = true;
                    break;
                }
            }
        }
        i += 1;
    }
    require!(proven, MiningError::ReportNotSigned);

    let mut committee = [Pubkey::default(); MAX_FACT_VOTES];
    committee[..duty.len()].copy_from_slice(duty);
    let committee_len = duty.len() as u8;
    let opened_in_window = ctx.accounts.duty_window.window_index;

    let a = &mut ctx.accounts.accusation;
    a.indexer = indexer;
    a.accuser = keeper;
    a.window_index = report.window_index;
    a.wallet = wallet;
    a.tx_signature = tx_signature;
    a.landing_slot = landing_slot;
    a.opened_in_window = opened_in_window;
    a.opened_at = Clock::get()?.unix_timestamp;
    a.committee = committee;
    a.committee_len = committee_len;
    a.votes = vec![keeper];
    a.upheld = false;
    a.bump = ctx.bumps.accusation;
    msg!("Indexer {} accused of a false report in window {} by keeper {}", indexer, a.window_index, keeper);

    if two_thirds(1, committee_len as usize) {
        a.upheld = true;
        // 39O: the strike counts against the window it is upheld in (15C), so three
        // strikes take three windows whatever the reports were about.
        let window = opened_in_window;
        strike!(ctx, window)?;
    }
    Ok(())
}

/// 68F: a keeper on duty puts a per-wallet report an indexer signed (68D) on the chain as
/// false - its list is false, or the indexer won't hand it over. Judged exactly as a
/// per-transaction report (13K): the keepers on duty now, 2/3, one strike a window.
#[derive(Accounts)]
#[instruction(wallet: Pubkey, report: TallyReport, report_hash: [u8; 32])]
pub struct AccuseIndexerTally<'info> {
    /// Pays the accusation record's deposit, which returns when the record is closed.
    #[account(mut)]
    pub keeper: Signer<'info>,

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
    pub config: Box<Account<'info, ProtocolConfig>>,

    /// The window the report is about.
    #[account(seeds = [b"window", report_window.window_index.to_le_bytes().as_ref()], bump = report_window.bump)]
    pub report_window: Box<Account<'info, MiningWindow>>,

    /// The newest window: its keepers on duty judge the accusation.
    #[account(
        seeds = [b"window", config.next_window_index.saturating_sub(1).to_le_bytes().as_ref()],
        bump = duty_window.bump,
    )]
    pub duty_window: Box<Account<'info, MiningWindow>>,

    /// The accused indexer's record.
    #[account(
        mut,
        seeds = [ziran_indexer::OPERATOR_SEED, indexer_operator.authority.as_ref()],
        bump = indexer_operator.bump,
        seeds::program = ziran_indexer::ID,
    )]
    pub indexer_operator: Box<Account<'info, ziran_indexer::IndexerOperator>>,

    #[account(
        init,
        payer = keeper,
        space = 8 + Accusation::INIT_SPACE,
        seeds = [ACCUSATION_SEED, indexer_operator.authority.as_ref(), report_hash.as_ref()],
        bump,
    )]
    pub accusation: Box<Account<'info, Accusation>>,

    /// CHECK: validated by ziran-indexer's `strike`.
    #[account(mut)]
    pub indexer_registry: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-indexer's `strike`.
    #[account(mut)]
    pub pending_sol: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs for ziran-indexer.
    #[account(seeds = [SLASHER_SEED], bump)]
    pub slasher: UncheckedAccount<'info>,
    /// CHECK: the instructions sysvar (address-checked).
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,

    pub ziran_indexer_program: Program<'info, ZiranIndexer>,
    pub system_program: Program<'info, System>,
}

pub fn accuse_indexer_tally_handler(
    ctx: Context<AccuseIndexerTally>,
    wallet: Pubkey,
    report: TallyReport,
    report_hash: [u8; 32],
) -> Result<()> {
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    let keeper = ctx.accounts.keeper.key();
    let indexer = ctx.accounts.indexer_operator.authority;
    require!(
        ctx.accounts.indexer_operator.status != ziran_indexer::IndexerStatus::Slashed,
        MiningError::IndexerAlreadySlashed
    );
    let duty = ctx.accounts.duty_window.on_duty();
    require!(!duty.is_empty(), MiningError::RotationNotDrawn);
    require!(duty.contains(&keeper), MiningError::NotOnDuty);

    let w = &ctx.accounts.report_window;
    require!(w.tallies, MiningError::WindowUsesFacts);
    require!(
        w.window_index.saturating_add(ACCUSE_WITHIN_WINDOWS) >= ctx.accounts.duty_window.window_index,
        MiningError::ReportTooOld
    );
    let message = tally_report_message(w.window_index, w.opened_at_slot, &wallet, &report);
    require!(hashv(&[&message]).to_bytes() == report_hash, MiningError::ReportHashMismatch);
    require!(
        signed_in_transaction(&ctx.accounts.instructions.to_account_info(), &indexer, &message),
        MiningError::ReportNotSigned
    );

    let mut committee = [Pubkey::default(); MAX_FACT_VOTES];
    committee[..duty.len()].copy_from_slice(duty);
    let committee_len = duty.len() as u8;
    let opened_in_window = ctx.accounts.duty_window.window_index;

    let a = &mut ctx.accounts.accusation;
    a.indexer = indexer;
    a.accuser = keeper;
    a.window_index = w.window_index;
    a.wallet = wallet;
    a.tx_signature = pack_tally(&report);
    a.landing_slot = TALLY_ACCUSATION;
    a.opened_in_window = opened_in_window;
    a.opened_at = Clock::get()?.unix_timestamp;
    a.committee = committee;
    a.committee_len = committee_len;
    a.votes = vec![keeper];
    a.upheld = false;
    a.bump = ctx.bumps.accusation;
    msg!("Indexer {} accused of a false wallet tally in window {} by keeper {}", indexer, a.window_index, keeper);

    if two_thirds(1, committee_len as usize) {
        a.upheld = true;
        let window = opened_in_window;
        strike!(ctx, window)?;
    }
    Ok(())
}

/// Another keeper of the group judging an accusation agrees the report is false.
/// At 2/3 the indexer takes its strike.
#[derive(Accounts)]
pub struct VoteAccusation<'info> {
    pub keeper: Signer<'info>,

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
    pub config: Box<Account<'info, ProtocolConfig>>,

    /// (Only `accuse_indexer` makes these records, so being one is proof enough.)
    #[account(mut)]
    pub accusation: Box<Account<'info, Accusation>>,

    #[account(
        mut,
        seeds = [ziran_indexer::OPERATOR_SEED, accusation.indexer.as_ref()],
        bump = indexer_operator.bump,
        seeds::program = ziran_indexer::ID,
    )]
    pub indexer_operator: Box<Account<'info, ziran_indexer::IndexerOperator>>,

    /// CHECK: validated by ziran-indexer's `strike`.
    #[account(mut)]
    pub indexer_registry: UncheckedAccount<'info>,
    /// CHECK: validated by ziran-indexer's `strike`.
    #[account(mut)]
    pub pending_sol: UncheckedAccount<'info>,
    /// CHECK: this program's PDA that signs for ziran-indexer.
    #[account(seeds = [SLASHER_SEED], bump)]
    pub slasher: UncheckedAccount<'info>,

    pub ziran_indexer_program: Program<'info, ZiranIndexer>,
}

pub fn vote_accusation_handler(ctx: Context<VoteAccusation>) -> Result<()> {
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    let keeper = ctx.accounts.keeper.key();
    let newest = ctx.accounts.config.next_window_index.saturating_sub(1);
    let a = &mut ctx.accounts.accusation;
    require!(!a.upheld, MiningError::AccusationSettled);
    require!(!a.lapsed(newest, Clock::get()?.unix_timestamp), MiningError::AccusationLapsed);
    require!(a.committee().contains(&keeper), MiningError::NotInRotation);
    require!(!a.votes.contains(&keeper), MiningError::DuplicateVote);
    require!(a.votes.len() < MAX_FACT_VOTES, MiningError::TooManyVotes);
    a.votes.push(keeper);

    if two_thirds(a.votes.len(), a.committee_len as usize) {
        a.upheld = true;
        // 39O: against the window it is upheld in, the newest.
        let window = newest;
        msg!("Accusation upheld: {} of {} keepers found indexer {}'s report false", a.votes.len(), a.committee_len, a.indexer);
        strike!(ctx, window)?;
    }
    Ok(())
}

/// Permissionless: closes an accusation that is settled (upheld) or has lapsed (not
/// decided within ACCUSATION_OPEN_WINDOWS windows), returning its deposit to the
/// keeper who paid it.
#[derive(Accounts)]
pub struct CloseAccusation<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, ProtocolConfig>>,

    #[account(mut, close = accuser, has_one = accuser)]
    pub accusation: Box<Account<'info, Accusation>>,

    /// CHECK: the keeper who paid the record's deposit (checked against the record).
    #[account(mut)]
    pub accuser: UncheckedAccount<'info>,
}

pub fn close_accusation_handler(ctx: Context<CloseAccusation>) -> Result<()> {
    let newest = ctx.accounts.config.next_window_index.saturating_sub(1);
    let a = &ctx.accounts.accusation;
    require!(a.upheld || a.lapsed(newest, Clock::get()?.unix_timestamp), MiningError::AccusationStillOpen);
    Ok(())
}

impl Accusation {
    pub fn committee(&self) -> &[Pubkey] {
        &self.committee[..self.committee_len as usize]
    }
    /// Not decided in time: it was opened more than ACCUSATION_OPEN_WINDOWS windows ago.
    /// 39L: or JUDGING_MAX_SECS after it was opened, whichever comes first - no
    /// windows open during a pause or after a wind-down, so a window count alone could
    /// leave it open for good.
    pub fn lapsed(&self, newest_window: u64, now: i64) -> bool {
        !self.upheld
            && (newest_window > self.opened_in_window.saturating_add(ACCUSATION_OPEN_WINDOWS)
                || now >= self.opened_at.saturating_add(crate::constants::JUDGING_MAX_SECS))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tally_report_is_its_own_kind_of_message() {
        // 68D: a different first line and a different length from a per-transaction
        // report, so a signature over one can never be passed off as the other.
        assert_eq!(TALLY_REPORT_DOMAIN.len(), REPORT_DOMAIN.len() - 1);
        assert_ne!(TALLY_REPORT_MESSAGE_LEN, REPORT_MESSAGE_LEN);
        let r = TallyReport { attempts: 7, root: [5; 32], first_slot: 1_000, last_slot: 1_234 };
        let w = Pubkey::new_unique();
        let m = tally_report_message(9, 800, &w, &r);
        assert_eq!(&m[..TD], TALLY_REPORT_DOMAIN);
        assert_eq!(u64::from_le_bytes(m[TD..TD + 8].try_into().unwrap()), 9);
        assert_eq!(&m[TD + 16..TD + 48], w.as_ref());
        assert_eq!(u32::from_le_bytes(m[TD + 48..TD + 52].try_into().unwrap()), 7);
        assert_eq!(&m[TD + 52..TD + 84], &[5u8; 32]);
        assert_eq!(u64::from_le_bytes(m[TD + 92..TD + 100].try_into().unwrap()), 1_234);
        // and the record keeps the whole report (68F)
        let b = pack_tally(&r);
        assert_eq!(&b[..32], &[5u8; 32]);
        assert_eq!(u32::from_le_bytes(b[32..36].try_into().unwrap()), 7);
        assert_eq!(u64::from_le_bytes(b[36..44].try_into().unwrap()), 1_000);
        assert_eq!(u64::from_le_bytes(b[44..52].try_into().unwrap()), 1_234);
    }

    #[test]
    fn before_the_draw_more_than_half_is_always_within_reach() {
        // 39P: the marks needed (more than half) never exceed the marks a record holds.
        for seasoned in 0..300u32 {
            let on_duty = before_the_draw(seasoned) as usize;
            assert!(on_duty / 2 + 1 <= ziran_indexer::MAX_MARKS);
        }
        assert_eq!(before_the_draw(6), 6);
        assert_eq!(before_the_draw(30), 11);
    }

    #[test]
    fn the_report_an_indexer_signs() {
        let wallet = Pubkey::new_from_array([7; 32]);
        let m = report_message(273, 59_710_000, &wallet, &[9; 64], 59_710_509);
        // 54I: 24 bytes of "ZIRAN indexer report v1\n" (22 for the old "TAO ..."), so 144 in all.
        assert_eq!(m.len(), 144);
        assert_eq!(&m[..24], b"ZIRAN indexer report v1\n");
        assert_eq!(&m[24..32], &273u64.to_le_bytes());
        assert_eq!(&m[32..40], &59_710_000u64.to_le_bytes());
        assert_eq!(&m[40..72], &[7; 32]);
        assert_eq!(&m[72..136], &[9; 64]);
        assert_eq!(&m[136..], &59_710_509u64.to_le_bytes());
        // Any one thing different is a different report.
        assert_ne!(m, report_message(274, 59_710_000, &wallet, &[9; 64], 59_710_509));
        assert_ne!(m, report_message(273, 59_710_001, &wallet, &[9; 64], 59_710_509));
        assert_ne!(m, report_message(273, 59_710_000, &wallet, &[9; 64], 59_710_510));
    }

    /// One plain signature-check instruction: header, then key, signature, message.
    fn check_ix(key: &[u8; 32], message: &[u8]) -> Vec<u8> {
        let mut d = vec![1u8, 0];
        let (key_at, sig_at, msg_at) = (16u16, 48u16, 112u16);
        for v in [sig_at, u16::MAX, key_at, u16::MAX, msg_at, message.len() as u16, u16::MAX] {
            d.extend_from_slice(&v.to_le_bytes());
        }
        d.extend_from_slice(key);
        d.extend_from_slice(&[0u8; 64]);
        d.extend_from_slice(message);
        d
    }

    #[test]
    fn only_a_plain_signature_check_counts() {
        let d = check_ix(&[3; 32], b"hello");
        assert_eq!(signed_by(&d), Some((&[3u8; 32][..], &b"hello"[..])));
        // Two signatures in one instruction: not read (which is which?).
        let mut two = d.clone();
        two[0] = 2;
        assert_eq!(signed_by(&two), None);
        // The message, the key or the signature said to sit in another instruction: refused.
        for at in [4usize, 8, 14] {
            let mut other = d.clone();
            other[at..at + 2].copy_from_slice(&0u16.to_le_bytes());
            assert_eq!(signed_by(&other), None);
        }
        // Lengths that run past the end: refused, not a crash.
        let mut long = d.clone();
        long[12..14].copy_from_slice(&500u16.to_le_bytes());
        assert_eq!(signed_by(&long), None);
        assert_eq!(signed_by(&d[..10]), None);
        assert_eq!(signed_by(&[]), None);
    }

    #[test]
    fn an_accusation_lapses_two_windows_after_it_was_opened() {
        let mut a = Accusation {
            indexer: Pubkey::default(),
            accuser: Pubkey::default(),
            window_index: 9,
            wallet: Pubkey::default(),
            tx_signature: [0; 64],
            landing_slot: 0,
            opened_in_window: 10,
            opened_at: 1_000,
            committee: [Pubkey::default(); MAX_FACT_VOTES],
            committee_len: 7,
            votes: vec![],
            upheld: false,
            bump: 0,
        };
        // Open in the window it was opened in and the two after (15E); lapsed from the third.
        let t = 1_000;
        assert!(!a.lapsed(10, t));
        assert!(!a.lapsed(11, t));
        assert!(!a.lapsed(12, t));
        assert!(a.lapsed(13, t));
        // 39L: or once JUDGING_MAX_SECS have passed, windows or not.
        assert!(!a.lapsed(10, t + crate::constants::JUDGING_MAX_SECS - 1));
        assert!(a.lapsed(10, t + crate::constants::JUDGING_MAX_SECS));
        // Once upheld it never lapses: it is decided.
        a.upheld = true;
        assert!(!a.lapsed(99, i64::MAX));
        assert_eq!(a.committee().len(), 7);
    }

    #[test]
    fn two_thirds_of_the_group() {
        assert!(!two_thirds(4, 7));
        assert!(two_thirds(5, 7));
        assert!(!two_thirds(1, 3));
        assert!(two_thirds(2, 3));
        assert!(!two_thirds(7, 11));
        assert!(two_thirds(8, 11));
        assert!(!two_thirds(0, 0));
    }
}
