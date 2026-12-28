//! ziran-miner (88A, 98A-98J): Ziran Protocol's native ticket miner.
//!
//! It solves drillx ticket puzzles at full native speed and hands the answers to the Ziran
//! site open in a browser on this same computer. It holds no key, needs no SOL and never
//! talks to the chain: a ticket's puzzle depends only on the wallet's public address, so
//! the site gives the puzzle, takes the answers, and the wallet signs as before (98A).
//!
//!     ziran-miner [--threads N] [--port P] [--allow-origin URL]... [--quiet]
//!
//! It listens on 127.0.0.1 only (98B), and answers browser pages only from Ziran's own
//! addresses and any given with --allow-origin, such as the play site (98C). A request must
//! name this computer as the address it was sent to (120M, O-08), so a page that renames
//! its own address to 127.0.0.1 (DNS rebinding) can't read it either.
//!
//! The site's side, plain HTTP with JSON:
//!   GET  /status                    the miner, its speed, the puzzle it's on
//!   POST /job   {challenge, bits}   work on this puzzle (the hex of its 32 bytes)
//!   GET  /solutions?job=J&from=K    answers found for job J, from the K-th on
//!   POST /stop                      stop working (until the next job)

use std::io::Read;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tiny_http::{Header, Method, Request, Response, Server};

const DEFAULT_PORT: u16 = 47681;
/// Ziran's own site addresses (98C).
const SITE_ORIGINS: [&str; 3] = ["https://ziranprotocol.org", "https://www.ziranprotocol.org", "https://devnet.ziranprotocol.org"];
/// Answers kept per puzzle; the site takes them as they come.
const KEEP: usize = 5_000;

#[derive(Default)]
struct Job {
    id: u64,
    challenge: [u8; 32],
    bits: u32,
    solutions: Vec<([u8; 8], [u8; 16])>,
    started: Option<Instant>,
}

struct State {
    job: Mutex<Job>,
    /// Bumped whenever the job changes, so the workers drop the old one at once.
    generation: AtomicU64,
    tries: AtomicU64,
    rate: Mutex<f64>,
    next_id: AtomicU64,
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{:02x}", x)).collect()
}

fn unhex32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 {
        return None;
    }
    let v: Option<Vec<u8>> = (0..64).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect();
    v?.try_into().ok()
}

/// One worker: nonces `start, start + stride, ...` for whatever the job is now (98G: the
/// same check as tools/ziran-ticket - the best of each nonce's solutions, at the puzzle's
/// difficulty or more).
fn worker(state: Arc<State>, index: u64, stride: u64) {
    let mut memory = drillx::equix::SolverMemory::new();
    let mut seen = u64::MAX;
    let (mut challenge, mut bits, mut nonce) = ([0u8; 32], 0u32, 0u64);
    loop {
        let g = state.generation.load(Ordering::Acquire);
        if g != seen {
            let job = state.job.lock().unwrap();
            seen = g;
            if job.started.is_none() {
                drop(job);
                thread::sleep(Duration::from_millis(50));
                seen = u64::MAX;
                continue;
            }
            challenge = job.challenge;
            bits = job.bits;
            // A different starting point each job, so restarts don't repeat work.
            nonce = (g.wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (index << 40)).wrapping_add(index);
        }
        for _ in 0..4 {
            let n = nonce.to_le_bytes();
            nonce = nonce.wrapping_add(stride);
            let best = drillx::hashes_with_memory(&mut memory, &challenge, &n).into_iter().max_by_key(|h| h.difficulty());
            state.tries.fetch_add(1, Ordering::Relaxed);
            if let Some(h) = best {
                if h.difficulty() >= bits {
                    let mut job = state.job.lock().unwrap();
                    if state.generation.load(Ordering::Acquire) == seen && job.solutions.len() < KEEP {
                        job.solutions.push((n, h.d));
                    }
                }
            }
        }
    }
}

struct Options {
    threads: usize,
    port: u16,
    origins: Vec<String>,
    quiet: bool,
}

