//! The deposit float (decisions MMMMMMMM-QQQQQQQQ, dev 2026-10-01): the protocol fronts
//! the rent for the records keepers create while mining - one per confirmed transaction
//! (a fact) and one per wallet per window (its payout record) - instead of the keepers.
//! "Operators should be getting paid to operate, not vice versa."
//!
//! How it works, and why no operator can take SOL out of it:
//! - The float is a treasury PDA (`[b"deposit_float"]`, a plain SOL account). SOL comes
//!   IN only from (a) pairing, which tops it up from blessing SOL before pairing the
//!   rest (NNNNNNNN), and (b) the records it paid for, which refund their whole balance
//!   to it when they close (the mining program's `close = rent_payer`, address-checked).
//! - SOL goes OUT only through `reimburse_deposit`, which only ziran-mining's notifier PDA
//!   can sign, and which ziran-mining calls only for a record it created in the same
//!   instruction, for exactly that record's rent, paid to whoever paid that rent. The
//!   record is then marked as paid by the float, so its refund comes back here.
//!   A keeper ends up at zero; the float gets back at least what it paid (a record can
//!   only hold more, if someone sent SOL to its address first).
//! - `FloatBook` keeps the numbers: what went in, what was paid out, and each window's
//!   total, for the float's target - three times the busiest window's deposits, at least
//!   1 SOL (OOOOOOOO, raised from twice by CCCCCCCCC: records stay open for more than one
//!   window). Pairing gives the float at most half of the SOL it is about to pair
//!   (DDDDDDDDD), so the pools always get some. If the float can't cover a batch of
//!   records, the keeper pays as before and gets those refunds itself (PPPPPPPP), and
//!   `shortfalls` counts them for the alarm.

use anchor_lang::prelude::*;

pub const DEPOSIT_FLOAT_SEED: &[u8] = b"deposit_float";
pub const FLOAT_BOOK_SEED: &[u8] = b"float_book";

/// Always left in the float: at least the rent-exempt minimum of an empty account
/// (890,880 lamports), so paying out can never leave it in a state the runtime refuses.
pub const FLOAT_RESERVE_LAMPORTS: u64 = 1_000_000;

/// The float's target never goes below this (OOOOOOOO): 1 SOL (about 190 confirmed
/// transactions' records); 0.5 SOL in test builds, whose checks see 25-30 a window.
#[cfg(not(feature = "test-timing"))]
pub const FLOAT_MIN_TARGET_LAMPORTS: u64 = 1_000_000_000;
#[cfg(feature = "test-timing")]
pub const FLOAT_MIN_TARGET_LAMPORTS: u64 = 500_000_000;

/// The float's target, in busiest windows' worth of record rent (CCCCCCCCC).
pub const FLOAT_TARGET_WINDOWS: u64 = 3;

/// The float's public record. PDA `[b"float_book"]`.
#[account]
#[derive(Default)]
pub struct FloatBook {
    /// The window the running total below belongs to, and that total (lamports): the rent
    /// of every record created in it - those the float paid AND those it couldn't (so the
    /// target learns the real need, not only what a too-small float managed to pay).
    pub current_window: u64,
    pub current_sum: u64,
    /// The busiest earlier window's total.
    pub max_window_sum: u64,
    /// Everything ever moved into the float from pending SOL.
    pub topped_up: u64,
    /// Everything ever paid out for records (each refunded when its record closes).
    pub reimbursed: u64,
    /// Records the float couldn't cover (their keeper paid, and gets their refund).
    pub shortfalls: u64,
    pub float_bump: u8,
    pub bump: u8,
}

impl FloatBook {
    pub const SPACE: usize = 8 + 8 * 6 + 1 + 1;

    /// What pairing tops the float up to: three times the busiest window's deposits (the
    /// window running now included), never less than the minimum. Three, not two
    /// (CCCCCCCCC, dev 2026-10-01): a record stays open from its first vote until its
    /// window is settled and closed - more than one window - so at twice, the simulator
    /// ran the float short on 12-35% of records.
    pub fn target(&self) -> u64 {
        self.max_window_sum.max(self.current_sum).saturating_mul(FLOAT_TARGET_WINDOWS).max(FLOAT_MIN_TARGET_LAMPORTS)
    }

