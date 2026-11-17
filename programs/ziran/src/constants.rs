//! The protocol's fixed numbers. Each one is written into the genesis record at
//! deploy (81E) and none can change afterwards.

use crate::text_table::CHAPTER_LENGTHS;

/// Characters in the text, and so windows in Genesis (77R: one character a window).
pub const TOTAL_CHARACTERS: u32 = 5_288;
pub const TOTAL_CHAPTERS: u8 = 81;

// --- Timing (76R, 81A) and the build's kind -----------------------------------------
//
// Three kinds of build. Production is the only one ever deployed to devnet or mainnet.
// `test-timing` runs local tests in minutes; `play-timing` is for playing on a local
// chain at a human pace (89D) - real difficulty, shorter windows. The genesis record
// states which kind is live (81E).

#[cfg(all(feature = "test-timing", feature = "play-timing"))]
compile_error!("choose one of test-timing and play-timing");

// 120F (P-05): a test or play build for the chain only compiles with `localnet` as well -
// `deploy/test-ziran.sh` and `deploy/play.sh` pass it; nothing else should.
#[cfg(all(target_os = "solana", any(feature = "test-timing", feature = "play-timing"), not(feature = "localnet")))]
compile_error!("test-timing and play-timing builds are for a local chain only: add the localnet feature, and never deploy them");

#[cfg(not(any(feature = "test-timing", feature = "play-timing")))]
mod kind {
    pub const WINDOW_SECS: i64 = 3 * 60 * 60;
    pub const MEDITATION_SECS: i64 = 12 * 60 * 60;
    /// The least time between deploy and the start of Genesis: the public countdown (77L).
    pub const MIN_COUNTDOWN_SECS: i64 = 24 * 60 * 60;
    /// How long pay can still be claimed after Genesis ends (80G).
    pub const FINAL_CLAIM_SECS: i64 = 90 * 24 * 60 * 60;
    /// Maturation runs from 50% to 100% over 70 days (77C, §1.7).
    pub const MATURATION_PERIOD_SECS: i64 = 70 * 24 * 60 * 60;
    /// Leading bits a seat proof must match (76H, 84A, 87A; 25 from 24, 126A).
    pub const SEAT_DIFFICULTY_BITS: u8 = 25;
    /// Ticket difficulty in drillx's leading-zero bits: start and floor (78B, 83I).
    pub const TICKET_DIFFICULTY_START: u8 = 10;
    pub const TICKET_DIFFICULTY_FLOOR: u8 = 8;
    /// Draw records kept, reused in rotation: a day's worth of draws (83H).
    pub const DRAW_RING: u64 = 48;
    /// A draw mints at most one NFT for this many tickets (93E, 95A-95B): the retarget's own
    /// target per slot, so an NFT costs about the same work whether a draw is busy or quiet.
    pub const TICKETS_PER_NFT: u16 = super::TICKET_TARGET_PER_SLOT;
    /// The pace the first window opens at, with nothing earlier to measure from (148A): 200 ms
    /// a slot, Solana's since 2026-10-09 on mainnet and devnet.
    pub const FIRST_PACE: u32 = 5_000;
}

#[cfg(feature = "test-timing")]
mod kind {
    pub const WINDOW_SECS: i64 = 60;
    pub const MEDITATION_SECS: i64 = 30;
    pub const MIN_COUNTDOWN_SECS: i64 = 0;
    pub const FINAL_CLAIM_SECS: i64 = 120;
    pub const MATURATION_PERIOD_SECS: i64 = 30;
    pub const SEAT_DIFFICULTY_BITS: u8 = 8;
    pub const TICKET_DIFFICULTY_START: u8 = 2;
    pub const TICKET_DIFFICULTY_FLOOR: u8 = 1;
    pub const DRAW_RING: u64 = 8;
    /// 1 in 1 in the test build only (95E, changed while building - see ARCHITECTURE.md): the
    /// program's tests give named people one NFT each, which any random share would break.
    /// The stored winner count and its checks still run; the 1-in-10 math is proven by the
    /// unit tests at production's numbers. Its retarget keeps production's 10 a slot.
    pub const TICKETS_PER_NFT: u16 = 1;
    /// The local test chain makes a block every 400 ms (148A).
    pub const FIRST_PACE: u32 = 2_500;
}

