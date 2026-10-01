//! Daily operator payouts (step 4c-ii-a, decisions HHH, III, JJJ + the dev's (c),
//! 2026-09-25).
//!
//! A payout day is 8 heartbeat periods (24 hours of on-chain time). For each role
//! (keepers, indexers), once the day is over:
//! 1. `open_payout_day` sets aside 80% of what the role's pool holds that isn't
//!    already set aside for an earlier day - in SOL, USDC and TAO. The other 20%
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

/// 7-day uptime (basis points) as of period `at`, exactly as tao-keeper and
/// tao-indexer define it, but evaluated at a past period (the day's last) so a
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

/// One role's payout day. PDA [b"payout_day", role, day (i64 LE)].
#[account]
#[derive(InitSpace)]
pub struct PayoutDay {
    pub role: u8,
    pub day: i64,
    /// Set aside for this day: [SOL, USDC, TAO].
    pub available: [u64; 3],
    /// Settled so far (paid, or released back to the pool for inactive operators).
    pub settled: [u64; 3],
    pub total_weight: u32,
    pub entries: u32,
    pub entries_settled: u32,
    /// Whoever paid its rent (refunded when the day is closed).
    pub opener: Pubkey,
    pub bump: u8,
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
        assert_eq!(tao_keeper::HEARTBEAT_PERIOD_SECS, 3 * 3600 / 10);
        assert_eq!(tao_indexer::HEARTBEAT_PERIOD_SECS, 3 * 3600 / 10);
        assert_eq!(PAYOUT_DAY_PERIODS, 8);
        assert_eq!(crate::eternal::BURN_FLOOR_UNITS, 10_000_000 * 1_000_000_000);
        // LLLLLLLL: the pairing guard's price readings and lookback, production / 10.
        assert_eq!(crate::prices::OBS_INTERVAL_SECS, 5 * 60 / 10);
        assert_eq!(crate::prices::LOOKBACK_SECS, 30 * 60 / 10);
    }
}
