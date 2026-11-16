//! The NFT draws (77H, 78A-78B, 83A-83I) as pure functions, unit-tested without a chain:
//! when each draw runs, how a window's NFT slots spread over its six draws, a ticket's
//! puzzle, the retarget, the roll, and who wins.

use solana_sha256_hasher::hashv;
use solana_sysvar::slot_hashes::PodSlotHash;

use crate::constants::{
    nft_slots_for_chapter, DRAWS_PER_WINDOW, DRAW_SECS, RETARGET_MAX_CLIMB, ROLL_SLOTS, TICKET_DIFFICULTY_FLOOR,
};
use crate::schedule;

/// A draw's number across all of Genesis: six per window.
pub fn draw_index(window: u32, draw: u8) -> u64 {
    u64::from(window) * u64::from(DRAWS_PER_WINDOW) + u64::from(draw)
}

/// When draw `draw` of window `window` runs: `[start, end)`. `None` if the window or draw
/// doesn't exist.
pub fn draw_times(start: i64, first: u32, window: u32, draw: u8) -> Option<(i64, i64)> {
    if draw >= DRAWS_PER_WINDOW {
        return None;
    }
    let w = schedule::window_start(start, first, window)?;
    let s = w + i64::from(draw) * DRAW_SECS;
    Some((s, s + DRAW_SECS))
}

/// NFT slots in draw `draw` of a window in `chapter` (83C): the window's slots spread
/// evenly, the leftover going to later draws. Chapter 1's 81 become 13 or 14 a draw;
/// chapter 81's one slot is in the last draw.
pub fn slots_in_draw(chapter: u8, draw: u8) -> u8 {
    let s = u32::from(nft_slots_for_chapter(chapter));
    let n = u32::from(DRAWS_PER_WINDOW);
    let d = u32::from(draw);
    ((d + 1) * s / n - d * s / n) as u8
}

/// A ticket's puzzle (83A, 102A): the draw's own seed, the window, the draw and the wallet,
/// so a solution can't be copied by anyone else or worked on before the draw opens.
pub fn ticket_challenge(draw_seed: &[u8; 32], window: u32, draw: u8, wallet: &[u8; 32]) -> [u8; 32] {
    hashv(&[b"ziran-ticket", draw_seed, &window.to_le_bytes(), &[draw], wallet]).to_bytes()
}

/// A draw's seed (102A): the newest block hash when it's opened, mixed with its number.
pub fn draw_seed(newest_block_hash: &[u8; 32], index: u64) -> [u8; 32] {
    hashv(&[b"ziran-draw-seed", newest_block_hash, &index.to_le_bytes()]).to_bytes()
}

/// The next draw's difficulty (78B, 83I, 97B). `prev_tickets` against `prev_target` for
/// the last draw that had tickets: twice the target or more → harder by as many bits as
/// it overshot (2× one bit, 4× two, 8× three...), at most `RETARGET_MAX_CLIMB` at once;
/// half or less → one bit easier; in between → unchanged. Then one easing step for each
/// draw with NFT slots between it and this one (`gap`, 97A - see `slotted_between`),
/// which had no tickets. Never below the floor; one bit is ×2.
pub fn retarget(difficulty: u8, prev_tickets: u32, prev_target: u32, gap: u64) -> u8 {
    let mut d = difficulty;
    let (t, target) = (u64::from(prev_tickets), u64::from(prev_target).max(1));
    if t >= 2 * target {
        let mut climb = 0u8;
        while climb < RETARGET_MAX_CLIMB && t >= target << (climb + 1) {
            climb += 1;
        }
        d = d.saturating_add(climb);
    } else if 2 * u64::from(prev_tickets) <= u64::from(prev_target) {
        d = d.saturating_sub(1);
    }
    let eased = u8::try_from(gap.min(255)).unwrap_or(255);
    d.saturating_sub(eased).max(TICKET_DIFFICULTY_FLOOR)
}