fn options() -> Options {
    let cores = thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
    let mut o = Options { threads: cores.saturating_sub(1).max(1), port: DEFAULT_PORT, origins: SITE_ORIGINS.iter().map(|s| s.to_string()).collect(), quiet: false };
    let mut args = std::env::args().skip(1);
    while let Some(a) = args.next() {
        match a.as_str() {
            "--threads" => o.threads = args.next().and_then(|v| v.parse().ok()).filter(|&n| n > 0).unwrap_or_else(|| usage("--threads needs a number")),
            "--port" => o.port = args.next().and_then(|v| v.parse().ok()).unwrap_or_else(|| usage("--port needs a number")),
            "--allow-origin" => o.origins.push(args.next().unwrap_or_else(|| usage("--allow-origin needs an address")).trim_end_matches('/').to_string()),
            "--quiet" => o.quiet = true,
            "--help" | "-h" => usage(""),
            _ => usage(&format!("unknown option {a}")),
        }
    }
    o
}

fn usage(why: &str) -> ! {
    if !why.is_empty() {
        eprintln!("{why}");
    }
    eprintln!("usage: ziran-miner [--threads N] [--port P] [--allow-origin URL]... [--quiet]");
    eprintln!("  --allow-origin  a site address allowed to use this miner, e.g. http://<tower-tailscale-ip>:5173");
    std::process::exit(2)
}

fn header(k: &str, v: &str) -> Header {
    Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap()
}

/// The request's Origin, and whether it may use the miner.
///
/// - It must have been sent to this computer by name - `127.0.0.1`, `localhost` or `[::1]`,
///   on the miner's port (120M, O-08). A page that has made its own name point at 127.0.0.1
///   (DNS rebinding) is same-origin with the miner, so the browser sends no Origin on a GET;
///   but the Host it sends is still the page's own name, and that's refused.
/// - A web page must be one of the allowed sites.
/// - No Origin: a command-line tool on this computer, or the address typed into the browser
///   - allowed; but a browser's request from another site with no Origin is not.
fn allowed(host: Option<&str>, origin: Option<&str>, fetch_site: Option<&str>, allowed: &[String], port: u16) -> bool {
    let here = [format!("127.0.0.1:{port}"), format!("localhost:{port}"), format!("[::1]:{port}")];
    let Some(host) = host else { return false };
    if !here.iter().any(|h| h.eq_ignore_ascii_case(host.trim())) {
        return false;
    }
    match origin {
        Some(o) => allowed.iter().any(|a| a == o),
        None => matches!(fetch_site, None | Some("none") | Some("same-origin")),
    }
}

fn origin_ok(req: &Request, opts: &Options) -> (Option<String>, bool) {
    let get = |k: &'static str| req.headers().iter().find(|h| h.field.equiv(k)).map(|h| h.value.as_str().to_string());
    let origin = get("Origin");
    let ok = allowed(get("Host").as_deref(), origin.as_deref(), get("Sec-Fetch-Site").as_deref(), &opts.origins, opts.port);
    (origin, ok)
}

fn respond(req: Request, status: u16, body: Value, origin: Option<String>) {
    let mut r = Response::from_string(body.to_string()).with_status_code(status).with_header(header("Content-Type", "application/json"));
    if let Some(o) = origin {
        r = r
            .with_header(header("Access-Control-Allow-Origin", &o))
            .with_header(header("Vary", "Origin"))
            .with_header(header("Access-Control-Allow-Methods", "GET, POST, OPTIONS"))
            .with_header(header("Access-Control-Allow-Headers", "Content-Type"))
            // Chrome asks before a public page reaches this computer's own address.
            .with_header(header("Access-Control-Allow-Private-Network", "true"))
            .with_header(header("Access-Control-Max-Age", "600"));
    }
    let _ = req.respond(r);
}

