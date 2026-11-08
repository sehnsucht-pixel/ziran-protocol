//! The clock (81A): every window's start and end follow from the start time alone.
//!
//! Window `i` mines character `i` (0-indexed). It opens at the start time, plus one
//! window length for every earlier window, plus one meditation for every chapter
//! already finished, and lasts one window length. After the last character of each
//! chapter comes a meditation, the last chapter's included (81D); Genesis ends when the
//! final meditation does. Nobody opens or closes windows to move time along.
//!
//! A test build may start Genesis at a later character (81F); `first` is that
//! character (0 in production), and windows before it don't exist.
//!
//! Pure functions, so the whole 5,288-window schedule is unit-tested without a chain.

use crate::constants::{MEDITATION_SECS, TOTAL_CHARACTERS, WINDOW_SECS};
use crate::text_table::CHAPTER_LENGTHS;

/// The chapter (1..=81) holding character `i`, and whether `i` is its last character.
/// `None` past the end of the text.
pub fn chapter_of(i: u32) -> Option<(u8, bool)> {
    let mut end: u32 = 0;
    for (c, &len) in CHAPTER_LENGTHS.iter().enumerate() {
        end += u32::from(len);
        if i < end {
            return Some(((c + 1) as u8, i + 1 == end));
        }
    }
    None
}

/// The last character (window) of `chapter` (1..=81). `None` for no such chapter.
pub fn chapter_last_window(chapter: u8) -> Option<u32> {
    if chapter == 0 || usize::from(chapter) > CHAPTER_LENGTHS.len() {
        return None;
    }
    Some(CHAPTER_LENGTHS[..usize::from(chapter)].iter().map(|&l| u32::from(l)).sum::<u32>() - 1)
}

/// Whether `chapter` is complete at `now`: its last character revealed, its window ended
/// (116B, 116J). A chapter wholly before a test build's first window counts as complete.
pub fn chapter_complete(start: i64, first: u32, chapter: u8, now: i64) -> bool {
    match chapter_last_window(chapter) {
        None => false,
        Some(last) if last < first => true,
        Some(last) => window_end(start, first, last).is_some_and(|end| now >= end),
    }
}

/// How many chapters end before character `i`. `i` may be `TOTAL_CHARACTERS`, which
/// gives all 81.
pub fn chapters_finished_before(i: u32) -> u32 {
    match chapter_of(i) {
        Some((chapter, _)) => u32::from(chapter) - 1,
        None => CHAPTER_LENGTHS.len() as u32,
    }
}

/// When window `i` opens, for a Genesis that starts at `start` with character `first`.
/// `None` if window `i` doesn't exist (before `first`, or past the text).
pub fn window_start(start: i64, first: u32, i: u32) -> Option<i64> {
    if i < first || i >= TOTAL_CHARACTERS {
        return None;
    }
    let windows_before = i64::from(i - first);
    let meditations_before = i64::from(chapters_finished_before(i) - chapters_finished_before(first));
    Some(start + windows_before * WINDOW_SECS + meditations_before * MEDITATION_SECS)
}

/// When window `i` ends.
pub fn window_end(start: i64, first: u32, i: u32) -> Option<i64> {
    window_start(start, first, i).map(|t| t + WINDOW_SECS)
}

/// When Genesis ends: the end of the meditation after the last character (81D).
pub fn genesis_end(start: i64, first: u32) -> i64 {
    window_end(start, first, TOTAL_CHARACTERS - 1).expect("the last window exists") + MEDITATION_SECS
}

/// Where the clock stands at time `now`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ClockState {
    /// Before the start time (the countdown).
    Countdown,
    /// Window `i` is open: started at or before `now`, ends after it.
    Window(u32),
    /// Between chapters; `next` is the window that opens when the meditation ends.
    Meditation { next: u32 },
    /// After the final meditation: every character is revealed.
    Complete,
}

