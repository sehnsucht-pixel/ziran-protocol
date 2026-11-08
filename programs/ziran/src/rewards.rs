//! A seat's pay (77B, 79G, 84C, 85C-85E, 85G) as pure functions, unit-tested without a
//! chain.
//!
//! A window's reward is 100M ÷ 5,288 ZIRAN. Each seat's budget is that ÷ the NFTs that
//! existed at the close (76M). Of the budget, for each of the seat's proofs:
//! - participation: 35% ÷ 50;
//! - hash: 60% × 64 ÷ 50 for each proof whose byte matches the roll's in its first 6 bits
//!   (1 in 64, 97E), so a proof's expected hash pay is 60% ÷ 50;
//! - lottery, for the one seat drawn: 5% × the seats with proofs × its proofs ÷ 50, so a
//!   proof's expected lottery pay is 5% ÷ 50.
//! A full seat's expected pay is its whole budget. Then × maturation; the rest is never
//! minted (76O). Exact integer arithmetic, rounding down only.

use crate::constants::{
    HASH_MATCH_BITS, HASH_ODDS, MATURATION_ONE, PAY_SPLIT_BPS, SEAT_PROOF_CAP, SUPPLY_CEILING_UNITS, TOTAL_CHARACTERS,
};

/// A seat's pay in ZIRAN base units. `lottery_seats` is the window's seats with proofs if
/// this seat won the lottery, otherwise 0. `nfts` is the NFTs counted at the close.
pub fn seat_pay(proofs: u8, matches: u8, lottery_seats: u32, maturation: u64, nfts: u32) -> u64 {
    if proofs == 0 || nfts == 0 {
        return 0;
    }
    let [hash_bps, part_bps, lot_bps] = PAY_SPLIT_BPS.map(u128::from);
    let p = u128::from(proofs);
    let weighted = part_bps * p + hash_bps * u128::from(HASH_ODDS) * u128::from(matches) + lot_bps * u128::from(lottery_seats) * p;
    let num = u128::from(SUPPLY_CEILING_UNITS) * u128::from(maturation.min(MATURATION_ONE)) * weighted;
    let den = u128::from(TOTAL_CHARACTERS)
        * u128::from(MATURATION_ONE)
        * 10_000
        * u128::from(SEAT_PROOF_CAP)
        * u128::from(nfts);
    u64::try_from(num / den).unwrap_or(u64::MAX)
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

/// A payment cut to fit under the 100M ceiling (85G).
pub fn within_ceiling(pay: u64, supply: u64) -> u64 {
    pay.min(SUPPLY_CEILING_UNITS.saturating_sub(supply))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One window's reward, exactly, as a fraction of base units.
    fn reward() -> f64 {
        SUPPLY_CEILING_UNITS as f64 / f64::from(TOTAL_CHARACTERS)
    }

    #[test]
    fn participation_alone() {
        // One NFT, a full seat, fully matured, no match, no lottery: 35% of the reward.
        let pay = seat_pay(50, 0, 0, MATURATION_ONE, 1);
        assert!((pay as f64 - 0.35 * reward()).abs() <= 1.0, "{pay}");
        // Ten NFTs: a tenth.
        assert!((seat_pay(50, 0, 0, MATURATION_ONE, 10) as f64 - 0.035 * reward()).abs() <= 1.0);
        // Half the proofs: half.
        assert!((seat_pay(25, 0, 0, MATURATION_ONE, 1) as f64 - 0.175 * reward()).abs() <= 1.0);
    }

    #[test]
    fn each_match_pays_its_share() {
        let one = seat_pay(50, 1, 0, MATURATION_ONE, 1) - seat_pay(50, 0, 0, MATURATION_ONE, 1);
        assert!((one as f64 - 0.6 * 64.0 / 50.0 * reward()).abs() <= 2.0, "{one}");
        let three = seat_pay(50, 3, 0, MATURATION_ONE, 1) - seat_pay(50, 0, 0, MATURATION_ONE, 1);
        assert!((three as f64 - 3.0 * one as f64).abs() <= 3.0);
    }

    #[test]
    fn a_full_seat_expects_its_whole_budget() {
        // Every proof's byte matches 4 of the 256 roll bytes (its first 6 bits), so
        // averaging over all of them gives the expected hash pay exactly; the lottery,
        // drawn among `s` seats, is won 1 time in `s`.
        let bytes: Vec<u8> = (0..50u32).map(|i| (i * 37 % 256) as u8).collect();
        let (nfts, seats) = (40u32, 30u32);
        let mut total = 0f64;
        for roll in 0..=255u8 {
            let m = matches(&bytes, roll);
            let won = seat_pay(50, m, seats, MATURATION_ONE, nfts) as f64;
            let lost = seat_pay(50, m, 0, MATURATION_ONE, nfts) as f64;
            total += won / f64::from(seats) + lost * (1.0 - 1.0 / f64::from(seats));
        }
        let expected = total / 256.0;
        let budget = reward() / f64::from(nfts);
        assert!((expected / budget - 1.0).abs() < 1e-9, "{expected} vs {budget}");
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
        let full = seat_pay(50, 2, 7, MATURATION_ONE, 3);
        let half = seat_pay(50, 2, 7, MATURATION_ONE / 2, 3);
        assert!(half == full / 2 || half + 1 == (full + 1) / 2);
        assert!(seat_pay(50, 2, 7, MATURATION_ONE, 3) >= seat_pay(49, 2, 7, MATURATION_ONE, 3));
        assert_eq!(seat_pay(0, 0, 0, MATURATION_ONE, 3), 0);
        assert_eq!(seat_pay(10, 0, 0, MATURATION_ONE, 0), 0);
    }

    #[test]
    fn the_largest_possible_pay_fits() {
        // Every proof matching, the lottery among every NFT ever: no overflow.
        let p = seat_pay(50, 50, 215_859, MATURATION_ONE, 1);
        assert!(p > 0 && p < u64::MAX);
    }

    #[test]
    fn the_ceiling_cuts_the_last_payment() {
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
        let pay = seat_pay(50, m, if won { 9 } else { 0 }, MATURATION_ONE, 1);
        assert_eq!(pay, seat_pay(50, 0, 0, MATURATION_ONE, 1), "participation only");
        assert!((pay as f64 - 0.35 * SUPPLY_CEILING_UNITS as f64 / f64::from(TOTAL_CHARACTERS)).abs() <= 1.0);
    }

    #[test]
    fn counting_matches() {
        // 1 in 64: the first 6 bits count, so 0-3 match 2 and 4-7 don't.
        assert_eq!(matches(&[1, 2, 2, 3, 2, 4, 7, 200], 2), 5);
        assert_eq!(matches(&[], 2), 0);
    }
}
