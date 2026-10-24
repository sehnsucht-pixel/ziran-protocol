//! Daily operator payouts (step 4c-ii-a, decisions HHH, III, JJJ + the dev's (c),
//! 2026-09-25).
//!
//! A payout day is 8 heartbeat periods (24 hours of on-chain time). For each role
//! (keepers, indexers), once the day is over:
//! 1. `open_payout_day` sets aside 80% of what the role's pool holds that isn't
//!    already set aside for an earlier day - in SOL, USDC and ZIRAN. The other 20%
//!    rolls on as a running reserve (III).
//! 2. During the roll call (24 h after the day; shorter in test builds), a crank
//!    checks each operator: active, above its 7-day uptime threshold as of the day's
//!    end, and present for at least one of the day's 8 periods. Its weight is the
//!    number of the day's periods it was present for, 1-8 (the dev's (c)).
//! 3. After the roll call, each operator is paid weight / total weight of the day's
//!    set-aside, straight to its own token accounts - no claiming. It must still be
//!    active when paid; if it isn't, its share stays in the pool (JJJ).

use anchor_lang::prelude::*;

/// A payout day is 8 heartbeat periods: 24 hours in production.
pub const PAYOUT_DAY_PERIODS: i64 = 8;
/// Fee refunds come first (decision 32C, replacing 17D's half): they may take up to this
/// share of a day's SOL set-aside for keepers - all of it. What is left after them is
/// shared by periods present, as before.
pub const REFUND_CAP_PCT: u64 = 100;
/// The refund per counted transaction at launch (decision 17C): Solana's base fee for
/// a one-signature transaction, in lamports. Governed, within `stake::governed_bounds`.
pub const KEEPER_REFUND_LAMPORTS: u64 = 5_000;
/// Share of the pool set aside each day; the rest rolls on as the runway reserve.
pub const PAYOUT_PCT: u64 = 80;
/// How long after a day ends the roll call stays open.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const ROLL_CALL_SECS: i64 = 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const ROLL_CALL_SECS: i64 = 12;
#[cfg(feature = "sim-timing")]
pub const ROLL_CALL_SECS: i64 = 24 * 60 * 60 / 10;

pub const KEEPER_ROLE: u8 = 0;
pub const INDEXER_ROLE: u8 = 1;
pub const PAYOUT_DAY_SEED: &[u8] = b"payout_day";
pub const PAYOUT_ENTRY_SEED: &[u8] = b"payout_entry";

/// The payout day a heartbeat period belongs to.
pub fn day_of_period(period: i64) -> i64 {
    period.div_euclid(PAYOUT_DAY_PERIODS)
}

/// First and last heartbeat periods of a payout day.
pub fn day_periods(day: i64) -> (i64, i64) {
    (day * PAYOUT_DAY_PERIODS, day * PAYOUT_DAY_PERIODS + PAYOUT_DAY_PERIODS - 1)
}

/// A presence bitmap (bit 0 = `last_period`, bit k = k periods earlier) re-based so
/// bit 0 is period `at` - earlier or later than `last_period`.
pub fn bits_as_of(bits: u64, last_period: i64, at: i64) -> u64 {
    if at >= last_period {
        let d = at - last_period;
        if d >= 64 { 0 } else { bits << d }
    } else {
        let d = last_period - at;
        if d >= 64 { 0 } else { bits >> d }
    }
}

/// Periods of `day` the operator sent a heartbeat in (0-8) - the dev's (c).
pub fn periods_present_in_day(bits: u64, last_period: i64, day: i64) -> u8 {
    let (_, last) = day_periods(day);
    let b = bits_as_of(bits, last_period, last);
    (b & ((1u64 << PAYOUT_DAY_PERIODS) - 1)).count_ones() as u8
}

/// 7-day uptime (basis points) as of period `at`, exactly as ziran-keeper and
/// ziran-indexer define it, but evaluated at a past period (the day's last) so a
/// heartbeat sent after the day doesn't disturb it.
pub fn uptime_bps_as_of(bits: u64, last_period: i64, registered_period: i64, at: i64, window_periods: u32) -> u32 {
    let window = i64::from(window_periods).min(at - registered_period + 1).max(1);
    let b = bits_as_of(bits, last_period, at);
    let mask = if window >= 64 { u64::MAX } else { (1u64 << window) - 1 };
    (u64::from((b & mask).count_ones()) * 10_000 / window as u64) as u32
}

