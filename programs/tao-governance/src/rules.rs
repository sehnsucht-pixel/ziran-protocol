//! Governance rules as pure functions, unit-tested at production values
//! (ARCHITECTURE.md §1.10 and §1.18, step 4d-i decisions RRR-YYY).

/// The settings governance can change, each within fixed bounds (decision SSS/VVV).
/// Values are whole numbers in the unit the owning program stores.
pub const PARAM_AMM_FEE_BPS: u8 = 0;
pub const PARAM_KEEPER_STAKE_RATE_BPS: u8 = 1;
pub const PARAM_INDEXER_STAKE_RATE_BPS: u8 = 2;
pub const PARAM_KEEPER_UPTIME_BPS: u8 = 3;
pub const PARAM_INDEXER_UPTIME_BPS: u8 = 4;
pub const PARAM_ROTATION_SIZE: u8 = 5;
/// Not a setting: a proposal to wind the protocol down (step 4d-ii-a, decisions CCCC,
/// DDDD). Its only value is 1. One wallet, one vote; it passes only if wallets voting
/// FOR reach 60% of all wallets blessed when it opened; no timelock after it passes.
pub const PARAM_WIND_DOWN: u8 = 6;
pub const PARAM_COUNT: usize = 7;

/// Inclusive bounds for each governable setting, or None for an unknown one.
/// - AMM swap fee: 0.10%-0.50% (§1.4).
/// - Stake variable rate: 0 to double today's rate (decision VVV): keepers 0-0.10%,
///   indexers 0-0.20%. The SOL floor and cap are not governable.
/// - Uptime thresholds: keepers 85-99%, indexers 90-99% (§1.9).
/// - Keeper rotation size: 3-11 (§1.9).
pub fn bounds(param: u8) -> Option<(u64, u64)> {
    match param {
        PARAM_AMM_FEE_BPS => Some((10, 50)),
        PARAM_KEEPER_STAKE_RATE_BPS => Some((0, 10)),
        PARAM_INDEXER_STAKE_RATE_BPS => Some((0, 20)),
        PARAM_KEEPER_UPTIME_BPS => Some((8_500, 9_900)),
        PARAM_INDEXER_UPTIME_BPS => Some((9_000, 9_900)),
        PARAM_ROTATION_SIZE => Some((3, 11)),
        PARAM_WIND_DOWN => Some((1, 1)),
        _ => None,
    }
}

/// Proposal bond: 2 SOL, fixed (decision WWW-a).
pub const PROPOSAL_BOND_LAMPORTS: u64 = 2_000_000_000;

/// Quorum: at least 5% of the wallets blessed when the proposal opened must vote
/// (decision SSS - Claude's call; the docs set none).
pub const QUORUM_BPS: u64 = 500;
/// The bond comes back if quorum is reached and at least 25% of the weighted vote
/// is FOR; otherwise it goes to the treasury's pending SOL (decisions WWW-b/c).
pub const BOND_REFUND_MIN_FOR_BPS: u64 = 2_500;

const DAY: i64 = 24 * 60 * 60;
/// A year for vote-age purposes is 365.25 days, a month a twelfth of that
/// (Claude's call: calendar months vary; this keeps the tiers exact and even).
pub const YEAR_SECS: i64 = 365 * DAY + DAY / 4;
pub const SIX_MONTHS_SECS: i64 = YEAR_SECS / 2;
/// "Mined in the last 30 days" (decision RRR).
pub const ACTIVITY_WINDOW_SECS: i64 = 30 * DAY;

/// A wind-down passes with wallets FOR >= 60% of the wallets eligible (CCCC).
pub const WIND_DOWN_BPS: u64 = 6_000;

