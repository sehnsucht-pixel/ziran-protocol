# ziran-ticket

Solves Ziran Protocol ticket puzzles with drillx (decisions 77I, 83A). The tests use it;
command-line miners can too.

    cargo build --release --manifest-path tools/ziran-ticket/Cargo.toml
    tools/ziran-ticket/target/release/ziran-ticket <puzzle-hex> <bits> [count] [first-nonce]

The puzzle is SHA-256 of `ziran-ticket`, the window's seed, the window (4 bytes, little
endian), the draw (1 byte) and the wallet's address. Each line printed is `nonce digest`
in hex: the two values `submit_ticket` takes.
