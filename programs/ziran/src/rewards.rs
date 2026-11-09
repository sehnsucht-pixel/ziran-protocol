//! A seat's pay (77B, 79G, 84C, 85C-85E, 85G, 120J) as pure functions, unit-tested without a
//! chain.
//!
//! A window's reward is 100M ÷ 5,288 ZIRAN. Each seat's budget is that ÷ the NFTs that
//! existed at the close (76M). Of the budget, for each of the seat's proofs:
//! - participation: 35% ÷ 50;
//! - lottery, for the one seat drawn: 5% × the seats with proofs × its proofs ÷ 50, so a
//!   proof's expected lottery pay is 5% ÷ 50.
//! - hash (120J): a pool of 60% ÷ 50 of the budget for every proof the window's seats put in,
//!   shared equally among the window's proofs whose byte matches the roll's in its first 6
//!   bits (1 in 64, 97E). The pool can only be what the window's proofs brought in, so a
//!   window never pays more than its reward, however lucky its matches; none matching, none
//!   of it is minted. Before 120J each match paid a fixed 60% × 64 ÷ 50, which a hot window
//!   could push past its reward.
//! A full seat in a window of more than a few seats expects its whole budget. Then ×
//! maturation; the rest is never minted (76O). Exact integer arithmetic, rounding down only.

use crate::constants::{
    HASH_MATCH_BITS, MATURATION_ONE, PAY_SPLIT_BPS, SEAT_PROOF_CAP, SUPPLY_CEILING_UNITS, TOTAL_CHARACTERS,
};

/// What a window's seats bring in, all of them, for the hash pool (120J): 60% ÷ 50 of the
/// budget for each proof, in base units, before maturation.
pub fn hash_pool(window_proofs: u32, nfts: u32) -> u64 {
    if nfts == 0 {
        return 0;
    }
    let num = u128::from(SUPPLY_CEILING_UNITS) * u128::from(PAY_SPLIT_BPS[0]) * u128::from(window_proofs);
    let den = u128::from(TOTAL_CHARACTERS) * 10_000 * u128::from(SEAT_PROOF_CAP) * u128::from(nfts);
    u64::try_from(num / den).unwrap_or(u64::MAX)
}

/// A seat's pay in ZIRAN base units. `lottery_seats` is the window's seats with proofs if
/// this seat won the lottery, otherwise 0. `nfts` is the NFTs counted at the close;
/// `window_proofs` and `window_matches` the window's proofs and hash wins, all seats (120J).
pub fn seat_pay(
    proofs: u8,
    matches: u8,
    lottery_seats: u32,
    maturation: u64,
    nfts: u32,
    window_proofs: u32,
    window_matches: u32,
) -> u64 {
    if proofs == 0 || nfts == 0 {
        return 0;
    }
    let mat = u128::from(maturation.min(MATURATION_ONE));
    let [_, part_bps, lot_bps] = PAY_SPLIT_BPS.map(u128::from);
    let p = u128::from(proofs);
    // Participation and the lottery, as before 120J.
    let weighted = part_bps * p + lot_bps * u128::from(lottery_seats) * p;
    let num = u128::from(SUPPLY_CEILING_UNITS) * mat * weighted;
    let den = u128::from(TOTAL_CHARACTERS)
        * u128::from(MATURATION_ONE)
        * 10_000
        * u128::from(SEAT_PROOF_CAP)
        * u128::from(nfts);
    let base = num / den;
    // Its share of the window's hash pool (120J).
    let m = u32::from(matches).min(window_matches);
    let hash = if m == 0 {
        0
    } else {
        u128::from(hash_pool(window_proofs, nfts)) * u128::from(m) * mat
            / (u128::from(window_matches) * u128::from(MATURATION_ONE))
    };
    u64::try_from(base + hash).unwrap_or(u64::MAX)
}

/// Whether a proof's byte wins the hash: its first `HASH_MATCH_BITS` bits are the roll
/// byte's (79F, 97E).
pub fn is_match(byte: u8, roll_byte: u8) -> bool {
    (byte ^ roll_byte) >> (8 - HASH_MATCH_BITS) == 0
}

/// How many of a seat's proofs win the hash (79F, 84C).
pub fn matches(bytes: &[u8], roll_byte: u8) -> u8 {
    bytes.iter().filter(|&&b| is_match(b, roll_byte)).count() as u8
}

/// A seat's hash wins and whether it won the lottery, from its window's entry (85C-85E).
/// A window whose roll aged out uncaptured (115A) has neither: its seats are paid for
/// participation only, and the void shares are never minted.
pub fn seat_outcome(bytes: &[u8], roll_byte: u8, aged_out: bool, lottery_drawn: bool, lottery_is_this_seat: bool) -> (u8, bool) {
    if aged_out {
        return (0, false);
    }
    (matches(bytes, roll_byte), lottery_drawn && lottery_is_this_seat)
}