/// An operator's share of one token: set-aside x weight / total weight, rounded down.
pub fn share(available: u64, weight: u8, total_weight: u32) -> u64 {
    if total_weight == 0 {
        return 0;
    }
    (u128::from(available) * u128::from(weight) / u128::from(total_weight)) as u64
}

// ---------------------------------------------------------------------------------
// Counted work (decision 17A). ziran-mining keeps one small record per keeper - its
// `KeeperWork`, at [b"work", keeper] - and adds one to it in every transaction of
// protocol work the keeper signs. The day and the record's byte layout are defined
// here, because ziran-mining can use this crate and not the other way round; a
// ziran-mining unit test holds its record to this layout.
// ---------------------------------------------------------------------------------
pub const WORK_SEED: &[u8] = b"work";
/// Anchor's 8-byte tag for an account named `KeeperWork`.
pub const WORK_DISCRIMINATOR: [u8; 8] = [198, 188, 1, 11, 206, 183, 100, 254];
/// tag 8 | keeper 32 | day i64 | that day's count u32 | the day before's count u32 | bump 1
pub const WORK_LEN: usize = 8 + 32 + 8 + 4 + 4 + 1;

/// Adds `units` transactions done in heartbeat period `period` to a tally of (day, that
/// day's count, the day before's count). Two days are kept because a day is paid
/// during the day after it.
pub fn work_add(day: i64, now: u32, prev: u32, period: i64, units: u32) -> (i64, u32, u32) {
    let d = day_of_period(period);
    let (day, now, prev) = if d > day {
        (d, 0, if d == day + 1 { now } else { 0 })
    } else {
        (day, now, prev) // same day (or a clock oddity): keep counting in the tally's day
    };
    (day, now.saturating_add(units), prev)
}

/// What a tally holds for payout day `day` (0 if it has moved on, or never got there).
pub fn work_in_day(tally_day: i64, now: u32, prev: u32, day: i64) -> u32 {
    if day == tally_day {
        now
    } else if day == tally_day - 1 {
        prev
    } else {
        0
    }
}

/// Reads `keeper`'s counted transactions in `day` from its work record's bytes; 0 if
/// the bytes aren't that keeper's record.
pub fn read_work(data: &[u8], keeper: &Pubkey, day: i64) -> u32 {
    if data.len() < WORK_LEN || data[..8] != WORK_DISCRIMINATOR || data[8..40] != keeper.to_bytes() {
        return 0;
    }
    let tally_day = i64::from_le_bytes(data[40..48].try_into().unwrap());
    let now = u32::from_le_bytes(data[48..52].try_into().unwrap());
    let prev = u32::from_le_bytes(data[52..56].try_into().unwrap());
    work_in_day(tally_day, now, prev, day)
}

/// SOL a keeper day gives back as fee refunds (decisions 17C, 17D): the refund per
/// counted transaction times the day's counted transactions, up to the whole of the
/// day's SOL set-aside (32C).
pub fn refund_pool(available_sol: u64, work_total: u64, refund_lamports: u64) -> u64 {
    let owed = u128::from(work_total) * u128::from(refund_lamports);
    owed.min(u128::from(available_sol) * u128::from(REFUND_CAP_PCT) / 100) as u64
}

/// One keeper's SOL for the day: its part of the refunds (by its counted transactions -
/// in full when the day can afford it, the same fraction for everyone when it can't),
/// plus its share, by periods present, of what is left. Rounded down.
pub fn keeper_sol_share(available_sol: u64, weight: u8, total_weight: u32, work: u32, work_total: u64, refund_lamports: u64) -> u64 {
    let (refund, rest) = keeper_sol_parts(available_sol, weight, total_weight, work, work_total, refund_lamports);
    refund + rest
}

/// The same, as its two parts: (fee refund, share of the rest). They go to different
/// places (32A): the refund to the keeper's signing key, which paid the fees, as plain
/// SOL; the share to its owner's wallet.
pub fn keeper_sol_parts(available_sol: u64, weight: u8, total_weight: u32, work: u32, work_total: u64, refund_lamports: u64) -> (u64, u64) {
    let pool = refund_pool(available_sol, work_total, refund_lamports);
    let refund = if work_total == 0 { 0 } else { (u128::from(pool) * u128::from(work) / u128::from(work_total)) as u64 };
    (refund, share(available_sol - pool, weight, total_weight))
}

