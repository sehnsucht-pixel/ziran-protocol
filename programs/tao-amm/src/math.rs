//! Pure pool math for tao-amm (ARCHITECTURE.md §1.13). Integer only; every rounding
//! choice favours the pool's liquidity providers, never the caller or the protocol.

/// Basis points: 10,000 = 100%.
pub const BPS: u128 = 10_000;
/// Default swap fee: 0.30% (§1.4).
pub const DEFAULT_FEE_BPS: u16 = 30;
/// Governable fee bounds: 0.10% - 0.50% (dev, 2026-09-24, §1.4).
pub const MIN_FEE_BPS: u16 = 10;
pub const MAX_FEE_BPS: u16 = 50;
/// Of the fees earned by protocol-owned liquidity, 40% goes to operations and 60%
/// stays in the pool (§1.9 H, decision AA).
pub const OPS_SHARE_NUM: u128 = 4;
pub const OPS_SHARE_DEN: u128 = 10;
/// LP units permanently locked at a pool's first deposit, so the pool can never be
/// emptied back to zero (the standard defence against first-depositor rounding
/// tricks).
pub const MINIMUM_LIQUIDITY: u64 = 1_000;

pub fn fee_in_bounds(fee_bps: u16) -> bool {
    (MIN_FEE_BPS..=MAX_FEE_BPS).contains(&fee_bps)
}

/// Fee charged on `amount_in`, rounded UP (the pool never undercharges).
pub fn swap_fee(amount_in: u64, fee_bps: u16) -> u64 {
    let n = u128::from(amount_in) * u128::from(fee_bps);
    n.div_ceil(BPS) as u64
}

/// Constant-product output for `amount_in` (fee included) against reserves,
/// rounded DOWN. Returns (amount_out, fee). The whole `amount_in` - fee included -
/// is added to the input reserve by the caller, so the fee stays in the pool.
pub fn swap_out(amount_in: u64, reserve_in: u64, reserve_out: u64, fee_bps: u16) -> Option<(u64, u64)> {
    if reserve_in == 0 || reserve_out == 0 {
        return None; // an empty pool has no price
    }
    let fee = swap_fee(amount_in, fee_bps);
    let net = u128::from(amount_in.checked_sub(fee)?);
    let denom = u128::from(reserve_in).checked_add(net)?;
    let out = u128::from(reserve_out).checked_mul(net)? / denom;
    Some((u64::try_from(out).ok()?, fee))
}

/// The operations share of one swap fee, owed by protocol-owned liquidity only
/// (decision AA): 40% x fee x (protocol LP / all LP), rounded DOWN.
pub fn ops_owed(fee: u64, protocol_lp: u64, lp_supply: u64) -> u64 {
    if lp_supply == 0 {
        return 0;
    }
    let n = u128::from(fee) * OPS_SHARE_NUM * u128::from(protocol_lp);
    (n / (OPS_SHARE_DEN * u128::from(lp_supply))) as u64
}

/// Integer square root (floor).
pub fn isqrt(n: u128) -> u128 {
    if n < 2 {
        return n;
    }
    // Newton's method from a power-of-two seed above the root (integers only).
    let mut x = 1u128 << (128 - n.leading_zeros()).div_ceil(2);
    loop {
        let y = (x + n / x) / 2;
        if y >= x {
            return x;
        }
        x = y;
    }
}

/// LP units for a pool's first deposit: sqrt(tao x quote) - MINIMUM_LIQUIDITY
/// (the locked part). None if the deposit is too small.
pub fn first_deposit_lp(tao: u64, quote: u64) -> Option<u64> {
    let root = isqrt(u128::from(tao) * u128::from(quote));
    let root = u64::try_from(root).ok()?;
    let lp = root.checked_sub(MINIMUM_LIQUIDITY)?;
    (lp > 0).then_some(lp)
}

/// Tokens a depositor must add for `lp` new LP units, rounded UP (they never add
/// less than their share is worth).
pub fn deposit_for_lp(lp: u64, reserve: u64, lp_supply: u64) -> Option<u64> {
    if lp_supply == 0 {
        return None;
    }
    let n = u128::from(lp).checked_mul(u128::from(reserve))?;
    u64::try_from(n.div_ceil(u128::from(lp_supply))).ok()
}

