//! Ziran Protocol's Genesis, simulated (86E, 96A-96J): all 5,288 windows on the program's
//! own functions - the schedule, the draws' slots, the ticket retarget, the 1-in-10 winners
//! and the seat pay rule - with five kinds of miner at measured (or flagged) speeds.
//!
//!   cargo run --release --manifest-path tools/ziran-sim/Cargo.toml -- [scenario|all] [seed] [out-dir] [experiments]
//!
//! Experiments (model::Options), compared against the program's own rules: `--odds N`,
//! `--cap N` (tickets a draw), `--cap-per-slot N` (0: none), `--native-laptops`,
//! `--wallet-cap` (one NFT a wallet a window, 147), `--split P` (percent of heavy miners who
//! split wallets) and `--split-wallets N` (how many each).
//!
//! Scenarios: grassroots, farm, quiet, crowd, rush (96G). Each writes `<out>/<scenario>.json`
//! and `<out>/<scenario>.html` (the report, 96I). The same seed gives the same result (96B).
//!
//! What it leaves out (said in every report): network delays, failed transactions, people's
//! mistakes, priority fees and ZIRAN's price. Miners are counted by kind, not one by one:
//! a kind's tickets in a draw come from its whole online time, and its NFTs are mined by
//! whoever of that kind holds them.

mod model;
mod report;

use model::{Options, Scenario, Sim};

fn main() {
    let all: Vec<String> = std::env::args().skip(1).collect();
    let mut opt = Options::default();
    let mut args = Vec::new();
    let mut it = all.iter();
    while let Some(a) = it.next() {
        let mut num = |name: &str| -> u32 {
            it.next().and_then(|v| v.parse().ok()).unwrap_or_else(|| {
                eprintln!("{name} needs a number");
                std::process::exit(2)
            })
        };
        match a.as_str() {
            "--odds" => opt.odds = num("--odds") as u16,
            "--cap" => opt.cap = num("--cap"),
            "--cap-per-slot" => opt.cap_per_slot = num("--cap-per-slot"),
            "--native-laptops" => opt.native_laptops = true,
            "--wallet-cap" => opt.wallet_cap = true,
            "--split" => opt.split = f64::from(num("--split")) / 100.0,
            "--split-wallets" => opt.split_wallets = num("--split-wallets"),
            _ => args.push(a.clone()),
        }
    }
    let which = args.first().map(String::as_str).unwrap_or("all");
    let seed: u64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(20_261_104);
    let out = args.get(2).cloned().unwrap_or_else(|| "sim-reports".to_string());
    std::fs::create_dir_all(&out).expect("the report folder can't be made");
    let scenarios: Vec<Scenario> = if which == "all" {
        Scenario::ALL.to_vec()
    } else {
        vec![Scenario::from_name(which).unwrap_or_else(|| {
            eprintln!("unknown scenario {which}: grassroots, farm, quiet, crowd, rush or all");
            std::process::exit(2)
        })]
    };
    for sc in scenarios {
        let t0 = std::time::Instant::now();
        let result = Sim::new(sc, seed).options(opt).run();
        let json = report::to_json(&result);
        let mut name = sc.name().to_string();
        if opt.odds != Options::default().odds { name += &format!("-odds{}", opt.odds); }
        if opt.cap > 0 { name += &format!("-cap{}", opt.cap); }
        if opt.cap_per_slot != Options::default().cap_per_slot { name += &format!("-capslot{}", opt.cap_per_slot); }
        if opt.native_laptops { name += "-nativelaptops"; }
        if opt.wallet_cap { name += &format!("-walletcap-split{:.0}x{}", opt.split * 100.0, opt.split_wallets); }
        std::fs::write(format!("{out}/{name}.json"), &json).expect("write json");
        std::fs::write(format!("{out}/{name}.html"), report::to_html(&result, &json)).expect("write html");
        println!("{:<11} {} seed {seed}: {}  ({:.1} s)", sc.name(), opt.label(), report::one_line(&result), t0.elapsed().as_secs_f64());
    }
}
