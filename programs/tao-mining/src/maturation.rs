//! Maturation and acceleration math (ARCHITECTURE.md §1.7), as pure functions so the
//! production values (70 days, 3-day cooldowns) are unit-tested exactly - the
//! local-validator tests run on shortened `test-timing` durations.
//!
//! maturation = min(100%, 50% + 50% × min(elapsed, 70 days) / 70 days + 5% × accelerations)
//!
//! Fixed-point: MATURATION_ONE (1e9) = 100%. Rounds down, so a wallet is never
//! credited more maturation than it has earned; it still reaches exactly 100% at
//! exactly 70 days.

use crate::constants::{
    ACCELERATION_BASE_COST_LAMPORTS, ACCELERATION_BONUS, ACCELERATION_COOLDOWN_SECS,
    MATURATION_ONE, MATURATION_PERIOD_SECS, MATURATION_START, MAX_ACCELERATIONS,
};

/// Maturation (MATURATION_ONE = 100%) of a wallet blessed at `blessed_at` with
/// `accelerations` boosts, at time `now`. Capped at 100%.
pub fn maturation(blessed_at: i64, now: i64, accelerations: u8) -> u64 {
    let elapsed = now.saturating_sub(blessed_at).clamp(0, MATURATION_PERIOD_SECS) as u128;
    let natural = (u128::from(MATURATION_ONE - MATURATION_START) * elapsed
        / MATURATION_PERIOD_SECS as u128) as u64;
    let bonus = ACCELERATION_BONUS * u64::from(accelerations.min(MAX_ACCELERATIONS));
    (MATURATION_START + natural + bonus).min(MATURATION_ONE)
}

/// Why an acceleration is refused.
#[derive(Debug, PartialEq, Eq)]
pub enum AccelerationRefusal {
    /// All 8 accelerations already used.
    MaxReached,
    /// Less than 3 days since the previous acceleration.
    CooldownActive,
    /// Already at 100% - the protocol doesn't take SOL for nothing.
    FullyMatured,
}

/// Validates the wallet's next acceleration at time `now` and returns its cost in
/// lamports. `last_acceleration_at` is ignored for the first one (no cooldown before
/// the first boost - dev, 2026-09-22).
pub fn acceleration_cost(
    blessed_at: i64,
    accelerations: u8,
    last_acceleration_at: i64,
    now: i64,
) -> Result<u64, AccelerationRefusal> {
    if accelerations >= MAX_ACCELERATIONS {
        return Err(AccelerationRefusal::MaxReached);
    }
    if accelerations > 0 && now < last_acceleration_at.saturating_add(ACCELERATION_COOLDOWN_SECS) {
        return Err(AccelerationRefusal::CooldownActive);
    }
    if maturation(blessed_at, now, accelerations) >= MATURATION_ONE {
        return Err(AccelerationRefusal::FullyMatured);
    }
    Ok(ACCELERATION_BASE_COST_LAMPORTS << accelerations)
}

#[cfg(all(test, not(any(feature = "test-timing", feature = "sim-timing"))))]
mod tests {
    use super::*;

    const DAY: i64 = 24 * 60 * 60;
    const T0: i64 = 1_800_000_000; // an arbitrary blessing time
    const PCT: u64 = MATURATION_ONE / 100;

    #[test]
    fn natural_curve_50_to_100_over_exactly_70_days() {
        assert_eq!(maturation(T0, T0, 0), 50 * PCT);
        assert_eq!(maturation(T0, T0 + 35 * DAY, 0), 75 * PCT);
        assert_eq!(maturation(T0, T0 + 70 * DAY, 0), 100 * PCT); // exactly 100%, not 99.98%
        assert_eq!(maturation(T0, T0 + 70 * DAY - 1, 0) < MATURATION_ONE, true);
        assert_eq!(maturation(T0, T0 + 500 * DAY, 0), 100 * PCT);
        // Per-day rate is 50%/70 = 0.714285...%
        assert_eq!(maturation(T0, T0 + DAY, 0), 50 * PCT + 7_142_857);
        // A clock reading before the blessing (impossible, but defensive) is just 50%.
        assert_eq!(maturation(T0, T0 - 10, 0), 50 * PCT);
    }

    #[test]
    fn accelerations_add_5_percent_each_and_cap_at_100() {
        assert_eq!(maturation(T0, T0, 1), 55 * PCT);
        assert_eq!(maturation(T0, T0, 8), 90 * PCT);
        assert_eq!(maturation(T0, T0 + 35 * DAY, 8), 100 * PCT); // 75% + 40% capped
    }

    #[test]
    fn costs_double_from_0_01_sol_and_total_2_55_sol() {
        let costs: Vec<u64> = (0..8).map(|n| ACCELERATION_BASE_COST_LAMPORTS << n).collect();
        assert_eq!(costs[0], 10_000_000); // 0.01 SOL
        assert_eq!(costs[7], 1_280_000_000); // 1.28 SOL
        assert_eq!(costs.iter().sum::<u64>(), 2_550_000_000); // 2.55 SOL
    }

    #[test]
    fn first_acceleration_has_no_cooldown() {
        assert_eq!(acceleration_cost(T0, 0, 0, T0), Ok(10_000_000));
    }

    #[test]
    fn three_day_cooldown_between_accelerations() {
        let last = T0 + DAY;
        assert_eq!(
            acceleration_cost(T0, 1, last, last + 3 * DAY - 1),
            Err(AccelerationRefusal::CooldownActive)
        );
        assert_eq!(acceleration_cost(T0, 1, last, last + 3 * DAY), Ok(20_000_000));
    }

    #[test]
    fn at_most_8_accelerations() {
        assert_eq!(
            acceleration_cost(T0, 8, T0, T0 + 30 * DAY),
            Err(AccelerationRefusal::MaxReached)
        );
    }

    #[test]
    fn refused_once_fully_matured_but_allowed_just_below() {
        assert_eq!(
            acceleration_cost(T0, 0, 0, T0 + 70 * DAY),
            Err(AccelerationRefusal::FullyMatured)
        );
        // 99.x% is still allowed; the boost is capped at 100% by `maturation`.
        assert_eq!(acceleration_cost(T0, 0, 0, T0 + 69 * DAY), Ok(10_000_000));
        assert_eq!(maturation(T0, T0 + 69 * DAY, 1), MATURATION_ONE);
    }

    #[test]
    fn fastest_full_maturation_with_every_boost_is_21_days() {
        // Boost on day 0, 3, 6 ... 21 (8 boosts), as fast as the cooldown allows.
        let at = |d: i64| maturation(T0, T0 + d * DAY, (d / 3 + 1).min(8) as u8);
        assert!(at(20) < MATURATION_ONE);
        assert_eq!(at(21), MATURATION_ONE);
    }
}
