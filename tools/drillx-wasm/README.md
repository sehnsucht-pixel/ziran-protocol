# drillx for browsers (83K, 86D)

ORE's open-source drillx crate built to WebAssembly, for the site's ticket miner and the
benchmark page. Two calls: `solve(challenge, bits, first_nonce, max_tries)` returns a
ticket solution (nonce then digest) or nothing; `bench(challenge, first_nonce, ms)`
counts tries in a given time.

    rustup target add wasm32-unknown-unknown
    cargo install wasm-bindgen-cli --version 0.2.100 --locked
    cargo build --release --target wasm32-unknown-unknown --manifest-path tools/drillx-wasm/Cargo.toml
    wasm-bindgen --target no-modules --no-typescript --out-dir tools/drillx-wasm/pkg \
      tools/drillx-wasm/target/wasm32-unknown-unknown/release/drillx_wasm.wasm

The copy the site serves (`app/public/drillx/`) is this build with Rust 1.95.0 (the version
`deploy/play.sh` installs) and wasm-bindgen-cli 0.2.100, and rebuilds the same byte for byte
(120M, O-14) - two builds from different folders matched. Its SHA-256:

    2388d6b659b884955dea1e0a67e8f63a0a341a84729893c7e2dfbbaa20bbf736  drillx_wasm_bg.wasm
    79a4588968f99e8c13a4047364d394443485753495035b7bd73b1a85e2f0fc43  drillx_wasm.js

To check a copy before a release: rebuild as above and compare with
`sha256sum tools/drillx-wasm/pkg/* app/public/drillx/drillx_wasm*`.

Checked: for the puzzle of 32 bytes of 7 at 8 bits it returns the same solution as the
native solver (`tools/ziran-ticket`): nonce `2d00000000000000`, digest
`7627e7d2c27c6fe4e532439b4e2044ed`. It is about 22 times slower per core than the native
solver (5.7 against 126 tries a second on the same core), because a browser can't compile
the puzzle's hash program to machine code as the native build does.