/// Voting runs 7 days (SSS); a passed change waits a 2-day timelock (TTT).
#[cfg(not(feature = "test-timing"))]
pub const VOTING_PERIOD_SECS: i64 = 7 * DAY;
#[cfg(not(feature = "test-timing"))]
pub const TIMELOCK_SECS: i64 = 2 * DAY;
#[cfg(feature = "test-timing")]
pub const VOTING_PERIOD_SECS: i64 = 40;
#[cfg(feature = "test-timing")]
pub const TIMELOCK_SECS: i64 = 10;

/// Voting power (decision RRR): 1-4 by time since blessing (0-6 months, 6-12 months,
/// 1-2 years, 2+ years), plus 1 if one of its mining attempts reached consensus in
/// the last 30 days. `last_mined_at` is 0 for a wallet that has never mined.
pub fn vote_weight(blessed_at: i64, last_mined_at: i64, now: i64) -> u64 {
    let age = now.saturating_sub(blessed_at);
    let base = if age >= 2 * YEAR_SECS {
        4
    } else if age >= YEAR_SECS {
        3
    } else if age >= SIX_MONTHS_SECS {
        2
    } else {
        1
    };
    let active = last_mined_at > 0 && now.saturating_sub(last_mined_at) <= ACTIVITY_WINDOW_SECS;
    base + u64::from(active)
}

/// Quorum (SSS): at least one voter, and voters >= 5% of the eligible wallets.
pub fn quorum_met(voters: u32, eligible: u32) -> bool {
    voters > 0 && u64::from(voters) * 10_000 >= u64::from(eligible) * QUORUM_BPS
}

/// A wind-down vote (CCCC): wallets voting FOR are at least 60% of ALL wallets that
/// were eligible (blessed before it opened) - wallets that didn't vote count as "no".
pub fn wind_down_passes(wallets_for: u64, eligible: u32) -> bool {
    wallets_for > 0 && u128::from(wallets_for) * 10_000 >= u128::from(eligible) * u128::from(WIND_DOWN_BPS)
}

/// Passes (SSS): quorum, and a simple majority of weighted votes. A tie fails.
pub fn passes(votes_for: u64, votes_against: u64, quorum: bool) -> bool {
    quorum && votes_for > votes_against
}