fn handle(mut req: Request, state: &Arc<State>, opts: &Options) {
    let (origin, ok) = origin_ok(&req, opts);
    if !ok {
        let _ = req.respond(Response::from_string("{\"error\":\"this site may not use the miner - start it with --allow-origin for it\"}").with_status_code(403));
        return;
    }
    let url = req.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    let param = |k: &str| query.split('&').find_map(|kv| kv.split_once('=').filter(|(a, _)| *a == k).map(|(_, v)| v.to_string()));
    match (req.method().clone(), path) {
        (Method::Options, _) => respond(req, 204, json!({}), origin),
        (Method::Get, "/status") => {
            let job = state.job.lock().unwrap();
            let body = json!({
                "miner": "ziran-miner",
                "version": env!("CARGO_PKG_VERSION"),
                "threads": opts.threads,
                "rate": *state.rate.lock().unwrap(),
                "job": if job.started.is_some() { json!(job.id) } else { Value::Null },
                "bits": job.bits,
                "found": job.solutions.len(),
            });
            drop(job);
            respond(req, 200, body, origin);
        }
        (Method::Post, "/job") => {
            let mut text = String::new();
            let _ = req.as_reader().take(4096).read_to_string(&mut text);
            let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
            let challenge = v.get("challenge").and_then(Value::as_str).and_then(unhex32);
            let bits = v.get("bits").and_then(Value::as_u64).filter(|&b| b <= 64);
            let (Some(challenge), Some(bits)) = (challenge, bits) else {
                return respond(req, 400, json!({"error": "needs challenge (64 hex characters) and bits"}), origin);
            };
            let mut job = state.job.lock().unwrap();
            if job.started.is_none() || job.challenge != challenge || job.bits != bits as u32 {
                // A new puzzle: the old answers go with the old job.
                *job = Job { id: state.next_id.fetch_add(1, Ordering::Relaxed), challenge, bits: bits as u32, solutions: Vec::new(), started: Some(Instant::now()) };
                state.generation.fetch_add(1, Ordering::AcqRel);
                if !opts.quiet {
                    eprintln!("\nnew puzzle {}… at {} bits (job {})", &hex(&challenge)[..12], bits, job.id);
                }
            }
            let id = job.id;
            drop(job);
            respond(req, 200, json!({"job": id}), origin);
        }
        (Method::Get, "/solutions") => {
            let want: u64 = param("job").and_then(|v| v.parse().ok()).unwrap_or(u64::MAX);
            let from: usize = param("from").and_then(|v| v.parse().ok()).unwrap_or(0);
            let job = state.job.lock().unwrap();
            if job.started.is_none() || job.id != want {
                drop(job);
                return respond(req, 410, json!({"error": "that job is over"}), origin);
            }
            let list: Vec<Value> = job.solutions.iter().skip(from).map(|(n, d)| json!([hex(n), hex(d)])).collect();
            let body = json!({"job": job.id, "solutions": list, "next": job.solutions.len()});
            drop(job);
            respond(req, 200, body, origin);
        }
        (Method::Post, "/stop") => {
            let mut job = state.job.lock().unwrap();
            job.started = None;
            state.generation.fetch_add(1, Ordering::AcqRel);
            drop(job);
            respond(req, 200, json!({"stopped": true}), origin);
        }
        _ => respond(req, 404, json!({"error": "no such thing"}), origin),
    }
}

