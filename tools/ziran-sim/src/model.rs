//! The model (96D-96H). Everything protocol-side is the program's own code; everything
//! people-side is stated here with where its number comes from.

use ziran::constants::{
    DRAWS_PER_WINDOW, DRAW_SECS, MATURATION_ONE, MATURATION_PERIOD_SECS, MATURATION_START, SEAT_DIFFICULTY_BITS,
    SEAT_PROOF_CAP, SUPPLY_CEILING_UNITS, TICKETS_PER_NFT, TICKET_DIFFICULTY_START, TICKET_TARGET_PER_SLOT,
    TOTAL_CHARACTERS, WINDOW_SECS,
};
use ziran::{draws, rewards, schedule};

// --- Randomness: SplitMix64, so a seed always gives the same run (96B) ------------------

pub struct Rng(u64);
impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(seed ^ 0x9E37_79B9_7F4A_7C15)
    }
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    /// Uniform in [0, 1).
    pub fn f(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    pub fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
    fn normal(&mut self) -> f64 {
        let (u, v) = (self.f().max(1e-300), self.f());
        (-2.0 * u.ln()).sqrt() * (2.0 * std::f64::consts::PI * v).cos()
    }
    /// A Poisson count with mean `l` (exact below 30, a normal approximation above).
    pub fn poisson(&mut self, l: f64) -> u64 {
        if l <= 0.0 {
            return 0;
        }
        if l < 30.0 {
            let (lim, mut p, mut k) = ((-l).exp(), 1.0, 0u64);
            loop {
                p *= self.f();
                if p <= lim {
                    return k;
                }
                k += 1;
            }
        }
        (l + l.sqrt() * self.normal()).round().max(0.0) as u64
    }
    pub fn roll(&mut self) -> [u8; 32] {
        let mut r = [0u8; 32];
        for c in r.chunks_mut(8) {
            c.copy_from_slice(&self.next().to_le_bytes());
        }
        r
    }
}

/// Cumulative chances of 0, 1, 2, ... hash wins among a full seat's 50 proofs at 1 in 256 (76K).
fn match_table(odds: u16) -> Vec<f64> {
    let (n, p) = (u32::from(SEAT_PROOF_CAP), 1.0 / f64::from(odds));
    let mut cum = Vec::new();
    let (mut c, mut binom) = (0.0, 1.0f64);
    for k in 0..=n {
        if k > 0 {
            binom = binom * f64::from(n - k + 1) / f64::from(k);
        }
        c += binom * p.powi(k as i32) * (1.0 - p).powi((n - k) as i32);
        cum.push(c);
        if c > 1.0 - 1e-12 {
            break;
        }
    }
    cum
}

// --- The miners (96D-96E) ----------------------------------------------------------------

pub const KINDS: usize = 5;
pub const KIND_NAMES: [&str; KINDS] = ["Phone", "Laptop", "Desktop (native)", "Committed (native)", "Farm"];

/// One kind of miner. Speeds: phone and laptop from the dev's own devices (87C, the
/// benchmark of 2026-11-04: drillx all threads in the browser; seats sustained); native
/// drillx at 126 tries a second a core (the sandbox, 87C); native SHA-256 at 20 M/s a core
/// and a farm of 25 GPU rigs each worth 20 laptops are Claude's guesses, flagged (96D).
#[derive(Clone, Copy)]
pub struct Kind {
    /// Hours a day online.
    pub hours: f64,
    /// drillx tries a second while making tickets.
    pub tries: f64,
    /// SHA-256 hashes a second while mining seats.
    pub seat_hps: f64,
}

pub const KIND_SPECS: [Kind; KINDS] = [
    Kind { hours: 2.0, tries: 14.0, seat_hps: 8.0e6 },
    Kind { hours: 6.0, tries: 21.0, seat_hps: 5.0e6 },
    Kind { hours: 16.0, tries: 7.0 * 126.0, seat_hps: 7.0 * 20.0e6 },
    Kind { hours: 24.0, tries: 45.0 * 126.0, seat_hps: 45.0 * 20.0e6 },
    Kind { hours: 24.0, tries: 25.0 * 20.0 * 8.0 * 126.0, seat_hps: 1.0e12 },
];
/// A laptop running a native miner (88A): its browser's 21 tries a second at about 60× - the
/// native/browser ratio measured on one laptop core (126 against ~6). An estimate.
pub const NATIVE_LAPTOP_TRIES: f64 = 21.0 * 60.0;
/// 96E: of the people who aren't farms.
pub const MIX: [f64; 4] = [0.50, 0.30, 0.15, 0.05];