    /// Adds a window's record rent (paid by the float or not) to its running total.
    pub fn note_demand(&mut self, window: u64, amount: u64) {
        if window != self.current_window {
            if window > self.current_window {
                self.max_window_sum = self.max_window_sum.max(self.current_sum);
                self.current_window = window;
                self.current_sum = 0;
            } else {
                // A late record for an earlier window: count it towards the busiest.
                self.max_window_sum = self.max_window_sum.max(amount);
                return;
            }
        }
        self.current_sum = self.current_sum.saturating_add(amount);
    }
}

/// How much of `pending` (spendable pending SOL) pairing moves into the float: enough
/// to bring what it can spend up to the target, and to restore its reserve - but never
/// more than half of what is about to be paired (DDDDDDDDD, dev 2026-10-01), so the
/// pools get SOL at every pairing and a busy window can't stop pairing for several
/// windows. Until the float has caught up, keepers front the difference (PPPPPPPP).
pub fn top_up_amount(target: u64, float_lamports: u64, pending: u64) -> u64 {
    let spendable = float_lamports.saturating_sub(FLOAT_RESERVE_LAMPORTS);
    let reserve_gap = FLOAT_RESERVE_LAMPORTS.saturating_sub(float_lamports);
    target.saturating_sub(spendable).saturating_add(reserve_gap).min(pending / 2)
}

/// Whether the float can pay `amount` and keep its reserve (ziran-mining asks the same
/// question before calling `reimburse_deposit`).
pub fn can_cover(float_lamports: u64, amount: u64) -> bool {
    float_lamports >= FLOAT_RESERVE_LAMPORTS.saturating_add(amount)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_target_is_three_times_the_busiest_window_and_at_least_the_minimum() {
        let mut b = FloatBook::default();
        assert_eq!(b.target(), FLOAT_MIN_TARGET_LAMPORTS);
        b.note_demand(4, 7_000_000_000); // window 4: 7 SOL of record rent
        b.note_demand(5, 1_000_000_000);
        assert_eq!(b.max_window_sum, 7_000_000_000);
        assert_eq!(b.target(), 21_000_000_000);
        b.note_demand(5, 9_000_000_000); // window 5 overtakes it while running
        assert_eq!(b.target(), 30_000_000_000);
        // A late record for an earlier window counts towards the busiest, not the current.
        b.note_demand(3, 1);
        assert_eq!(b.current_window, 5);
        assert_eq!(b.current_sum, 10_000_000_000);
    }

    #[test]
    fn top_ups_fill_to_the_target_and_restore_the_reserve_never_more_than_half_of_what_is_paired() {
        let t = 2_000_000_000;
        // Empty float: target plus the reserve.
        assert_eq!(top_up_amount(t, 0, 10_000_000_000), t + FLOAT_RESERVE_LAMPORTS);
        // Already full: nothing.
        assert_eq!(top_up_amount(t, t + FLOAT_RESERVE_LAMPORTS, 10_000_000_000), 0);
        // Half full: the other half.
        assert_eq!(top_up_amount(t, t / 2 + FLOAT_RESERVE_LAMPORTS, 10_000_000_000), t / 2);
        // DDDDDDDDD: at most half of the SOL about to be paired - the pools get the rest.
        assert_eq!(top_up_amount(t, 0, 3_000_000_000), 1_500_000_000);
        assert_eq!(top_up_amount(t, 0, 300), 150);
        // The stress run's window 4: about 10 SOL of record rent (a 30 SOL target)
        // against about 8 SOL of blessings a window - pairing still gets 4 SOL each time.
        assert_eq!(top_up_amount(30_000_000_000, 0, 8_000_000_000), 4_000_000_000);
    }

    #[test]
    fn paying_out_never_touches_the_reserve() {
        assert!(can_cover(FLOAT_RESERVE_LAMPORTS + 5, 5));
        assert!(!can_cover(FLOAT_RESERVE_LAMPORTS + 4, 5));
        assert!(!can_cover(0, 1));
    }
}
