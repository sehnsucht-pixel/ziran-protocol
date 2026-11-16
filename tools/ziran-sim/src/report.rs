//! A run's report (96H, 96I): the numbers as JSON, a one-line summary for the terminal, and
//! a self-contained HTML page with charts and the findings in plain words.

use crate::model::{Result, KINDS, KIND_NAMES, KIND_SPECS};

const ZIRAN: f64 = 1e9;
const SOL: f64 = 1e9;

pub struct Findings {
    pub nfts: u64,
    pub slot_share: f64,
    pub nft_share: [f64; KINDS],
    pub people_share: [f64; KINDS],
    pub nft_per_hour: [f64; KINDS],
    pub supply: f64,
    pub split: [f64; 3],
    pub swing: [f64; 5], // p10, p50, p90, p99, mean
    pub swing_kinds: [f64; 4],
    pub seat_fill: f64,
    pub sol_per_nft: [f64; KINDS],
    pub sol_per_k_ziran: [f64; KINDS],
    pub tickets_avg: f64,
    pub tickets_max: u64,
    pub difficulty_max: u8,
    pub difficulty_median: f64,
    pub cu_per_day_max: f64,
    pub people_end: f64,
}

pub fn findings(r: &Result) -> Findings {
    let total_people_days: [f64; KINDS] = {
        let mut a = [0.0; KINDS];
        for d in &r.days {
            for k in 0..KINDS {
                a[k] += d.people[k];
            }
        }
        a
    };
    let pd: f64 = total_people_days.iter().sum();
    let mut f = Findings {
        nfts: r.nfts,
        slot_share: r.nfts as f64 / r.slots.max(1) as f64,
        nft_share: [0.0; KINDS],
        people_share: [0.0; KINDS],
        nft_per_hour: [0.0; KINDS],
        supply: r.supply as f64 / ZIRAN,
        split: [0.0; 3],
        swing: [0.0; 5],
        swing_kinds: [0.0; 4],
        seat_fill: 0.0,
        sol_per_nft: [0.0; KINDS],
        sol_per_k_ziran: [0.0; KINDS],
        tickets_avg: r.ticket_sum as f64 / r.draws_with_tickets.max(1) as f64,
        tickets_max: r.tickets_max_draw,
        difficulty_max: r.difficulty_max,
        difficulty_median: 0.0,
        cu_per_day_max: 0.0,
        people_end: r.days.last().map(|d| d.people.iter().sum()).unwrap_or(0.0),
    };
    for k in 0..KINDS {
        f.nft_share[k] = r.minted[k] as f64 / r.nfts.max(1) as f64;
        f.people_share[k] = total_people_days[k] / pd.max(1e-9);
        f.nft_per_hour[k] = if r.online_hours[k] > 0.0 { r.minted[k] as f64 / r.online_hours[k] } else { 0.0 };
        f.sol_per_nft[k] = if r.minted[k] > 0 { r.mint_cost[k] as f64 / r.minted[k] as f64 / SOL } else { 0.0 };
        f.sol_per_k_ziran[k] = if r.earned[k] > 0 { r.mine_cost[k] as f64 / SOL / (r.earned[k] as f64 / ZIRAN / 1000.0) } else { 0.0 };
    }
    let paid: u128 = r.split.iter().sum();
    for i in 0..3 {
        f.split[i] = r.split[i] as f64 / (paid.max(1)) as f64;
    }
    let mut s = r.swing.clone();
    s.sort_by(|a, b| a.partial_cmp(b).unwrap());
    if !s.is_empty() {
        let at = |q: f64| f64::from(s[((s.len() - 1) as f64 * q) as usize]);
        f.swing = [at(0.10), at(0.50), at(0.90), at(0.99), s.iter().map(|&x| f64::from(x)).sum::<f64>() / s.len() as f64];
    }
    let sk: u64 = r.swing_kinds.iter().sum();
    for i in 0..4 {
        f.swing_kinds[i] = r.swing_kinds[i] as f64 / sk.max(1) as f64;
    }
    let (mut seats, mut eligible) = (0u64, 0u64);
    let mut bits: Vec<f64> = Vec::new();
    for d in &r.days {
        seats += d.seats;
        eligible += d.nfts_at_close;
        if d.draws_with_tickets > 0 {
            bits.push(d.difficulty_sum as f64 / f64::from(d.draws_with_tickets));
        }
        f.cu_per_day_max = f.cu_per_day_max.max(d.tickets as f64 * 420_000.0);
    }
    f.seat_fill = seats as f64 / eligible.max(1) as f64;
    bits.sort_by(|a, b| a.partial_cmp(b).unwrap());
    f.difficulty_median = bits.get(bits.len() / 2).copied().unwrap_or(0.0);
    f
}