/// Tokens returned for burning `lp` LP units, rounded DOWN.
pub fn withdraw_for_lp(lp: u64, reserve: u64, lp_supply: u64) -> Option<u64> {
    if lp_supply == 0 {
        return None;
    }
    let n = u128::from(lp).checked_mul(u128::from(reserve))?;
    u64::try_from(n / u128::from(lp_supply)).ok()
}

/// Protocol LP units to cash in so that the operations fees owed (valued in the
/// quote token) come out of the protocol's own position and nobody else's. At the
/// pool's price a proportional withdrawal is worth 2 x its quote side, so burning
/// `L x owed / (2 x quote_reserve)` units takes out `owed` worth, half in quote,
/// half in TAO. Rounded DOWN (the protocol takes slightly less, never more), capped
/// at the protocol's LP balance. Returns (lp_to_burn, owed_value_settled).
///
/// The settled value is the burned units' worth rounded UP (still never more than
/// owed, because the burn itself was rounded down). So whenever anything is burned
/// the debt strictly shrinks - repeated calls can't keep cashing in protocol units
/// against a debt that never goes down. The tokens actually withdrawn round down,
/// so any rounding difference stays with the pool's LPs.
pub fn protocol_fee_burn(owed_quote: u64, quote_reserve: u64, lp_supply: u64, protocol_lp: u64) -> (u64, u64) {
    if quote_reserve == 0 || lp_supply == 0 {
        return (0, 0);
    }
    let burn = u128::from(lp_supply) * u128::from(owed_quote) / (2 * u128::from(quote_reserve));
    let burn = burn.min(u128::from(protocol_lp)) as u64;
    if burn == 0 {
        return (0, 0);
    }
    // The value those units represent, in quote, rounded UP - what's settled.
    let settled = (2 * u128::from(burn) * u128::from(quote_reserve)).div_ceil(u128::from(lp_supply)) as u64;
    (burn, settled.min(owed_quote))
}

/// Single-sided "zap" (decision HH): how much of a leftover `x` to swap into a pool
/// whose input-side reserve is `r_in`, so that what's left and what the swap returns
/// match the pool's new ratio and can be deposited together. The standard closed
/// form, with the fee charged on the input and kept in the pool:
///   s = (sqrt(r (r (2-f)^2 + 4 x (1-f))) - r (2-f)) / (2 (1-f))
/// In basis points (a = 1 - f, b = 2 - f, both x 10,000). Rounded down and never
/// more than `x`; any tiny remainder stays with the depositor for next time.
pub fn zap_swap_amount(x: u64, r_in: u64, fee_bps: u16) -> u64 {
    if x == 0 || r_in == 0 {
        return 0;
    }
    let (r, x) = (u128::from(r_in), u128::from(x));
    let a = BPS - u128::from(fee_bps);
    let b = 2 * BPS - u128::from(fee_bps);
    let inner = r * b * b + 4 * x * a * BPS; // <= ~1e27 for any real reserves
    let root = match r.checked_mul(inner) {
        Some(p) => isqrt(p),
        // Beyond u128: sqrt(r) x sqrt(inner) (a hair low, so still never too much).
        None => isqrt(r) * isqrt(inner),
    };
    let s = root.saturating_sub(r * b) / (2 * a);
    (s.min(x)) as u64
}

/// The operators' shares of a collected operations amount, in percent (decision 16A,
/// which turned decision WW's 40 / 10 around): keepers carry the costs that grow with
/// use - the chain lookups and the transaction fees - so they take the larger share.
#[anchor_lang::constant]
pub const OPS_KEEPER_PCT: u64 = 40;
#[anchor_lang::constant]
pub const OPS_INDEXER_PCT: u64 = 10;

/// Splits a collected operations amount: half to the treasury, 10% to indexers, 40% to
/// keepers - returned as (treasury, indexers, keepers). The operator shares round down;
/// the treasury takes the rest.
pub fn split_ops(amount: u64) -> (u64, u64, u64) {
    let indexers = (u128::from(amount) * u128::from(OPS_INDEXER_PCT) / 100) as u64;
    let keepers = (u128::from(amount) * u128::from(OPS_KEEPER_PCT) / 100) as u64;
    (amount - indexers - keepers, indexers, keepers)
}

/// Q64.64 price of TAO in quote units per TAO unit (reserve ratio), for the
/// time-weighted average. None if the pool is empty.
pub fn price_q64(quote_reserve: u64, tao_reserve: u64) -> Option<u128> {
    if tao_reserve == 0 {
        return None;
    }
    Some((u128::from(quote_reserve) << 64) / u128::from(tao_reserve))
}

