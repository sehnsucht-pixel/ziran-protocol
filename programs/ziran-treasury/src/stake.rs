//! Variable operator stake (step 4c-ii-b, decisions LL, KKK, OOO; ARCHITECTURE.md §1.9):
//!   required = max(floor, min(cap, protocol assets x rate / SOL price))

/// Keepers: 0.10% of protocol assets; indexers: 0.05% (in basis points; turned around
/// by decision 31A, dev 2026-10-11: stake follows responsibility) - the launch
/// values. The live, governed rates are on the `Treasury` account (step 4d-i-b).
pub const KEEPER_RATE_BPS: u128 = 10;
pub const INDEXER_RATE_BPS: u128 = 5;

/// Settings ziran-governance can change here (step 4d-i-b), with the same codes and
/// bounds as ziran-governance's rules.rs (checked again here, so no caller can set a
/// value outside them):
/// - stake variable rate: keepers 0-0.20%, indexers 0-0.10% (decision VVV: up to
///   double the launch rate; turned around with the rates, 31A);
/// - uptime threshold: keepers 85-99%, indexers 90-99% (§1.9).
pub const PARAM_KEEPER_STAKE_RATE_BPS: u8 = 1;
pub const PARAM_INDEXER_STAKE_RATE_BPS: u8 = 2;
pub const PARAM_KEEPER_UPTIME_BPS: u8 = 3;
pub const PARAM_INDEXER_UPTIME_BPS: u8 = 4;
/// The fee refund per counted keeper transaction, in lamports (decision 17C): 1,000 to
/// 50,000. Takes effect with the next payout day opened.
pub const PARAM_KEEPER_REFUND_LAMPORTS: u8 = 10;

pub fn governed_bounds(param: u8) -> Option<(u64, u64)> {
    match param {
        PARAM_KEEPER_STAKE_RATE_BPS => Some((0, 20)),
        PARAM_INDEXER_STAKE_RATE_BPS => Some((0, 10)),
        PARAM_KEEPER_UPTIME_BPS => Some((8_500, 9_900)),
        PARAM_INDEXER_UPTIME_BPS => Some((9_000, 9_900)),
        PARAM_KEEPER_REFUND_LAMPORTS => Some((1_000, 50_000)),
        _ => None,
    }
}

/// Stake requirement in lamports. `assets_micro_usdc` is protocol assets in USDC
/// base units; `sol_micro_usdc` is SOL's price in USDC base units per whole SOL.
pub fn required_lamports(assets_micro_usdc: u128, rate_bps: u128, sol_micro_usdc: u128, floor: u64, cap: u64) -> Option<u64> {
    if sol_micro_usdc == 0 {
        return None;
    }
    // lamports = assets x rate / 10,000 / SOL price x 1e9
    let lamports = ziran_amm::math::mul_div(assets_micro_usdc * rate_bps, 1_000_000_000, sol_micro_usdc * 10_000)?;
    Some((lamports.min(u128::from(cap)) as u64).max(floor))
}