// ---------------------------------------------------------------------------------
// Every chore counts (decision 32B, 35B). ziran-mining's tally can only see ziran-mining's
// own work. The chores a keeper runs in the other programs - pairing, fee collection,
// conversions, price readings, the daily payouts, governance steps, seasoning and
// standing down - are counted here instead, in a second small record per keeper that
// the treasury keeps itself: `ChoreTally`, at [b"chores", keeper]. The roll call adds
// the two tallies together.
// ---------------------------------------------------------------------------------
pub const CHORES_SEED: &[u8] = b"chores";

/// PDA [b"chores", keeper]: the keeper's counted chore transactions in the current
/// payout day and the one before (the same two-day shape as ziran-mining's record).
#[account]
#[derive(InitSpace)]
pub struct ChoreTally {
    pub keeper: Pubkey,
    pub day: i64,
    pub now: u32,
    pub prev: u32,
    pub bump: u8,
}

/// ziran-governance's program id and the three steps keepers crank there. Hardcoded
/// (ziran-governance depends on this crate, not the other way round); a ziran-governance
/// unit test holds them to the real ones.
pub const ZIRAN_GOVERNANCE_ID: Pubkey = pubkey!("6h75Ljftre2Sg7PRmvFF38g5KVoQye1HjrLScQHBGkxt");
pub const GOV_FINALIZE_PROPOSAL: [u8; 8] = [23, 68, 51, 167, 109, 173, 187, 164];
pub const GOV_EXECUTE_PROPOSAL: [u8; 8] = [186, 60, 116, 133, 108, 128, 111, 28];
pub const GOV_CLOSE_VOTE: [u8; 8] = [137, 152, 87, 249, 170, 239, 133, 59];

/// What one transaction holds, as far as counting a chore goes.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum ChoreCheck {
    /// One count, alongside at least one chore: counted.
    Counted,
    /// A count with no chore beside it.
    NoChore,
    /// More than one count in the transaction (it would count the same fee twice).
    CountedTwice,
}

/// Decides whether a transaction's count stands. `kinds` says, for each top-level
/// instruction: Some(true) = a chore on the list, Some(false) = a count, None = neither.
pub fn chore_check<I: Iterator<Item = Option<bool>>>(kinds: I) -> ChoreCheck {
    let (mut chores, mut counts) = (0u32, 0u32);
    for k in kinds {
        match k {
            Some(true) => chores += 1,
            Some(false) => counts += 1,
            None => {}
        }
    }
    if counts != 1 {
        ChoreCheck::CountedTwice
    } else if chores == 0 {
        ChoreCheck::NoChore
    } else {
        ChoreCheck::Counted
    }
}

/// One role's payout day. PDA [b"payout_day", role, day (i64 LE)].
#[account]
#[derive(InitSpace)]
pub struct PayoutDay {
    pub role: u8,
    pub day: i64,
    /// Set aside for this day: [SOL, USDC, ZIRAN].
    pub available: [u64; 3],
    /// Settled so far (paid, or released back to the pool for inactive operators).
    pub settled: [u64; 3],
    pub total_weight: u32,
    pub entries: u32,
    pub entries_settled: u32,
    /// Whoever paid its rent (refunded when the day is closed).
    pub opener: Pubkey,
    pub bump: u8,
    /// Keepers only (decision 17A): counted transactions of everyone on the day's roll,
    /// and the refund per transaction as it stood when the day was opened.
    pub work_total: u64,
    pub refund_lamports: u64,
}

/// One operator's place in a payout day. PDA [b"payout_entry", payout_day, authority].
#[account]
#[derive(InitSpace)]
pub struct PayoutEntry {
    pub payout_day: Pubkey,
    pub authority: Pubkey,
    /// Periods of the day present (1-8).
    pub weight: u8,
    pub rent_payer: Pubkey,
    pub bump: u8,
    /// Keepers only: its counted transactions in the day (ziran-mining's tally plus one
    /// for each period's heartbeat).
    pub work: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn days_are_eight_periods() {
        assert_eq!(day_periods(10), (80, 87));
        assert_eq!(day_of_period(87), 10);
        assert_eq!(day_of_period(88), 11);
    }

    #[test]
    fn presence_counts_only_the_days_periods() {
        // Heartbeats in every period 70..=90; day 10 is 80..=87 -> all 8.
        let mut bits = 0u64;
        for _ in 70..=90 {
            bits = (bits << 1) | 1;
        }
        assert_eq!(periods_present_in_day(bits, 90, 10), 8);
        // Present only in 83..=87 (joined mid-day) -> 5.
        let bits = 0b11111u64; // bit 0 = 87
        assert_eq!(periods_present_in_day(bits, 87, 10), 5);
        // Same, but the operator has heartbeated 3 more periods since (last = 90).
        assert_eq!(periods_present_in_day(bits << 3 | 0b111, 90, 10), 5);
        // Missed periods 81 and 84 of an otherwise full day -> 6.
        let mut b = 0u64;
        for p in 80..=87 {
            b = (b << 1) | u64::from(p != 81 && p != 84);
        }
        assert_eq!(periods_present_in_day(b, 87, 10), 6);
        // Nothing in the day (last heartbeat before it, or far after it).
        assert_eq!(periods_present_in_day(u64::MAX, 79, 10), 0);
        assert_eq!(periods_present_in_day(1, 200, 10), 0);
    }

