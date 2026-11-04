//! Seat proofs (76F-76H, 84A-84E) as pure functions, unit-tested without a chain.

use solana_sha256_hasher::hashv;

use crate::constants::{MATURATION_ONE, MATURATION_PERIOD_SECS, MATURATION_START, SHARDS, TOTAL_CHARACTERS};
use crate::text_table::TEXT;

/// The window's character in UTF-8 (every character is 3 bytes).
pub fn character(window: u32) -> &'static [u8] {
    assert!(window < TOTAL_CHARACTERS);
    let i = window as usize * 3;
    &TEXT.as_bytes()[i..i + 3]
}

/// The target a window's proofs must match: SHA-256 of its character (76F).
pub fn character_hash(window: u32) -> [u8; 32] {
    hashv(&[character(window)]).to_bytes()
}

/// A proof's hash (84A): a label, the window's seed, the NFT's address and a counter.
pub fn proof_hash(seed: &[u8; 32], asset: &[u8; 32], counter: u64) -> [u8; 32] {
    hashv(&[b"ziran-seat", seed, asset, &counter.to_le_bytes()]).to_bytes()
}

/// Whether the first `bits` bits of `a` and `b` agree.
pub fn first_bits_match(a: &[u8; 32], b: &[u8; 32], bits: u8) -> bool {
    let whole = usize::from(bits / 8);
    if a[..whole] != b[..whole] {
        return false;
    }
    let rest = bits % 8;
    if rest == 0 {
        return true;
    }
    let mask = 0xffu8 << (8 - rest);
    a[whole] & mask == b[whole] & mask
}

/// The byte of a proof's hash that the roll is compared with (79F, 84C): its last, far
/// from the bits that had to match.
pub fn win_byte(hash: &[u8; 32]) -> u8 {
    hash[31]
}

/// The shard an NFT's totals go to (84G).
pub fn shard_of(asset: &[u8; 32]) -> u8 {
    asset[0] % SHARDS
}

/// Maturation (`MATURATION_ONE` = 100%) of an NFT held since `held_since`, at `now`:
/// 50% rising evenly to 100% over 70 days (§1.7's curve, no accelerations - 77C). Rounds
/// down, so it is never more than earned, and reaches exactly 100% at exactly 70 days.
pub fn maturation(held_since: i64, now: i64) -> u64 {
    let held = now.saturating_sub(held_since).clamp(0, MATURATION_PERIOD_SECS) as u128;
    let grown = (u128::from(MATURATION_ONE - MATURATION_START) * held / MATURATION_PERIOD_SECS as u128) as u64;
    (MATURATION_START + grown).min(MATURATION_ONE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_target_is_the_characters_own_hash() {
        assert_eq!(character(0), "道".as_bytes());
        assert_eq!(character_hash(0), hashv(&["道".as_bytes()]).to_bytes());
        assert_eq!(character(TOTAL_CHARACTERS - 1).len(), 3);
    }

    #[test]
    fn a_proof_belongs_to_its_nft_window_and_counter() {
        let h = proof_hash(&[1; 32], &[2; 32], 7);
        assert_ne!(h, proof_hash(&[1; 32], &[3; 32], 7));
        assert_ne!(h, proof_hash(&[9; 32], &[2; 32], 7));
        assert_ne!(h, proof_hash(&[1; 32], &[2; 32], 8));
    }

    #[test]
    fn matching_bits() {
        let a = [0b1010_1100u8; 32];
        let mut b = a;
        assert!(first_bits_match(&a, &b, 22));
        b[2] ^= 0b0000_0001; // bit 24 differs
        assert!(first_bits_match(&a, &b, 22));
        assert!(first_bits_match(&a, &b, 23));
        assert!(!first_bits_match(&a, &b, 24));
        b[2] ^= 0b0000_0101; // now bit 22 differs too
        assert!(!first_bits_match(&a, &b, 22));
        assert!(first_bits_match(&a, &b, 21));
        assert!(first_bits_match(&a, &b, 0));
    }

    #[test]
    fn about_one_hash_in_2_to_the_bits_is_a_proof() {
        let target = character_hash(0);
        let n = 1u64 << 16;
        let found = (0..n).filter(|&c| first_bits_match(&proof_hash(&[4; 32], &[5; 32], c), &target, 8)).count();
        let expected = (n >> 8) as f64;
        assert!((found as f64 - expected).abs() < 4.0 * expected.sqrt(), "{found} vs {expected}");
    }

    #[test]
    fn the_maturation_curve() {
        #[cfg(not(any(feature = "test-timing", feature = "play-timing")))]
        {
            let day = 24 * 60 * 60;
            assert_eq!(maturation(0, 0), 500_000_000);
            assert_eq!(maturation(0, 35 * day), 750_000_000);
            assert_eq!(maturation(0, 70 * day), MATURATION_ONE);
            assert_eq!(maturation(0, 700 * day), MATURATION_ONE);
            assert_eq!(maturation(0, 70 * day - 1), 999_999_917);
        }
        assert_eq!(maturation(100, 50), MATURATION_START, "never below the start");
        assert_eq!(maturation(0, MATURATION_PERIOD_SECS), MATURATION_ONE);
    }

    #[test]
    fn shards_spread_by_address() {
        assert_eq!(shard_of(&[0; 32]), 0);
        assert_eq!(shard_of(&[17; 32]), 1);
        assert_eq!(shard_of(&[255; 32]), 15);
    }
}
