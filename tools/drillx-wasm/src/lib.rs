//! drillx in the browser (83K, 86D). Two calls: `solve` finds a ticket solution at a
//! difficulty, from a starting nonce, trying at most `max_tries` nonces; `bench` counts
//! how many nonces one thread tries in a given time - the benchmark page's figure.
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = performance, js_name = now)]
    fn now() -> f64;
}

/// Solve a ticket puzzle: `challenge` is 32 bytes, `bits` the difficulty. Returns the
/// nonce (8 bytes) followed by the digest (16 bytes), or an empty array if no solution
/// was found within `max_tries` nonces from `first_nonce`.
#[wasm_bindgen]
pub fn solve(challenge: &[u8], bits: u32, first_nonce: u64, max_tries: u32) -> Vec<u8> {
    let challenge: [u8; 32] = match challenge.try_into() {
        Ok(c) => c,
        Err(_) => return Vec::new(),
    };
    let mut memory = drillx::equix::SolverMemory::new();
    for n in first_nonce..first_nonce.saturating_add(u64::from(max_tries)) {
        let nonce = n.to_le_bytes();
        if let Some(h) = drillx::hashes_with_memory(&mut memory, &challenge, &nonce)
            .into_iter()
            .max_by_key(|h| h.difficulty())
        {
            if h.difficulty() >= bits {
                let mut out = nonce.to_vec();
                out.extend_from_slice(&h.d);
                return out;
            }
        }
    }
    Vec::new()
}

/// Try nonces for `ms` milliseconds; returns [nonces tried, best difficulty seen].
#[wasm_bindgen]
pub fn bench(challenge: &[u8], first_nonce: u64, ms: f64) -> Vec<f64> {
    let challenge: [u8; 32] = challenge.try_into().unwrap_or([0; 32]);
    let mut memory = drillx::equix::SolverMemory::new();
    let end = now() + ms;
    let (mut tried, mut best) = (0u64, 0u32);
    let mut n = first_nonce;
    while now() < end {
        let nonce = n.to_le_bytes();
        for h in drillx::hashes_with_memory(&mut memory, &challenge, &nonce) {
            best = best.max(h.difficulty());
        }
        tried += 1;
        n += 1;
    }
    vec![tried as f64, f64::from(best)]
}