// --- The scenarios (96G) -------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Scenario {
    Grassroots,
    Farm,
    Quiet,
    Crowd,
    Rush,
}
impl Scenario {
    pub const ALL: [Scenario; 5] = [Scenario::Grassroots, Scenario::Farm, Scenario::Quiet, Scenario::Crowd, Scenario::Rush];
    pub fn name(self) -> &'static str {
        match self {
            Scenario::Grassroots => "grassroots",
            Scenario::Farm => "farm",
            Scenario::Quiet => "quiet",
            Scenario::Crowd => "crowd",
            Scenario::Rush => "rush",
        }
    }
    pub fn from_name(s: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|x| x.name() == s)
    }
    pub fn title(self) -> &'static str {
        match self {
            Scenario::Grassroots => "Grassroots: 50 people growing 2.3% a day",
            Scenario::Farm => "Grassroots, with a farm minting from day 30",
            Scenario::Quiet => "A quiet protocol: about 20 regulars",
            Scenario::Crowd => "A crowd: 30,000 people from day one",
            Scenario::Rush => "A launch rush: 2,000 on day one, most leaving",
        }
    }
    /// People (not farms) on day `day`, and farms.
    pub fn people(self, day: f64) -> (f64, f64) {
        let grassroots = 50.0 * 1.023f64.powf(day); // no user limit (96G)
        match self {
            Scenario::Grassroots => (grassroots, 0.0),
            Scenario::Farm => (grassroots, if day >= 30.0 { 1.0 } else { 0.0 }),
            Scenario::Quiet => (20.0, 0.0),
            Scenario::Crowd => (30_000.0, 0.0),
            Scenario::Rush => {
                let k = (2000.0f64 / 300.0).ln() / 30.0;
                ((2000.0 * (-k * day).exp()).max(300.0), 0.0)
            }
        }
    }
}

// --- Costs (96H) ---------------------------------------------------------------------------

/// A transaction's base fee, one signature (no priority fee - left out, said in the report).
pub const FEE: u64 = 5_000;
/// Rent for an account of `bytes`, at Solana's rate.
pub fn rent(bytes: u64) -> u64 {
    (128 + bytes) * 3_480 * 2
}
/// What minting an NFT leaves locked for good: its record and its Core asset (the asset's
/// size is an estimate: Core's header, the name and the link).
pub fn mint_rent() -> u64 {
    use anchor_lang::Space;
    rent(8 + ziran::state::NftRecord::INIT_SPACE as u64) + rent(260)
}

/// A share of NFTs changing hands each window (96F): each about once in 1,000 windows.
pub const SALE_PER_WINDOW: f64 = 0.001;

// --- One run ---------------------------------------------------------------------------------

#[derive(Clone, Copy)]
struct Nft {
    kind: u8,
    held_since: i64,
    /// The window it counts from (85A: a window's last draw's NFTs count from the next).
    from_window: u32,
    /// Share of its first window left when it was minted (it mines only that part).
    first_share: f32,
}

#[derive(Default, Clone)]
pub struct Day {
    pub people: [f64; KINDS],
    pub draws: u32,
    pub draws_with_tickets: u32,
    pub tickets: u64,
    pub max_tickets: u64,
    pub difficulty_sum: u64,
    pub difficulty_max: u8,
    pub minted: [u64; KINDS],
    pub slots: u64,
    pub seats: u64,
    pub nfts_at_close: u64,
    pub paid: u64,
    pub offered: u64,
    pub full_seat_pay_sum: u128,
    pub full_seat_pay_n: u64,
}

