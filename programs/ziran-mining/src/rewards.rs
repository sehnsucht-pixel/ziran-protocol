//! Reward math (ARCHITECTURE.md §1.1, §1.6), as pure integer functions so every
//! number is unit-tested exactly. No floats anywhere in consensus-critical code.
//!
//! Units: ZIRAN base units (9 decimals; 1 ZIRAN = 1e9 base units).

use crate::constants::{ZIRAN_TOTAL_SUPPLY_UNITS, TOTAL_CHARACTERS};

/// ZIRAN minted for revealing character `char_index`: a flat 100M / 5,288 per
/// character (§1.1). Every character gets the same floor amount, 18,910.741301059
/// ZIRAN; the final character also gets the 8-base-unit remainder, so the total is
/// exactly 100,000,000 ZIRAN - never a fraction over or under.
pub fn reward_for_character(char_index: u32) -> u64 {
    let base = ZIRAN_TOTAL_SUPPLY_UNITS / u64::from(TOTAL_CHARACTERS);
    if char_index + 1 == TOTAL_CHARACTERS {
        base + ZIRAN_TOTAL_SUPPLY_UNITS % u64::from(TOTAL_CHARACTERS)
    } else {
        base
    }
}

/// One window's reward split into pools (§1.6). The four always sum to the reward.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub struct RewardPools {
    /// 10% - to the treasury (protocol-owned liquidity).
    pub treasury: u64,
    /// 54% - split equally among every wallet that matched.
    pub hash: u64,
    /// 31.5% - split by attempts^0.7 score among participants who didn't match.
    pub participation: u64,
    /// 4.5% - to one randomly drawn participant.
    pub lottery: u64,
}

/// The treasury's fixed 10% allocation of a character's reward (§1.6), rounded down
/// exactly as `split_reward` does. Whatever else `split_reward` gives the treasury is
/// a pool with nobody to pay (tracked separately - step 4a, decision S).
pub fn treasury_allocation(reward: u64) -> u64 {
    (u128::from(reward) * 10 / 100) as u64
}

/// Splits `reward` for a window (§1.6):
/// - no hash winners -> the 54% hash pool rolls into participation (85.5%);
/// - a pool with nobody eligible to receive it (no non-winning participants for
///   participation; no participants at all for the lottery) goes to the treasury, so
///   every character's full reward is always minted (Claude's call, flagged to
///   the dev 2026-09-22 - the docs don't cover these cases).
///
/// Rounding: treasury, hash and lottery round down; participation takes the rest.
pub fn split_reward(reward: u64, hash_winners: u32, non_winners: u32, participants: u32) -> RewardPools {
    let r = u128::from(reward);
    let mut treasury = treasury_allocation(reward);
    let mut hash = (r * 54 / 100) as u64;
    let mut lottery = (r * 45 / 1000) as u64;
    let mut participation = reward - treasury - hash - lottery;

    if hash_winners == 0 {
        participation += hash;
        hash = 0;
    }
    if non_winners == 0 {
        treasury += participation;
        participation = 0;
    }
    if participants == 0 {
        treasury += lottery;
        lottery = 0;
    }
    RewardPools { treasury, hash, participation, lottery }
}

// ---------------------------------------------------------------------------------
// Participation score: attempts^0.7 (§1.6 - diminishing returns on spamming
// transactions), computed as 2^(0.7 * log2(attempts)) in Q62 fixed point, returned
// in Q32 (1 attempt = 2^32 exactly).
// ---------------------------------------------------------------------------------

const Q: u32 = 62;
const ONE_Q62: u128 = 1 << Q;