    #[test]
    fn uptime_as_of_the_days_end_ignores_later_heartbeats() {
        // Registered at 80, present every period 80..=87, then 88 too.
        let bits = 0b1_1111_1111u64; // 80..=88, bit 0 = 88
        assert_eq!(uptime_bps_as_of(bits, 88, 80, 87, 56), 10_000);
        // Registered at 80, present 80..=86 only: 7/8 = 87.5% as of 87.
        let bits = 0b111_1111u64; // bit 0 = 86
        assert_eq!(uptime_bps_as_of(bits, 86, 80, 87, 56), 8_750);
        // Long-running operator: 54 of the last 56 periods -> 96.4%.
        let mut b = 0u64;
        for p in 0..56 {
            b = (b << 1) | u64::from(p != 10 && p != 30);
        }
        assert_eq!(uptime_bps_as_of(b, 1_055, 0, 1_055, 56), 9_642);
    }

    #[test]
    fn fee_refunds_come_first_and_may_take_the_whole_day() {
        assert_eq!(PAYOUT_DAY_PERIODS, 8);
        // A day with 1 SOL set aside; three keepers, all present 8 periods; 300 counted
        // transactions (100 / 150 / 50) at 5,000 lamports: 1,500,000 owed, paid in full.
        let sol = 1_000_000_000u64;
        assert_eq!(refund_pool(sol, 300, 5_000), 1_500_000);
        let a = keeper_sol_share(sol, 8, 24, 100, 300, 5_000);
        let b = keeper_sol_share(sol, 8, 24, 150, 300, 5_000);
        let c = keeper_sol_share(sol, 8, 24, 50, 300, 5_000);
        let rest = (sol - 1_500_000) / 3;
        assert_eq!((a, b, c), (500_000 + rest, 750_000 + rest, 250_000 + rest));
        assert!(a + b + c <= sol);
        assert_eq!(keeper_sol_parts(sol, 8, 24, 100, 300, 5_000), (500_000, rest));
        // A thin day (32C): 1,000,000 lamports set aside, 1,500,000 owed -> refunds take
        // all of it, each keeper getting the same two thirds of what it is owed, and
        // nothing is left to share by periods present.
        assert_eq!(REFUND_CAP_PCT, 100);
        assert_eq!(refund_pool(1_000_000, 300, 5_000), 1_000_000);
        let a = keeper_sol_parts(1_000_000, 8, 24, 100, 300, 5_000);
        let b = keeper_sol_parts(1_000_000, 8, 24, 150, 300, 5_000);
        let c = keeper_sol_parts(1_000_000, 8, 24, 50, 300, 5_000);
        assert_eq!((a, b, c), ((333_333, 0), (500_000, 0), (166_666, 0)));
        assert!(a.0 + b.0 + c.0 <= 1_000_000);
        // A day that can just afford them: 2,000,000 set aside -> 1,500,000 refunded in
        // full, the other 500,000 shared.
        assert_eq!(keeper_sol_parts(2_000_000, 8, 24, 100, 300, 5_000), (500_000, 166_666));
        // No counted work, or a refund of nothing: exactly the old split.
        assert_eq!(keeper_sol_share(900, 8, 24, 0, 0, 5_000), share(900, 8, 24));
        assert_eq!(keeper_sol_share(900, 6, 14, 10, 30, 0), share(900, 6, 14));
        // Nothing set aside: nothing paid, however much work.
        assert_eq!(keeper_sol_share(0, 8, 8, 1_000, 1_000, 5_000), 0);
        // Largest numbers don't overflow.
        assert!(keeper_sol_share(u64::MAX, 8, 8, u32::MAX, u64::from(u32::MAX), 50_000) <= u64::MAX);
    }