pub struct Result {
    pub scenario: Scenario,
    pub options: String,
    pub seed: u64,
    pub days: Vec<Day>,
    pub minted: [u64; KINDS],
    pub tickets: [u64; KINDS],
    pub online_hours: [f64; KINDS],
    pub seats: [u64; KINDS],
    pub earned: [u128; KINDS],
    pub mint_cost: [u128; KINDS],
    pub mine_cost: [u128; KINDS],
    pub slots: u64,
    pub supply: u64,
    pub offered: u128,
    /// ZIRAN paid as participation, hash wins and lottery (79G's split, as it came out).
    pub split: [u128; 3],
    /// Full seats at full maturation: pay ÷ the window's budget per NFT, a sample (its
    /// expected value is 1 by 79G), for the swing (76K); and how many got nothing extra,
    /// a hash win, two or more, the lottery.
    pub swing: Vec<f32>,
    pub swing_kinds: [u64; 4],
    /// Windows with seats whose hash pool went unpaid: nothing matched (120J).
    pub pool_unshared: u64,
    pub tickets_max_draw: u64,
    pub draws_with_tickets: u64,
    pub ticket_sum: u64,
    pub difficulty_max: u8,
    pub nfts: u64,
    pub sales: u64,
    /// Winning tickets whose wallet had already minted in their draw: slots that lapsed (147B).
    pub lapsed: u64,
}

/// The next draw's difficulty, as the program sets it (83I, 97A-97B): the program's own
/// `retarget`, easing only for quiet draws that had slots, counted as far as it can fall.
fn next_difficulty(d: u8, tickets: u32, target: u32, last: u64, idx: u64) -> u8 {
    // The room counts the climb first, as open_draw does (120H).
    let room = u64::from(d.saturating_add(ziran::constants::RETARGET_MAX_CLIMB).saturating_sub(ziran::constants::TICKET_DIFFICULTY_FLOOR));
    draws::retarget(d, tickets, target, draws::slotted_between(last, idx, room))
}

/// Experiments the sim can run beside the program's own rules - proposals, never the
/// program's code: other hash odds, another cap on a draw's tickets, laptops on a native
/// miner. The defaults are the program's own (1 in 64, 81 tickets a slot).
#[derive(Clone, Copy, Debug)]
pub struct Options {
    /// A proof wins the hash 1 in this (the program: 256).
    pub odds: u16,
    /// At most this many tickets a draw (0: no cap).
    pub cap: u32,
    /// At most this many tickets per NFT slot in a draw (0: no cap).
    pub cap_per_slot: u32,
    /// Laptops run a native miner (88A) rather than the browser.
    pub native_laptops: bool,
    /// One NFT minted per wallet per window (147A-147E): a wallet's second win in a draw
    /// lapses, and a wallet that has minted in a window enters none of its later draws.
    pub wallet_cap: bool,
    /// With the cap, the share of the heavy miners (desktop and committed native) who split
    /// into `split_wallets` wallets each (147F's dial); everyone else mines from one. A farm
    /// always splits, into `FARM_WALLETS`.
    pub split: f64,
    pub split_wallets: u32,
}
/// Wallets a farm mines from under the per-wallet cap (147F): a script makes them.
pub const FARM_WALLETS: f64 = 1_000.0;
impl Default for Options {
    fn default() -> Self {
        Options { odds: ziran::constants::HASH_ODDS, cap: 0, cap_per_slot: ziran::constants::TICKETS_PER_SLOT_CAP, native_laptops: false, wallet_cap: false, split: 0.0, split_wallets: 10 }
    }
}
impl Options {
    pub fn label(&self) -> String {
        let mut v = Vec::new();
        if self.odds != ziran::constants::HASH_ODDS {
            v.push(format!("odds 1 in {}", self.odds));
        }
        if self.cap > 0 {
            v.push(format!("{} tickets a draw at most", self.cap));
        }
        if self.cap_per_slot != ziran::constants::TICKETS_PER_SLOT_CAP {
            v.push(if self.cap_per_slot == 0 { "no cap on tickets".to_string() } else { format!("{} tickets a slot at most", self.cap_per_slot) });
        }
        if self.native_laptops {
            v.push("laptops on a native miner".into());
        }
        if self.wallet_cap {
            v.push(format!("one NFT a wallet a window, {:.0}% of heavy miners on {} wallets", self.split * 100.0, self.split_wallets));
        }
        v.join(", ")
    }
}

