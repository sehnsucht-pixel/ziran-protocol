//! The fingerprint of a wallet's attempts in a window (66A, 67A): a Merkle root over
//! its counted attempts, each (transaction signature, landing slot), in slot order.
//!
//! - A leaf is SHA-256(0x00 ‖ signature ‖ landing slot, little-endian).
//! - A node is SHA-256(0x01 ‖ left ‖ right). The different first byte keeps a leaf from
//!   ever passing for a node, or the other way round.
//! - A level with an odd count carries its last hash up unchanged.
//!
//! Proving one entry takes its position, the tally's attempt count and the sibling
//! hashes on its way up: at most 6 for the 50-attempt cap. The daemons build the same
//! tree (daemons/src/tally.ts); `tests` here pin the shape both sides must agree on.

use solana_sha256_hasher::hashv;

pub fn leaf(tx_signature: &[u8; 64], landing_slot: u64) -> [u8; 32] {
    hashv(&[&[0u8], tx_signature, &landing_slot.to_le_bytes()]).to_bytes()
}

fn node(left: &[u8; 32], right: &[u8; 32]) -> [u8; 32] {
    hashv(&[&[1u8], left, right]).to_bytes()
}

/// The root of `leaves` (in order). None for no leaves: a tally counts at least one.
pub fn root(leaves: &[[u8; 32]]) -> Option<[u8; 32]> {
    if leaves.is_empty() {
        return None;
    }
    let mut level = leaves.to_vec();
    while level.len() > 1 {
        level = level
            .chunks(2)
            .map(|pair| if pair.len() == 2 { node(&pair[0], &pair[1]) } else { pair[0] })
            .collect();
    }
    Some(level[0])
}

/// Whether `leaf` sits at `index` of a `count`-leaf tree with this `root`, given the
/// sibling hashes from the bottom up. Every sibling must be used, exactly.
pub fn verify(root: &[u8; 32], leaf: [u8; 32], index: u32, count: u32, siblings: &[[u8; 32]]) -> bool {
    if count == 0 || index >= count {
        return false;
    }
    let (mut hash, mut i, mut n, mut used) = (leaf, index, count, 0usize);
    while n > 1 {
        if i % 2 == 1 {
            let Some(s) = siblings.get(used) else { return false };
            hash = node(s, &hash);
            used += 1;
        } else if i + 1 < n {
            let Some(s) = siblings.get(used) else { return false };
            hash = node(&hash, s);
            used += 1;
        } // else: the last of an odd level, carried up unchanged
        i /= 2;
        n = n.div_ceil(2);
    }
    used == siblings.len() && &hash == root
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sig(k: u8) -> [u8; 64] {
        let mut s = [0u8; 64];
        s[0] = k;
        s[63] = k.wrapping_mul(7);
        s
    }

    /// The siblings for `index`, built the slow, obvious way.
    fn proof(leaves: &[[u8; 32]], index: usize) -> Vec<[u8; 32]> {
        let (mut level, mut i, mut out) = (leaves.to_vec(), index, Vec::new());
        while level.len() > 1 {
            if i % 2 == 1 {
                out.push(level[i - 1]);
            } else if i + 1 < level.len() {
                out.push(level[i + 1]);
            }
            level = level.chunks(2).map(|p| if p.len() == 2 { node(&p[0], &p[1]) } else { p[0] }).collect();
            i /= 2;
        }
        out
    }

    fn leaves(n: u8) -> Vec<[u8; 32]> {
        (0..n).map(|k| leaf(&sig(k), 1000 + k as u64)).collect()
    }

    #[test]
    fn every_entry_of_every_size_up_to_the_cap_proves() {
        for n in 1..=50u8 {
            let l = leaves(n);
            let r = root(&l).unwrap();
            for i in 0..n as usize {
                let p = proof(&l, i);
                assert!(p.len() <= 6, "n={n} i={i}: {} siblings", p.len());
                assert!(verify(&r, l[i], i as u32, n as u32, &p), "n={n} i={i}");
            }
        }
    }

    #[test]
    fn a_single_attempt_is_its_own_root() {
        let l = leaves(1);
        assert_eq!(root(&l), Some(l[0]));
        assert!(verify(&l[0], l[0], 0, 1, &[]));
        assert!(!verify(&l[0], l[0], 0, 1, &[l[0]])); // an unused sibling
    }

    #[test]
    fn wrong_position_count_leaf_or_sibling_fails() {
        let l = leaves(13);
        let r = root(&l).unwrap();
        let p = proof(&l, 5);
        assert!(verify(&r, l[5], 5, 13, &p));
        assert!(!verify(&r, l[5], 4, 13, &p)); // another position
        // The count isn't always bound: for some positions a 12- and a 13-entry tree take
        // the same path. That's fine - prove_wins takes the count from the voted tally,
        // never from whoever sends the proof. A count that changes the path does fail:
        assert!(!verify(&r, l[12], 12, 12, &proof(&l, 12)));
        assert!(!verify(&r, l[5], 13, 13, &p)); // past the end
        assert!(!verify(&r, l[6], 5, 13, &p)); // another entry
        let mut bad = p.clone();
        bad[0][0] ^= 1;
        assert!(!verify(&r, l[5], 5, 13, &bad));
        assert!(!verify(&r, l[5], 5, 13, &p[..p.len() - 1])); // a sibling short
    }

    #[test]
    fn the_slot_is_part_of_the_entry() {
        let l = leaves(4);
        let r = root(&l).unwrap();
        let p = proof(&l, 2);
        assert!(!verify(&r, leaf(&sig(2), 9_999), 2, 4, &p));
    }

    #[test]
    fn a_node_cant_pass_for_an_entry() {
        // A two-entry tree's root is a node; offered as a one-entry tree's leaf it must
        // not equal any leaf hash shape - the 0x00/0x01 prefixes keep them apart.
        let l = leaves(2);
        let r = root(&l).unwrap();
        assert_ne!(r, l[0]);
        assert!(!verify(&r, l[0], 0, 1, &[]));
    }

    #[test]
    fn fixed_vector_the_daemons_must_match() {
        // Pinned so daemons/src/tally.ts can check it builds the same tree (tests/tally.ts).
        let l = leaves(3);
        let r = root(&l).unwrap();
        let hex: String = r.iter().map(|b| format!("{b:02x}")).collect();
        println!("3-leaf root: {hex}");
        assert_eq!(r, node(&node(&l[0], &l[1]), &l[2]));
    }
}
