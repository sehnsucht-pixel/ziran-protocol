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
    ACCELERATION_COST_STEP_DENOMINATOR, ACCELERATION_COST_STEP_NUMERATOR, MATURATION_ONE,
    MATURATION_PERIOD_SECS, MATURATION_START, MAX_ACCELERATIONS,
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
    /// All 7 accelerations already used.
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
    Ok(step_cost(accelerations))
}

/// The cost of a wallet's acceleration number `done + 1` (`done` = how many it has
/// already used): base x (3/2)^done, in lamports (40A). Worked as base x 3^done / 2^done
/// in one division, so it is exact whenever the base divides by 2^done - and at 0.1 SOL
/// it does for every step up to the 7th.
pub fn step_cost(done: u8) -> u64 {
    let n = u32::from(done.min(MAX_ACCELERATIONS));
    let num = u128::from(ACCELERATION_COST_STEP_NUMERATOR).pow(n);
    let den = u128::from(ACCELERATION_COST_STEP_DENOMINATOR).pow(n);
    (u128::from(ACCELERATION_BASE_COST_LAMPORTS) * num / den) as u64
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
        assert_eq!(maturation(T0, T0, 7), 85 * PCT);
        assert_eq!(maturation(T0, T0 + 35 * DAY, 7), 100 * PCT); // 75% + 35% capped
        // A count above the maximum (impossible on-chain) is held to 7 boosts' worth.
        assert_eq!(maturation(T0, T0, 9), 85 * PCT);
    }

    #[test]
    fn costs_start_at_0_1_sol_rise_1_5x_and_total_about_3_217_sol() {
        let costs: Vec<u64> = (0..MAX_ACCELERATIONS).map(step_cost).collect();
        assert_eq!(
            costs,
            vec![100_000_000, 150_000_000, 225_000_000, 337_500_000, 506_250_000, 759_375_000, 1_139_062_500]
        );
        assert_eq!(costs.iter().sum::<u64>(), 3_217_187_500); // 3.2171875 SOL for all 7
        // Exact: each step is precisely 1.5x the one before, nothing rounded.
        for k in 1..costs.len() {
            assert_eq!(costs[k] * 2, costs[k - 1] * 3);
        }
    }

    #[test]
    fn first_acceleration_has_no_cooldown() {
        assert_eq!(acceleration_cost(T0, 0, 0, T0), Ok(100_000_000));
    }

    #[test]
    fn three_day_cooldown_between_accelerations() {
        let last = T0 + DAY;
        assert_eq!(
            acceleration_cost(T0, 1, last, last + 3 * DAY - 1),
            Err(AccelerationRefusal::CooldownActive)
        );
        assert_eq!(acceleration_cost(T0, 1, last, last + 3 * DAY), Ok(150_000_000));
    }

    #[test]
    fn at_most_7_accelerations() {
        // The 7th is allowed (on a slow wallet still below 100%)...
        assert_eq!(acceleration_cost(T0, 6, T0, T0 + 3 * DAY), Ok(1_139_062_500));
        // ...an 8th never is.
        assert_eq!(
            acceleration_cost(T0, 7, T0, T0 + 30 * DAY),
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
        assert_eq!(acceleration_cost(T0, 0, 0, T0 + 69 * DAY), Ok(100_000_000));
        assert_eq!(maturation(T0, T0 + 69 * DAY, 1), MATURATION_ONE);
    }

    #[test]
    fn fastest_full_maturation_is_still_21_days_with_7_boosts() {
        // Boost on day 0, 3, 6 ... 18 (7 boosts), as fast as the cooldown allows.
        let at = |d: i64| maturation(T0, T0 + d * DAY, (d / 3 + 1).min(7) as u8);
        // Day 18, right after the 7th: 50% + 18/70 of 50% + 35% = 97.857...% - the "98%".
        assert_eq!(at(18), 50 * PCT + 128_571_428 + 35 * PCT);
        assert!(at(20) < MATURATION_ONE);
        // Time alone closes the last 2.14% in exactly 3 days: 100% on day 21, the same
        // day 8 boosts reached under the old rule - so dropping the 8th costs no speed.
        assert_eq!(at(21), MATURATION_ONE);
        // And on day 21 the chain would refuse a further boost anyway.
        assert_eq!(
            acceleration_cost(T0, 7, T0 + 18 * DAY, T0 + 21 * DAY),
            Err(AccelerationRefusal::MaxReached)
        );
    }
}
