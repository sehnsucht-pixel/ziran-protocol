use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;
use solana_sysvar::slot_hashes::PodSlotHashes;

use crate::constants::{measure_pace, FIRST_PACE, PACE_LOOKBACK};
#[cfg(test)]
use crate::constants::{roll_offset_slots, LEGACY_PACE};
use crate::errors::ZiranError;
use crate::schedule;
use crate::state::{Almanac, GenesisRecord, Ledger, WindowEntry};

/// Anyone: records a window's seed once its start time has come (79D, 81B). Usually the
/// site does it the moment a window begins. The seed is the newest block hash at that
/// moment, mixed with the window's number; proofs can't be made before it exists.
///
/// Whoever opens a window picks the moment, and so the seed - harmless, because the seed
/// only stops hashing ahead. It never decides a win; the roll after the close does (79F).
#[derive(Accounts)]
pub struct OpenWindow<'info> {
    #[account(seeds = [b"genesis"], bump = genesis.bump, has_one = almanac)]
    pub genesis: Box<Account<'info, GenesisRecord>>,

    #[account(mut)]
    pub almanac: AccountLoader<'info, Almanac>,

    /// Its live NFTs are noted at the opening (141D), for a late close of the window before.
    #[account(seeds = [b"ledger"], bump = ledger.bump)]
    pub ledger: Box<Account<'info, Ledger>>,
}

#[event]
pub struct WindowOpened {
    pub window: u32,
    pub seed: [u8; 32],
    pub slot: u64,
}

pub fn open_window_handler(ctx: Context<OpenWindow>, window: u32) -> Result<()> {
    let g = &ctx.accounts.genesis;
    let clock = Clock::get()?;
    let start = schedule::window_start(g.start_time, g.first_character, window).ok_or(ZiranError::NoSuchWindow)?;
    require!(clock.unix_timestamp >= start, ZiranError::WindowNotStarted);
    require!(clock.unix_timestamp < start + g.window_secs, ZiranError::WindowOver);

    let mut almanac = ctx.accounts.almanac.load_mut()?;
    require!(almanac.entries[window as usize].opened_slot == 0, ZiranError::WindowAlreadyOpen);
    // The chain's pace since an earlier opening (148A): its rolls' fixed slots are counted at it.
    let pace = pace_at_opening(&almanac.entries, g.first_character, window, clock.slot, clock.unix_timestamp);
    let entry = &mut almanac.entries[window as usize];

    let newest = newest_block_hash()?;
    let seed = hashv(&[b"ziran-window-seed", &newest, &window.to_le_bytes()]).to_bytes();
    entry.seed = seed;
    entry.opened_slot = clock.slot;
    entry.opened_at = clock.unix_timestamp;
    entry.pace = pace.to_le_bytes();
    // The NFTs alive as it opens - about when the window before ended (141D). Its own close
    // sets the count it pays by; until then this is what a late close of the window before
    // uses, so a close left for days doesn't share that window's pay among NFTs born since.
    entry.nft_count = ctx.accounts.ledger.live_nfts();

    emit!(WindowOpened { window, seed, slot: clock.slot });
    msg!("Window {} opened in slot {}; pace {} slots per 1,000 s", window, clock.slot, pace);
    Ok(())
}

/// The pace a window opening at (`slot`, `now`) records (148A): measured from the nearest
/// earlier opening at least `PACE_MIN_SECS` before it, looking back `PACE_LOOKBACK` windows;
/// failing that, the last pace an earlier window recorded; failing that, `FIRST_PACE`.
/// The opener can't steer it: an opening's slot and time are the chain's own, read together.
pub fn pace_at_opening(entries: &[WindowEntry], first: u32, window: u32, slot: u64, now: i64) -> u32 {
    let lowest = window.saturating_sub(PACE_LOOKBACK).max(first);
    let mut recorded = None;
    let mut w = window;
    while w > lowest {
        w -= 1;
        let e = &entries[w as usize];
        if e.opened_slot == 0 {
            continue;
        }
        if let Some(p) = measure_pace(e.opened_slot, e.opened_at, slot, now) {
            return p;
        }
        if recorded.is_none() && u32::from_le_bytes(e.pace) != 0 {
            recorded = Some(u32::from_le_bytes(e.pace));
        }
    }
    recorded.unwrap_or(FIRST_PACE)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opened(slot: u64, at: i64, pace: u32) -> WindowEntry {
        WindowEntry { opened_slot: slot, opened_at: at, pace: pace.to_le_bytes(), ..Default::default() }
    }

    #[test]
    fn the_pace_is_measured_from_the_last_opening() {
        let mut e = vec![WindowEntry::default(); 12];
        // 200 ms a slot: 3 hours is 54,000 slots.
        e[4] = opened(1_000_000, 1_800_000_000, 5_000);
        let (slot, now) = (1_000_000 + 54_000, 1_800_000_000 + 10_800);
        assert_eq!(pace_at_opening(&e, 0, 5, slot, now), 5_000);
        // 400 ms: half the slots.
        assert_eq!(pace_at_opening(&e, 0, 5, 1_000_000 + 27_000, now), 2_500);
        // A window skipped in between (never opened) is passed over.
        assert_eq!(pace_at_opening(&e, 0, 6, 1_000_000 + 27_000, now), 2_500);
    }

    #[test]
    fn with_nothing_to_measure_from() {
        let e = vec![WindowEntry::default(); 20];
        assert_eq!(pace_at_opening(&e, 0, 0, 500, 1_800_000_000), FIRST_PACE, "the first window");
        assert_eq!(pace_at_opening(&e, 0, 15, 500, 1_800_000_000), FIRST_PACE, "nothing opened in reach");
        // An opening too close to measure from: the pace it recorded stands.
        let mut e = e;
        e[14] = opened(400, 1_800_000_000 - 1, 3_100);
        assert_eq!(pace_at_opening(&e, 0, 15, 500, 1_800_000_000), 3_100);
        // Beyond the look-back: not reached.
        let mut far = vec![WindowEntry::default(); 20];
        far[2] = opened(1, 1_000, 3_100);
        assert_eq!(pace_at_opening(&far, 0, 15, 500_000, 1_800_000_000), FIRST_PACE);
        // Before a test build's first window: not looked at.
        assert_eq!(pace_at_opening(&far, 3, 5, 500_000, 1_000 + 100_000), FIRST_PACE);
    }

    #[test]
    fn a_pre_148_window_rolls_as_it_did() {
        let e = WindowEntry { opened_slot: 9, ..Default::default() };
        assert_eq!(e.roll_pace(), LEGACY_PACE);
        // The offset at the old pace is the old rule's exactly: 2.625 slots a second.
        for secs in [60i64, 600, 1_800, 10_800] {
            assert_eq!(roll_offset_slots(secs, LEGACY_PACE), (secs as u64) * 2_625 / 1_000);
        }
    }
}

/// The newest entry of the SlotHashes sysvar: the hash of the most recent slot.
pub(crate) fn newest_block_hash() -> Result<[u8; 32]> {
    let pod = PodSlotHashes::fetch().map_err(|_| error!(ZiranError::SlotHashesUnavailable))?;
    let entries = pod.as_slice().map_err(|_| error!(ZiranError::SlotHashesUnavailable))?;
    let newest = entries.first().ok_or(ZiranError::SlotHashesUnavailable)?;
    Ok(newest.hash.to_bytes())
}
