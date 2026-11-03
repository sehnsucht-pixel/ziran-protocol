//! Solves ticket puzzles (83A): given a puzzle (64 hex characters) and a difficulty in
//! bits, prints `nonce digest` (hex) for each solution found, one per nonce, until it has
//! the number asked for.
//!
//!     ziran-ticket <challenge-hex> <bits> [count] [first-nonce] [below-bits]
//!
//! `below-bits` (tests only) asks instead for solutions *easier* than that many bits.
use std::process::exit;

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{:02x}", x)).collect()
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: ziran-ticket <challenge-hex> <bits> [count] [first-nonce] [below-bits]");
        exit(2);
    }
    let raw: Vec<u8> = (0..args[1].len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&args[1][i..i + 2], 16).expect("hex"))
        .collect();
    let challenge: [u8; 32] = raw.try_into().expect("32 bytes");
    let bits: u32 = args[2].parse().expect("bits");
    let count: usize = args.get(3).map(|s| s.parse().expect("count")).unwrap_or(1);
    let mut n: u64 = args.get(4).map(|s| s.parse().expect("nonce")).unwrap_or(0);
    let below: Option<u32> = args.get(5).map(|s| s.parse().expect("below-bits"));
    let mut memory = drillx::equix::SolverMemory::new();
    let mut found = 0;
    while found < count {
        let nonce = n.to_le_bytes();
        n += 1;
        // The best of this nonce's solutions (or the easiest, when asked for easy ones).
        let all = drillx::hashes_with_memory(&mut memory, &challenge, &nonce);
        let pick = match below {
            None => all.into_iter().max_by_key(|h| h.difficulty()),
            Some(_) => all.into_iter().min_by_key(|h| h.difficulty()),
        };
        if let Some(h) = pick {
            let d = h.difficulty();
            if d >= bits && below.map_or(true, |b| d < b) {
                println!("{} {}", hex(&nonce), hex(&h.d));
                found += 1;
            }
        }
    }
}
