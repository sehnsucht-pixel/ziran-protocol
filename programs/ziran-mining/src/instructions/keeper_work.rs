//! Counted work (decision 17A): one small record per keeper, its tally of the
//! transactions of protocol work it signed - a vote, a window step, an outcome, a
//! payout - in the current payout day and the one before. ziran-treasury reads it at the
//! daily payout and gives the keeper back the transaction fees that work cost it
//! (decisions 17C, 17D).
//!
//! A count is added only inside a transaction that did the work: every counted
//! instruction fails if it had nothing to do, and a failed transaction counts nothing.
//! The record costs one account in each transaction - measured to leave the vote
//! batches as large as they were (tests/daemons-batch.ts).
//!
//! A keeper without a record is simply not counted; nothing it does fails for it.

use anchor_lang::prelude::*;
use ziran_treasury::payouts::{work_add, WORK_SEED};

use crate::errors::MiningError;
use crate::keepers::require_active_keeper;

/// PDA at [b"work", keeper]. Its layout is fixed by ziran-treasury, which reads it
/// (`ziran_treasury::payouts::read_work`; held together by the test below).
#[account]
#[derive(InitSpace)]
pub struct KeeperWork {
    pub keeper: Pubkey,
    /// The payout day `now` counts; `prev` is the day before it.
    pub day: i64,
    pub now: u32,
    pub prev: u32,
    pub bump: u8,
}

impl KeeperWork {
    fn add_one(&mut self) -> Result<()> {
        let period = ziran_keeper::period_of(Clock::get()?.unix_timestamp);
        let (day, now, prev) = work_add(self.day, self.now, self.prev, period, 1);
        self.day = day;
        self.now = now;
        self.prev = prev;
        Ok(())
    }
}

/// A registered keeper opens its work record, once (it pays the record's deposit).
#[derive(Accounts)]
pub struct OpenKeeperWork<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    #[account(
        seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()],
        bump = keeper_operator.bump,
        seeds::program = ziran_keeper::ID,
    )]
    pub keeper_operator: Box<Account<'info, ziran_keeper::KeeperOperator>>,
    #[account(init, payer = keeper, space = 8 + KeeperWork::INIT_SPACE, seeds = [WORK_SEED, keeper.key().as_ref()], bump)]
    pub work: Account<'info, KeeperWork>,
    pub system_program: Program<'info, System>,
}

pub fn open_keeper_work_handler(ctx: Context<OpenKeeperWork>) -> Result<()> {
    require_active_keeper(&ctx.accounts.keeper_operator)?;
    let w = &mut ctx.accounts.work;
    w.keeper = ctx.accounts.keeper.key();
    w.day = 0;
    w.now = 0;
    w.prev = 0;
    w.bump = ctx.bumps.work;
    Ok(())
}

/// A keeper that has left (or been slashed) closes its work record and takes the
/// record's deposit back to its signing key. Refused while it is still an active keeper.
#[derive(Accounts)]
pub struct CloseKeeperWork<'info> {
    #[account(mut)]
    pub keeper: Signer<'info>,
    /// CHECK: the keeper's registration in ziran-keeper, pinned to its address. It may no
    /// longer exist (the stake was withdrawn); if it does, it must not be active.
    #[account(seeds = [ziran_keeper::OPERATOR_SEED, keeper.key().as_ref()], bump, seeds::program = ziran_keeper::ID)]
    pub keeper_operator: UncheckedAccount<'info>,
    #[account(mut, close = keeper, seeds = [WORK_SEED, keeper.key().as_ref()], bump = work.bump)]
    pub work: Account<'info, KeeperWork>,
}

pub fn close_keeper_work_handler(ctx: Context<CloseKeeperWork>) -> Result<()> {
    let info = &ctx.accounts.keeper_operator;
    if *info.owner == ziran_keeper::ID {
        let data = info.try_borrow_data()?;
        let operator = ziran_keeper::KeeperOperator::try_deserialize(&mut &data[..])?;
        require!(!operator.is_active(), MiningError::StillAKeeper);
    }
    Ok(())
}

/// The instructions whose transactions are counted as keeper work (17A).
fn is_counted(data: &[u8]) -> bool {
    use anchor_lang::Discriminator;
    use crate::instruction as ix;
    let Some(tag) = data.get(..8) else { return false };
    [
        ix::OpenWindow::DISCRIMINATOR, ix::CloseWindow::DISCRIMINATOR, ix::FinalizeWindow::DISCRIMINATOR,
        ix::SubmitFacts::DISCRIMINATOR, ix::AccuseIndexer::DISCRIMINATOR, ix::VoteAccusation::DISCRIMINATOR,
        ix::VoteChallenge::DISCRIMINATOR, ix::DrawRotation::DISCRIMINATOR, ix::DrawLottery::DISCRIMINATOR,
        ix::DistributeReward::DISCRIMINATOR, ix::CaptureOutcomeRoll::DISCRIMINATOR, ix::ResolveOutcomes::DISCRIMINATOR,
        ix::CloseFacts::DISCRIMINATOR, ix::RetireWindow::DISCRIMINATOR,
    ]
    .iter()
    .any(|d| *d == tag)
}