fn main() {
    let opts = options();
    let addr = format!("127.0.0.1:{}", opts.port);
    let server = Server::http(&addr).unwrap_or_else(|e| {
        eprintln!("can't listen on {addr}: {e} (is another ziran-miner running?)");
        // Started by a double-click, the window would close before this could be read (175).
        if cfg!(windows) {
            eprintln!("Press Enter to close.");
            let _ = std::io::stdin().read_line(&mut String::new());
        }
        std::process::exit(1)
    });
    let state = Arc::new(State { job: Mutex::new(Job::default()), generation: AtomicU64::new(0), tries: AtomicU64::new(0), rate: Mutex::new(0.0), next_id: AtomicU64::new(1) });
    for i in 0..opts.threads as u64 {
        let s = state.clone();
        let stride = opts.threads as u64;
        thread::spawn(move || worker(s, i, stride));
    }
    // Speed, once a second; a status line every two (98E).
    {
        let s = state.clone();
        let quiet = opts.quiet;
        thread::spawn(move || {
            let mut last = 0u64;
            let mut tick = 0u64;
            loop {
                thread::sleep(Duration::from_secs(1));
                let now = s.tries.load(Ordering::Relaxed);
                *s.rate.lock().unwrap() = (now - last) as f64;
                last = now;
                tick += 1;
                if !quiet && tick % 2 == 0 {
                    let job = s.job.lock().unwrap();
                    if job.started.is_some() {
                        eprint!("\r{:>8.0} tries/s · {} bits · {} tickets found      ", *s.rate.lock().unwrap(), job.bits, job.solutions.len());
                    } else {
                        eprint!("\rwaiting for the site to send a puzzle…                    ");
                    }
                }
            }
        });
    }
    println!("ziran-miner {} on http://{addr} with {} threads", env!("CARGO_PKG_VERSION"), opts.threads);
    println!("Sites allowed: {}", opts.origins.join(", "));
    println!("Open the Ziran site in a browser on this computer and start making tickets. Ctrl+C stops.");
    for req in server.incoming_requests() {
        handle(req, &state, &opts);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> Arc<State> {
        Arc::new(State { job: Mutex::new(Job::default()), generation: AtomicU64::new(0), tries: AtomicU64::new(0), rate: Mutex::new(0.0), next_id: AtomicU64::new(1) })
    }

    #[test]
    fn its_answers_are_valid_drillx_solutions_at_the_difficulty() {
        // The program's own check (submit_ticket): Solution::is_valid and difficulty >= bits.
        let s = state();
        let challenge = [7u8; 32];
        {
            let mut job = s.job.lock().unwrap();
            *job = Job { id: 1, challenge, bits: 6, solutions: Vec::new(), started: Some(Instant::now()) };
            s.generation.fetch_add(1, Ordering::AcqRel);
        }
        for i in 0..2 {
            let st = s.clone();
            thread::spawn(move || worker(st, i, 2));
        }
        let t0 = Instant::now();
        while s.job.lock().unwrap().solutions.len() < 5 && t0.elapsed() < Duration::from_secs(60) {
            thread::sleep(Duration::from_millis(100));
        }
        let sols = s.job.lock().unwrap().solutions.clone();
        assert!(sols.len() >= 5, "found {}", sols.len());
        let mut nonces = std::collections::HashSet::new();
        for (n, d) in sols {
            let sol = drillx::Solution::new(d, n);
            assert!(sol.is_valid(&challenge), "valid");
            assert!(sol.to_hash().difficulty() >= 6, "hard enough");
            assert!(nonces.insert(n), "no nonce twice");
        }
    }

    #[test]
    fn a_new_puzzle_drops_the_old_answers() {
        let s = state();
        {
            let mut job = s.job.lock().unwrap();
            *job = Job { id: 1, challenge: [1u8; 32], bits: 1, solutions: vec![([0; 8], [0; 16])], started: Some(Instant::now()) };
        }
        let g = s.generation.load(Ordering::Acquire);
        {
            let mut job = s.job.lock().unwrap();
            *job = Job { id: 2, challenge: [2u8; 32], bits: 1, solutions: Vec::new(), started: Some(Instant::now()) };
            s.generation.fetch_add(1, Ordering::AcqRel);
        }
        assert!(s.job.lock().unwrap().solutions.is_empty());
        assert_ne!(s.generation.load(Ordering::Acquire), g);
    }

    #[test]
    fn answers_only_requests_sent_to_this_computer_from_allowed_sites() {
        let sites = vec!["https://ziranprotocol.org".to_string(), "http://10.0.0.5:5173".to_string()];
        let ok = |host: Option<&str>, origin: Option<&str>, site: Option<&str>| allowed(host, origin, site, &sites, 47681);
        // The site, from its own address.
        assert!(ok(Some("127.0.0.1:47681"), Some("https://ziranprotocol.org"), Some("cross-site")));
        assert!(ok(Some("localhost:47681"), Some("http://10.0.0.5:5173"), Some("cross-site")));
        assert!(ok(Some("[::1]:47681"), Some("https://ziranprotocol.org"), None));
        // A command-line tool on this computer, or the address typed into a browser.
        assert!(ok(Some("127.0.0.1:47681"), None, None));
        assert!(ok(Some("127.0.0.1:47681"), None, Some("none")));
        // Another site.
        assert!(!ok(Some("127.0.0.1:47681"), Some("https://evil.example"), Some("cross-site")));
        // DNS rebinding (O-08): evil.example now points at 127.0.0.1, so its page's GET is
        // same-origin and carries no Origin - but the Host is still evil.example.
        assert!(!ok(Some("evil.example:47681"), None, Some("same-origin")));
        assert!(!ok(Some("evil.example:47681"), None, None));
        // Another port's name, or no Host at all.
        assert!(!ok(Some("127.0.0.1:80"), None, None));
        assert!(!ok(None, None, None));
        // A browser's request from another site that somehow has no Origin.
        assert!(!ok(Some("127.0.0.1:47681"), None, Some("cross-site")));
        assert!(!ok(Some("127.0.0.1:47681"), None, Some("same-site")));
    }

    #[test]
    fn reads_a_puzzle_in_hex() {
        assert_eq!(unhex32(&"ab".repeat(32)), Some([0xab; 32]));
        assert_eq!(unhex32("ab"), None);
        assert_eq!(unhex32(&"zz".repeat(32)), None);
    }
}