/// A payment cut to fit under the 100M ceiling (85G), against what has been minted over the
/// protocol's life (120J) - not the supply now, which burns lower.
pub fn within_ceiling(pay: u64, minted: u64) -> u64 {
    pay.min(SUPPLY_CEILING_UNITS.saturating_sub(minted))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::constants::HASH_ODDS;

    /// One window's reward, exactly, as a fraction of base units.
    fn reward() -> f64 {
        SUPPLY_CEILING_UNITS as f64 / f64::from(TOTAL_CHARACTERS)
    }

    #[test]
    fn participation_alone() {
        // One NFT, a full seat, fully matured, no match, no lottery: 35% of the reward.
        let pay = seat_pay(50, 0, 0, MATURATION_ONE, 1, 50, 0);
        assert!((pay as f64 - 0.35 * reward()).abs() <= 1.0, "{pay}");
        // Ten NFTs: a tenth.
        assert!((seat_pay(50, 0, 0, MATURATION_ONE, 10, 500, 0) as f64 - 0.035 * reward()).abs() <= 1.0);
        // Half the proofs: half.
        assert!((seat_pay(25, 0, 0, MATURATION_ONE, 1, 25, 0) as f64 - 0.175 * reward()).abs() <= 1.0);
    }

    #[test]
    fn the_hash_pool_is_shared_by_the_windows_matches() {
        // 120J: 10 NFTs, all full: the pool is 60% of the reward. 4 matches in the window:
        // a seat with one of them gets a quarter of it.
        let pool = hash_pool(500, 10) as f64;
        assert!((pool - 0.6 * reward()).abs() <= 1.0, "{pool}");
        let base = seat_pay(50, 0, 0, MATURATION_ONE, 10, 500, 4);
        let one = seat_pay(50, 1, 0, MATURATION_ONE, 10, 500, 4) - base;
        assert!((one as f64 - pool / 4.0).abs() <= 1.0, "{one}");
        let three = seat_pay(50, 3, 0, MATURATION_ONE, 10, 500, 4) - base;
        assert!((three as f64 - 3.0 * pool / 4.0).abs() <= 1.0);
        // The same match in a window with 40 matches is worth a tenth as much.
        let crowded = seat_pay(50, 1, 0, MATURATION_ONE, 10, 500, 40) - base;
        assert!((crowded as f64 - pool / 40.0).abs() <= 1.0);
        // Half-empty seats bring in half the pool.
        assert!((hash_pool(250, 10) as f64 - 0.3 * reward()).abs() <= 1.0);
        // No matches: none of the pool is paid.
        assert_eq!(seat_pay(50, 0, 0, MATURATION_ONE, 10, 500, 0), base);
    }

    /// `seats` full seats of pseudo-random bytes in a window of `nfts`: every seat's pay
    /// for one roll byte, the lottery to seat 0.
    fn window_pays(seats: usize, nfts: u32, roll: u8, mat: u64) -> Vec<u64> {
        let bytes: Vec<Vec<u8>> = (0..seats)
            .map(|s| (0..50u32).map(|i| ((s as u32).wrapping_mul(2_654_435_761).wrapping_add(i.wrapping_mul(40_503)).rotate_left(i % 13) >> 7) as u8).collect())
            .collect();
        let ms: Vec<u8> = bytes.iter().map(|b| matches(b, roll)).collect();
        let window_matches: u32 = ms.iter().map(|&m| u32::from(m)).sum();
        let window_proofs = 50 * seats as u32;
        (0..seats)
            .map(|s| seat_pay(50, ms[s], if s == 0 { seats as u32 } else { 0 }, mat, nfts, window_proofs, window_matches))
            .collect()
    }

    #[test]
    fn a_window_never_pays_more_than_its_reward() {
        // 120J: whatever the roll - a hot one with many matches or a cold one - a window's
        // seats together are paid at most its reward; every NFT full and matured is the most.
        for seats in [1usize, 2, 5, 40] {
            for roll in 0..=255u8 {
                let total: u64 = window_pays(seats, seats as u32, roll, MATURATION_ONE).iter().sum();
                assert!(total as f64 <= reward() + 1.0, "{seats} seats, roll {roll}: {total}");
            }
        }
        // Even if every proof matched: the pool is shared, not multiplied.
        let all = seat_pay(50, 50, 1, MATURATION_ONE, 1, 50, 50);
        assert!(all as f64 <= reward() + 1.0, "{all}");
    }

    #[test]
    fn a_full_seat_expects_its_whole_budget() {
        // Averaged over every roll byte and every seat, a full matured seat in a busy window
        // is paid its budget: the pool is always shared out when anything matches (it does
        // here for every roll), and the lottery once among the seats.
        let (seats, nfts) = (40usize, 40u32);
        let mut total = 0f64;
        for roll in 0..=255u8 {
            let pays = window_pays(seats, nfts, roll, MATURATION_ONE);
            total += pays.iter().sum::<u64>() as f64;
        }
        let per_seat = total / 256.0 / seats as f64;
        let budget = reward() / f64::from(nfts);
        assert!((per_seat / budget - 1.0).abs() < 1e-6, "{per_seat} vs {budget}");
    }

    #[test]
    fn a_proof_wins_the_hash_one_time_in_64() {
        assert_eq!(HASH_ODDS, 64);
        for b in 0..=255u8 {
            let wins = (0..=255u8).filter(|&r| is_match(b, r)).count();
            assert_eq!(wins, 4, "byte {b}: 256 / 64 roll bytes");
        }
        assert!(is_match(0b1010_1100, 0b1010_1111), "the last 2 bits don't count");
        assert!(!is_match(0b1010_1100, 0b1011_1100));
    }

    #[test]
    fn maturation_scales_pay_and_rounding_only_goes_down() {
        let full = seat_pay(50, 2, 7, MATURATION_ONE, 3, 150, 5);
        let half = seat_pay(50, 2, 7, MATURATION_ONE / 2, 3, 150, 5);
        assert!(half <= full / 2 + 1 && half + 2 >= full / 2, "{half} vs {full}");
        assert!(seat_pay(50, 2, 7, MATURATION_ONE, 3, 150, 5) >= seat_pay(49, 2, 7, MATURATION_ONE, 3, 149, 5));
        assert_eq!(seat_pay(0, 0, 0, MATURATION_ONE, 3, 100, 2), 0);
        assert_eq!(seat_pay(10, 0, 0, MATURATION_ONE, 0, 10, 0), 0);
        // A seat's matches can't be more than the window's (a bad count pays no more).
        assert_eq!(seat_pay(50, 9, 0, MATURATION_ONE, 3, 150, 2), seat_pay(50, 2, 0, MATURATION_ONE, 3, 150, 2));
    }

    #[test]
    fn the_largest_possible_pay_fits() {
        // Every proof matching, the lottery among every NFT ever, every proof of every NFT in
        // the window: no overflow.
        let p = seat_pay(50, 50, 215_859, MATURATION_ONE, 215_859, 50 * 215_859, 50);
        assert!(p > 0 && p < u64::MAX);
        // The pool is at most 60% of the reward: a window's proofs are at most 50 per NFT.
        assert!(hash_pool(50 * 215_859, 215_859) as f64 <= 0.6 * reward() + 1.0);
    }

    #[test]
    fn the_ceiling_counts_everything_minted() {
        // 120J: against the lifetime count, which a burn doesn't lower.
        assert_eq!(within_ceiling(100, 0), 100);
        assert_eq!(within_ceiling(100, SUPPLY_CEILING_UNITS - 40), 40);
        assert_eq!(within_ceiling(100, SUPPLY_CEILING_UNITS), 0);
    }

    #[test]
    fn transmuting_costs_an_81st_of_a_windows_reward() {
        // 116K: 100M / 5,288 / 81, rounded down - 233.465941988 ZIRAN.
        assert_eq!(crate::constants::TRANSMUTE_COST_UNITS, 233_465_941_988);
        let window = u128::from(SUPPLY_CEILING_UNITS) / u128::from(TOTAL_CHARACTERS);
        assert_eq!(u128::from(crate::constants::TRANSMUTE_COST_UNITS), window / 81);
    }

    #[test]
    fn an_aged_out_window_pays_participation_only() {
        // 115A: no hash wins and no lottery, whatever the bytes; participation stands.
        let bytes = [0u8; 50];
        assert_eq!(seat_outcome(&bytes, 0, false, true, true), (50, true));
        assert_eq!(seat_outcome(&bytes, 0, true, true, true), (0, false));
        let (m, won) = seat_outcome(&bytes, 0, true, false, false);
        let pay = seat_pay(50, m, if won { 9 } else { 0 }, MATURATION_ONE, 1, 50, 0);
        assert_eq!(pay, seat_pay(50, 0, 0, MATURATION_ONE, 1, 50, 0), "participation only");
        assert!((pay as f64 - 0.35 * SUPPLY_CEILING_UNITS as f64 / f64::from(TOTAL_CHARACTERS)).abs() <= 1.0);
    }

    #[test]
    fn counting_matches() {
        // 1 in 64: the first 6 bits count, so 0-3 match 2 and 4-7 don't.
        assert_eq!(matches(&[1, 2, 2, 3, 2, 4, 7, 200], 2), 5);
        assert_eq!(matches(&[], 2), 0);
    }
}