/// Playing at a human pace (89D): 6-minute windows (1-minute draws), 2-minute meditations,
/// 2 hours to mature, a 10-minute final claim period; production's difficulty.
#[cfg(feature = "play-timing")]
mod kind {
    pub const WINDOW_SECS: i64 = 6 * 60;
    pub const MEDITATION_SECS: i64 = 2 * 60;
    pub const MIN_COUNTDOWN_SECS: i64 = 0;
    pub const FINAL_CLAIM_SECS: i64 = 10 * 60;
    pub const MATURATION_PERIOD_SECS: i64 = 2 * 60 * 60;
    pub const SEAT_DIFFICULTY_BITS: u8 = 25; // as production (142H, the dev)
    pub const TICKET_DIFFICULTY_START: u8 = 10;
    pub const TICKET_DIFFICULTY_FLOOR: u8 = 8;
    pub const DRAW_RING: u64 = 48;
    pub const TICKETS_PER_NFT: u16 = super::TICKET_TARGET_PER_SLOT;
    /// The local play chain makes a block every 400 ms (148A).
    pub const FIRST_PACE: u32 = 2_500;
}

pub use kind::*;

/// Each window's six draws are equal parts of it (78A): 30 minutes in production.
pub const DRAW_SECS: i64 = WINDOW_SECS / DRAWS_PER_WINDOW as i64;

/// Whether this build may only ever run on a local chain - a test or play build (81E).
pub const TEST_BUILD: bool = cfg!(any(feature = "test-timing", feature = "play-timing"));
/// Whether every number is production's (the unit tests' production checks run only then).
pub const PRODUCTION: bool = !TEST_BUILD;

// --- NFTs and seats (76B, 76G, 76K, 78A, 79I) ------------------------------------

/// A window in chapter `c` has `NFT_SLOT_BASE - c` NFT slots: 81 in chapter 1, 1 in chapter 81.
pub const NFT_SLOT_BASE: u8 = 82;
/// Proofs one NFT may count in one window (its seat).
pub const SEAT_PROOF_CAP: u16 = 50;
/// A proof wins the hash when the first `HASH_MATCH_BITS` bits of its byte match the
/// roll's (79F, 97E): 6 bits, so odds of 1 in 64 (76K had 256 - every bit of the byte;
/// the sim showed most full seats then paid a third of their share).
pub const HASH_MATCH_BITS: u8 = 6;
pub const HASH_ODDS: u16 = 1 << HASH_MATCH_BITS;
/// Draws a window (78A).
pub const DRAWS_PER_WINDOW: u8 = 6;
/// NFTs a wallet may mint in one window (147A). The rule itself is `WalletRecord::may_mint_in`
/// (a mint only in a later window than the wallet's last); this states it for the genesis
/// record (146C), and a test holds the two together.
pub const WALLET_MINTS_PER_WINDOW: u8 = 1;
/// The most tickets a draw takes, per NFT slot in it (97C): 81, one for each chapter. It
/// ends floods (a crowd's first draw) without blocking the retarget, which aims at 10.
pub const TICKETS_PER_SLOT_CAP: u32 = 81;
/// The most bits the retarget climbs after one draw (97B).
pub const RETARGET_MAX_CLIMB: u8 = 8;
/// The tickets a draw aims for, per NFT slot in it (78B) - a starting value for the sim.
pub const TICKET_TARGET_PER_SLOT: u16 = 10;
/// Produced slots whose hashes make a draw's roll, counted from its roll's first slot (83D).
pub const ROLL_SLOTS: usize = 32;
/// Where a roll starts (120K, P-01; 148A): this many slots after its window or draw was
/// opened - its length at the chain's measured pace, plus 5% - or the slot after its close
/// if that is later. Counted from the opening, a closer can't choose which blocks make the
/// roll by when it closes; the close still comes first when slots run fast, so no proof or
/// ticket can come after a roll's first block.
///
/// `pace` is slots per 1,000 seconds (2,500 at 400 ms a slot, 5,000 at 200 ms), measured when
/// the window opened (`measure_pace`). Before 148 it was fixed at 400 ms; Solana moved to 200 ms
/// slots on 2026-10-09, which put every fixed slot before its close (148).
pub const fn roll_offset_slots(secs: i64, pace: u32) -> u64 {
    (secs as u64) * (pace as u64) * 105 / 100_000
}