/// How many draws strictly between draw `from` and draw `to` (draw indexes) had NFT
/// slots - the quiet draws the retarget eases for (97A). Draws without slots (most of a
/// late chapter's) can't take tickets, so they say nothing about demand. Counts at most
/// `limit`: past the difficulty's room above the floor, more easing changes nothing, which
/// keeps the work bounded however long the protocol was quiet.
pub fn slotted_between(from: u64, to: u64, limit: u64) -> u64 {
    let mut n = 0u64;
    let mut idx = from + 1;
    while idx < to && n < limit {
        let w = idx / u64::from(DRAWS_PER_WINDOW);
        let Some((chapter, _)) = schedule::chapter_of(w as u32) else { break };
        let window_end = (w + 1) * u64::from(DRAWS_PER_WINDOW);
        while idx < to && idx < window_end && n < limit {
            if slots_in_draw(chapter, (idx % u64::from(DRAWS_PER_WINDOW)) as u8) > 0 {
                n += 1;
            }
            idx += 1;
        }
    }
    n
}

/// Result of looking for a roll in SlotHashes (carried over from the old program, 80D).
#[derive(Debug, PartialEq, Eq)]
pub enum RollLookup {
    /// The roll: the hashes of the first `ROLL_SLOTS` produced slots at or after the target.
    Ready([u8; 32]),
    /// Fewer than `ROLL_SLOTS` produced at or after the target so far.
    NotYet,
    /// The history (512 slots: about 1.7 minutes at 200 ms a slot) no longer reaches back to the target.
    Expired,
}

/// `entries` is SlotHashes as stored: produced slots only, newest first.
pub fn roll_from_entries(entries: &[PodSlotHash], target_slot: u64) -> RollLookup {
    match entries.last() {
        None => return RollLookup::NotYet,
        // A produced slot between the target and the oldest entry may have aged out.
        Some(oldest) if oldest.slot > target_slot => return RollLookup::Expired,
        Some(_) => {}
    }
    // Newest first: the entries at or after the target are a prefix.
    let n = entries.partition_point(|e| e.slot >= target_slot);
    if n < ROLL_SLOTS {
        return RollLookup::NotYet;
    }
    let first = n - 1;
    let used: Vec<&[u8]> = (0..ROLL_SLOTS).map(|k| entries[first - k].hash.as_ref()).collect();
    RollLookup::Ready(hashv(&used).to_bytes())
}

