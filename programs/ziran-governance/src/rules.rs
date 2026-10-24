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
/// Code changes (step 4d-iii-b, decisions NNNN, OOOO, RRRR, SSSS). The value is the
/// program's index in `loader::PROGRAM_IDS` (0-5) for an upgrade; 1 for the freeze.
/// - Upgrade: install the proposal's pinned buffer into one program.
/// - Emergency upgrade: the same, in the 12-month emergency lane - only while the
///   keepers have the protocol paused or it is winding down; 2-day vote, 1-day
///   timelock, no 100-voter minimum.
/// - Freeze: remove all six upgrade keys for good.
/// All three need 2/3 of weighted votes FOR and a 10% quorum (and, but for the emergency
/// lane, at least 100 voters).
pub const PARAM_UPGRADE: u8 = 7;
pub const PARAM_EMERGENCY_UPGRADE: u8 = 8;
pub const PARAM_FREEZE: u8 = 9;
/// The fee refund per counted keeper transaction, in lamports (decision 17C); held by
/// ziran-treasury with the other operator settings.
pub const PARAM_KEEPER_REFUND_LAMPORTS: u8 = 10;
pub const PARAM_COUNT: usize = 11;

/// Whether a proposal changes code (upgrade, emergency upgrade, freeze).
pub fn is_code_change(param: u8) -> bool {
    matches!(param, PARAM_UPGRADE | PARAM_EMERGENCY_UPGRADE | PARAM_FREEZE)
}

