//! Keeper rotation selection (ARCHITECTURE.md §1.9, decision C): which keepers from
//! ziran-keeper's list are on duty for a window, drawn from a slot hash nobody could
//! know when the window opened. Pure and deterministic - anyone recomputes the same
//! rotation from the same hash and list.

use solana_sha256_hasher::hashv;

/// Picks `k` distinct indices from `0..n` using `seed`. If `k >= n`, every index
/// (all keepers serve). Each pick hashes (seed, pick number) and takes it mod n; on a
/// collision it steps forward to the next unpicked index.
pub fn select_rotation(seed: &[u8; 32], n: u32, k: u32) -> Vec<u32> {
    if n == 0 {
        return Vec::new();
    }
    if k >= n {
        return (0..n).collect();
    }
    let mut chosen: Vec<u32> = Vec::with_capacity(k as usize);
    for i in 0..k {
        let h = hashv(&[seed.as_ref(), &i.to_le_bytes()]).to_bytes();
        let mut idx = (u64::from_le_bytes(h[..8].try_into().unwrap()) % u64::from(n)) as u32;
        while chosen.contains(&idx) {
            idx = (idx + 1) % n;
        }
        chosen.push(idx);
    }
    chosen
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seed(b: u8) -> [u8; 32] {
        [b; 32]
    }

    #[test]
    fn everyone_serves_when_there_are_seven_or_fewer() {
        assert_eq!(select_rotation(&seed(1), 3, 7), vec![0, 1, 2]);
        assert_eq!(select_rotation(&seed(1), 7, 7), (0..7).collect::<Vec<_>>());
        assert!(select_rotation(&seed(1), 0, 7).is_empty());
    }

    #[test]
    fn seven_distinct_keepers_from_a_larger_set() {
        for s in 0..=255u8 {
            let r = select_rotation(&seed(s), 1_000, 7);
            assert_eq!(r.len(), 7);
            let mut sorted = r.clone();
            sorted.sort();
            sorted.dedup();
            assert_eq!(sorted.len(), 7, "duplicates for seed {s}");
            assert!(r.iter().all(|&i| i < 1_000));
        }
        // Tight case: 7 of 8.
        let r = select_rotation(&seed(9), 8, 7);
        let mut s = r.clone();
        s.sort();
        s.dedup();
        assert_eq!(s.len(), 7);
    }

    #[test]
    fn deterministic_and_seed_dependent() {
        assert_eq!(select_rotation(&seed(5), 50, 7), select_rotation(&seed(5), 50, 7));
        assert_ne!(select_rotation(&seed(5), 50, 7), select_rotation(&seed(6), 50, 7));
    }

    #[test]
    fn roughly_uniform_over_many_draws() {
        // 20 keepers, 7 per draw, 4,000 draws: each keeper should serve ~1,400 times.
        let mut counts = [0u32; 20];
        for d in 0..4_000u32 {
            let mut s = [0u8; 32];
            s[..4].copy_from_slice(&d.to_le_bytes());
            for i in select_rotation(&s, 20, 7) {
                counts[i as usize] += 1;
            }
        }
        for c in counts {
            assert!((1_250..=1_550).contains(&c), "counts {counts:?}");
        }
    }
}