fn gcd(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

/// How many of a draw's tickets win (93E, 95A): one for every `per_nft` tickets, the
/// leftover fraction settled by the roll (9 tickets at 1 in 10: a 90% chance of one
/// winner), never more than the draw's `slots`. In a quiet draw every ticket then has
/// exactly a 1-in-`per_nft` chance - no cliff to aim at - and in a busy one the slots are
/// the limit, as before. Uses the roll's third 8 bytes; the shuffle below uses the first two.
pub fn winners_of(roll: &[u8; 32], tickets: u32, slots: u8, per_nft: u16) -> u8 {
    let per = u64::from(per_nft.max(1));
    let n = u64::from(tickets);
    let r2 = u64::from_le_bytes(roll[16..24].try_into().unwrap());
    let extra = u64::from(r2 % per < n % per);
    (n / per + extra).min(u64::from(slots)) as u8
}

/// Whether ticket `i` of `tickets` is one of the draw's `winners` (83E, 95C). If there
/// are no more tickets than winners, every ticket wins. Otherwise the roll shuffles the
/// ticket numbers with `(a·i + b) mod tickets` (`a` coprime to `tickets`, so every number
/// lands on a different place) and the numbers landing in the first `winners` places win:
/// exactly `winners` of them, each ticket with the same chance, any ticket checkable alone.
pub fn is_winner(roll: &[u8; 32], tickets: u32, winners: u8, i: u32) -> bool {
    let (n, k) = (u64::from(tickets), u64::from(winners));
    // No such ticket (101, found by the property tests): on chain every ticket's number is
    // below its draw's count, but the shuffle below would place a number past the end too.
    if i >= tickets {
        return false;
    }
    if k == 0 {
        // No winners (93E: a quiet draw's roll can give none) - and no shuffle, which with
        // a single ticket would divide by zero below.
        return false;
    }
    if n <= k {
        return i < tickets;
    }
    let r0 = u64::from_le_bytes(roll[0..8].try_into().unwrap());
    let r1 = u64::from_le_bytes(roll[8..16].try_into().unwrap());
    let mut a = 1 + r0 % (n - 1);
    while gcd(a, n) != 1 {
        a = a % (n - 1) + 1;
    }
    let b = r1 % n;
    let place = ((u128::from(a) * u128::from(i) + u128::from(b)) % u128::from(n)) as u64;
    place < k
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_busy_draw_then_quiet_ones_ease_to_the_floor() {
        // 120H (P-04), the auditor's case: 10, then a draw at 8x its target (climbs 3), then
        // 10 quiet draws - the rule says the floor (8); the old room gave 11.
        let d = 10u8;
        let room = u64::from(d.saturating_add(RETARGET_MAX_CLIMB).saturating_sub(TICKET_DIFFICULTY_FLOOR));
        assert_eq!(retarget(d, 1_120, 140, 10u64.min(room)), TICKET_DIFFICULTY_FLOOR.max(13 - 10));
    }
    #[allow(unused_imports)]
    use crate::constants::*;
    use crate::text_table::CHAPTER_LENGTHS;

    #[test]
    fn six_draws_fill_the_window_exactly() {
        let t0 = 1_800_000_000;
        let (ws, we) = (schedule::window_start(t0, 0, 3).unwrap(), schedule::window_end(t0, 0, 3).unwrap());
        assert_eq!(draw_times(t0, 0, 3, 0).unwrap().0, ws);
        assert_eq!(draw_times(t0, 0, 3, 5).unwrap().1, we);
        for d in 0..5u8 {
            assert_eq!(draw_times(t0, 0, 3, d).unwrap().1, draw_times(t0, 0, 3, d + 1).unwrap().0);
        }
        assert_eq!(draw_times(t0, 0, 3, 6), None);
        #[cfg(not(any(feature = "test-timing", feature = "play-timing")))]
        assert_eq!(DRAW_SECS, 30 * 60);
        assert_eq!(draw_index(2, 5), 17);
    }

    #[test]
    fn slots_spread_over_the_draws() {
        let ch1: Vec<u8> = (0..6).map(|d| slots_in_draw(1, d)).collect();
        assert_eq!(ch1, vec![13, 14, 13, 14, 13, 14]);
        assert_eq!((0..6).map(|d| slots_in_draw(81, d)).collect::<Vec<_>>(), vec![0, 0, 0, 0, 0, 1]);
        assert_eq!((0..6).map(|d| slots_in_draw(77, d)).collect::<Vec<_>>(), vec![0, 1, 1, 1, 1, 1]);
        for c in 1..=81u8 {
            let total: u32 = (0..6).map(|d| u32::from(slots_in_draw(c, d))).sum();
            assert_eq!(total, u32::from(nft_slots_for_chapter(c)), "chapter {c}");
        }
        // Still 215,859 in all (76B).
        let all: u32 = CHAPTER_LENGTHS
            .iter()
            .enumerate()
            .map(|(c, &len)| u32::from(len) * (0..6).map(|d| u32::from(slots_in_draw(c as u8 + 1, d))).sum::<u32>())
            .sum();
        assert_eq!(all, 215_859);
    }

    #[test]
    fn a_ticket_is_tied_to_its_wallet_window_and_draw() {
        let seed = [1u8; 32];
        let base = ticket_challenge(&seed, 5, 2, &[9u8; 32]);
        assert_ne!(base, ticket_challenge(&seed, 5, 2, &[8u8; 32]));
        assert_ne!(base, ticket_challenge(&seed, 5, 3, &[9u8; 32]));
        assert_ne!(base, ticket_challenge(&seed, 6, 2, &[9u8; 32]));
        assert_ne!(base, ticket_challenge(&[2u8; 32], 5, 2, &[9u8; 32]));
    }

    #[test]
    fn each_draw_has_its_own_seed() {
        // 102A: a draw's puzzle can't be known until the draw is opened - the same window,
        // wallet and draw number give a different puzzle under each draw's seed.
        let (h1, h2) = ([3u8; 32], [4u8; 32]);
        assert_ne!(draw_seed(&h1, 17), draw_seed(&h1, 18), "two draws opened on the same block differ");
        assert_ne!(draw_seed(&h1, 17), draw_seed(&h2, 17), "the newest block decides it");
        let wallet = [9u8; 32];
        assert_ne!(ticket_challenge(&draw_seed(&h1, 17), 2, 5, &wallet), ticket_challenge(&draw_seed(&h2, 17), 2, 5, &wallet));
    }

    #[test]
    fn the_retarget_climbs_by_the_overshoot() {
        let d = TICKET_DIFFICULTY_FLOOR + 5;
        assert_eq!(retarget(d, 199, 50, 0), d + 1, "2× to 4×: one bit");
        assert_eq!(retarget(d, 200, 50, 0), d + 2, "4×: two");
        assert_eq!(retarget(d, 50 * 1_000, 50, 0), d + 9.min(RETARGET_MAX_CLIMB), "1,000×: log2 = 9, capped");
        assert_eq!(retarget(d, u32::MAX, 1, 0), d + RETARGET_MAX_CLIMB);
    }

    #[test]
    fn only_draws_with_slots_ease() {
        // Chapter 81's last window: only its last draw has a slot.
        let w = crate::constants::TOTAL_CHARACTERS - 1;
        let (a, b) = (draw_index(w - 1, 5), draw_index(w, 5));
        assert_eq!(slotted_between(a, b, 100), 0, "chapter 81's first five draws have no slots");
        // Chapter 77 (0, 1, 1, 1, 1, 1 slots): a window's draws 0 to 5 have five slotted between none...
        let w77 = (0..crate::constants::TOTAL_CHARACTERS).find(|&i| schedule::chapter_of(i).unwrap().0 == 77).unwrap();
        assert_eq!(slotted_between(draw_index(w77, 0), draw_index(w77 + 1, 0), 100), 5, "draws 1-5 of a chapter-77 window");
        // Chapter 1: every draw has slots.
        assert_eq!(slotted_between(draw_index(0, 0), draw_index(2, 0), 100), 11);
        assert_eq!(slotted_between(draw_index(0, 0), draw_index(2, 0), 4), 4, "counts no further than needed");
        assert_eq!(slotted_between(5, 6, 100), 0, "neighbours: nothing between");
    }

    #[test]
    fn the_retarget_has_a_dead_band() {
        let f = TICKET_DIFFICULTY_FLOOR;
        let d = f + 5;
        assert_eq!(retarget(d, 100, 50, 0), d + 1, "twice the target: harder");
        assert_eq!(retarget(d, 99, 50, 0), d, "just under twice: unchanged");
        assert_eq!(retarget(d, 26, 50, 0), d, "just over half: unchanged");
        assert_eq!(retarget(d, 25, 50, 0), d - 1, "half: easier");
        assert_eq!(retarget(d, 0, 50, 0), d - 1);
        assert_eq!(retarget(d, 50, 50, 2), d - 2, "two empty draws in between");
        assert_eq!(retarget(d, 0, 50, 1_000_000), f, "never below the floor");
        assert_eq!(retarget(f, 0, 50, 0), f);
    }

    #[test]
    fn exactly_slots_winners_whatever_the_roll() {
        for seed in 0u8..20 {
            let roll = hashv(&[&[seed]]).to_bytes();
            for (n, k) in [(14u32, 13u8), (100, 13), (2, 1), (3, 1), (1_000, 14), (97, 5), (64, 7)] {
                let winners = (0..n).filter(|&i| is_winner(&roll, n, k, i)).count();
                assert_eq!(winners, usize::from(k), "n={n} k={k}");
            }
        }
    }

    #[test]
    fn every_ticket_wins_when_there_are_enough_slots() {
        let roll = [5u8; 32];
        assert!((0..13).all(|i| is_winner(&roll, 13, 13, i)));
        assert!((0..4).all(|i| is_winner(&roll, 4, 13, i)));
        assert!(!is_winner(&roll, 4, 13, 4), "no such ticket");
    }

    #[test]
    fn one_winner_per_n_tickets_with_the_rest_by_the_roll() {
        let roll = [0u8; 32]; // r2 = 0: the leftover fraction always wins its extra winner
        assert_eq!(winners_of(&roll, 0, 13, 10), 0);
        assert_eq!(winners_of(&roll, 1, 13, 10), 1);
        assert_eq!(winners_of(&roll, 10, 13, 10), 1);
        assert_eq!(winners_of(&roll, 23, 13, 10), 3);
        assert_eq!(winners_of(&roll, 130, 13, 10), 13);
        assert_eq!(winners_of(&roll, 1_000, 13, 10), 13, "never more than the slots");
        let mut high = [0u8; 32];
        high[16..24].copy_from_slice(&9u64.to_le_bytes()); // r2 % 10 = 9: only a full 10 adds one
        assert_eq!(winners_of(&high, 9, 13, 10), 0);
        assert_eq!(winners_of(&high, 10, 13, 10), 1);
        assert_eq!(winners_of(&high, 23, 13, 10), 2);
        assert_eq!(winners_of(&high, 29, 13, 10), 2);
        assert_eq!(winners_of(&high, 30, 13, 10), 3);
        assert_eq!(winners_of(&roll, 7, 13, 1), 7, "1 in 1 is the old rule: every ticket");
    }

    #[test]
    fn no_winners_means_every_ticket_loses_without_failing() {
        let roll = [7u8; 32];
        assert!(!is_winner(&roll, 1, 0, 0), "one ticket, no winners");
        assert!((0..9).all(|i| !is_winner(&roll, 9, 0, i)));
    }

    #[test]
    fn in_a_quiet_draw_each_ticket_has_a_one_in_ten_chance() {
        // Over many rolls, 1 to 25 tickets for 13 slots: wins / tickets comes to 1 in 10.
        for n in [1u32, 3, 9, 10, 17, 25] {
            let (mut wins, rolls) = (0u64, 20_000u32);
            for r in 0..rolls {
                let roll = hashv(&[b"quiet", &r.to_le_bytes()]).to_bytes();
                let k = winners_of(&roll, n, 13, 10);
                wins += (0..n).filter(|&i| is_winner(&roll, n, k, i)).count() as u64;
            }
            let share = wins as f64 / f64::from(rolls) / f64::from(n);
            assert!((share - 0.1).abs() < 0.01, "{n} tickets: {share}");
        }
    }

    #[test]
    fn production_and_play_mint_one_in_ten() {
        #[cfg(not(feature = "test-timing"))]
        assert_eq!(TICKETS_PER_NFT, TICKET_TARGET_PER_SLOT);
        #[cfg(not(feature = "test-timing"))]
        assert_eq!(TICKETS_PER_NFT, 10);
        #[cfg(feature = "test-timing")]
        assert_eq!(TICKETS_PER_NFT, 1);
    }

    #[test]
    fn every_ticket_has_the_same_chance() {
        // Over many rolls, each of 10 tickets wins 3 of 10 slots about 30% of the time.
        let (n, k, rolls) = (10u32, 3u8, 20_000u32);
        let mut wins = [0u32; 10];
        for r in 0..rolls {
            let roll = hashv(&[&r.to_le_bytes()]).to_bytes();
            for i in 0..n {
                if is_winner(&roll, n, k, i) {
                    wins[i as usize] += 1;
                }
            }
        }
        for (i, &w) in wins.iter().enumerate() {
            let share = f64::from(w) / f64::from(rolls);
            assert!((share - 0.3).abs() < 0.015, "ticket {i}: {share}");
        }
    }

    fn entries(produced_newest_first: &[u64]) -> Vec<PodSlotHash> {
        produced_newest_first
            .iter()
            .map(|&slot| {
                let mut h = [0u8; 32];
                h[..8].copy_from_slice(&slot.to_le_bytes());
                PodSlotHash { slot, hash: h.into() }
            })
            .collect()
    }

    #[test]
    fn the_roll_takes_32_produced_slots_after_the_target() {
        let all: Vec<u64> = (90..=140).rev().collect();
        let want: Vec<[u8; 32]> = (100..132u64)
            .map(|s| {
                let mut h = [0u8; 32];
                h[..8].copy_from_slice(&s.to_le_bytes());
                h
            })
            .collect();
        let refs: Vec<&[u8]> = want.iter().map(|h| h.as_ref()).collect();
        assert_eq!(roll_from_entries(&entries(&all), 100), RollLookup::Ready(hashv(&refs).to_bytes()));
        // Skipped slots are passed over: 100-103 never produced.
        let produced: Vec<u64> = (90..=150).rev().filter(|s| !(100..=103).contains(s)).collect();
        assert!(matches!(roll_from_entries(&entries(&produced), 100), RollLookup::Ready(_)));
        // Not all 32 yet.
        assert_eq!(roll_from_entries(&entries(&(90..=130).rev().collect::<Vec<_>>()), 100), RollLookup::NotYet);
        // Aged out.
        assert_eq!(roll_from_entries(&entries(&(110..=200).rev().collect::<Vec<_>>()), 100), RollLookup::Expired);
    }
}
