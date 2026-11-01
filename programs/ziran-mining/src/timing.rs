//! Chapter lookups and window-timing rules (ARCHITECTURE.md §1.8), kept as pure
//! functions so they can be unit-tested without a validator - in particular the
//! chapter-boundary/meditation rule, which a local-validator test can't reach (the
//! first chapter alone is 59 windows long).

use crate::character_hex_table::CHAPTER_LENGTHS;
use crate::constants::{
    FACT_REPORTING_GRACE_SLOTS, MEDITATION_DURATION_SECS, PROOF_GRACE_SLOTS, TALLY_GRACE_CAP_SLOTS,
    TALLY_GRACE_PER_WALLET_DEN, TALLY_GRACE_PER_WALLET_NUM, TALLY_PROOF_CAP_SLOTS,
    TALLY_PROOF_GROWTH_DIVISOR, TOTAL_CHARACTERS,
};
use crate::state::MiningWindow;

/// Blessing slots each window in `chapter` opens: 81 in chapter 1 down to 1 in
/// chapter 81 (ARCHITECTURE.md §1.5). Unused slots are gone when the window closes.
pub fn blessing_slots_for_chapter(chapter: u8) -> u8 {
    82u8.saturating_sub(chapter).max(1)
}

/// Chapter (1..=81) containing the 0-indexed character `char_index`, and whether it
/// is that chapter's last character. `None` if `char_index` is past the end.
pub fn chapter_position(char_index: u32) -> Option<(u8, bool)> {
    let mut chapter_end: u32 = 0;
    for (i, &len) in CHAPTER_LENGTHS.iter().enumerate() {
        chapter_end += u32::from(len);
        if char_index < chapter_end {
            let chapter = u8::try_from(i + 1).ok()?;
            return Some((chapter, char_index + 1 == chapter_end));
        }
    }
    None
}

/// When the window after the one that mined `closed_char_index` may open, given
/// that window closed at `closed_at`: immediately, unless it was the last character
/// of a chapter, in which case the 12h meditation must pass first. That includes the
/// 5,288th character: Genesis ends with a meditation, then the Eternal Journey's
/// ceremonial windows begin (step 4e-i). `None` only for an index past the text.
pub fn next_window_earliest_at(closed_char_index: u32, closed_at: i64) -> Option<i64> {
    let (_, last_in_chapter) = chapter_position(closed_char_index)?;
    if last_in_chapter {
        closed_at.checked_add(MEDITATION_DURATION_SECS)
    } else {
        Some(closed_at)
    }
}

/// The character window `window_index` mines: in Genesis, window i mines character
/// i; in the Eternal Journey the text cycles from the beginning (step 4e-i, XXXX).
pub fn window_target(window_index: u64) -> u32 {
    (window_index % u64::from(TOTAL_CHARACTERS)) as u32
}

/// 72A: the reporting deadline's length (slots after close) for a window confirmed by
/// wallet tallies, given the wallets blessed when it closed. Fixed at close (72C).
pub fn tally_reporting_grace_slots(blessed_wallets: u32) -> u64 {
    let growth = u64::from(blessed_wallets) * TALLY_GRACE_PER_WALLET_NUM / TALLY_GRACE_PER_WALLET_DEN;
    FACT_REPORTING_GRACE_SLOTS.saturating_add(growth).min(TALLY_GRACE_CAP_SLOTS.max(FACT_REPORTING_GRACE_SLOTS))
}

/// 72B: the proof time (slots after the roll is captured) that goes with a reporting
/// deadline of `reporting_grace` slots: a quarter of its growth on top of the base.
pub fn tally_proof_grace_slots(reporting_grace: u64) -> u64 {
    let growth = reporting_grace.saturating_sub(FACT_REPORTING_GRACE_SLOTS) / TALLY_PROOF_GROWTH_DIVISOR;
    PROOF_GRACE_SLOTS.saturating_add(growth).min(TALLY_PROOF_CAP_SLOTS.max(PROOF_GRACE_SLOTS))
}