/// A seat's pay by the program's rule (rewards::seat_pay, 120J): the window's hash pool is
/// shared among its matches, so other hash odds change only how many matches there are -
/// `odds` stays for the sim's option, and the pay is the program's own.
pub fn seat_pay_at(_odds: u16, proofs: u8, matches: u8, lottery_seats: u32, maturation: u64, nfts: u32, window_proofs: u32, window_matches: u32) -> u64 {
    rewards::seat_pay(proofs, matches, lottery_seats, maturation, nfts, window_proofs, window_matches)
}

pub struct Sim {
    sc: Scenario,
    seed: u64,
    rng: Rng,
    matches: Vec<f64>,
    opt: Options,
}

impl Sim {
    pub fn new(sc: Scenario, seed: u64) -> Self {
        Sim { sc, seed, rng: Rng::new(seed.wrapping_mul(31).wrapping_add(sc as u64)), matches: match_table(ziran::constants::HASH_ODDS), opt: Options::default() }
    }
    pub fn options(mut self, opt: Options) -> Self {
        self.matches = match_table(opt.odds);
        self.opt = opt;
        self
    }

    fn match_count(&mut self) -> u8 {
        let r = self.rng.f();
        self.matches.iter().position(|&c| r < c).unwrap_or(self.matches.len() - 1) as u8
    }