/// EXP2_TABLE[j-1] = floor(2^(1/2^j) * 2^62), j = 1..=62. Generated offline with
/// 80-digit decimal arithmetic.
const EXP2_TABLE: [u128; 62] = [
    6521908912666391106, 5484249825272419511, 5029079263719320435,
    4815862801830788490, 4712668792719003883, 4661903986662671289,
    4636727017470743990, 4624189567668517720, 4617933561212708776,
    4614808732577250068, 4613247111281068008, 4612466498810092974,
    4612076242109103707, 4611881126141011236, 4611783571252412753,
    4611734794581956353, 4611710406440186475, 4611698212417665819,
    4611692115418496524, 4611689066921934630, 4611687542674409371,
    4611686780550835663, 4611686399489096040, 4611686208958238036,
    4611686113692811986, 4611686066060099699, 4611686042243743740,
    4611686030335565806, 4611686024381476851, 4611686021404432376,
    4611686019915910140, 4611686019171649022, 4611686018799518462,
    4611686018613453183, 4611686018520420543, 4611686018473904223,
    4611686018450646063, 4611686018439016983, 4611686018433202443,
    4611686018430295173, 4611686018428841538, 4611686018428114721,
    4611686018427751312, 4611686018427569608, 4611686018427478756,
    4611686018427433330, 4611686018427410617, 4611686018427399260,
    4611686018427393582, 4611686018427390743, 4611686018427389323,
    4611686018427388613, 4611686018427388258, 4611686018427388081,
    4611686018427387992, 4611686018427387948, 4611686018427387926,
    4611686018427387915, 4611686018427387909, 4611686018427387906,
    4611686018427387905, 4611686018427387904,];

/// log2(n) in Q62, for n >= 1.
fn log2_q62(n: u64) -> u128 {
    let int_part = 63 - n.leading_zeros(); // floor(log2 n)
    // Normalise n into y in [1, 2), held in Q62.
    let mut y: u128 = (u128::from(n) << Q) >> int_part;
    let mut result: u128 = u128::from(int_part) << Q;
    let mut bit: u128 = ONE_Q62 >> 1;
    while bit > 0 {
        y = (y * y) >> Q; // y^2 in [1, 4)
        if y >= 2 * ONE_Q62 {
            y >>= 1;
            result += bit;
        }
        bit >>= 1;
    }
    result
}

/// 2^x for x in Q62 (x < 2^62 * 64), result in Q62.
fn exp2_q62(x: u128) -> u128 {
    let int_part = (x >> Q) as u32;
    let frac = x & (ONE_Q62 - 1);
    let mut result: u128 = ONE_Q62;
    for (j, c) in EXP2_TABLE.iter().enumerate() {
        if frac & (1u128 << (Q - 1 - j as u32)) != 0 {
            result = (result * c) >> Q;
        }
    }
    result << int_part
}

/// attempts^0.7 in Q32 (2^32 = 1.0). 0 attempts scores 0.
pub fn participation_score(attempts: u32) -> u64 {
    if attempts == 0 {
        return 0;
    }
    let l = log2_q62(u64::from(attempts));
    (exp2_q62(l * 7 / 10) >> (Q - 32)) as u64
}

#[cfg(test)]
mod tests {
    use super::*;

    const ZIRAN: u64 = 1_000_000_000;

    #[test]
    fn every_character_pays_the_same_and_the_total_is_exactly_100m() {
        assert_eq!(reward_for_character(0), 18_910_741_301_059); // 18,910.741301059 ZIRAN
        assert_eq!(reward_for_character(2_000), 18_910_741_301_059);
        assert_eq!(reward_for_character(TOTAL_CHARACTERS - 1), 18_910_741_301_067);
        let total: u64 = (0..TOTAL_CHARACTERS).map(reward_for_character).sum();
        assert_eq!(total, 100_000_000 * ZIRAN);
    }