/// The SOL/USDC side of `lp` protocol LP units in `pool` (39E). At an average price
/// (Q64.64 quote units per ZIRAN unit) the pool's quote side is sqrt(k x price), with k
/// the product of its reserves - which a swap can't move (it only grows by fees) - so a
/// swap just before the refresh can't nudge the result. With no settled average yet (a
/// pool just opened, or its log never read), the spot quote reserve stands in. Rounds down.
pub fn lp_quote_side(pool: &ziran_amm::Pool, lp: u64, avg_q64: Option<u128>) -> Option<u128> {
    if !pool.open || pool.lp_supply == 0 {
        return Some(0);
    }
    let side = match avg_q64 {
        Some(p) => {
            let k = u128::from(pool.ziran_reserve) * u128::from(pool.quote_reserve);
            ziran_amm::math::isqrt(ziran_amm::math::mul_div(k, p, 1u128 << 64)?)
        }
        None => u128::from(pool.quote_reserve),
    };
    ziran_amm::math::mul_div(side, u128::from(lp), u128::from(pool.lp_supply))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOL: u64 = 1_000_000_000;
    const USD: u128 = 1_000_000;
    const PRICE: u128 = 200 * USD; // SOL at $200, as in the Tokenomics examples

    #[test]
    fn tokenomics_examples() {
        // $100,000 of assets: keeper 0.5 SOL -> floor 1.0; indexer 0.25 SOL -> floor 0.5.
        assert_eq!(required_lamports(100_000 * USD, KEEPER_RATE_BPS, PRICE, SOL, 5 * SOL), Some(SOL));
        assert_eq!(required_lamports(100_000 * USD, INDEXER_RATE_BPS, PRICE, SOL / 2, 5 * SOL / 2), Some(SOL / 2));
        // $10,000,000: keeper 50 SOL -> cap 5.0; indexer 25 SOL -> cap 2.5.
        assert_eq!(required_lamports(10_000_000 * USD, KEEPER_RATE_BPS, PRICE, SOL, 5 * SOL), Some(5 * SOL));
        assert_eq!(required_lamports(10_000_000 * USD, INDEXER_RATE_BPS, PRICE, SOL / 2, 5 * SOL / 2), Some(5 * SOL / 2));
    }

    #[test]
    fn stake_follows_responsibility() {
        // 31A: the keeper's floor, cap and rate are each twice the indexer's.
        assert_eq!(ziran_keeper::KEEPER_STAKE_FLOOR_LAMPORTS, SOL);
        assert_eq!(ziran_keeper::KEEPER_STAKE_CAP_LAMPORTS, 5 * SOL);
        assert_eq!(ziran_indexer::INDEXER_STAKE_FLOOR_LAMPORTS, SOL / 2);
        assert_eq!(ziran_indexer::INDEXER_STAKE_CAP_LAMPORTS, 5 * SOL / 2);
        assert_eq!((KEEPER_RATE_BPS, INDEXER_RATE_BPS), (10, 5));
        // Governance may move each rate from 0 to double its launch value.
        assert_eq!(governed_bounds(PARAM_KEEPER_STAKE_RATE_BPS), Some((0, 2 * KEEPER_RATE_BPS as u64)));
        assert_eq!(governed_bounds(PARAM_INDEXER_STAKE_RATE_BPS), Some((0, 2 * INDEXER_RATE_BPS as u64)));
    }

    #[test]
    fn governed_bounds_contain_the_launch_values() {
        assert_eq!(governed_bounds(0), None, "the fee belongs to ziran-amm");
        assert_eq!(governed_bounds(5), None, "rotation size belongs to ziran-mining");
        let launch = [(1, KEEPER_RATE_BPS as u64), (2, INDEXER_RATE_BPS as u64),
            (3, u64::from(ziran_keeper::KEEPER_UPTIME_THRESHOLD_BPS)), (4, u64::from(ziran_indexer::INDEXER_UPTIME_THRESHOLD_BPS)),
            (PARAM_KEEPER_REFUND_LAMPORTS, crate::payouts::KEEPER_REFUND_LAMPORTS)];
        for (p, v) in launch {
            let (lo, hi) = governed_bounds(p).unwrap();
            assert!((lo..=hi).contains(&v), "param {p}");
        }
        // A rate of 0 means the floor always applies.
        assert_eq!(required_lamports(10_000_000 * USD, 0, PRICE, SOL, 5 * SOL), Some(SOL));
    }

    #[test]
    fn in_between_it_scales_with_assets() {
        // $600,000 at $200: keeper 0.10% = $600 = 3 SOL; indexer 0.05% = 1.5 SOL.
        assert_eq!(required_lamports(600_000 * USD, KEEPER_RATE_BPS, PRICE, SOL, 5 * SOL), Some(3 * SOL));
        assert_eq!(required_lamports(600_000 * USD, INDEXER_RATE_BPS, PRICE, SOL / 2, 5 * SOL / 2), Some(3 * SOL / 2));
        assert_eq!(required_lamports(1, KEEPER_RATE_BPS, 0, 1, 2), None);
    }

    fn pool(ziran: u64, quote: u64) -> ziran_amm::Pool {
        let mut p = ziran_amm::Pool::default();
        p.open = true;
        p.ziran_reserve = ziran;
        p.quote_reserve = quote;
        p.lp_supply = 1_000_000;
        p
    }

    #[test]
    fn lp_is_valued_at_the_average_price_not_spot() {
        // 39E. A pool of 1,000,000 ZIRAN units and 1,000 SOL units: price 1/1000.
        let fair = pool(1_000_000, 1_000);
        let avg = (1u128 << 64) / 1_000;
        let half = lp_quote_side(&fair, 500_000, Some(avg)).unwrap();
        assert!((499..=500).contains(&half), "half the LP: half the SOL side, rounded down: {half}");
        // Someone buys hard just before: the SOL side jumps 4x (k unchanged, fees aside).
        let pushed = pool(250_000, 4_000);
        assert_eq!(lp_quote_side(&pushed, 500_000, None), Some(2_000), "at spot the push counts in full");
        let at_avg = lp_quote_side(&pushed, 500_000, Some(avg)).unwrap();
        assert!((499..=500).contains(&at_avg), "at the average the push counts for nothing: {at_avg}");
        assert_eq!(lp_quote_side(&ziran_amm::Pool::default(), 5, Some(avg)), Some(0), "a closed pool: nothing");
    }
}