pub fn one_line(r: &Result) -> String {
    let f = findings(r);
    format!(
        "{} NFTs ({:.0}% of slots), supply {:.1}M ZIRAN, tickets/draw avg {:.0} max {}, difficulty median {:.1} max {} bits, pay split {:.0}/{:.0}/{:.0}, windows with no hash win {}",
        f.nfts,
        f.slot_share * 100.0,
        f.supply / 1e6,
        f.tickets_avg,
        f.tickets_max,
        f.difficulty_median,
        f.difficulty_max,
        f.split[1] * 100.0,
        f.split[0] * 100.0,
        f.split[2] * 100.0,
        r.pool_unshared
    )
}

fn arr<T: std::fmt::Display>(xs: impl IntoIterator<Item = T>) -> String {
    format!("[{}]", xs.into_iter().map(|x| x.to_string()).collect::<Vec<_>>().join(","))
}
fn f3(x: f64) -> String {
    if x.is_finite() { format!("{:.4}", x) } else { "0".into() }
}

pub fn to_json(r: &Result) -> String {
    let f = findings(r);
    let mut days = Vec::new();
    for (i, d) in r.days.iter().enumerate() {
        days.push(format!(
            "{{\"day\":{i},\"people\":{},\"minted\":{},\"slots\":{},\"tickets\":{},\"draws\":{},\"maxTickets\":{},\"bitsAvg\":{},\"bitsMax\":{},\"seats\":{},\"nfts\":{},\"paid\":{},\"offered\":{},\"fullSeat\":{}}}",
            arr(d.people.iter().map(|&x| f3(x))),
            arr(d.minted),
            d.slots,
            d.tickets,
            d.draws_with_tickets,
            d.max_tickets,
            f3(if d.draws_with_tickets > 0 { d.difficulty_sum as f64 / f64::from(d.draws_with_tickets) } else { 0.0 }),
            d.difficulty_max,
            d.seats,
            d.nfts_at_close,
            f3(d.paid as f64 / ZIRAN),
            f3(d.offered as f64 / ZIRAN),
            f3(if d.full_seat_pay_n > 0 { d.full_seat_pay_sum as f64 / d.full_seat_pay_n as f64 / ZIRAN } else { 0.0 }),
        ));
    }
    format!(
        "{{\"scenario\":\"{}\",\"options\":\"{}\",\"title\":\"{}\",\"seed\":{},\"kinds\":{},\"hours\":{},\"nfts\":{},\"slotShare\":{},\"nftShare\":{},\"peopleShare\":{},\"nftPerHour\":{},\"ticketsPerHour\":{},\"supply\":{},\"split\":{},\"swing\":{},\"swingKinds\":{},\"seatFill\":{},\"solPerNft\":{},\"solPerKZiran\":{},\"ticketsAvg\":{},\"ticketsMax\":{},\"bitsMedian\":{},\"bitsMax\":{},\"cuPerDayMax\":{},\"sales\":{},\"poolUnshared\":{},\"lapsed\":{},\"earnedShare\":{},\"peopleEnd\":{},\"days\":[{}]}}",
        r.scenario.name(),
        r.options,
        r.scenario.title(),
        r.seed,
        arr(KIND_NAMES.iter().map(|n| format!("\"{n}\""))),
        arr(KIND_SPECS.iter().map(|k| k.hours)),
        f.nfts,
        f3(f.slot_share),
        arr(f.nft_share.iter().map(|&x| f3(x))),
        arr(f.people_share.iter().map(|&x| f3(x))),
        arr(f.nft_per_hour.iter().map(|&x| format!("{:.9}", x))),
        arr((0..KINDS).map(|k| format!("{:.9}", if r.online_hours[k] > 0.0 { r.tickets[k] as f64 / r.online_hours[k] } else { 0.0 }))),
        f3(f.supply),
        arr(f.split.iter().map(|&x| f3(x))),
        arr(f.swing.iter().map(|&x| f3(x))),
        arr(f.swing_kinds.iter().map(|&x| f3(x))),
        f3(f.seat_fill),
        arr(f.sol_per_nft.iter().map(|&x| format!("{:.6}", x))),
        arr(f.sol_per_k_ziran.iter().map(|&x| format!("{:.6}", x))),
        f3(f.tickets_avg),
        f.tickets_max,
        f3(f.difficulty_median),
        f.difficulty_max,
        f3(f.cu_per_day_max),
        r.sales,
        r.pool_unshared,
        r.lapsed,
        { let t: u128 = r.earned.iter().sum(); arr(r.earned.iter().map(|&e| f3(if t > 0 { e as f64 / t as f64 } else { 0.0 }))) },
        f3(f.people_end),
        days.join(",")
    )
}

pub fn to_html(r: &Result, json: &str) -> String {
    include_str!("report.html").replace("__TITLE__", r.scenario.title()).replace("__DATA__", json)
}