    #[test]
    fn split_matches_the_spec_percentages_and_always_sums_to_the_reward() {
        let r = reward_for_character(0);
        let p = split_reward(r, 1, 5, 6);
        assert_eq!(p.treasury, r / 10); // 10%
        assert_eq!(p.hash, (u128::from(r) * 54 / 100) as u64); // 54%
        assert_eq!(p.lottery, (u128::from(r) * 45 / 1000) as u64); // 4.5%
        // participation is the remaining 31.5%, plus the other pools' rounding
        // remainders (at most 1 base unit each = 0.000000003 ZIRAN).
        let expect_part = u128::from(r) * 315 / 1000;
        assert!((u128::from(p.participation) as i128 - expect_part as i128).abs() <= 3);
        for (w, n, total) in [(0, 0, 0), (0, 3, 3), (2, 0, 2), (2, 3, 5), (1, 1, 2)] {
            let p = split_reward(r, w, n, total);
            assert_eq!(p.treasury + p.hash + p.participation + p.lottery, r);
        }
    }

    #[test]
    fn no_hash_winners_rolls_hash_pool_into_participation() {
        let r = reward_for_character(0);
        let p = split_reward(r, 0, 4, 4);
        assert_eq!(p.hash, 0);
        let expect = u128::from(r) * 855 / 1000; // 85.5%
        assert!((u128::from(p.participation) as i128 - expect as i128).abs() <= 3);
    }

    #[test]
    fn pools_with_no_eligible_recipient_go_to_treasury() {
        let r = reward_for_character(0);
        // Everyone who participated also matched: no one to share participation.
        let p = split_reward(r, 2, 0, 2);
        assert_eq!(p.participation, 0);
        assert!(p.hash > 0 && p.lottery > 0);
        // Nobody participated at all: the whole reward goes to the treasury.
        assert_eq!(
            split_reward(r, 0, 0, 0),
            RewardPools { treasury: r, hash: 0, participation: 0, lottery: 0 }
        );
    }

    #[test]
    fn treasury_share_is_the_10_percent_allocation_plus_any_unclaimed_pools() {
        let r = reward_for_character(0);
        let alloc = treasury_allocation(r);
        assert_eq!(alloc, (u128::from(r) * 10 / 100) as u64);
        // Normal window: the treasury gets exactly its allocation.
        assert_eq!(split_reward(r, 1, 3, 4).treasury, alloc);
        assert_eq!(split_reward(r, 0, 3, 3).treasury, alloc);
        // Everyone matched: the participation pool is unclaimed.
        let p = split_reward(r, 2, 0, 2);
        let full = split_reward(r, 1, 1, 2);
        assert_eq!(p.treasury - alloc, full.participation);
        // Nobody participated: everything beyond the allocation is unclaimed.
        assert_eq!(split_reward(r, 0, 0, 0).treasury - alloc, r - alloc);
        // Last character (carries the remainder units) too.
        let last = reward_for_character(TOTAL_CHARACTERS - 1);
        assert_eq!(split_reward(last, 1, 1, 2).treasury, treasury_allocation(last));
    }

    #[test]
    fn participation_score_is_attempts_to_the_0_7() {
        assert_eq!(participation_score(0), 0);
        assert_eq!(participation_score(1), 1 << 32); // exactly 1.0
        for n in [2u32, 3, 7, 10, 100, 1_000, 12_345, 1_000_000, u32::MAX] {
            let got = participation_score(n) as f64 / (1u64 << 32) as f64;
            let want = (n as f64).powf(0.7);
            let rel = ((got - want) / want).abs();
            assert!(rel < 1e-8, "n={n}: got {got}, want {want}, rel err {rel}");
            assert!(got <= want * (1.0 + 1e-12), "never rounds up: n={n}");
        }
    }

    #[test]
    fn participation_score_is_strictly_increasing_with_diminishing_returns() {
        let mut prev = 0u64;
        let mut prev_gain = u64::MAX;
        for n in 1..=2_000u32 {
            let s = participation_score(n);
            assert!(s > prev);
            let gain = s - prev;
            assert!(gain <= prev_gain, "gain should not grow at n={n}");
            prev = s;
            prev_gain = gain;
        }
    }
}
