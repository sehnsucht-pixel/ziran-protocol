//! The terminal state and burn-to-claim (step 4d-ii-b, ARCHITECTURE.md §1.20;
//! decisions IIII-MMMM).
//!
//! After a wind-down begins (ziran-mining notifies the treasury), a 7-day LP withdrawal
//! period runs. Then, by permissionless cranks:
//! 1. `withdraw_protocol_lp`: the protocol's LP comes out of both pools.
//! 2. `sweep`: every treasury token account is emptied into the claim vaults - SOL
//!    (wrapped) into pending SOL as plain SOL, USDC into the USDC reserve - and every
//!    protocol-owned ZIRAN is burned.
//! 3. `open_claims`: once everything is swept and ZIRAN minting has ended.
//! 4. `burn_to_claim`: anyone burns ZIRAN for its share of BOTH vaults, in kind.

/// The LP withdrawal period after a wind-down begins: 7 days (docs). 30 s in test
/// builds.
#[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
pub const LP_WITHDRAWAL_SECS: i64 = 7 * 24 * 60 * 60;
#[cfg(feature = "test-timing")]
pub const LP_WITHDRAWAL_SECS: i64 = 30;
#[cfg(feature = "sim-timing")]
pub const LP_WITHDRAWAL_SECS: i64 = 7 * 24 * 60 * 60 / 10;

/// Which pools' protocol LP has been withdrawn (bit per pool).
pub const LP_SOL_POOL: u8 = 1;
pub const LP_USDC_POOL: u8 = 2;
pub const LP_BOTH: u8 = LP_SOL_POOL | LP_USDC_POOL;

/// Whether the terminal state has begun: winding down, and the LP withdrawal period
/// is over.
pub fn terminal_begun(wound_down_at: i64, now: i64) -> bool {
    wound_down_at != 0 && now >= wound_down_at.saturating_add(LP_WITHDRAWAL_SECS)
}

/// Burn-to-claim (decision JJJJ): burning `amount` of a `supply` pays
/// amount / supply of the vault, rounded down, in kind - no price needed. Each claim
/// shrinks the vault and the supply by the same fraction, so every ZIRAN gets the same
/// share whenever it's claimed (up to rounding, which stays in the vault for later
/// claimers).
pub fn claim_share(amount: u64, vault: u64, supply: u64) -> u64 {
    if supply == 0 || amount > supply {
        return 0;
    }
    (u128::from(amount) * u128::from(vault) / u128::from(supply)) as u64
}

/// A token account's balance from its raw data (SPL layout: amount at bytes 64..72),
/// or 0 for a closed / empty account.
pub fn raw_token_amount(data: &[u8]) -> u64 {
    if data.len() < 72 {
        return 0;
    }
    u64::from_le_bytes(data[64..72].try_into().unwrap())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_starts_after_the_withdrawal_period() {
        assert!(!terminal_begun(0, i64::MAX), "not winding down");
        assert!(!terminal_begun(1_000, 1_000 + LP_WITHDRAWAL_SECS - 1));
        assert!(terminal_begun(1_000, 1_000 + LP_WITHDRAWAL_SECS));
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        assert_eq!(LP_WITHDRAWAL_SECS, 604_800);
    }

    #[test]
    fn every_claim_gets_the_same_share_whatever_the_order() {
        // 1,000 SOL (lamports) and 50,000 USDC (micro) against 10M ZIRAN (units).
        let (mut sol, mut usdc, mut supply) = (1_000_000_000_000u64, 50_000_000_000u64, 10_000_000_000_000_000u64);
        let per_ziran_sol = sol as f64 / supply as f64;
        let per_ziran_usdc = usdc as f64 / supply as f64;
        // Five holders claim in turn, big and small.
        for amount in [4_000_000_000_000_000u64, 1, 2_500_000_000_000_000, 123_456_789, 3_499_999_876_543_210] {
            let s = claim_share(amount, sol, supply);
            let u = claim_share(amount, usdc, supply);
            let fair_s = amount as f64 * per_ziran_sol;
            let fair_u = amount as f64 * per_ziran_usdc;
            assert!((s as f64 - fair_s).abs() <= 1.0 + fair_s * 1e-12, "sol {s} vs {fair_s}");
            assert!((u as f64 - fair_u).abs() <= 1.0 + fair_u * 1e-12, "usdc {u} vs {fair_u}");
            sol -= s;
            usdc -= u;
            supply -= amount;
        }
        // Everything claimed: only rounding dust is left, a few units at most.
        assert_eq!(supply, 0);
        assert!(sol < 5 && usdc < 5, "dust {sol} {usdc}");
    }

    #[test]
    fn claims_cannot_take_more_than_their_share() {
        assert_eq!(claim_share(1, 1_000, 3), 333);
        assert_eq!(claim_share(3, 1_000, 3), 1_000);
        assert_eq!(claim_share(4, 1_000, 3), 0, "more than the supply");
        assert_eq!(claim_share(1, 1_000, 0), 0);
        assert_eq!(claim_share(u64::MAX, u64::MAX, u64::MAX), u64::MAX);
    }

    #[test]
    fn raw_amount_reads_the_spl_layout() {
        let mut d = vec![0u8; 165];
        d[64..72].copy_from_slice(&42u64.to_le_bytes());
        assert_eq!(raw_token_amount(&d), 42);
        assert_eq!(raw_token_amount(&[]), 0);
    }
}