    pub fn run(mut self) -> Result {
        let seat_hashes = f64::from(SEAT_PROOF_CAP) * 2f64.powi(i32::from(SEAT_DIFFICULTY_BITS));
        let mut nfts: Vec<Nft> = Vec::with_capacity(220_000);
        let mut r = Result {
            scenario: self.sc,
            options: self.opt.label(),
            seed: self.seed,
            days: Vec::new(),
            minted: [0; KINDS],
            tickets: [0; KINDS],
            online_hours: [0.0; KINDS],
            seats: [0; KINDS],
            earned: [0; KINDS],
            mint_cost: [0; KINDS],
            mine_cost: [0; KINDS],
            slots: 0,
            supply: 0,
            offered: 0,
            split: [0; 3],
            swing: Vec::new(),
            swing_kinds: [0; 4],
            pool_unshared: 0,
            tickets_max_draw: 0,
            draws_with_tickets: 0,
            ticket_sum: 0,
            difficulty_max: 0,
            nfts: 0,
            sales: 0,
            lapsed: 0,
        };
        // The ledger, as the program keeps it (83I).
        let (mut difficulty, mut current, mut cur_tickets, mut cur_target) = (TICKET_DIFFICULTY_START, u64::MAX, 0u32, 0u32);
        let mint_rent = mint_rent();
        let per_window_reward = (u128::from(SUPPLY_CEILING_UNITS) / u128::from(TOTAL_CHARACTERS)) as u64;

        for w in 0..TOTAL_CHARACTERS {
            let ws = schedule::window_start(0, 0, w).unwrap();
            let we = schedule::window_end(0, 0, w).unwrap();
            let (chapter, _) = schedule::chapter_of(w).unwrap();
            let day_f = ws as f64 / 86_400.0;
            let day = day_f as usize;
            while r.days.len() <= day {
                r.days.push(Day::default());
            }
            let (people, farms) = self.sc.people(day_f);
            let mut count = [0.0; KINDS];
            for k in 0..4 {
                count[k] = people * MIX[k];
            }
            count[4] = farms;
            r.days[day].people = count;

            // Who mines seats this window, and how much of their time that takes (96F).
            let mut held = [0f64; KINDS];
            for n in nfts.iter().filter(|n| n.from_window <= w) {
                held[n.kind as usize] += 1.0;
            }
            let mut online_p = [0.0; KINDS];
            let mut fill_p = [0.0; KINDS];
            let mut ticket_share = [1.0; KINDS];
            for k in 0..KINDS {
                let spec = KIND_SPECS[k];
                let win_h = WINDOW_SECS as f64 / 3600.0;
                let (p, t_on) = if spec.hours >= 24.0 { (1.0, win_h) } else { (((spec.hours + win_h) / 24.0).min(1.0), spec.hours * win_h / (spec.hours + win_h)) };
                online_p[k] = p;
                r.online_hours[k] += count[k] * spec.hours * WINDOW_SECS as f64 / 86_400.0;
                if count[k] <= 0.0 {
                    continue;
                }
                let seat_secs = seat_hashes / spec.seat_hps;
                let cap = t_on * 3600.0 / seat_secs; // seats one online person can fill
                let per_person = held[k] / count[k];
                fill_p[k] = if per_person <= 0.0 { 0.0 } else { (cap / per_person).min(1.0) };
                let seat_time = per_person.min(cap) * seat_secs;
                ticket_share[k] = (1.0 - seat_time / (t_on * 3600.0)).max(0.0);
            }

            // Wallets each kind mines from, and how many of them have minted this window
            // (147A-147F). Without the cap, nothing below uses them.
            let mut wallets = [0f64; KINDS];
            for k in 0..KINDS {
                let per = match k {
                    2 | 3 => (1.0 - self.opt.split) + self.opt.split * f64::from(self.opt.split_wallets),
                    4 => FARM_WALLETS,
                    _ => 1.0,
                };
                wallets[k] = count[k] * per;
            }
            let mut minted_w = [0f64; KINDS];

            // The six draws (78A, 83C-83I): tickets, the retarget, the winners.
            let mut minted_this_window: Vec<(u8, u8, i64)> = Vec::new();
            for d in 0..DRAWS_PER_WINDOW {
                let slots = draws::slots_in_draw(chapter, d);
                let (_, dend) = draws::draw_times(0, 0, w, d).unwrap();
                r.days[day].draws += 1;
                if slots == 0 {
                    continue;
                }
                let idx = draws::draw_index(w, d);
                let bits = if current == u64::MAX || current == idx {
                    difficulty
                } else {
                    next_difficulty(difficulty, cur_tickets, cur_target, current, idx)
                };
                // drillx finds about two solutions a nonce: a ticket at `bits` takes about
                // 2^(bits-1) tries (the dev's benchmark: 123 at 8 bits, 400 at 10, 1,800 at 12).
                let tries_per_ticket = 2f64.powi(i32::from(bits) - 1);
                let mut by_kind = [0u64; KINDS];
                for k in 0..KINDS {
                    let spec = KIND_SPECS[k];
                    let tries = if k == 1 && self.opt.native_laptops { NATIVE_LAPTOP_TRIES } else { spec.tries };
                    let online_secs = count[k] * spec.hours / 24.0 * DRAW_SECS as f64 * ticket_share[k];
                    let mut mean = online_secs * tries / tries_per_ticket;
                    // 147C: wallets that have minted this window enter no later draw of it - a
                    // kind's tickets spread evenly over its wallets.
                    if self.opt.wallet_cap {
                        mean *= if wallets[k] > 0.0 { (1.0 - minted_w[k] / wallets[k]).max(0.0) } else { 0.0 };
                    }
                    by_kind[k] = self.rng.poisson(mean);
                }
                let entering: [f64; KINDS] = std::array::from_fn(|k| (wallets[k] - minted_w[k]).max(0.0));
                let mut won_draw = [0f64; KINDS];
                // A cap (97C): the draw takes tickets until it's full; the ones that got in
                // are those sent first - here, a fair sample of everyone's, as all mine at once.
                let cap = match (self.opt.cap, self.opt.cap_per_slot) {
                    (0, 0) => u64::MAX,
                    (c, 0) => u64::from(c),
                    (0, s) => u64::from(s) * u64::from(slots),
                    (c, s) => u64::from(c).min(u64::from(s) * u64::from(slots)),
                };
                let mut total: u64 = by_kind.iter().sum();
                if total > cap {
                    let mut keep = [0u64; KINDS];
                    let mut left = by_kind;
                    for _ in 0..cap {
                        let mut pick = self.rng.below(total);
                        let mut k = 0;
                        while pick >= left[k] {
                            pick -= left[k];
                            k += 1;
                        }
                        left[k] -= 1;
                        total -= 1;
                        keep[k] += 1;
                    }
                    by_kind = keep;
                }
                let n: u64 = by_kind.iter().sum();
                r.slots += u64::from(slots);
                r.days[day].slots += u64::from(slots);
                if n == 0 {
                    continue;
                }
                let n32 = n.min(u64::from(u32::MAX)) as u32;
                difficulty = bits;
                current = idx;
                cur_tickets = n32;
                cur_target = u32::from(TICKET_TARGET_PER_SLOT) * u32::from(slots);
                let dd = &mut r.days[day];
                dd.draws_with_tickets += 1;
                dd.tickets += n;
                dd.max_tickets = dd.max_tickets.max(n);
                dd.difficulty_sum += u64::from(bits);
                dd.difficulty_max = dd.difficulty_max.max(bits);
                r.draws_with_tickets += 1;
                r.ticket_sum += n;
                r.tickets_max_draw = r.tickets_max_draw.max(n);
                r.difficulty_max = r.difficulty_max.max(bits);
                for k in 0..KINDS {
                    r.tickets[k] += by_kind[k];
                    r.mint_cost[k] += u128::from(by_kind[k]) * u128::from(FEE);
                }
                // The winners: one per 10 tickets, the rest by the roll (the program's own rule),
                // drawn from the tickets without favour.
                let winners = draws::winners_of(&self.rng.roll(), n32, slots, TICKETS_PER_NFT);
                let mut left = by_kind;
                let mut total = n;
                for _ in 0..winners {
                    let mut pick = self.rng.below(total);
                    let mut k = 0;
                    while pick >= left[k] {
                        pick -= left[k];
                        k += 1;
                    }
                    left[k] -= 1;
                    total -= 1;
                    // 147B: a win for a wallet that already won in this draw lapses - the
                    // chance its wallet is one of those, of the kind's wallets entering.
                    if self.opt.wallet_cap {
                        let p = if entering[k] <= 0.0 { 1.0 } else { (won_draw[k] / entering[k]).min(1.0) };
                        if self.rng.f() < p {
                            r.lapsed += 1;
                            continue;
                        }
                        won_draw[k] += 1.0;
                        minted_w[k] += 1.0;
                    }
                    minted_this_window.push((k as u8, d, dend));
                    r.minted[k] += 1;
                    r.days[day].minted[k] += 1;
                    r.mint_cost[k] += u128::from(FEE + mint_rent);
                }
            }
            for &(k, d, t) in &minted_this_window {
                let last = d + 1 == DRAWS_PER_WINDOW;
                nfts.push(Nft {
                    kind: k,
                    held_since: t,
                    from_window: if last { w + 1 } else { w },
                    first_share: if last { 1.0 } else { f32::from(DRAWS_PER_WINDOW - d - 1) / f32::from(DRAWS_PER_WINDOW) },
                });
            }

            // The window's seats, paid by the program's own rule at its close (79G, 85A-85E).
            let at_close = nfts.iter().filter(|n| n.from_window <= w).count() as u32;
            r.days[day].nfts_at_close += u64::from(at_close);
            r.offered += u128::from(per_window_reward);
            r.days[day].offered += per_window_reward;
            let mut seated: Vec<(usize, u8, u64)> = Vec::new(); // (nft, matches, maturation)
            for (i, n) in nfts.iter().enumerate() {
                if n.from_window > w {
                    continue;
                }
                let k = n.kind as usize;
                let mut p = online_p[k] * fill_p[k];
                if n.from_window == w {
                    p *= f64::from(n.first_share);
                }
                if self.rng.f() >= p {
                    continue;
                }
                let held = (we - n.held_since).max(0) as u128;
                let mat = (u128::from(MATURATION_START) + u128::from(MATURATION_ONE - MATURATION_START) * held / MATURATION_PERIOD_SECS as u128)
                    .min(u128::from(MATURATION_ONE)) as u64;
                let m = self.match_count();
                seated.push((i, m, mat));
            }
            let lottery = if seated.is_empty() { usize::MAX } else { self.rng.below(seated.len() as u64) as usize };
            let n_seats = seated.len() as u32;
            // The window's proofs and hash wins, all seats (120J): its matches share the pool.
            let (wp, wm) = (50 * n_seats, seated.iter().map(|s| u32::from(s.1)).sum::<u32>());
            if n_seats > 0 && wm == 0 {
                r.pool_unshared += 1;
            }
            for (j, &(i, m, mat)) in seated.iter().enumerate() {
                let k = nfts[i].kind as usize;
                let lot = if j == lottery { n_seats } else { 0 };
                let odds = self.opt.odds;
                let base = seat_pay_at(odds, 50, 0, 0, mat, at_close, wp, wm);
                let with_hash = seat_pay_at(odds, 50, m, 0, mat, at_close, wp, wm);
                let pay = rewards::within_ceiling(seat_pay_at(odds, 50, m, lot, mat, at_close, wp, wm), r.supply);
                r.supply += pay;
                r.split[0] += u128::from(base.min(pay));
                r.split[1] += u128::from(with_hash.saturating_sub(base).min(pay.saturating_sub(base)));
                r.split[2] += u128::from(pay.saturating_sub(with_hash));
                r.earned[k] += u128::from(pay);
                r.seats[k] += 1;
                r.mine_cost[k] += u128::from(2 * FEE); // the proofs, then the settle
                let dd = &mut r.days[day];
                dd.seats += 1;
                dd.paid += pay;
                if mat == MATURATION_ONE {
                    dd.full_seat_pay_sum += u128::from(pay);
                    dd.full_seat_pay_n += 1;
                }
                if mat == MATURATION_ONE {
                    let budget = per_window_reward as f64 / f64::from(at_close);
                    let ratio = (pay as f64 / budget) as f32;
                    if r.swing.len() < 200_000 {
                        r.swing.push(ratio);
                    } else {
                        let at = self.rng.below(r.swing.len() as u64 * 4) as usize;
                        if at < r.swing.len() {
                            r.swing[at] = ratio;
                        }
                    }
                    let c = if lot > 0 { 3 } else if m >= 2 { 2 } else if m == 1 { 1 } else { 0 };
                    r.swing_kinds[c] += 1;
                }
            }

            // Some NFTs change hands; the buyer starts at 50% (76E, 96F).
            let sold = self.rng.poisson(nfts.len() as f64 * SALE_PER_WINDOW);
            let pop: f64 = count.iter().sum();
            for _ in 0..sold {
                if nfts.is_empty() || pop <= 0.0 {
                    break;
                }
                let i = self.rng.below(nfts.len() as u64) as usize;
                let mut x = self.rng.f() * pop;
                let mut k = 0;
                while k < KINDS - 1 && x >= count[k] {
                    x -= count[k];
                    k += 1;
                }
                nfts[i].kind = k as u8;
                nfts[i].held_since = we;
                r.sales += 1;
            }
        }
        r.nfts = nfts.len() as u64;
        r
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_same_seed_gives_the_same_run() {
        let a = Sim::new(Scenario::Quiet, 7).run();
        let b = Sim::new(Scenario::Quiet, 7).run();
        assert_eq!(a.minted, b.minted);
        assert_eq!(a.supply, b.supply);
        let c = Sim::new(Scenario::Quiet, 8).run();
        assert!(a.supply != c.supply || a.minted != c.minted, "a different seed differs");
    }

    #[test]
    fn the_books_add_up() {
        let r = Sim::new(Scenario::Quiet, 1).run();
        let earned: u128 = r.earned.iter().sum();
        assert_eq!(earned, u128::from(r.supply), "every ZIRAN minted was a seat's pay");
        assert_eq!(r.split.iter().sum::<u128>(), u128::from(r.supply), "the split covers all pay");
        assert!(u128::from(r.supply) <= u128::from(SUPPLY_CEILING_UNITS));
        assert_eq!(r.minted.iter().sum::<u64>(), r.nfts);
        assert!(r.nfts <= r.slots, "never more NFTs than slots");
        assert!(r.nfts <= 215_859);
        let days_minted: u64 = r.days.iter().map(|d| d.minted.iter().sum::<u64>()).sum();
        assert_eq!(days_minted, r.nfts);
    }

    #[test]
    fn match_odds_are_the_programs() {
        let t = match_table(64);
        assert!((t[0] - (63.0f64 / 64.0).powi(50)).abs() < 1e-12);
        let mut s = Sim::new(Scenario::Quiet, 3);
        let n = 200_000;
        let total: u64 = (0..n).map(|_| u64::from(s.match_count())).sum();
        let mean = total as f64 / f64::from(n);
        assert!((mean - 50.0 / 64.0).abs() < 0.01, "mean hash wins a full seat: {mean}");
    }

    #[test]
    fn the_retarget_is_the_programs() {
        // The sim's step is the program's retarget with the program's quiet-draw count.
        for (d, t, tg, last, idx) in [(12u8, 300u32, 130u32, 10u64, 11u64), (12, 20, 130, 10, 17), (9, 130, 130, 4, 5)] {
            let room = u64::from(d + ziran::constants::RETARGET_MAX_CLIMB - ziran::constants::TICKET_DIFFICULTY_FLOOR);
            assert_eq!(next_difficulty(d, t, tg, last, idx), draws::retarget(d, t, tg, draws::slotted_between(last, idx, room)));
            // However many quiet draws, unbounded (120H): the room is never short.
            assert_eq!(next_difficulty(d, t, tg, last, idx), draws::retarget(d, t, tg, draws::slotted_between(last, idx, u64::MAX)));
        }
        // Chapter 81's first five draws have no slots: they don't ease.
        let w81 = TOTAL_CHARACTERS - 1;
        assert_eq!(next_difficulty(20, 10, 10, draws::draw_index(w81 - 1, 5), draws::draw_index(w81, 5)), 20);
    }

    #[test]
    fn other_odds_keep_the_programs_formula() {
        for (p, m, l, mat, n, wp, wm) in [(50u8, 0u8, 0u32, MATURATION_ONE, 1u32, 50u32, 0u32), (50, 2, 7, 600_000_000, 99, 4_000, 60), (20, 1, 0, 800_000_000, 5, 200, 3)] {
            assert_eq!(seat_pay_at(ziran::constants::HASH_ODDS, p, m, l, mat, n, wp, wm), rewards::seat_pay(p, m, l, mat, n, wp, wm));
        }
        // Over a whole run the split comes out 60/35/5 at either odds (120J: the pool is
        // shared among the matches, whatever their odds).
        for odds in [64u16, 256] {
            let r = Sim::new(Scenario::Quiet, 2).options(Options { odds, ..Options::default() }).run();
            let paid: u128 = r.split.iter().sum();
            let hash = r.split[1] as f64 / paid as f64;
            assert!((hash - 0.60).abs() < 0.01, "hash share at 1 in {odds}: {hash}");
        }
    }

    #[test]
    fn the_caps_hold() {
        let r = Sim::new(Scenario::Crowd, 2).run();
        assert!(r.tickets_max_draw <= 81 * 14, "the program's own cap: {}", r.tickets_max_draw);
        let r = Sim::new(Scenario::Crowd, 2).options(Options { cap: 81, cap_per_slot: 0, ..Options::default() }).run();
        assert!(r.tickets_max_draw <= 81);
    }

    #[test]
    fn the_wallet_cap_holds() {
        // 147F: the quiet protocol's one committed miner (5% of 20) on one wallet mints at most
        // one NFT a window; the cap takes from the heavy miners and gives nobody more slots.
        let free = Sim::new(Scenario::Quiet, 3).run();
        let capped = Sim::new(Scenario::Quiet, 3).options(Options { wallet_cap: true, ..Options::default() }).run();
        assert!(capped.minted[3] <= u64::from(TOTAL_CHARACTERS), "{}", capped.minted[3]);
        assert!(capped.minted[2] <= 3 * u64::from(TOTAL_CHARACTERS));
        assert!(capped.minted[3] < free.minted[3]);
        assert!(capped.minted.iter().sum::<u64>() + capped.lapsed <= capped.slots);
        assert_eq!(free.lapsed, 0);
        // Splitting into many wallets takes the cap away again.
        let split = Sim::new(Scenario::Quiet, 3).options(Options { wallet_cap: true, split: 1.0, split_wallets: 1_000, ..Options::default() }).run();
        assert!(split.minted[3] > capped.minted[3]);
    }

    #[test]
    fn poisson_has_its_mean() {
        let mut g = Rng::new(5);
        for l in [0.3, 4.0, 29.0, 31.0, 5_000.0] {
            let n = 20_000;
            let m = (0..n).map(|_| g.poisson(l) as f64).sum::<f64>() / f64::from(n);
            assert!((m - l).abs() < 0.03 * l + 0.05, "λ={l}: {m}");
        }
    }
}
