//! The Eternal Journey's burns (step 4e-ii, ARCHITECTURE.md §1.22; decisions VVVV,
//! WWWW, ZZZZ, AAAAA), as pure functions unit-tested at production values.
//!
//! After Genesis (decisions 25B, 26C - replacing VVVV/WWWW's "half of the treasury's
//! share"): 40% of the ZIRAN fees earned by protocol-owned liquidity goes straight from
//! the pools into the chapter burn vault (ziran-amm `collect_protocol_fees`). Any other
//! ZIRAN that reaches the treasury's waiting room is routed by `route_eternal_ziran` to
//! the pools (paired by `pair_liquidity`, as in Genesis). At each chapter's end
//! `burn_chapter` burns the vault - but never below the 10M floor; anything it can't
//! burn goes back to the pools, and once the floor is reached everything does.

/// Burns stop at 10,000,000 ZIRAN of supply (base units). Must equal ziran-mining's
/// `BURN_FLOOR_UNITS` (checked by a ziran-mining unit test). Test builds use 1,000 ZIRAN,
/// as ziran-mining does, so burns can be exercised on a test chain's small supply.
#[cfg(not(feature = "test-timing"))]
pub const BURN_FLOOR_UNITS: u64 = 10_000_000 * 1_000_000_000;
#[cfg(feature = "test-timing")]
pub const BURN_FLOOR_UNITS: u64 = 1_000 * 1_000_000_000;

/// Share of ZIRAN reaching the waiting room that is set aside to burn: none (26C). The
/// burn comes straight from the pools' carve-out; what reaches the waiting room in the
/// Eternal Journey goes back to the pools.
pub const BURN_SHARE_PCT: u64 = 0;

/// Splits newly received ZIRAN into (to the burn vault, to the pools). At or below the
/// floor, nothing more is set aside to burn.
pub fn split_route(new_ziran: u64, supply: u64, floor: u64) -> (u64, u64) {
    if supply <= floor {
        return (0, new_ziran);
    }
    let burn = new_ziran * BURN_SHARE_PCT / 100;
    (burn, new_ziran - burn)
}

/// What a chapter burn may take from the vault: (burn, back to the pools) - it never
/// takes the supply below the floor.
pub fn burnable(vault: u64, supply: u64, floor: u64) -> (u64, u64) {
    let room = supply.saturating_sub(floor);
    let burn = vault.min(room);
    (burn, vault - burn)
}

/// How much waiting-room ZIRAN `pair_liquidity` may pair: everything in Genesis; in
/// the Eternal Journey only the ZIRAN earmarked for the pools, never what still waits to
/// be routed (half of which belongs to the burn vault).
pub fn pairable_ziran(waiting: u64, earmark: u64, eternal: bool) -> u64 {
    if eternal { waiting.min(earmark) } else { waiting }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ZIRAN: u64 = 1_000_000_000;

    #[test]
    fn pairing_never_touches_unrouted_ziran() {
        assert_eq!(pairable_ziran(1_000, 0, false), 1_000, "Genesis: all of it");
        assert_eq!(pairable_ziran(1_000, 0, true), 0, "nothing routed yet: nothing to pair");
        assert_eq!(pairable_ziran(1_000, 400, true), 400);
        assert_eq!(pairable_ziran(300, 400, true), 300);
    }

    #[test]
    fn waiting_room_ziran_goes_back_to_the_pools() {
        // 26C: the burn comes from the pools' carve-out, not from the waiting room.
        assert_eq!(split_route(1_000 * ZIRAN, 60_000_000 * ZIRAN, BURN_FLOOR_UNITS), (0, 1_000 * ZIRAN));
        assert_eq!(split_route(7, 60_000_000 * ZIRAN, BURN_FLOOR_UNITS), (0, 7));
        assert_eq!(split_route(1_000 * ZIRAN, BURN_FLOOR_UNITS, BURN_FLOOR_UNITS), (0, 1_000 * ZIRAN), "at the floor: all to the pools");
    }

    #[test]
    fn burns_never_cross_the_floor() {
        let floor = BURN_FLOOR_UNITS;
        assert_eq!(burnable(500 * ZIRAN, 60_000_000 * ZIRAN, floor), (500 * ZIRAN, 0));
        assert_eq!(burnable(500 * ZIRAN, floor + 200 * ZIRAN, floor), (200 * ZIRAN, 300 * ZIRAN), "burns down to exactly 10M");
        assert_eq!(burnable(500 * ZIRAN, floor, floor), (0, 500 * ZIRAN));
        assert_eq!(burnable(500 * ZIRAN, floor - 1, floor), (0, 500 * ZIRAN), "below the floor (after exits): nothing burns");
        assert_eq!(burnable(0, 60_000_000 * ZIRAN, floor), (0, 0));
    }

    // Pins the production 10M floor (the 10x sim build keeps it too); test builds use a
    // 1,000 ZIRAN floor, so this check doesn't apply there (found 2026-09-29, 5f-i).
    #[cfg(not(feature = "test-timing"))]
    #[test]
    fn at_most_90m_ever_burns() {
        // From 100M, repeated chapter burns of any size stop at exactly 10M.
        let (mut supply, mut burned) = (100_000_000 * ZIRAN, 0u64);
        for vault in [30_000_000 * ZIRAN, 45_000_000 * ZIRAN, 20_000_000 * ZIRAN, 5 * ZIRAN] {
            let (b, _) = burnable(vault, supply, BURN_FLOOR_UNITS);
            supply -= b;
            burned += b;
        }
        assert_eq!(supply, BURN_FLOOR_UNITS);
        assert_eq!(burned, 90_000_000 * ZIRAN);
    }
}