/// The clock at `now`. Windows are in time order, so this is a binary search.
pub fn clock_at(start: i64, first: u32, now: i64) -> ClockState {
    if now < start {
        return ClockState::Countdown;
    }
    if now >= genesis_end(start, first) {
        return ClockState::Complete;
    }
    // The last window that has started by `now`.
    let (mut lo, mut hi) = (first, TOTAL_CHARACTERS - 1);
    while lo < hi {
        let mid = lo + (hi - lo + 1) / 2;
        if window_start(start, first, mid).unwrap() <= now {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    if now < window_end(start, first, lo).unwrap() {
        ClockState::Window(lo)
    } else {
        // Only a chapter's last window is followed by a gap.
        ClockState::Meditation { next: lo + 1 }
    }
}

/// Characters revealed by `now`: a character is revealed when its window ends (81D).
pub fn characters_revealed(start: i64, first: u32, now: i64) -> u32 {
    match clock_at(start, first, now) {
        ClockState::Countdown => first,
        ClockState::Window(i) => i,
        ClockState::Meditation { next } => next,
        ClockState::Complete => TOTAL_CHARACTERS,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_800_000_000;

    #[test]
    fn chapters() {
        assert_eq!(CHAPTER_LENGTHS[0], 59);
        assert_eq!(chapter_of(0), Some((1, false)));
        assert_eq!(chapter_of(58), Some((1, true)));
        assert_eq!(chapter_of(59), Some((2, false)));
        assert_eq!(chapter_of(TOTAL_CHARACTERS - 1), Some((81, true)));
        assert_eq!(chapter_of(TOTAL_CHARACTERS), None);
        assert_eq!(chapters_finished_before(0), 0);
        assert_eq!(chapters_finished_before(59), 1);
        assert_eq!(chapters_finished_before(TOTAL_CHARACTERS), 81);
    }

    #[test]
    fn every_window_follows_the_last_and_only_chapter_ends_leave_a_gap() {
        let mut gaps = 0;
        for i in 1..TOTAL_CHARACTERS {
            let prev_end = window_end(T0, 0, i - 1).unwrap();
            let gap = window_start(T0, 0, i).unwrap() - prev_end;
            let after_chapter_end = chapter_of(i - 1).unwrap().1;
            if after_chapter_end {
                assert_eq!(gap, MEDITATION_SECS, "meditation before window {i}");
                gaps += 1;
            } else {
                assert_eq!(gap, 0, "no gap before window {i}");
            }
        }
        assert_eq!(gaps, 80, "a meditation between each pair of chapters");
    }

    #[test]
    fn the_whole_schedule() {
        // 5,288 windows and 81 meditations, the last after chapter 81 (81D).
        let total = genesis_end(T0, 0) - T0;
        assert_eq!(total, 5_288 * WINDOW_SECS + 81 * MEDITATION_SECS);
        #[cfg(not(any(feature = "test-timing", feature = "play-timing")))]
        assert_eq!(total, 16_836 * 60 * 60, "701.5 days at production timing");
    }

    #[test]
    fn windows_outside_the_text_dont_exist() {
        assert_eq!(window_start(T0, 0, TOTAL_CHARACTERS), None);
        assert_eq!(window_start(T0, 56, 55), None);
        assert_eq!(window_start(T0, 56, 56), Some(T0));
    }

    #[test]
    fn the_clock_at_every_kind_of_moment() {
        assert_eq!(clock_at(T0, 0, T0 - 1), ClockState::Countdown);
        assert_eq!(clock_at(T0, 0, T0), ClockState::Window(0));
        assert_eq!(clock_at(T0, 0, T0 + WINDOW_SECS - 1), ClockState::Window(0));
        assert_eq!(clock_at(T0, 0, T0 + WINDOW_SECS), ClockState::Window(1));
        let end58 = window_end(T0, 0, 58).unwrap();
        assert_eq!(clock_at(T0, 0, end58 - 1), ClockState::Window(58));
        assert_eq!(clock_at(T0, 0, end58), ClockState::Meditation { next: 59 });
        assert_eq!(clock_at(T0, 0, end58 + MEDITATION_SECS - 1), ClockState::Meditation { next: 59 });
        assert_eq!(clock_at(T0, 0, end58 + MEDITATION_SECS), ClockState::Window(59));
        let last_end = window_end(T0, 0, TOTAL_CHARACTERS - 1).unwrap();
        assert_eq!(clock_at(T0, 0, last_end), ClockState::Meditation { next: TOTAL_CHARACTERS });
        assert_eq!(clock_at(T0, 0, genesis_end(T0, 0)), ClockState::Complete);
    }

    #[test]
    fn the_clock_agrees_with_every_window() {
        for i in 0..TOTAL_CHARACTERS {
            let s = window_start(T0, 0, i).unwrap();
            assert_eq!(clock_at(T0, 0, s), ClockState::Window(i));
            assert_eq!(clock_at(T0, 0, s + WINDOW_SECS - 1), ClockState::Window(i));
        }
    }

    #[test]
    fn characters_are_revealed_as_their_windows_end() {
        assert_eq!(characters_revealed(T0, 0, T0 - 1), 0);
        assert_eq!(characters_revealed(T0, 0, T0), 0);
        assert_eq!(characters_revealed(T0, 0, T0 + WINDOW_SECS), 1);
        assert_eq!(characters_revealed(T0, 0, window_end(T0, 0, 58).unwrap()), 59);
        assert_eq!(characters_revealed(T0, 0, genesis_end(T0, 0)), TOTAL_CHARACTERS);
    }

    #[test]
    fn a_chapter_is_complete_once_its_last_window_ends() {
        // Chapter 1 is characters 0..=58; chapter 81 ends the text.
        assert_eq!(chapter_last_window(1), Some(58));
        assert_eq!(chapter_last_window(81), Some(TOTAL_CHARACTERS - 1));
        assert_eq!((chapter_last_window(0), chapter_last_window(82)), (None, None));
        for c in 1..=81u8 {
            let last = chapter_last_window(c).unwrap();
            assert_eq!(chapter_of(last), Some((c, true)));
            let end = window_end(T0, 0, last).unwrap();
            assert!(!chapter_complete(T0, 0, c, end - 1));
            assert!(chapter_complete(T0, 0, c, end));
        }
        // A test build starting in chapter 2: chapter 1 counts as complete from the start.
        assert!(chapter_complete(T0, 59, 1, T0));
        assert!(!chapter_complete(T0, 59, 2, T0));
        assert!(!chapter_complete(T0, 0, 0, i64::MAX));
    }

    #[test]
    fn a_test_start_partway_through_the_text() {
        // Starting at character 56: three windows of chapter 1, a meditation, chapter 2.
        assert_eq!(window_start(T0, 56, 58), Some(T0 + 2 * WINDOW_SECS));
        assert_eq!(window_start(T0, 56, 59), Some(T0 + 3 * WINDOW_SECS + MEDITATION_SECS));
        assert_eq!(characters_revealed(T0, 56, T0), 56);
        // Starting on the last character: one window, the final meditation, done.
        let last = TOTAL_CHARACTERS - 1;
        assert_eq!(genesis_end(T0, last), T0 + WINDOW_SECS + MEDITATION_SECS);
        assert_eq!(clock_at(T0, last, T0 + WINDOW_SECS), ClockState::Meditation { next: TOTAL_CHARACTERS });
        assert_eq!(clock_at(T0, last, T0 + WINDOW_SECS + MEDITATION_SECS), ClockState::Complete);
    }
}
