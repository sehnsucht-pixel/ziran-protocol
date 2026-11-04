# The Ziran sim (piece 6d, 86E-86F, 96A-96J)

All 5,288 windows of Genesis, simulated in seconds on the program's own code: the schedule,
each draw's NFT slots, the ticket retarget, the one-per-10-tickets winners and every seat's
pay. The people are modelled: five kinds of miner (phone, laptop, desktop running a native
miner, committed native miner, farm) with their hours online and speeds - the dev's own phone
and laptop measured on the benchmark page; native and GPU speeds estimated (flagged in the
code and the report).

    cargo run --release --manifest-path tools/ziran-sim/Cargo.toml -- all
    cargo run --release --manifest-path tools/ziran-sim/Cargo.toml -- crowd 7 sim-reports
    cargo run --release --manifest-path tools/ziran-sim/Cargo.toml -- all 20261104 sim-reports both

Arguments, all optional: the scenario (`grassroots`, `farm`, `quiet`, `crowd`, `rush` or
`all`), the seed (the same seed gives the same run), the output folder, and the retarget:
`program` (the deployed rule, the default) or a proposal to compare - `slots-only`, `fast`
or `both`. Each run writes `<name>.json` and `<name>.html`, the report.

    cargo test --release --manifest-path tools/ziran-sim/Cargo.toml

checks that a seed repeats, that every ZIRAN minted was a seat's pay, never more NFTs than
slots, the hash-win odds, and that the `program` retarget is exactly the program's.

Left out: network delays, failed transactions, mistakes, priority fees and ZIRAN's price.
Miners are counted by kind, not one by one. The first results are in
`docs/sim/2026-11-04-genesis.html`.