// --- The chain's pace (148A) ----------------------------------------------------------
//
// Not a rule of the protocol: a measurement of how fast Solana makes blocks, so a roll's
// fixed slot lands just after its window or draw ends whatever the chain's speed.

/// Slots per 1,000 seconds a window whose pace was never measured is read at: 400 ms a slot,
/// the rule before 148 - so a window opened before the upgrade rolls exactly as it would have.
pub const LEGACY_PACE: u32 = 2_500;
/// The fastest and slowest pace a measurement is held to: 50 ms and 2 s a slot.
pub const PACE_MAX: u32 = 20_000;
pub const PACE_MIN: u32 = 500;
/// A measurement spans at least one draw's length; a shorter one is passed over.
pub const PACE_MIN_SECS: i64 = DRAW_SECS;
/// How many earlier windows an opening looks back through for one to measure from.
pub const PACE_LOOKBACK: u32 = 8;

/// The pace from an earlier window's opening (`prev_slot`, `prev_at`) to this one's: slots per
/// 1,000 seconds, held between `PACE_MIN` and `PACE_MAX`. `None` if the two are less than
/// `PACE_MIN_SECS` apart or the slots didn't move forward.
pub fn measure_pace(prev_slot: u64, prev_at: i64, slot: u64, now: i64) -> Option<u32> {
    let secs = now.checked_sub(prev_at)?;
    if secs < PACE_MIN_SECS || slot <= prev_slot {
        return None;
    }
    let pace = u128::from(slot - prev_slot) * 1_000 / secs as u128;
    Some(pace.clamp(u128::from(PACE_MIN), u128::from(PACE_MAX)) as u32)
}
/// A roll's first slot: `offset` after `opened_slot`, or the slot after `closed_slot` if later
/// (120K). An unopened window or draw (opened slot 0) rolls from the slot after its close.
pub const fn roll_target(opened_slot: u64, closed_slot: u64, offset: u64) -> u64 {
    let after_close = closed_slot + 1;
    if opened_slot == 0 {
        return after_close;
    }
    let fixed = opened_slot + offset;
    if fixed > after_close { fixed } else { after_close }
}
/// Parts a window's running totals are split into (79I, 84G), and the windows their
/// accounts rotate over.
pub const SHARDS: u8 = 16;
pub const SHARD_RING: u32 = 4;

// --- ZIRAN (77B, 76P) -----------------------------------------------------------

pub const ZIRAN_DECIMALS: u8 = 9;
/// The ceiling: no more than 100,000,000 ZIRAN can ever be minted (76P), counted over the
/// protocol's life - a burn never makes room (120J).
pub const SUPPLY_CEILING_UNITS: u64 = 100_000_000 * 1_000_000_000;
/// Each character's reward is 12,500,000 / 661 ZIRAN (= 100M / 5,288), §1.1.
pub const REWARD_NUMERATOR: u64 = 12_500_000;
pub const REWARD_DENOMINATOR: u64 = 661;
/// What transmuting an NFT burns (116A, 116K): one 81st of a window's reward, rounded down -
/// 233.465941988 ZIRAN.
pub const TRANSMUTE_COST_UNITS: u64 = SUPPLY_CEILING_UNITS / TOTAL_CHARACTERS as u64 / 81;
/// Each seat's expected pay: hash winners, participation, lottery, in basis points (77B, 79G).
pub const PAY_SPLIT_BPS: [u16; 3] = [6_000, 3_500, 500];
/// Maturation in billionths: an NFT starts at 50% with each new holder (76E, 77C).
pub const MATURATION_ONE: u64 = 1_000_000_000;
pub const MATURATION_START: u64 = MATURATION_ONE / 2;

/// NFT slots a window in `chapter` (1..=81) has.
pub const fn nft_slots_for_chapter(chapter: u8) -> u8 {
    NFT_SLOT_BASE - chapter
}

/// Compile-time check that the chapter table and the character count agree.
const _: () = {
    let mut total: u32 = 0;
    let mut i = 0;
    while i < CHAPTER_LENGTHS.len() {
        total += CHAPTER_LENGTHS[i] as u32;
        i += 1;
    }
    assert!(total == TOTAL_CHARACTERS);
    assert!(CHAPTER_LENGTHS.len() == TOTAL_CHAPTERS as usize);
};
