//! Variable operator stake (step 4c-ii-b, decisions LL, KKK, OOO; ARCHITECTURE.md §1.9):
//!   required = max(floor, min(cap, protocol assets x rate / SOL price))

/// Keepers: 0.05% of protocol assets; indexers: 0.10% (in basis points).
pub const KEEPER_RATE_BPS: u128 = 5;
pub const INDEXER_RATE_BPS: u128 = 10;

/// Stake requirement in lamports. `assets_micro_usdc` is protocol assets in USDC
/// base units; `sol_micro_usdc` is SOL's price in USDC base units per whole SOL.
pub fn required_lamports(assets_micro_usdc: u128, rate_bps: u128, sol_micro_usdc: u128, floor: u64, cap: u64) -> Option<u64> {
    if sol_micro_usdc == 0 {
        return None;
    }
    // lamports = assets x rate / 10,000 / SOL price x 1e9
    let lamports = tao_amm::math::mul_div(assets_micro_usdc * rate_bps, 1_000_000_000, sol_micro_usdc * 10_000)?;
    Some((lamports.min(u128::from(cap)) as u64).max(floor))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOL: u64 = 1_000_000_000;
    const USD: u128 = 1_000_000;
    const PRICE: u128 = 200 * USD; // SOL at $200, as in the Tokenomics examples

    #[test]
    fn tokenomics_examples() {
        // $100,000 of assets: keeper 0.25 SOL -> floor 0.5; indexer 0.5 SOL -> floor 1.0.
        assert_eq!(required_lamports(100_000 * USD, KEEPER_RATE_BPS, PRICE, SOL / 2, 5 * SOL / 2), Some(SOL / 2));
        assert_eq!(required_lamports(100_000 * USD, INDEXER_RATE_BPS, PRICE, SOL, 5 * SOL), Some(SOL));
        // $10,000,000: keeper 25 SOL -> cap 2.5; indexer 50 SOL -> cap 5.0.
        assert_eq!(required_lamports(10_000_000 * USD, KEEPER_RATE_BPS, PRICE, SOL / 2, 5 * SOL / 2), Some(5 * SOL / 2));
        assert_eq!(required_lamports(10_000_000 * USD, INDEXER_RATE_BPS, PRICE, SOL, 5 * SOL), Some(5 * SOL));
    }

    #[test]
    fn in_between_it_scales_with_assets() {
        // $600,000 at $200: keeper 0.05% = $300 = 1.5 SOL; indexer 0.10% = 3 SOL.
        assert_eq!(required_lamports(600_000 * USD, KEEPER_RATE_BPS, PRICE, SOL / 2, 5 * SOL / 2), Some(3 * SOL / 2));
        assert_eq!(required_lamports(600_000 * USD, INDEXER_RATE_BPS, PRICE, SOL, 5 * SOL), Some(3 * SOL));
        assert_eq!(required_lamports(1, KEEPER_RATE_BPS, 0, 1, 2), None);
    }
}
