# Walkthroughs

*2026-11-05, updated 2026-11-10 · dev (104H). Setting up, building, testing, and the patch routine, for the one-program design. The old walkthroughs are in [`archive/`](./archive/).*

## 1. Tools

| Tool | Version | For |
| --- | --- | --- |
| Rust | 1.95 (via rustup) | the program, the miner, the sim |
| Solana CLI | 2.3.0 | `cargo-build-sbf`, the local validator |
| Solana platform tools | v1.56 | building the program (set in `Cargo.toml`) |
| Anchor | 0.32.1 | the program's interface (`anchor idl build`) |
| Node | 20 or newer | the client, the site, the tests |

On the tower, `z 'bash deploy/play.sh setup'` installs Solana, Anchor, the platform tools and Rust for the `ziran` account, checking and skipping what's already there.

## 2. Packages

From the repository's top folder:

```
npm ci
```
```
npm ci --prefix app
```

The upload kits have their own packages (`deploy/token`, `deploy/nft`), installed only when uploading.

## 3. Tests

**The program's unit and property tests** (no chain, a minute or two):

```
cargo test --release -p ziran
```
Expect two lines of `test result: ok`: 50 unit tests, then 14 property tests. The same on the other two builds:
```
cargo test --release -p ziran --features test-timing
```
```
cargo test --release -p ziran --features play-timing
```

**The chain-free tests** (the site's timers and English, the chapter pages, the play-only parts, the docs' numbers):

```
npm test
```

**The program's chain tests**: each file in `tests/ziran/` on its own fresh local chain, with the test build and Metaplex Core:

```
bash deploy/test-ziran.sh
```

All of them take about 45 minutes. One file at a time:
```
bash deploy/test-ziran.sh tickets
```
The files are `attacks` (an attacker among honest miners, about 4 minutes), `burns`, `burns-site`, `client`, `clock`, `crowd` (12 windows, about 17 minutes), `end`, `helpers-chores`, `seats`, `settle`, `tickets` and `transmute`.

## 4. The play chain on the tower

Run as the `ziran` account with the `z` shortcut (see `app/README.md`):

```
z 'bash deploy/play.sh pull'
```
```
z 'bash deploy/play.sh start'
```

`start` builds the play build, starts a fresh chain, sets up Genesis, starts the chores and the site, and records which commit the chain runs. After a change to the site only:

```
z 'bash deploy/play.sh site'
```

`site` refuses if the program has changed since the chain started; then `stop` and `start` for a fresh chain. `status` and `logs` show what's running.

The site listens on the tower's Tailscale address only, and the chores sign with a key of their own (`~/.ziran-play/chores.json`), given play SOL by `start` and `chores-on` (120M). The chain's RPC and faucet listen on every address whatever the validator is told, so the tower's firewall keeps the home network off them - once, in the dev's own account:

```
sudo ufw insert 1 deny proto tcp from 192.168.0.0/24 to any port 8899,8900,9900,5173
```

## 5. The native miner

```
cargo build --release --manifest-path tools/ziran-miner/Cargo.toml
```
```
tools/ziran-miner/target/release/ziran-miner --allow-origin http://<the play site>:5173
```

On a Windows laptop, build and run it in WSL. More in `tools/ziran-miner/README.md`.

## 6. The simulator

All of Genesis under five scenarios, with an HTML report for each:

```
cargo run --release --manifest-path tools/ziran-sim/Cargo.toml -- all
```

Reports go to `sim-reports/`; the ones kept are in `docs/sim/`.

## 7. Counting the site's calls to the chain

`deploy/rpc-meter.mjs` puts a counting relay between Chrome and a running play chain, opens the site through it as a visitor, a hidden tab, a helper and a miner (3 minutes each by default), runs its own chore runner through a second relay, and prints the calls a minute by kind (114F). Stop the play chain's own runner first, or both run:

```
z 'bash deploy/play.sh chores-off'
```
```
z 'ZIRAN_SITE=http://<tower-tailscale-ip>:5173 xvfb-run -a node deploy/rpc-meter.mjs 3'
```
```
z 'bash deploy/play.sh chores-on'
```

The `wallet` scenario (135D) builds the site as for devnet at `127.0.0.1:5174`, connects the stand-in wallet and mines and makes tickets in batches for one approval each, as devnet's testers do; every scenario that sends also prints its calls per transaction sent. On the tower, Chrome and `xvfb` are installed once: `sudo apt-get install -y xvfb`, and Chrome from Google's `.deb`.

It needs Chrome with a window (`xvfb-run` gives one on the tower). The play site listens on the tower's Tailscale address only (120M), hence `ZIRAN_SITE`; the chain is reached on `127.0.0.1` as before. Its chore runner signs with the play chain's own chore key. `ZIRAN_SCENARIOS=helper,miner` measures only those.

## 8. Checking the site with a real wallet

`deploy/wallet-check.mjs` builds the site as for devnet (no practice wallet) against a running play chain, puts a stand-in wallet into Chrome - it follows the Wallet Standard as Phantom does, signs with a test key and approves after a pause - and runs ticket making and mining, printing the approvals asked and the NFTs and ZIRAN that came of them (114B):

```
z 'ZIRAN_NATIVE=1 xvfb-run -a node deploy/wallet-check.mjs 13'
```

`ZIRAN_NATIVE=1` runs the native miner beside it (built first: section 5) and turns on "Use my native miner"; `ZIRAN_DECLINE=1` has the wallet decline its first request. It builds its own copy of the site at `127.0.0.1:5174`, which the build guard allows because its chain is on the same computer (120F).

## 9. Devnet

`deploy/devnet.sh`, on the laptop, one step at a time: `setup`, `key`, `build`, `deploy`, `init`, `squads`, then `verify` and `close-old` (121). The steps, what they cost and the site on Vercel are in [`deploy/README.md`](../deploy/README.md#devnet-119g-119j-121).

## 10. The patch routine

Each piece of work arrives as one patch file, built on the latest pushed commit:

1. **Copy the newest patch** from Downloads into the home folder:
   ```
   cp "$(ls -t /mnt/c/Users/*/Downloads/<name>*.patch | head -1)" ~/<name>.patch
   ```
2. **Check it applies:**
   ```
   git apply --check ~/<name>.patch
   ```
   No output means it will.
3. **Apply it:**
   ```
   git apply ~/<name>.patch
   ```
4. **Run the tests the hand-off names.**
5. **Commit and push:**
   ```
   git add -A
   ```
   ```
   git commit -m "<what it is>"
   ```
   ```
   git push
   ```
6. **On the tower:** `pull`, then `site` (site only) or `stop` and `start` (the program changed).

Each decision behind a piece is recorded, dated, in `ARCHITECTURE.md`.