/// The last slot a closed window accepts votes in (72D: its own field, set at close; a
/// window closed before 72 has the flat deadline).
pub fn reporting_deadline_slot(window: &MiningWindow) -> u64 {
    deadline_for(window.closed_at_slot, window.reporting_deadline_slot)
}

fn deadline_for(closed_at_slot: u64, stored: u64) -> u64 {
    if stored == 0 {
        closed_at_slot.saturating_add(FACT_REPORTING_GRACE_SLOTS)
    } else {
        stored
    }
}

/// How long a closed window's winners can be proven after its roll is captured (67D, 72B).
/// Per-transaction windows: the flat PROOF_GRACE_SLOTS (72E).
pub fn proof_grace_slots(window: &MiningWindow) -> u64 {
    proof_grace_for(window.tallies, window.closed_at_slot, window.reporting_deadline_slot)
}

fn proof_grace_for(tallies: bool, closed_at_slot: u64, stored_deadline: u64) -> u64 {
    if !tallies {
        return PROOF_GRACE_SLOTS;
    }
    tally_proof_grace_slots(deadline_for(closed_at_slot, stored_deadline).saturating_sub(closed_at_slot))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chapter_table_matches_total() {
        let total: u32 = CHAPTER_LENGTHS.iter().map(|&l| u32::from(l)).sum();
        assert_eq!(total, TOTAL_CHARACTERS);
    }

    #[test]
    fn chapter_boundaries() {
        // Chapter 1 is 59 characters (data/chapters.json).
        assert_eq!(CHAPTER_LENGTHS[0], 59);
        assert_eq!(chapter_position(0), Some((1, false)));
        assert_eq!(chapter_position(57), Some((1, false)));
        assert_eq!(chapter_position(58), Some((1, true)));
        assert_eq!(chapter_position(59), Some((2, false)));
        assert_eq!(chapter_position(TOTAL_CHARACTERS - 1), Some((81, true)));
        assert_eq!(chapter_position(TOTAL_CHARACTERS), None);
    }

    #[test]
    fn exactly_80_meditations_one_per_chapter_boundary() {
        let boundaries = (0..TOTAL_CHARACTERS)
            .filter(|&i| chapter_position(i).unwrap().1)
            .count();
        assert_eq!(boundaries, 81); // 81 chapter ends...
        let meditations = (0..TOTAL_CHARACTERS)
            .filter(|&i| next_window_earliest_at(i, 0) == Some(MEDITATION_DURATION_SECS))
            .count();
        assert_eq!(meditations, 81); // ...each followed by a meditation, the last one included (4e-i).
    }

    #[test]
    fn blessing_slots_per_window_sum_to_the_lifetime_cap() {
        assert_eq!(blessing_slots_for_chapter(1), 81);
        assert_eq!(blessing_slots_for_chapter(10), 72);
        assert_eq!(blessing_slots_for_chapter(81), 1);
        let total: u32 = (0..TOTAL_CHARACTERS)
            .map(|i| u32::from(blessing_slots_for_chapter(chapter_position(i).unwrap().0)))
            .sum();
        assert_eq!(total, crate::constants::MAX_BLESSED_WALLETS);
    }

    #[test]
    fn next_window_timing() {
        let t = 1_000_000;
        assert_eq!(next_window_earliest_at(0, t), Some(t)); // mid-chapter: no wait
        assert_eq!(next_window_earliest_at(58, t), Some(t + MEDITATION_DURATION_SECS)); // end of ch.1
        assert_eq!(next_window_earliest_at(59, t), Some(t)); // start of ch.2
        // Genesis ends with a meditation; the Eternal Journey follows (4e-i).
        assert_eq!(next_window_earliest_at(TOTAL_CHARACTERS - 1, t), Some(t + MEDITATION_DURATION_SECS));
        assert_eq!(next_window_earliest_at(TOTAL_CHARACTERS, t), None);
    }

    #[test]
    fn the_eternal_journey_cycles_the_text() {
        assert_eq!(window_target(0), 0);
        assert_eq!(window_target(u64::from(TOTAL_CHARACTERS) - 1), TOTAL_CHARACTERS - 1);
        assert_eq!(window_target(u64::from(TOTAL_CHARACTERS)), 0, "back to character 1");
        assert_eq!(window_target(u64::from(TOTAL_CHARACTERS) + 58), 58, "end of chapter 1, second time round");
        assert_eq!(window_target(3 * u64::from(TOTAL_CHARACTERS) + 7), 7);
    }
    #[test]
    fn tally_deadlines_grow_with_blessed_wallets() {
        use crate::constants::*;
        // Never shorter than the flat deadlines, never past the caps.
        for n in [0u32, 1, 10, 1_000, 9_000, 13_500, 100_000, MAX_BLESSED_WALLETS] {
            let r = tally_reporting_grace_slots(n);
            assert!(r >= FACT_REPORTING_GRACE_SLOTS && r <= TALLY_GRACE_CAP_SLOTS.max(FACT_REPORTING_GRACE_SLOTS));
            let p = tally_proof_grace_slots(r);
            assert!(p >= PROOF_GRACE_SLOTS && p <= TALLY_PROOF_CAP_SLOTS.max(PROOF_GRACE_SLOTS));
        }
        assert_eq!(tally_reporting_grace_slots(0), FACT_REPORTING_GRACE_SLOTS);
        assert_eq!(tally_proof_grace_slots(FACT_REPORTING_GRACE_SLOTS), PROOF_GRACE_SLOTS);
        #[cfg(not(any(feature = "test-timing", feature = "sim-timing")))]
        {
            // The table in the decision log (72A, 72B): 0.4 s a slot.
            assert_eq!(tally_reporting_grace_slots(1_000), 5_500); // 37 minutes
            assert_eq!(tally_reporting_grace_slots(10_000), 14_500); // 1 h 37 min
            assert_eq!(tally_reporting_grace_slots(13_499), 17_999);
            assert_eq!(tally_reporting_grace_slots(13_500), 18_000); // 2 hours, the cap
            assert_eq!(tally_reporting_grace_slots(MAX_BLESSED_WALLETS), 18_000);
            assert_eq!(tally_proof_grace_slots(5_500), 4_750); // 32 minutes
            assert_eq!(tally_proof_grace_slots(13_500), 6_750); // 9,000 wallets: 45 minutes, the cap
            assert_eq!(tally_proof_grace_slots(18_000), 6_750);
            // Everything ends inside the 3 hours before the next window's tallies are due.
            let worst = tally_reporting_grace_slots(MAX_BLESSED_WALLETS)
                + OUTCOME_ROLL_SLOTS as u64 * 2
                + tally_proof_grace_slots(tally_reporting_grace_slots(MAX_BLESSED_WALLETS));
            assert!(worst * 400 / 1000 < WINDOW_DURATION_SECS as u64);
        }
        #[cfg(feature = "sim-timing")]
        {
            assert_eq!(tally_reporting_grace_slots(10_000), 1_450);
            assert_eq!(tally_proof_grace_slots(1_450), 675); // the cap, as production at 10,000
            assert_eq!(tally_proof_grace_slots(550), 475);
            assert_eq!(tally_proof_grace_slots(1_800), 675);
        }
        #[cfg(feature = "test-timing")]
        {
            // 71B: the test build's 6 seconds is the bar the daemons must pass.
            assert_eq!(tally_reporting_grace_slots(MAX_BLESSED_WALLETS), 15);
            assert_eq!(tally_proof_grace_slots(15), 15);
        }
    }

    #[test]
    fn a_window_carries_its_own_deadlines() {
        let (closed, grace) = (1_000u64, tally_reporting_grace_slots(10_000));
        let stored = closed + grace;
        assert_eq!(deadline_for(closed, stored), stored);
        assert_eq!(proof_grace_for(false, closed, stored), PROOF_GRACE_SLOTS); // per transaction: flat (72E)
        assert_eq!(proof_grace_for(true, closed, stored), tally_proof_grace_slots(grace));
        // A window closed before 72 (no deadline stored): the flat deadline and proof time.
        assert_eq!(deadline_for(closed, 0), closed + FACT_REPORTING_GRACE_SLOTS);
        assert_eq!(proof_grace_for(true, closed, 0), PROOF_GRACE_SLOTS);
    }
}
