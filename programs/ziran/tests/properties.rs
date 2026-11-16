//! Property tests of the program's pure rules (101E): each rule checked on thousands of
//! random cases, not only the hand-picked ones in the unit tests. Host only; no chain.
//!
//!   cargo test --release -p ziran --test properties
//!
//! Runs on every build (production, test-timing, play-timing), each with its own numbers.

use proptest::prelude::*;
use solana_sha256_hasher::hashv;
use ziran::constants::*;
use ziran::draws::{is_winner, retarget, roll_from_entries, slots_in_draw, slotted_between, winners_of, RollLookup};
use ziran::rewards::{hash_pool, is_match, matches, seat_pay, within_ceiling};
use ziran::schedule::{clock_at, genesis_end, window_end, window_start, ClockState};
use ziran::seats::{first_bits_match, maturation};

fn roll(seed: u64) -> [u8; 32] {
    hashv(&[b"prop-roll", &seed.to_le_bytes()]).to_bytes()
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 4_000, failure_persistence: None, ..ProptestConfig::default() })]

    // --- The retarget (83I, 97A, 97B) ---------------------------------------------------

    /// Never below the floor, never more than RETARGET_MAX_CLIMB above where it was, and
    /// never more than 1 + gap below it.
    #[test]
    fn retarget_stays_in_bounds(d in TICKET_DIFFICULTY_FLOOR..=255u8, t in any::<u32>(), target in 0u32..100_000, gap in 0u64..10_000) {
        let n = retarget(d, t, target, gap);
        prop_assert!(n >= TICKET_DIFFICULTY_FLOOR);
        prop_assert!(n <= d.saturating_add(RETARGET_MAX_CLIMB));
        let floor_after = d.saturating_sub(1).saturating_sub(u8::try_from(gap.min(255)).unwrap()).max(TICKET_DIFFICULTY_FLOOR);
        prop_assert!(n >= floor_after);
    }

    /// More tickets never make the next draw easier.
    #[test]
    fn more_tickets_never_ease(d in TICKET_DIFFICULTY_FLOOR..=200u8, t in 0u32..1_000_000, extra in 0u32..1_000_000, target in 1u32..2_000, gap in 0u64..20) {
        prop_assert!(retarget(d, t + extra, target, gap) >= retarget(d, t, target, gap));
    }

    /// Easing is counted only over draws that have NFT slots, and never past the limit.
    #[test]
    fn slotted_between_is_bounded(from in 0u64..(TOTAL_CHARACTERS as u64 * 6 - 1), span in 0u64..2_000, limit in 0u64..300) {
        let to = (from + span).min(TOTAL_CHARACTERS as u64 * 6);
        let n = slotted_between(from, to, limit);
        prop_assert!(n <= limit);
        prop_assert!(n <= to.saturating_sub(from + 1));
    }

    // --- Who wins a draw (93E, 95A, 95C) -----------------------------------------------

    /// One winner per TICKETS_PER_NFT tickets, the leftover by the roll, never more than the slots.
    #[test]
    fn winners_follow_the_one_in_n_rule(seed in any::<u64>(), tickets in 0u32..5_000, slots in 0u8..=81, per in 1u16..=20) {
        let w = u32::from(winners_of(&roll(seed), tickets, slots, per));
        let base = tickets / u32::from(per);
        prop_assert!(w <= u32::from(slots));
        prop_assert!(w >= base.min(u32::from(slots)));
        prop_assert!(w <= (base + 1).min(u32::from(slots)));
    }

    /// Exactly `winners` tickets win - never one more, never one fewer - whatever the roll.
    #[test]
    fn exactly_the_winners_win(seed in any::<u64>(), tickets in 1u32..1_500, k in 0u8..=81) {
        let r = roll(seed);
        let won = (0..tickets).filter(|&i| is_winner(&r, tickets, k, i)).count() as u32;
        prop_assert_eq!(won, u32::from(k).min(tickets));
        // A ticket number past the end never wins.
        prop_assert!(!is_winner(&r, tickets, k, tickets));
    }

    /// A draw's slots add up to its chapter's.
    #[test]
    fn slots_add_up(chapter in 1u8..=81) {
        let total: u32 = (0..DRAWS_PER_WINDOW).map(|d| u32::from(slots_in_draw(chapter, d))).sum();
        prop_assert_eq!(total, u32::from(nft_slots_for_chapter(chapter)));
    }

    /// 120H (P-04): the easing room open_draw gives - the climb's most plus the room above
    /// the floor - is never short: easing by it equals easing by however many quiet draws.
    #[test]
    fn the_easing_room_is_never_short(d in TICKET_DIFFICULTY_FLOOR..=200u8, t in any::<u32>(), target in 1u32..100_000, gap in 0u64..10_000) {
        let room = u64::from(d.saturating_add(RETARGET_MAX_CLIMB).saturating_sub(TICKET_DIFFICULTY_FLOOR));
        prop_assert_eq!(retarget(d, t, target, gap.min(room)), retarget(d, t, target, gap));
    }

    /// 120K: a roll starts after its close, always - so no proof or ticket can come after its
    /// first block - and, when the close comes before the fixed slot, at the fixed slot whatever
    /// the closer chose.
    #[test]
    fn a_roll_starts_after_the_close_and_mostly_at_a_fixed_slot(opened in 1u64..1_000_000_000, delay in 0u64..100_000, offset in 1u64..100_000) {
        let closed = opened + delay;
        let target = roll_target(opened, closed, offset);
        prop_assert!(target > closed);
        if closed + 1 <= opened + offset {
            prop_assert_eq!(target, opened + offset);
        }
        prop_assert_eq!(roll_target(0, closed, offset), closed + 1);
    }

    /// 148A: at any pace the chain keeps, a window or draw opened on time has its roll's fixed
    /// slot just after its end - not before it (the old 400 ms rule at 200 ms slots), and no
    /// more than 5% of its length after.
    #[test]
    fn at_any_pace_the_fixed_slot_lands_just_after_the_end(pace in PACE_MIN..=PACE_MAX, draw in any::<bool>()) {
        let secs = if draw { DRAW_SECS } else { WINDOW_SECS };
        let slots = roll_offset_slots(secs, pace) as f64;
        let at = slots * 1_000.0 / f64::from(pace);
        // Rounded down to whole slots: at most one slot short of the end, and then the close
        // comes after it and the roll starts after the close (roll_target).
        prop_assert!(at >= secs as f64 - 1_000.0 / f64::from(pace), "{at} s for a {secs}-s length at {pace}");
        prop_assert!(at <= secs as f64 * 1.05 + 0.001);
    }

    /// 148A: a measured pace is the chain's, to within a slot over the time measured (whole
    /// slots and seconds), and always in bounds.
    #[test]
    fn the_pace_is_measured_true(pace in 100u32..40_000, secs in PACE_MIN_SECS..2_000_000, slot0 in 1u64..1_000_000_000, at0 in 1_700_000_000i64..1_900_000_000) {
        let slots = (secs as u64) * u64::from(pace) / 1_000;
        prop_assume!(slots > 0);
        let m = measure_pace(slot0, at0, slot0 + slots, at0 + secs).unwrap();
        prop_assert!((PACE_MIN..=PACE_MAX).contains(&m));
        let want = pace.clamp(PACE_MIN, PACE_MAX);
        let slack = (1_000 / secs as u64) as u32 + 1;
        prop_assert!(m.abs_diff(want) <= slack, "measured {m}, kept {want}, over {secs} s");
        prop_assert_eq!(measure_pace(slot0, at0, slot0 + slots, at0 + PACE_MIN_SECS - 1), None);
        prop_assert_eq!(measure_pace(slot0, at0, slot0, at0 + secs), None);
    }

    // --- Pay (79G, 85C-85G, 120J) -------------------------------------------------------

    /// More proofs, more matches, the lottery or more maturation never pay less; more NFTs,
    /// or more matches elsewhere in the window, never pay more.
    #[test]
    fn pay_is_monotone(p in 1u8..=50, m in 0u8..=50, l in 0u32..10_000, mat in MATURATION_START..=MATURATION_ONE, n in 1u32..300_000, others in 0u32..1_000_000, other_m in 0u32..100_000) {
        let m = m.min(p);
        let (wp, wm) = (u32::from(p) + others, u32::from(m) + other_m);
        let base = seat_pay(p, m, 0, mat, n, wp, wm);
        if p < 50 { prop_assert!(seat_pay(p + 1, m, 0, mat, n, wp + 1, wm) >= base); }
        if m < p { prop_assert!(seat_pay(p, m + 1, 0, mat, n, wp, wm + 1) >= base); }
        prop_assert!(seat_pay(p, m, l, mat, n, wp, wm) >= base);
        prop_assert!(seat_pay(p, m, 0, MATURATION_ONE, n, wp, wm) >= base);
        prop_assert!(seat_pay(p, m, 0, mat, n + 1, wp, wm) <= base);
        prop_assert!(seat_pay(p, m, 0, mat, n, wp, wm + 1) <= base);
    }

    /// A seat with no matches and no lottery gets at most 35% of its budget; its hash pay is
    /// at most its matches' share of the window's pool.
    #[test]
    fn pay_has_its_ceilings(p in 1u8..=50, m in 0u8..=50, l in 0u32..300_000, mat in MATURATION_START..=MATURATION_ONE, n in 1u32..300_000, others in 0u32..1_000_000, other_m in 0u32..100_000) {
        let m = m.min(p);
        let (wp, wm) = (u32::from(p) + others, u32::from(m) + other_m);
        let budget = SUPPLY_CEILING_UNITS as u128 / u128::from(TOTAL_CHARACTERS) / u128::from(n);
        prop_assert!(u128::from(seat_pay(p, 0, 0, mat, n, wp, wm)) <= budget * 3_500 / 10_000 + 1);
        let pool = u128::from(hash_pool(wp, n));
        let share = if wm == 0 { 0 } else { pool * u128::from(m) / u128::from(wm) };
        let most = budget * (3_500 * u128::from(p) + 500 * u128::from(l) * u128::from(p)) / (10_000 * 50) + share + 2;
        prop_assert!(u128::from(seat_pay(p, m, l, mat, n, wp, wm)) <= most);
    }

    /// 120J: a window's seats together are never paid more than its reward, whatever their
    /// proofs, matches and maturation, and whoever wins the lottery.
    #[test]
    fn a_window_never_pays_more_than_its_reward(
        seats in proptest::collection::vec((1u8..=50, 0u8..=50, MATURATION_START..=MATURATION_ONE), 1..60),
        extra_nfts in 0u32..100,
        lottery in any::<prop::sample::Index>(),
    ) {
        let seats: Vec<(u8, u8, u64)> = seats.into_iter().map(|(p, m, mat)| (p, m.min(p), mat)).collect();
        let n = seats.len() as u32 + extra_nfts;
        let wp: u32 = seats.iter().map(|s| u32::from(s.0)).sum();
        let wm: u32 = seats.iter().map(|s| u32::from(s.1)).sum();
        let won = lottery.index(seats.len());
        let total: u128 = seats.iter().enumerate()
            .map(|(i, &(p, m, mat))| u128::from(seat_pay(p, m, if i == won { seats.len() as u32 } else { 0 }, mat, n, wp, wm)))
            .sum();
        prop_assert!(total <= u128::from(SUPPLY_CEILING_UNITS) / u128::from(TOTAL_CHARACTERS) + 1, "{} seats: {}", seats.len(), total);
    }

    /// Whatever is paid, what's minted over the protocol's life never passes 100M (85G, 120J).
    #[test]
    fn the_ceiling_holds(minted in 0u64..=SUPPLY_CEILING_UNITS, pay in any::<u64>()) {
        let paid = within_ceiling(pay, minted);
        prop_assert!(paid <= pay);
        prop_assert!(u128::from(minted) + u128::from(paid) <= u128::from(SUPPLY_CEILING_UNITS));
    }

    /// A proof wins the hash for exactly 4 of the 256 roll bytes (1 in 64, 97E), and a
    /// seat never counts more matches than proofs.
    #[test]
    fn hash_odds(b in any::<u8>(), bytes in proptest::collection::vec(any::<u8>(), 0..=50), r in any::<u8>()) {
        prop_assert_eq!((0..=255u8).filter(|&x| is_match(b, x)).count(), 256 / usize::from(HASH_ODDS));
        prop_assert!(usize::from(matches(&bytes, r)) <= bytes.len());
    }

    // --- Seats (84A-84E) ---------------------------------------------------------------

    /// Maturation stays between 50% and 100%, and grows with time held.
    #[test]
    fn maturation_bounds(since in -1_000_000_000i64..2_000_000_000, held in 0i64..1_000_000_000, more in 0i64..1_000_000) {
        let now = since.saturating_add(held);
        let m = maturation(since, now);
        prop_assert!((MATURATION_START..=MATURATION_ONE).contains(&m));
        prop_assert!(maturation(since, now.saturating_add(more)) >= m);
        prop_assert_eq!(maturation(since, since - 1 - more), MATURATION_START, "a clock that goes back gives the start, not less");
    }

    /// Matching more bits implies matching fewer.
    #[test]
    fn bit_matching_nests(a in any::<[u8; 32]>(), flip in 0usize..256, bits in 0u8..=255) {
        let mut b = a;
        b[flip / 8] ^= 0x80 >> (flip % 8);
        let bits = bits.min(255);
        prop_assert!(first_bits_match(&a, &a, bits));
        if first_bits_match(&a, &b, bits) && bits > 0 { prop_assert!(first_bits_match(&a, &b, bits - 1)); }
        prop_assert_eq!(first_bits_match(&a, &b, bits), (flip as u32) >= u32::from(bits));
    }

    // --- The clock (81A-81D) -----------------------------------------------------------

    /// Every moment of Genesis is in exactly one window or meditation, and agrees with the
    /// windows' own times.
    #[test]
    fn the_clock_is_consistent(start in 1_700_000_000i64..1_900_000_000, offset in 0i64..(16_836 * 3_600)) {
        let first = 0;
        let now = start + offset;
        match clock_at(start, first, now) {
            ClockState::Window(i) => {
                prop_assert!(window_start(start, first, i).unwrap() <= now);
                prop_assert!(now < window_end(start, first, i).unwrap());
            }
            ClockState::Meditation { next } => {
                prop_assert!(now >= window_end(start, first, next - 1).unwrap());
                if next < TOTAL_CHARACTERS { prop_assert!(now < window_start(start, first, next).unwrap()); }
            }
            ClockState::Complete => prop_assert!(now >= genesis_end(start, first)),
            ClockState::Countdown => prop_assert!(false, "after the start"),
        }
    }

    // --- The roll (83D) ----------------------------------------------------------------

    /// A roll is ready only once 32 produced slots at or after the target exist, it never
    /// depends on slots before the target, and an expired target is said so.
    #[test]
    fn the_roll_uses_only_slots_after_the_target(newest in 600u64..100_000, skipped in proptest::collection::vec(0u64..512, 0..100), target_back in 0u64..600, junk in any::<u8>()) {
        let produced: Vec<u64> = (newest.saturating_sub(511)..=newest).rev().filter(|s| !skipped.contains(&(newest - s))).collect();
        let target = newest.saturating_sub(target_back);
        let mk = |salt: u8| -> Vec<solana_sysvar::slot_hashes::PodSlotHash> {
            produced.iter().map(|&slot| {
                let mut h = [0u8; 32];
                h[..8].copy_from_slice(&slot.to_le_bytes());
                if slot < target { h[31] = salt; } // slots before the target differ between the two histories
                solana_sysvar::slot_hashes::PodSlotHash { slot, hash: h.into() }
            }).collect()
        };
        let (a, b) = (mk(junk), mk(junk.wrapping_add(1)));
        let ra = roll_from_entries(&a, target);
        let rb = roll_from_entries(&b, target);
        prop_assert_eq!(&ra, &rb, "slots before the target never change the roll");
        let after = produced.iter().filter(|&&s| s >= target).count();
        let oldest = *produced.last().unwrap();
        match ra {
            RollLookup::Ready(_) => prop_assert!(after >= ROLL_SLOTS && oldest <= target),
            RollLookup::NotYet => prop_assert!(after < ROLL_SLOTS),
            RollLookup::Expired => prop_assert!(oldest > target),
        }
    }
}
