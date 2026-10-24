//! Chapter lookups and window-timing rules (ARCHITECTURE.md §1.8), kept as pure
//! functions so they can be unit-tested without a validator - in particular the
//! chapter-boundary/meditation rule, which a local-validator test can't reach (the
//! first chapter alone is 59 windows long).

use crate::character_hex_table::CHAPTER_LENGTHS;
use crate::constants::{MEDITATION_DURATION_SECS, TOTAL_CHARACTERS};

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
}