/// a x b / d with a 256-bit intermediate (floor). None on d == 0 or if the result
/// doesn't fit in u128.
pub fn mul_div(a: u128, b: u128, d: u128) -> Option<u128> {
    if d == 0 {
        return None;
    }
    // 128x128 -> 256 multiply in 64-bit limbs.
    let (a1, a0) = (a >> 64, a & u64::MAX as u128);
    let (b1, b0) = (b >> 64, b & u64::MAX as u128);
    let p00 = a0 * b0;
    let p01 = a0 * b1;
    let p10 = a1 * b0;
    let p11 = a1 * b1;
    let mid = (p00 >> 64) + (p01 & u64::MAX as u128) + (p10 & u64::MAX as u128);
    let lo = (p00 & u64::MAX as u128) | (mid << 64);
    let hi = p11 + (p01 >> 64) + (p10 >> 64) + (mid >> 64);
    if hi == 0 {
        return Some(lo / d);
    }
    if hi >= d {
        return None; // quotient would overflow u128
    }
    // Long division of (hi:lo) by d, one bit at a time.
    let mut rem = hi;
    let mut q: u128 = 0;
    for i in (0..128).rev() {
        let carry = rem >> 127;
        rem = (rem << 1) | ((lo >> i) & 1);
        q <<= 1;
        if carry == 1 || rem >= d {
            rem = rem.wrapping_sub(d);
            q |= 1;
        }
    }
    Some(q)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TAO: u64 = 1_000_000_000; // 9 decimals
    const SOL: u64 = 1_000_000_000; // 9 decimals (lamports)
    const USDC: u64 = 1_000_000; // 6 decimals

    #[test]
    fn fee_bounds_are_0_10_to_0_50_percent_default_0_30() {
        assert!(fee_in_bounds(DEFAULT_FEE_BPS));
        assert!(fee_in_bounds(10) && fee_in_bounds(50));
        assert!(!fee_in_bounds(9) && !fee_in_bounds(51) && !fee_in_bounds(0));
        assert_eq!(DEFAULT_FEE_BPS, 30);
    }

    #[test]
    fn swap_fee_rounds_up_and_is_exact_on_round_amounts() {
        assert_eq!(swap_fee(10_000 * USDC, 30), 30 * USDC); // $10,000 -> $30
        assert_eq!(swap_fee(1, 30), 1); // never zero on a non-zero trade
        assert_eq!(swap_fee(0, 30), 0);
        assert_eq!(swap_fee(3_334, 30), 11); // 10.002 -> 11
    }

    #[test]
    fn swap_out_matches_constant_product_and_k_never_falls() {
        // 1,000 SOL : 1,000,000 TAO pool, buy with 10 SOL at 0.30%.
        let (rs, rt) = (1_000 * SOL, 1_000_000 * TAO);
        let (out, fee) = swap_out(10 * SOL, rs, rt, 30).unwrap();
        assert_eq!(fee, 30_000_000); // 0.03 SOL
        let net = 10 * SOL - fee;
        let want = (u128::from(rt) * u128::from(net) / (u128::from(rs) + u128::from(net))) as u64;
        assert_eq!(out, want);
        // ~9,871 TAO: less than the 10,000 at spot, because of fee + price impact.
        assert!(out < 10_000 * TAO && out > 9_800 * TAO);
        let k0 = u128::from(rs) * u128::from(rt);
        let k1 = u128::from(rs + 10 * SOL) * u128::from(rt - out);
        assert!(k1 > k0, "the fee stays in the pool, so k grows");
        // An empty or drained pool can't be traded against.
        assert_eq!(swap_out(10, 0, 0, 30), None);
        assert_eq!(swap_out(10, rs, 0, 30), None);
        assert_eq!(swap_out(0, rs, rt, 30).unwrap().0, 0);
    }

    #[test]
    fn ops_share_is_40_percent_of_the_protocols_part_of_the_fee() {
        let fee = 30 * USDC; // a $10,000 swap
        // Protocol owns everything (as at launch): $12 to operations (40% of $30).
        assert_eq!(ops_owed(fee, 1_000, 1_000), 12 * USDC);
        // Protocol owns half: $6. Outside LPs keep all of their $15.
        assert_eq!(ops_owed(fee, 500, 1_000), 6 * USDC);
        // Protocol owns nothing: nothing to operations.
        assert_eq!(ops_owed(fee, 0, 1_000), 0);
        // Rounds down.
        assert_eq!(ops_owed(1, 1, 1), 0);
    }

    #[test]
    fn isqrt_is_exact_floor() {
        for n in [0u128, 1, 2, 3, 4, 15, 16, 17, 1 << 64, u128::from(u64::MAX) * u128::from(u64::MAX)] {
            let r = isqrt(n);
            assert!(r * r <= n, "n={n}");
            assert!((r + 1).checked_mul(r + 1).map_or(true, |sq| sq > n), "n={n}");
        }
    }

    #[test]
    fn first_deposit_locks_minimum_liquidity() {
        let lp = first_deposit_lp(1_000_000 * TAO, 1_000 * SOL).unwrap();
        let root = isqrt(u128::from(1_000_000 * TAO) * u128::from(1_000 * SOL)) as u64;
        assert_eq!(lp, root - MINIMUM_LIQUIDITY);
        assert_eq!(first_deposit_lp(1_000, 1_000), None); // sqrt = 1,000: nothing left
        assert_eq!(first_deposit_lp(0, 1 << 40), None);
    }

    #[test]
    fn deposits_round_up_withdrawals_round_down() {
        let (r, l) = (1_000_003u64, 999_999u64);
        let d = deposit_for_lp(7, r, l).unwrap();
        let w = withdraw_for_lp(7, r, l).unwrap();
        assert!(d >= w && d - w <= 1);
        assert_eq!(withdraw_for_lp(l, r, l).unwrap(), r); // all LP -> whole reserve
        assert_eq!(deposit_for_lp(1, 10, 0), None);
    }

    #[test]
    fn protocol_fee_burn_takes_the_owed_value_and_never_more() {
        // Pool: 1,000 SOL : 1,000,000 TAO, 1,000,000 LP of which the protocol holds 600k.
        let (rq, lp, plp) = (1_000 * SOL, 1_000_000u64, 600_000u64);
        let owed = 2 * SOL; // 2 SOL of fees owed to operations
        let (burn, settled) = protocol_fee_burn(owed, rq, lp, plp);
        // 2 SOL of value = 1 SOL + 1,000 TAO = 1/1000 of the pool = 1,000 LP units.
        assert_eq!(burn, 1_000);
        assert_eq!(settled, owed);
        let quote_out = withdraw_for_lp(burn, rq, lp).unwrap();
        assert_eq!(quote_out, SOL);
        // Rounding: an owed amount worth less than one LP unit settles nothing.
        assert_eq!(protocol_fee_burn(1, rq, lp, plp), (0, 0));
        // Capped at what the protocol holds.
        assert_eq!(protocol_fee_burn(u64::MAX / 4, rq, lp, 10).0, 10);
        // Settled value never exceeds what was owed.
        for owed in [1u64, 999, 1_000_001, 3 * SOL + 7] {
            let (b, s) = protocol_fee_burn(owed, rq, lp, plp);
            assert!(s <= owed);
            assert!(2 * u128::from(withdraw_for_lp(b, rq, lp).unwrap()) <= u128::from(owed) + 2);
        }
    }

    #[test]
    fn repeated_collection_always_shrinks_the_debt_and_stops() {
        // Units worth far less than one quote unit each (a real pool's shape: ~0.05
        // lamports per LP unit). Every burn must settle something, so it terminates.
        let (rq, lp, plp) = (1_005 * SOL, 39_500_000_000_000u64, 30_000_000_000_000u64);
        let mut owed = 12_345_678u64;
        let mut calls = 0;
        loop {
            let (burn, settled) = protocol_fee_burn(owed, rq, lp, plp);
            if burn == 0 {
                break;
            }
            assert!(settled > 0 && settled <= owed, "a burn must settle something");
            owed -= settled;
            calls += 1;
            assert!(calls < 4, "must not be callable over and over");
        }
        // Whatever is left is worth less than one LP unit (2 x rq / lp quote units).
        assert!(u128::from(owed) * u128::from(lp) < 2 * u128::from(rq));
    }

    #[test]
    fn protocol_fee_burn_leaves_every_other_lp_units_value_unchanged_or_higher() {
        // Per-LP-unit backing before and after cashing in protocol units: never lower.
        let (mut rq, mut rt, mut lp, plp) = (1_234 * SOL + 5, 987_654 * TAO + 3, 1_111_111u64, 700_000u64);
        let (burn, _) = protocol_fee_burn(5 * SOL, rq, lp, plp);
        let q_out = withdraw_for_lp(burn, rq, lp).unwrap();
        let t_out = withdraw_for_lp(burn, rt, lp).unwrap();
        let before = (u128::from(rq) * 1_000_000 / u128::from(lp), u128::from(rt) * 1_000_000 / u128::from(lp));
        rq -= q_out;
        rt -= t_out;
        lp -= burn;
        let after = (u128::from(rq) * 1_000_000 / u128::from(lp), u128::from(rt) * 1_000_000 / u128::from(lp));
        assert!(after.0 >= before.0 && after.1 >= before.1);
    }

    #[test]
    fn zap_leaves_the_rest_matching_the_new_ratio() {
        // Pool 6.6 SOL : 12,500 TAO; 10,000 TAO arrives with no SOL (a quiet window).
        let (rt, rq) = (12_500 * TAO, 6_600_000_000u64);
        let x = 10_000 * TAO;
        let s = zap_swap_amount(x, rt, 30);
        assert!(s > 0 && s < x);
        let (out, _) = swap_out(s, rt, rq, 30).unwrap();
        let (rt2, rq2) = (rt + s, rq - out);
        // What's left (x - s TAO, out SOL) matches the post-swap ratio to ~1e-9.
        let lhs = u128::from(x - s) * u128::from(rq2);
        let rhs = u128::from(out) * u128::from(rt2);
        let diff = lhs.abs_diff(rhs) as f64 / rhs as f64;
        assert!(diff < 1e-6, "ratio mismatch {diff}");
        // Roughly half is swapped (a bit more than half, because of fee + impact).
        assert!(s > x / 2 - x / 5 && s < x / 2 + x / 5);
        // Degenerate inputs.
        assert_eq!(zap_swap_amount(0, rt, 30), 0);
        assert_eq!(zap_swap_amount(x, 0, 30), 0);
        // Huge reserves: falls back without overflow and never exceeds x.
        let big = zap_swap_amount(u64::MAX / 2, u64::MAX / 2, 30);
        assert!(big <= u64::MAX / 2 && big > 0);
    }

    #[test]
    fn ops_split_is_half_treasury_40_keepers_10_indexers_with_rounding_to_the_treasury() {
        assert_eq!(split_ops(1_000), (500, 100, 400));
        assert_eq!(split_ops(7), (5, 0, 2)); // indexers 0.7 -> 0, keepers 2.8 -> 2; treasury the rest
        let (t, i, k) = split_ops(123_456_789);
        assert_eq!(t + i + k, 123_456_789);
        assert_eq!(k, 49_382_715);
        assert_eq!(i, 12_345_678);
    }

    #[test]
    fn price_q64_is_the_reserve_ratio() {
        assert_eq!(price_q64(2, 1), Some(2u128 << 64));
        assert_eq!(price_q64(1, 0), None);
        assert_eq!(price_q64(1_000 * SOL, 1_000_000 * TAO), Some((1u128 << 64) / 1_000));
    }

    #[test]
    fn mul_div_handles_256_bit_intermediates() {
        assert_eq!(mul_div(6, 7, 3), Some(14));
        assert_eq!(mul_div(u128::MAX, 2, 2), Some(u128::MAX));
        assert_eq!(mul_div(u128::MAX, u128::MAX, u128::MAX), Some(u128::MAX));
        assert_eq!(mul_div(u128::MAX, 3, 2), None); // doesn't fit
        assert_eq!(mul_div(1, 1, 0), None);
        // A realistic backing figure: 1e17 lamports x 1e14 micro-USDC / 1e17.
        assert_eq!(mul_div(100_000_000 * SOL as u128, 100_000_000 * USDC as u128, 100_000_000 * TAO as u128), Some(100_000_000 * USDC as u128));
        let (a, b, d) = (123_456_789_012_345_678_901_234_567u128, 98_765_432_109_876_543_210u128, 7_777_777_777_777u128);
        // Cross-check against splitting b: (a*b)/d == (a*(b/2) + a*(b - b/2))/d
        let lhs = mul_div(a, b, d).unwrap();
        let q1 = mul_div(a, b / 2, d).unwrap();
        let q2 = mul_div(a, b - b / 2, d).unwrap();
        assert!(lhs >= q1 + q2 && lhs <= q1 + q2 + 1);
    }
}