/// Inclusive bounds for each governable setting, or None for an unknown one.
/// - AMM swap fee: 0.10%-0.50% (§1.4).
/// - Stake variable rate: 0 to double today's rate (decision VVV): keepers 0-0.20%,
///   indexers 0-0.10% (turned around with the rates, 31A). The SOL floor and cap are not governable.
/// - Uptime thresholds: keepers 85-99%, indexers 90-99% (§1.9).
/// - Keeper rotation size: 3-11 (§1.9).
/// - Keeper fee refund per counted transaction: 1,000-50,000 lamports (decision 17C).
pub fn bounds(param: u8) -> Option<(u64, u64)> {
    match param {
        PARAM_AMM_FEE_BPS => Some((10, 50)),
        PARAM_KEEPER_STAKE_RATE_BPS => Some((0, 20)),
        PARAM_INDEXER_STAKE_RATE_BPS => Some((0, 10)),
        PARAM_KEEPER_UPTIME_BPS => Some((8_500, 9_900)),
        PARAM_INDEXER_UPTIME_BPS => Some((9_000, 9_900)),
        PARAM_ROTATION_SIZE => Some((3, 11)),
        PARAM_WIND_DOWN => Some((1, 1)),
        PARAM_UPGRADE | PARAM_EMERGENCY_UPGRADE => Some((0, 5)),
        PARAM_FREEZE => Some((1, 1)),
        PARAM_KEEPER_REFUND_LAMPORTS => Some((1_000, 50_000)),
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
#[cfg(not(feature = "sim-timing"))]
pub const YEAR_SECS: i64 = 365 * DAY + DAY / 4;
#[cfg(feature = "sim-timing")]
pub const YEAR_SECS: i64 = (365 * DAY + DAY / 4) / 10;
pub const SIX_MONTHS_SECS: i64 = YEAR_SECS / 2; // 10x faster with YEAR_SECS in a sim-timing build
/// "Mined in the last 30 days" (decision RRR).
#[cfg(not(feature = "sim-timing"))]
pub const ACTIVITY_WINDOW_SECS: i64 = 30 * DAY;
#[cfg(feature = "sim-timing")]
pub const ACTIVITY_WINDOW_SECS: i64 = (30 * DAY) / 10;

/// A wind-down passes with wallets FOR >= 60% of the wallets eligible (CCCC).
pub const WIND_DOWN_BPS: u64 = 6_000;

/// Code changes (OOOO, Claude's call): 10% quorum, and FOR at least 2/3 of the
/// weighted votes.
pub const UPGRADE_QUORUM_BPS: u64 = 1_000;

/// The emergency lane (SSSS) is open for 12 months after Genesis starts.
#[cfg(not(feature = "sim-timing"))]
pub const EMERGENCY_LANE_SECS: i64 = 365 * DAY;
#[cfg(feature = "sim-timing")]
pub const EMERGENCY_LANE_SECS: i64 = (365 * DAY) / 10;

/// Voting runs 7 days (SSS); a passed change waits a 2-day timelock (TTT).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const VOTING_PERIOD_SECS: i64 = 7 * DAY;
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const TIMELOCK_SECS: i64 = 2 * DAY;
#[cfg(feature = "test-timing")]
pub const VOTING_PERIOD_SECS: i64 = 40;
#[cfg(feature = "sim-timing")]
pub const VOTING_PERIOD_SECS: i64 = 7 * DAY / 10;
#[cfg(feature = "test-timing")]
pub const TIMELOCK_SECS: i64 = 10;
#[cfg(feature = "sim-timing")]
pub const TIMELOCK_SECS: i64 = 2 * DAY / 10;

/// The emergency lane: 2-day vote, 1-day timelock (SSSS).
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const EMERGENCY_VOTING_SECS: i64 = 2 * DAY;
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const EMERGENCY_TIMELOCK_SECS: i64 = DAY;
#[cfg(feature = "test-timing")]
pub const EMERGENCY_VOTING_SECS: i64 = 15;
#[cfg(feature = "sim-timing")]
pub const EMERGENCY_VOTING_SECS: i64 = 2 * DAY / 10;
#[cfg(feature = "test-timing")]
pub const EMERGENCY_TIMELOCK_SECS: i64 = 5;
#[cfg(feature = "sim-timing")]
pub const EMERGENCY_TIMELOCK_SECS: i64 = DAY / 10;

pub fn voting_secs(param: u8) -> i64 {
    if param == PARAM_EMERGENCY_UPGRADE { EMERGENCY_VOTING_SECS } else { VOTING_PERIOD_SECS }
}

/// No timelock for a wind-down (DDDD); 1 day in the emergency lane; 2 days otherwise.
pub fn timelock_secs(param: u8) -> i64 {
    match param {
        PARAM_WIND_DOWN => 0,
        PARAM_EMERGENCY_UPGRADE => EMERGENCY_TIMELOCK_SECS,
        _ => TIMELOCK_SECS,
    }
}

/// The emergency lane is open until 12 months after Genesis starts (and before it).
pub fn emergency_lane_open(genesis_starts_at: i64, now: i64) -> bool {
    genesis_starts_at == 0 || now < genesis_starts_at.saturating_add(EMERGENCY_LANE_SECS)
}

/// 39U (D1): no wind-down vote in the first 12 months after Genesis starts (nor
/// before it) - the same 12 months as the emergency lane.
pub fn wind_down_allowed(genesis_starts_at: i64, now: i64) -> bool {
    !emergency_lane_open(genesis_starts_at, now)
}

/// 39S: settings, the freeze and the wind-down are one open proposal at a time (XXX);
/// upgrades and emergency upgrades aren't - each pins its own upload, so a junk one
/// can't hold the way for a real fix.
pub fn one_at_a_time(param: u8) -> bool {
    !matches!(param, PARAM_UPGRADE | PARAM_EMERGENCY_UPGRADE)
}

/// 39R: a passed proposal not applied within this long after its timelock ends can be
/// closed by anyone (amends AAAA). 30 days; 20 seconds in test builds.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const EXECUTION_WINDOW_SECS: i64 = 30 * DAY;
#[cfg(feature = "test-timing")]
pub const EXECUTION_WINDOW_SECS: i64 = 20;
#[cfg(feature = "sim-timing")]
pub const EXECUTION_WINDOW_SECS: i64 = 30 * DAY / 10;

pub fn expired(executable_at: i64, now: i64) -> bool {
    now >= executable_at.saturating_add(EXECUTION_WINDOW_SECS)
}

/// Normal upgrades and the freeze also need at least this many wallets voting
/// (decision UUUU): just after launch 10% is only a handful of wallets. The emergency
/// lane is exempt, so an early bug can still be fixed while paused. (8 in test builds,
/// where the suite has a few dozen wallets.)
#[cfg(not(feature = "test-timing"))]
pub const MIN_CODE_CHANGE_VOTERS: u32 = 100;
#[cfg(feature = "test-timing")]
pub const MIN_CODE_CHANGE_VOTERS: u32 = 8;

/// Quorum for this kind of proposal: 10% for code changes (plus the voter minimum for
/// normal upgrades and the freeze), 5% otherwise.
pub fn quorum_for(param: u8, voters: u32, eligible: u32) -> bool {
    let bps = if is_code_change(param) { UPGRADE_QUORUM_BPS } else { QUORUM_BPS };
    let floor = if param == PARAM_UPGRADE || param == PARAM_FREEZE { MIN_CODE_CHANGE_VOTERS } else { 1 };
    voters >= floor && voters > 0 && u64::from(voters) * 10_000 >= u64::from(eligible) * bps
}

/// Once the protocol is winding down, only code changes can be proposed (decision
/// TTTT): a bug in the wind-down, the terminal state or burn-to-claim must stay
/// fixable while funds are at stake. Setting changes and a second wind-down can't.
pub fn allowed_while_winding_down(param: u8) -> bool {
    is_code_change(param)
}

/// The emergency lane needs the protocol stopped: a keeper pause, or a wind-down
/// (which already stops everything, and after which keepers can't pause any more).
pub fn emergency_stop_in_force(paused: bool, wound_down: bool) -> bool {
    paused || wound_down
}

/// Code changes pass with quorum and FOR >= 2/3 of the weighted votes.
pub fn code_change_passes(votes_for: u64, votes_against: u64, quorum: bool) -> bool {
    quorum && votes_for > 0 && u128::from(votes_for) * 3 >= (u128::from(votes_for) + u128::from(votes_against)) * 2
}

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
    fn code_changes_need_two_thirds_and_ten_percent() {
        // 10% (the emergency lane has no voter minimum, so it shows the percentage alone).
        assert!(quorum_for(PARAM_EMERGENCY_UPGRADE, 10, 100));
        assert!(!quorum_for(PARAM_EMERGENCY_UPGRADE, 9, 100));
        assert!(quorum_for(PARAM_UPGRADE, 1_000, 10_000));
        assert!(!quorum_for(PARAM_UPGRADE, 999, 10_000));
        assert!(quorum_for(PARAM_AMM_FEE_BPS, 5, 100), "settings stay at 5%");
        assert!(quorum_for(PARAM_FREEZE, 22_500, 225_000));
        assert!(!quorum_for(PARAM_EMERGENCY_UPGRADE, 22_499, 225_000));
        assert!(code_change_passes(2, 1, true), "exactly 2/3");
        assert!(!code_change_passes(199, 101, true), "just under 2/3");
        assert!(!code_change_passes(10, 0, false), "no quorum");
        assert!(!code_change_passes(0, 0, true));
        assert!(is_code_change(PARAM_UPGRADE) && is_code_change(PARAM_EMERGENCY_UPGRADE) && is_code_change(PARAM_FREEZE));
        assert!(!is_code_change(PARAM_WIND_DOWN) && !is_code_change(PARAM_AMM_FEE_BPS));
    }

    #[test]
    fn voter_minimum_and_wind_down_rules() {
        // A tiny early electorate: 10% of 50 wallets is 5, but a normal upgrade needs 100.
        #[cfg(not(feature = "test-timing"))]
        {
            assert!(!quorum_for(PARAM_UPGRADE, 99, 50));
            assert!(quorum_for(PARAM_UPGRADE, 100, 50));
            assert!(!quorum_for(PARAM_FREEZE, 99, 500));
            assert!(quorum_for(PARAM_EMERGENCY_UPGRADE, 5, 50), "the emergency lane is exempt");
            assert!(quorum_for(PARAM_AMM_FEE_BPS, 3, 50), "settings: 5%, no minimum");
        }
        assert!(allowed_while_winding_down(PARAM_UPGRADE));
        assert!(allowed_while_winding_down(PARAM_EMERGENCY_UPGRADE));
        assert!(allowed_while_winding_down(PARAM_FREEZE));
        assert!(!allowed_while_winding_down(PARAM_AMM_FEE_BPS));
        assert!(!allowed_while_winding_down(PARAM_WIND_DOWN));
        assert!(emergency_stop_in_force(true, false) && emergency_stop_in_force(false, true));
        assert!(!emergency_stop_in_force(false, false));
    }

    #[test]
    fn emergency_lane_is_fast_and_expires_after_12_months() {
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        {
            assert_eq!(voting_secs(PARAM_EMERGENCY_UPGRADE) + timelock_secs(PARAM_EMERGENCY_UPGRADE), 3 * 24 * 3600);
            assert_eq!(voting_secs(PARAM_UPGRADE) + timelock_secs(PARAM_UPGRADE), 9 * 24 * 3600);
        }
        assert_eq!(timelock_secs(PARAM_WIND_DOWN), 0);
        let g = 1_800_000_000;
        assert!(emergency_lane_open(0, g), "before Genesis");
        assert!(emergency_lane_open(g, g + EMERGENCY_LANE_SECS - 1));
        assert!(!emergency_lane_open(g, g + EMERGENCY_LANE_SECS));
    }

    #[test]
    fn bounds_match_the_spec() {
        assert_eq!(bounds(PARAM_AMM_FEE_BPS), Some((10, 50)));
        assert_eq!(bounds(PARAM_KEEPER_STAKE_RATE_BPS), Some((0, 20)));
        assert_eq!(bounds(PARAM_INDEXER_STAKE_RATE_BPS), Some((0, 10)));
        assert_eq!(bounds(PARAM_KEEPER_UPTIME_BPS), Some((8_500, 9_900)));
        assert_eq!(bounds(PARAM_INDEXER_UPTIME_BPS), Some((9_000, 9_900)));
        assert_eq!(bounds(PARAM_ROTATION_SIZE), Some((3, 11)));
        assert_eq!(bounds(PARAM_COUNT as u8), None);
        assert_eq!(PARAM_KEEPER_REFUND_LAMPORTS as usize, PARAM_COUNT - 1);
        assert_eq!(bounds(PARAM_KEEPER_REFUND_LAMPORTS), Some((1_000, 50_000)));
        assert_eq!(bounds(PARAM_UPGRADE), Some((0, 5)));
        // Today's values sit inside their bounds.
        let today = [30, 5, 10, 9_000, 9_500, 7];
        for (p, v) in today.iter().enumerate() {
            let (lo, hi) = bounds(p as u8).unwrap();
            assert!((lo..=hi).contains(v), "param {p}");
        }
    }

    #[test]
    fn production_timing() {
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        {
            assert_eq!(VOTING_PERIOD_SECS, 604_800);
            assert_eq!(TIMELOCK_SECS, 172_800);
            assert_eq!(SIX_MONTHS_SECS, 15_778_800);
        }
        assert_eq!(PROPOSAL_BOND_LAMPORTS, 2 * 1_000_000_000);
    }
}

#[cfg(all(test, feature = "sim-timing"))]
mod sim_timing_values {
    use super::*;
    #[test]
    fn durations_are_production_over_ten() {
        assert_eq!(VOTING_PERIOD_SECS, 7 * DAY / 10);
        assert_eq!(TIMELOCK_SECS, 2 * DAY / 10);
        assert_eq!(EMERGENCY_VOTING_SECS, 2 * DAY / 10);
        assert_eq!(EMERGENCY_TIMELOCK_SECS, DAY / 10);
        assert_eq!(YEAR_SECS, (365 * DAY + DAY / 4) / 10);
        assert_eq!(SIX_MONTHS_SECS, YEAR_SECS / 2);
        assert_eq!(ACTIVITY_WINDOW_SECS, 30 * DAY / 10);
        assert_eq!(EMERGENCY_LANE_SECS, 365 * DAY / 10);
        assert_eq!(MIN_CODE_CHANGE_VOTERS, 100); // a count, not time
    }

    #[test]
    fn review_fixes_39r_39s_39u() {
        // 39S: upgrades aren't one at a time; everything else is.
        for p in 0..PARAM_COUNT as u8 {
            assert_eq!(one_at_a_time(p), p != PARAM_UPGRADE && p != PARAM_EMERGENCY_UPGRADE, "{p}");
        }
        // 39R: expires EXECUTION_WINDOW_SECS after its timelock ends.
        assert!(!expired(1_000, 1_000 + EXECUTION_WINDOW_SECS - 1));
        assert!(expired(1_000, 1_000 + EXECUTION_WINDOW_SECS));
        // 39U: no wind-down vote before Genesis or in its first 12 months.
        assert!(!wind_down_allowed(0, 10_000));
        assert!(!wind_down_allowed(1_000, 1_000 + EMERGENCY_LANE_SECS - 1));
        assert!(wind_down_allowed(1_000, 1_000 + EMERGENCY_LANE_SECS));
    }
}
