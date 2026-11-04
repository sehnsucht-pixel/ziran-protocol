//! Ziran Protocol's Genesis, simulated (86E, 96A-96J): all 5,288 windows on the program's
//! own functions - the schedule, the draws' slots, the ticket retarget, the 1-in-10 winners
//! and the seat pay rule - with five kinds of miner at measured (or flagged) speeds.
//!
//!   cargo run --release --manifest-path tools/ziran-sim/Cargo.toml -- [scenario|all] [seed] [out-dir] [retarget]
//!
//! `retarget` is `program` (the deployed rule, the default), or a proposal to compare:
//! `slots-only`, `fast` or `both` (see model::Retarget).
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

use model::{Retarget, Scenario, Sim};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let which = args.first().map(String::as_str).unwrap_or("all");
    let seed: u64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(20_261_104);
    let out = args.get(2).cloned().unwrap_or_else(|| "sim-reports".to_string());
    let how = args.get(3).map(|s| Retarget::from_name(s).unwrap_or_else(|| {
        eprintln!("unknown retarget {s}: program, slots-only, fast or both");
        std::process::exit(2)
    })).unwrap_or(Retarget::Program);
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
        let result = Sim::new(sc, seed).retarget(how).run();
        let json = report::to_json(&result);
        let name = if how == Retarget::Program { sc.name().to_string() } else { format!("{}-{}", sc.name(), how.name()) };
        std::fs::write(format!("{out}/{name}.json"), &json).expect("write json");
        std::fs::write(format!("{out}/{name}.html"), report::to_html(&result, &json)).expect("write html");
        println!("{:<11} {:<10} seed {seed}: {}  ({:.1} s)", sc.name(), how.name(), report::one_line(&result), t0.elapsed().as_secs_f64());
    }
}