/// 39J (17E): a transaction is counted once, whatever it holds. True only for an
/// instruction the transaction itself sends (not one called from inside another program,
/// which could repeat it), and only if no earlier instruction in the transaction was a
/// counted one of this program's. One fee, one count. Read with Solana's own record of
/// the instructions already run in this transaction, so no extra account is needed (an
/// account here cost every vote batch a fact: 4 first reports to 3, 7 agreeing votes to 6).
pub fn first_count_in_transaction() -> bool {
    use solana_instruction::{syscalls::{get_processed_sibling_instruction, get_stack_height}, TRANSACTION_LEVEL_STACK_HEIGHT};
    if get_stack_height() != TRANSACTION_LEVEL_STACK_HEIGHT {
        return false;
    }
    let mut k = 0;
    while let Some(earlier) = get_processed_sibling_instruction(k) {
        if earlier.program_id == crate::ID && is_counted(&earlier.data) {
            return false;
        }
        k += 1;
    }
    true
}

/// Counts one transaction for the keeper that signed an instruction only keepers can
/// send. `work` is the account at that keeper's work address (Anchor checked the
/// address); if the keeper never opened its record, nothing is counted. Only once per
/// transaction (39J).
pub fn count_signed(work: &AccountInfo) -> Result<()> {
    if *work.owner != crate::ID || work.data_is_empty() {
        return Ok(());
    }
    if !first_count_in_transaction() {
        return Ok(());
    }
    let mut record = {
        let data = work.try_borrow_data()?;
        KeeperWork::try_deserialize(&mut &data[..])?
    };
    record.add_one()?;
    let mut data = work.try_borrow_mut_data()?;
    record.try_serialize(&mut &mut data[..])?;
    Ok(())
}

/// Counts one transaction for a step anyone may run - only if a keeper signed as
/// `worker` and passed its own record. With neither, the step runs uncounted.
pub fn count_worker<'info>(worker: &Option<Signer<'info>>, work: &mut Option<Account<'info, KeeperWork>>) -> Result<()> {
    match (worker, work) {
        (Some(worker), Some(work)) => {
            require_keys_eq!(work.keeper, worker.key(), MiningError::NotYourWorkRecord);
            if !first_count_in_transaction() {
                return Ok(()); // 39J: this transaction is already counted
            }
            work.add_one()
        }
        (None, None) => Ok(()),
        _ => err!(MiningError::NotYourWorkRecord),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ziran_treasury::payouts::{read_work, WORK_DISCRIMINATOR, WORK_LEN};

    /// The work day is counted in ziran-keeper's heartbeat periods, so a faster build of
    /// this program must reach ziran-keeper too (it didn't at first: the practice chain
    /// counted work in 3-hour periods while the treasury paid by 8-second ones).
    #[test]
    fn this_build_counts_in_the_same_periods_as_the_treasury_pays_by() {
        #[cfg(feature = "test-timing")]
        assert_eq!(ziran_keeper::HEARTBEAT_PERIOD_SECS, 8);
        #[cfg(feature = "sim-timing")]
        assert_eq!(ziran_keeper::HEARTBEAT_PERIOD_SECS, 3 * 3600 / 10);
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        assert_eq!(ziran_keeper::HEARTBEAT_PERIOD_SECS, 3 * 3600);
    }

    #[test]
    fn the_treasury_reads_this_record_as_written() {
        assert_eq!(KeeperWork::DISCRIMINATOR, WORK_DISCRIMINATOR);
        assert_eq!(8 + KeeperWork::INIT_SPACE, WORK_LEN);
        let keeper = Pubkey::new_unique();
        let record = KeeperWork { keeper, day: 126, now: 4, prev: 5, bump: 254 };
        let mut data = Vec::new();
        record.try_serialize(&mut data).unwrap();
        assert_eq!(data.len(), WORK_LEN);
        assert_eq!(read_work(&data, &keeper, 126), 4);
        assert_eq!(read_work(&data, &keeper, 125), 5);
        assert_eq!(read_work(&data, &Pubkey::new_unique(), 126), 0);
    }

    #[test]
    fn the_counted_instructions_are_the_work_of_17a() {
        use anchor_lang::Discriminator;
        use crate::instruction as ix;
        assert!(is_counted(ix::SubmitFacts::DISCRIMINATOR));
        assert!(is_counted(ix::DistributeReward::DISCRIMINATOR));
        assert!(is_counted(ix::RetireWindow::DISCRIMINATOR));
        assert!(!is_counted(ix::BlessWallet::DISCRIMINATOR), "a wallet's own step isn't keeper work");
        assert!(!is_counted(ix::SignalPause::DISCRIMINATOR));
        assert!(!is_counted(&[1, 2, 3]));
    }

    #[test]
    fn a_facts_address_depends_on_all_its_details() {
        // 39I: another wallet or another landing slot is another record.
        let sig = [7u8; 64];
        let (w1, w2) = (Pubkey::new_unique(), Pubkey::new_unique());
        let a = crate::state::fact_seed(&sig, &w1, 100);
        assert_eq!(a, crate::state::fact_seed(&sig, &w1, 100));
        assert_ne!(a, crate::state::fact_seed(&sig, &w2, 100));
        assert_ne!(a, crate::state::fact_seed(&sig, &w1, 101));
        let mut other = sig;
        other[0] = 8;
        assert_ne!(a, crate::state::fact_seed(&other, &w1, 100));
    }
}
