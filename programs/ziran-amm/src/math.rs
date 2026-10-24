//! Pure pool math for ziran-amm (ARCHITECTURE.md §1.13). Integer only; every rounding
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

/// LP units for a pool's first deposit: sqrt(ziran x quote) - MINIMUM_LIQUIDITY
/// (the locked part). None if the deposit is too small.
pub fn first_deposit_lp(ziran: u64, quote: u64) -> Option<u64> {
    let root = isqrt(u128::from(ziran) * u128::from(quote));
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

/// Q64.64 price of ZIRAN in quote units per ZIRAN unit (reserve ratio), for the
/// time-weighted average. None if the pool is empty.
pub fn price_q64(quote_reserve: u64, ziran_reserve: u64) -> Option<u128> {
    if ziran_reserve == 0 {
        return None;
    }
    Some((u128::from(quote_reserve) << 64) / u128::from(ziran_reserve))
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

/// A carve-out taken out of the pool in ONE token (decisions 25A-25D, 26A): `take`
/// units of the token whose reserve is `reserve`, paid for by burning `burn` of the
/// protocol's OWN LP units - enough that no other LP unit loses: the pool's
/// sqrt(reserve x other reserve) per LP unit never goes down. (Taking `take` out of a
/// reserve leaves sqrt(R - take) x sqrt(other) for L - burn units, so the remaining units
/// must be at most L x sqrt((R - take) / R); every step rounds so that fewer remain.)
/// At most what's `owed`, at most half the reserve, and at most the protocol's own
/// `protocol_lp` units - if those don't cover it, less is taken. Nothing burned means
/// nothing taken. Returns (lp_to_burn, taken).
pub fn single_sided_settle(owed: u64, reserve: u64, lp_supply: u64, protocol_lp: u64) -> (u64, u64) {
    if owed == 0 || reserve < 2 || lp_supply == 0 || protocol_lp == 0 {
        return (0, 0);
    }
    let (r, l) = (u128::from(reserve), u128::from(lp_supply));
    let mut take = u128::from(owed).min(r / 2);
    // 39W: the units kept, L x sqrt((R - take) / R) = sqrt(L^2 x (R - take) / R), at full
    // precision and rounded down (so at most one unit more is burned than the exact
    // answer). L^2 fits u128 (L < 2^64); the product with R - take goes through mul_div.
    // (It was a 32.32 fraction: about L / 2^32 units too many on every collection.)
    let keep = match mul_div(l * l, r - take, r) { Some(x) => isqrt(x), None => return (0, 0) };
    let mut burn = l - keep.min(l);
    if burn > u128::from(protocol_lp) {
        // Not enough of the protocol's own units: burn them all, take only what they cover:
        // R - R x ((L - P) / L)^2, the subtracted part rounded UP (so less is taken).
        burn = u128::from(protocol_lp);
        let left = l - burn;
        let step = match mul_div(r, left, l) { Some(x) => x + 1, None => return (0, 0) };
        let rest = match mul_div(step, left, l) { Some(x) => x + 1, None => return (0, 0) };
        take = take.min(r.saturating_sub(rest));
    }
    if burn == 0 || take == 0 {
        return (0, 0);
    }
    (burn as u64, take as u64)
}

#[cfg(test)]
mod tests {

    #[test]
    fn fee_collection_burns_at_most_one_lp_unit_more_than_exact() {
        // 39W: the review's case - a large pool, a 1-unit carve-out. The 32.32 fraction
        // burned 93,133 units here; exactly 20.000... is needed, and 21 are burned now.
        let (r, l) = (10_000_000_000_000u64, 400_000_000_000_000u64);
        let (burn, take) = single_sided_settle(1, r, l, l / 2);
        assert_eq!(take, 1);
        let exact = l as f64 - (l as f64) * (((r - 1) as f64) / (r as f64)).sqrt();
        assert!(burn as f64 >= exact - 1e-6 && (burn as f64) <= exact + 1.0, "burn {burn}, exact {exact}");
        // And no other LP unit loses: (R - take) x L^2 >= R x (L - burn)^2.
        assert!(others_not_worse(r, l, burn, take));
    }
    use super::*;

    const ZIRAN: u64 = 1_000_000_000; // 9 decimals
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
        // 1,000 SOL : 1,000,000 ZIRAN pool, buy with 10 SOL at 0.30%.
        let (rs, rt) = (1_000 * SOL, 1_000_000 * ZIRAN);
        let (out, fee) = swap_out(10 * SOL, rs, rt, 30).unwrap();
        assert_eq!(fee, 30_000_000); // 0.03 SOL
        let net = 10 * SOL - fee;
        let want = (u128::from(rt) * u128::from(net) / (u128::from(rs) + u128::from(net))) as u64;
        assert_eq!(out, want);
        // ~9,871 ZIRAN: less than the 10,000 at spot, because of fee + price impact.
        assert!(out < 10_000 * ZIRAN && out > 9_800 * ZIRAN);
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
        let lp = first_deposit_lp(1_000_000 * ZIRAN, 1_000 * SOL).unwrap();
        let root = isqrt(u128::from(1_000_000 * ZIRAN) * u128::from(1_000 * SOL)) as u64;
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
    fn repeated_collection_always_shrinks_the_debt_and_stops() {
        // Units worth far less than one quote unit each (a real pool's shape: ~0.05
        // lamports per LP unit). Every burn takes something, so it terminates.
        let (mut rq, mut lp, mut plp) = (1_005 * SOL, 39_500_000_000_000u64, 30_000_000_000_000u64);
        let mut owed = 12_345_678u64;
        let mut calls = 0;
        loop {
            let (burn, taken) = single_sided_settle(owed, rq, lp, plp);
            if burn == 0 {
                break;
            }
            assert!(taken > 0 && taken <= owed, "a burn must take something");
            owed -= taken;
            rq -= taken;
            lp -= burn;
            plp -= burn;
            calls += 1;
            assert!(calls < 4, "must not be callable over and over");
        }
        assert_eq!(owed, 0, "a fee-sized debt is paid in one go");
    }


    #[test]
    fn zap_leaves_the_rest_matching_the_new_ratio() {
        // Pool 6.6 SOL : 12,500 ZIRAN; 10,000 ZIRAN arrives with no SOL (a quiet window).
        let (rt, rq) = (12_500 * ZIRAN, 6_600_000_000u64);
        let x = 10_000 * ZIRAN;
        let s = zap_swap_amount(x, rt, 30);
        assert!(s > 0 && s < x);
        let (out, _) = swap_out(s, rt, rq, 30).unwrap();
        let (rt2, rq2) = (rt + s, rq - out);
        // What's left (x - s ZIRAN, out SOL) matches the post-swap ratio to ~1e-9.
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
        assert_eq!(price_q64(1_000 * SOL, 1_000_000 * ZIRAN), Some((1u128 << 64) / 1_000));
    }

    #[test]
    fn mul_div_handles_256_bit_intermediates() {
        assert_eq!(mul_div(6, 7, 3), Some(14));
        assert_eq!(mul_div(u128::MAX, 2, 2), Some(u128::MAX));
        assert_eq!(mul_div(u128::MAX, u128::MAX, u128::MAX), Some(u128::MAX));
        assert_eq!(mul_div(u128::MAX, 3, 2), None); // doesn't fit
        assert_eq!(mul_div(1, 1, 0), None);
        // A realistic backing figure: 1e17 lamports x 1e14 micro-USDC / 1e17.
        assert_eq!(mul_div(100_000_000 * SOL as u128, 100_000_000 * USDC as u128, 100_000_000 * ZIRAN as u128), Some(100_000_000 * USDC as u128));
        let (a, b, d) = (123_456_789_012_345_678_901_234_567u128, 98_765_432_109_876_543_210u128, 7_777_777_777_777u128);
        // Cross-check against splitting b: (a*b)/d == (a*(b/2) + a*(b - b/2))/d
        let lhs = mul_div(a, b, d).unwrap();
        let q1 = mul_div(a, b / 2, d).unwrap();
        let q2 = mul_div(a, b - b / 2, d).unwrap();
        assert!(lhs >= q1 + q2 && lhs <= q1 + q2 + 1);
    }

    // 26A: the carve-out leaves every other LP unit at least as well off.
    fn others_not_worse(reserve: u64, lp: u64, burn: u64, take: u64) -> bool {
        // (R - take) x L^2 >= R x (L - burn)^2, exactly: L - burn is a whole number, so
        // this is (L - burn)^2 <= floor(L^2 x (R - take) / R). (39W: the earlier check
        // rounded twice and could only understate the left side; once the burn became
        // exact it reported fair carve-outs as unfair.)
        let (r, l, b, t) = (reserve as u128, lp as u128, burn as u128, take as u128);
        (l - b) * (l - b) <= mul_div(l * l, r - t, r).unwrap()
    }

    #[test]
    fn single_sided_carve_out_is_paid_by_the_protocol_alone() {
        let cases: [(u64, u64, u64, u64); 9] = [
            (12_000_000, 5_000_000_000_000, 1_000_000_000_000, 900_000_000_000),
            (1, 5_000_000_000_000, 1_000_000_000_000, 900_000_000_000),
            (40_000_000_000, 1_000_000_000_000, 31_622_776_601, 31_622_775_601),
            (3_000_000_000_000_000, 400_000_000_000_000_000, 7_000_000_000_000_000, 3_500_000_000_000_000),
            (7, 9, 3, 2),
            (10_000_000, 2_000_000_000_000, 40_000_000_000, 1_000),
            (u64::MAX / 4, u64::MAX / 2, u64::MAX / 3, u64::MAX / 3),
            (500, 1_000, 1_000_000, 1_000_000),
            (1_000_000, 1_000_000_000, 1_000_000, 0),
        ];
        for (owed, reserve, lp, protocol) in cases {
            let (burn, take) = single_sided_settle(owed, reserve, lp, protocol);
            assert!(take <= owed && take <= reserve / 2, "never more than owed or half the reserve: {owed} {reserve}");
            assert!(burn <= protocol, "only the protocol's own units");
            assert_eq!(burn == 0, take == 0, "nothing burned, nothing taken (and the reverse)");
            if burn > 0 {
                assert!(others_not_worse(reserve, lp, burn, take), "others lose nothing: {owed} {reserve} {lp} {protocol} -> {burn} {take}");
            }
        }
        // The usual case: a fee-sized carve-out out of a deep pool costs about half its
        // share of the pool in LP units (sqrt), and takes all that's owed.
        let (burn, take) = single_sided_settle(12_000_000, 5_000_000_000_000, 1_000_000_000_000, 900_000_000_000);
        assert_eq!(take, 12_000_000);
        assert!(burn >= 1_200_000 && burn <= 1_200_100, "about L x take / (2R) = 1,200,000: {burn}");
        // Too little of the protocol's own: all of it burned, less taken - and still fair.
        let (burn, take) = single_sided_settle(10_000_000, 2_000_000_000_000, 40_000_000_000, 1_000);
        assert_eq!(burn, 1_000);
        assert!(take < 10_000_000 && take > 0);
        // Nothing owed, an empty pool, no protocol units: nothing.
        assert_eq!(single_sided_settle(0, 1_000, 1_000, 1_000), (0, 0));
        assert_eq!(single_sided_settle(5, 0, 1_000, 1_000), (0, 0));
        assert_eq!(single_sided_settle(5, 1_000, 1_000, 0), (0, 0));
    }

    #[test]
    fn single_sided_carve_out_fair_on_many_random_pools() {
        // 20,000 pools of every size, a simple fixed-seed generator: the rule holds on all.
        let mut s: u64 = 0x2545F4914F6CDD1D;
        let mut next = |max: u64| { s ^= s << 13; s ^= s >> 7; s ^= s << 17; 1 + s % max };
        for i in 0..20_000 {
            let scale = [1_000u64, 1_000_000, 1_000_000_000_000, 1_000_000_000_000_000_000][i % 4];
            let reserve = next(scale) + 1;
            let lp = next(scale) + 1;
            let protocol = next(lp);
            let owed = next(reserve);
            let (burn, take) = single_sided_settle(owed, reserve, lp, protocol);
            assert!(take <= owed && take <= reserve / 2 && burn <= protocol && (burn == 0) == (take == 0));
            if burn > 0 {
                assert!(others_not_worse(reserve, lp, burn, take), "{owed} {reserve} {lp} {protocol} -> {burn} {take}");
            }
        }
    }
}