    #[test]
    fn a_count_stands_only_once_and_only_beside_a_chore() {
        use ChoreCheck::*;
        let (chore, count, other) = (Some(true), Some(false), None);
        assert_eq!(chore_check([chore, count].into_iter()), Counted);
        assert_eq!(chore_check([count, other, chore, chore].into_iter()), Counted, "several chores, one fee: one count");
        assert_eq!(chore_check([count].into_iter()), NoChore);
        assert_eq!(chore_check([other, count, other].into_iter()), NoChore);
        assert_eq!(chore_check([chore, count, count].into_iter()), CountedTwice);
        assert_eq!(chore_check([chore].into_iter()), CountedTwice, "never reached from a real count");
    }

    #[test]
    fn counted_work_keeps_the_day_and_the_day_before() {
        // Day 125 is periods 1000..=1007.
        let (d, n, p) = work_add(0, 0, 0, 1_000, 3);
        assert_eq!((d, n, p), (125, 3, 0));
        let (d, n, p) = work_add(d, n, p, 1_007, 2); // same day
        assert_eq!((d, n, p), (125, 5, 0));
        let (d, n, p) = work_add(d, n, p, 1_008, 4); // next day: today becomes yesterday
        assert_eq!((d, n, p), (126, 4, 5));
        assert_eq!((work_in_day(d, n, p, 126), work_in_day(d, n, p, 125), work_in_day(d, n, p, 124), work_in_day(d, n, p, 127)), (4, 5, 0, 0));
        let (d, n, p) = work_add(d, n, p, 1_024, 1); // two days on: yesterday had none
        assert_eq!((d, n, p), (128, 1, 0));
        // A clock oddity (an earlier period) never rewinds the tally; the count never wraps.
        assert_eq!(work_add(d, n, p, 1_000, 1), (128, 2, 0));
        assert_eq!(work_add(1, u32::MAX, 0, 8, 5).1, u32::MAX);
    }

    #[test]
    fn a_work_record_is_read_only_if_it_is_that_keepers() {
        let keeper = Pubkey::new_unique();
        let mut data = WORK_DISCRIMINATOR.to_vec();
        data.extend_from_slice(&keeper.to_bytes());
        data.extend_from_slice(&126i64.to_le_bytes());
        data.extend_from_slice(&4u32.to_le_bytes());
        data.extend_from_slice(&5u32.to_le_bytes());
        data.push(255);
        assert_eq!(data.len(), WORK_LEN);
        assert_eq!(read_work(&data, &keeper, 126), 4);
        assert_eq!(read_work(&data, &keeper, 125), 5);
        assert_eq!(read_work(&data, &keeper, 124), 0);
        assert_eq!(read_work(&data, &Pubkey::new_unique(), 126), 0, "another keeper's record");
        assert_eq!(read_work(&data[..WORK_LEN - 1], &keeper, 126), 0, "too short");
        data[0] ^= 1;
        assert_eq!(read_work(&data, &keeper, 126), 0, "some other kind of record");
        assert_eq!(read_work(&[], &keeper, 126), 0);
    }

    #[test]
    fn shares_are_proportional_to_periods_present() {
        // Full day (8) and 6 of 8: total 14.
        assert_eq!(share(1_400, 8, 14), 800);
        assert_eq!(share(1_400, 6, 14), 600);
        // Everyone full: equal split.
        assert_eq!(share(900, 8, 24), 300);
        // Rounds down; nothing if nobody qualified.
        assert_eq!(share(10, 1, 3), 3);
        assert_eq!(share(10, 8, 0), 0);
    }
}

#[cfg(all(test, feature = "sim-timing"))]
mod sim_timing_values {
    use super::*;
    #[test]
    fn durations_are_production_over_ten_and_periods_match_the_operators() {
        assert_eq!(ROLL_CALL_SECS, 86_400 / 10);
        assert_eq!(crate::terminal::LP_WITHDRAWAL_SECS, 7 * 86_400 / 10);
        // The treasury counts the operators' periods: the 10x switch must reach them too.
        assert_eq!(ziran_keeper::HEARTBEAT_PERIOD_SECS, 3 * 3600 / 10);
        assert_eq!(ziran_indexer::HEARTBEAT_PERIOD_SECS, 3 * 3600 / 10);
        assert_eq!(PAYOUT_DAY_PERIODS, 8);
        assert_eq!(crate::eternal::BURN_FLOOR_UNITS, 10_000_000 * 1_000_000_000);
        // LLLLLLLL: the pairing guard's price readings and lookback, production / 10.
        assert_eq!(crate::prices::OBS_INTERVAL_SECS, 5 * 60 / 10);
        assert_eq!(crate::prices::LOOKBACK_SECS, 30 * 60 / 10);
    }
}