/// The bond comes back (WWW-b) if quorum was reached and FOR has at least 25% of
/// the weighted vote - so an honest proposal that loses keeps its bond, while one
/// nobody votes on, or nearly everybody votes down, forfeits it.
pub fn bond_refunded(votes_for: u64, votes_against: u64, quorum: bool) -> bool {
    let total = u128::from(votes_for) + u128::from(votes_against);
    quorum && total > 0 && u128::from(votes_for) * 10_000 >= total * u128::from(BOND_REFUND_MIN_FOR_BPS)
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_800_000_000;

    #[test]
    fn weight_by_age_tiers() {
        assert_eq!(vote_weight(T0, 0, T0), 1);
        assert_eq!(vote_weight(T0, 0, T0 + SIX_MONTHS_SECS - 1), 1);
        assert_eq!(vote_weight(T0, 0, T0 + SIX_MONTHS_SECS), 2);
        assert_eq!(vote_weight(T0, 0, T0 + YEAR_SECS - 1), 2);
        assert_eq!(vote_weight(T0, 0, T0 + YEAR_SECS), 3);
        assert_eq!(vote_weight(T0, 0, T0 + 2 * YEAR_SECS - 1), 3);
        assert_eq!(vote_weight(T0, 0, T0 + 2 * YEAR_SECS), 4);
        assert_eq!(vote_weight(T0, 0, T0 + 10 * YEAR_SECS), 4);
        // A clock before the blessing (can't happen) counts as brand new.
        assert_eq!(vote_weight(T0, 0, T0 - 5), 1);
    }

    #[test]
    fn activity_bonus_is_30_days() {
        let now = T0 + 3 * YEAR_SECS;
        assert_eq!(vote_weight(T0, now, now), 5, "maximum is 5");
        assert_eq!(vote_weight(T0, now - ACTIVITY_WINDOW_SECS, now), 5);
        assert_eq!(vote_weight(T0, now - ACTIVITY_WINDOW_SECS - 1, now), 4);
        assert_eq!(vote_weight(T0, 0, now), 4, "never mined");
        assert_eq!(vote_weight(T0, T0 + 10, T0 + 20), 2);
    }

    #[test]
    fn quorum_is_five_percent_of_eligible_wallets() {
        assert!(!quorum_met(0, 0));
        assert!(!quorum_met(0, 10));
        assert!(quorum_met(1, 1));
        assert!(quorum_met(1, 20));
        assert!(!quorum_met(1, 21));
        assert!(quorum_met(2, 21));
        // ~225,000 wallets ever: 11,250 must vote.
        assert!(!quorum_met(11_249, 225_000));
        assert!(quorum_met(11_250, 225_000));
        assert!(quorum_met(u32::MAX, u32::MAX));
    }

    #[test]
    fn simple_majority_ties_fail() {
        assert!(passes(3, 2, true));
        assert!(!passes(2, 2, true));
        assert!(!passes(2, 3, true));
        assert!(!passes(100, 0, false), "no quorum, no pass");
    }

    #[test]
    fn bond_rule() {
        // Passed: refunded.
        assert!(bond_refunded(6, 4, true));
        // Lost narrowly: refunded (an honest proposal isn't punished).
        assert!(bond_refunded(48, 52, true));
        // Exactly 25% FOR: refunded; just under: forfeited.
        assert!(bond_refunded(1, 3, true));
        assert!(!bond_refunded(24, 76, true));
        // No quorum: forfeited, however the votes split.
        assert!(!bond_refunded(10, 0, false));
        assert!(!bond_refunded(0, 0, true));
        assert!(bond_refunded(u64::MAX, u64::MAX, true));
    }

    #[test]
    fn wind_down_needs_60_percent_of_all_eligible_wallets() {
        assert!(wind_down_passes(60, 100));
        assert!(!wind_down_passes(59, 100), "59 of 100 is short, however few voted against");
        assert!(wind_down_passes(135_000, 225_000));
        assert!(!wind_down_passes(134_999, 225_000));
        assert!(!wind_down_passes(0, 0));
        assert!(wind_down_passes(1, 1));
        assert_eq!(bounds(PARAM_WIND_DOWN), Some((1, 1)));
    }

    #[test]
    fn bounds_match_the_spec() {
        assert_eq!(bounds(PARAM_AMM_FEE_BPS), Some((10, 50)));
        assert_eq!(bounds(PARAM_KEEPER_STAKE_RATE_BPS), Some((0, 10)));
        assert_eq!(bounds(PARAM_INDEXER_STAKE_RATE_BPS), Some((0, 20)));
        assert_eq!(bounds(PARAM_KEEPER_UPTIME_BPS), Some((8_500, 9_900)));
        assert_eq!(bounds(PARAM_INDEXER_UPTIME_BPS), Some((9_000, 9_900)));
        assert_eq!(bounds(PARAM_ROTATION_SIZE), Some((3, 11)));
        assert_eq!(bounds(PARAM_COUNT as u8), None);
        assert_eq!(PARAM_WIND_DOWN as usize, PARAM_COUNT - 1);
        // Today's values sit inside their bounds.
        let today = [30, 5, 10, 9_000, 9_500, 7];
        for (p, v) in today.iter().enumerate() {
            let (lo, hi) = bounds(p as u8).unwrap();
            assert!((lo..=hi).contains(v), "param {p}");
        }
    }

    #[test]
    fn production_timing() {
        #[cfg(not(feature = "test-timing"))]
        {
            assert_eq!(VOTING_PERIOD_SECS, 604_800);
            assert_eq!(TIMELOCK_SECS, 172_800);
        }
        assert_eq!(SIX_MONTHS_SECS, 15_778_800);
        assert_eq!(PROPOSAL_BOND_LAMPORTS, 2 * 1_000_000_000);
    }
}
