# Walkthroughs: WSL setup, building, testing, and git

*Last updated 2026-10-25.*

This doc is the standing reference for "how do I actually run/push this." I'll link back to specific sections here instead of re-explaining each time. Everything below assumes **WSL2 with Ubuntu**, since that's the standard way to do Solana dev on Windows (the Solana/Anchor toolchain is Linux/macOS-first).

---

## 1. One-time machine setup (WSL)

### 1.1 Install WSL2 + Ubuntu (skip if already done)

In **PowerShell as Administrator**:

```powershell
wsl --install -d Ubuntu
```

Reboot if asked. Open "Ubuntu" from the Start menu and finish the username/password prompt it gives you.

From here on, every command runs **inside the Ubuntu/WSL terminal**, not PowerShell.

### 1.2 System packages

```bash
sudo apt update && sudo apt upgrade -y
sudo apt install -y build-essential pkg-config libssl-dev curl git
```

### 1.3 Rust

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
# choose option 1 (default install) when prompted
source "$HOME/.cargo/env"
rustc --version   # sanity check
```

### 1.4 Solana CLI

```bash
sh -c "$(curl -sSfL https://release.anza.xyz/v2.3.0/install)"
```

Version 2.3.0 is the one the tower uses (`deploy/install.sh`). (The cloud sandbox can't reach this installer's domain; it downloads the same release from GitHub instead - see ARCHITECTURE.md §6.)

Follow the printed instructions to add it to your `PATH` (it'll tell you to add a line to `~/.bashrc` — do that, then `source ~/.bashrc`). Confirm:

```bash
solana --version
```

### 1.5 Anchor CLI (via `avm`, Anchor's version manager)

```bash
cargo install --git https://github.com/coral-xyz/anchor avm --locked --force
avm install 0.32.1
avm use 0.32.1
anchor --version   # should print 0.32.1
```

### 1.6 Node.js + npm (for tests and the sim bot)

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node --version && npm --version
```

(Node 22: the daemons and the tower use it. This project uses plain npm, not yarn - `Anchor.toml`'s test script runs `npx ts-mocha`.)

### 1.7 A local Solana wallet (for `anchor test` / local validator use)

```bash
solana-keygen new --outfile ~/.config/solana/id.json
```

Just for local/devnet testing — this is not a wallet you'd ever put real funds into carelessly, but still don't paste its seed phrase anywhere.

---

## 2. Getting the code onto your machine

### 2.1 First time: clone the repo

Once the repo exists on GitHub (see §4 below for how that gets created):

```bash
cd ~
git clone https://github.com/sehnsucht-pixel/ziran-protocol.git
cd ziran-protocol
```

If the repo is private, you'll be prompted for a username + a **Personal Access Token (PAT) as the password** (GitHub stopped accepting real passwords for git operations years ago). See §4.1 for generating one.

### 2.2 After that: pulling my changes

Whenever I've pushed new work to a branch and you want it locally:

```bash
cd ~/ziran-protocol
git fetch origin
git checkout <branch-name>      # e.g. git checkout main
git pull
```

If you just want to see what changed before pulling:

```bash
git fetch origin
git log HEAD..origin/main --oneline    # commits you don't have yet
git diff HEAD..origin/main             # the actual code diff
```

---

## 3. Building and testing

### 3.1 Install JS dependencies (first time, and after any `package.json` change)

```bash
cd ~/ziran-protocol
npm install
```

### 3.2 Build the Rust programs for Solana's BPF target

```bash
anchor build
```

First run will download the platform-tools toolchain (~a few hundred MB) — that's normal, it's cached after.

The program addresses are fixed in `Anchor.toml` and each program's `declare_id!()`. A local chain (`anchor test`, the practice chain) loads the programs at those addresses without their key files, so nothing more is needed for local work. The program key files are not in the repo. The devnet keys live outside it, in `~/ziran-keys/devnet-3` (54I; their addresses are the ones in `Anchor.toml`); mainnet's keys are decided at that move.

### 3.3 Run the local validator + tests

```bash
anchor test -- --features test-timing
```

**Always include `-- --features test-timing` for tests.** It builds the programs with short durations (60-second windows, 30-second meditation, 8-second Genesis countdown) so a full window lifecycle runs in about a minute instead of 3 hours (the whole suite is about 290 tests now; 276 of them took about 30 minutes when last timed, 2026-10-23). Plain `anchor test` builds real production timing, and the first test fails on purpose with a message telling you to add the flag. **Never deploy a `test-timing` build** — for devnet use `deploy/devnet-deploy.sh build` (the verifiable build: production timing with the `devnet` feature); mainnet's build is decided at that move (the deployed program records its durations on-chain in `ProtocolConfig`, so a wrong build would be publicly visible).

This spins up a fresh `solana-test-validator`, deploys all eight programs to it (the six real ones; the practice exchange, which exists only on practice chains and devnet; and the outside DEX, practice chains only), runs everything in `tests/*.ts`, and tears the validator down when done. This is "tier 1" from ARCHITECTURE.md §6 — where ~90% of iteration should happen, free and unlimited.

To keep the validator running and poke at it manually instead of the one-shot `anchor test`:

```bash
solana-test-validator --reset
# in another terminal tab:
anchor deploy
```

### 3.4 End-to-end checks

The daemons, the site, the simulator and the operator download have their own checks, each on a fresh local chain - counted one wallet at a time from its first window, as every fresh practice chain is (74A, 2026-11-01), unless a check says otherwise: `daemons/scripts/e2e.sh` (the main one, with a lying indexer that signs false wallet lists), `e2e-genesis.sh` (a chain with nobody on it, operators joining from the download and starting Genesis), `e2e-operator.sh`, `e2e-sim.sh` (the simulator: its check 5 wallet by wallet, the site's history against the chain, and the report written out, 70), `e2e-stress.sh`, `e2e-watcher.sh`, `e2e-stall.sh`, `e2e-eternal.sh`, `e2e-liars.sh` (false facts and slashing, the per-transaction way), `e2e-cap.sh` (the attempt cap, 49A), `e2e-tallies.sh` (one vote per wallet per window, 66/67/69: a window the per-transaction way, the switch, then a per-wallet window the daemons vote, prove, settle and close, and what the site shows at each step), `e2e-tally-liars.sh` (false tallies, 68/69: the daemons turn away a lying indexer's list and accuse it, then challenge false tallies five keepers vouched for - one entry and the whole tally - and slash the vouchers; a true tally's challenge lapses), `e2e-market.sh` (the outside market against Raydium's program; build it first with `daemons/scripts/build-raydium.sh`) and `e2e-wallet.sh` (the devnet page in a headless browser, signing with a stand-in wallet; needs a Chromium, `ZIRAN_CHROMIUM`). Each prints PASS or FAIL. They take several minutes each.

### 3.5 Devnet (tier 2)

The programs are on devnet (the rename's fresh deploy, 54I, 2026-10-23), deployed from the laptop with `deploy/devnet-deploy.sh` (`check`, `build`, `deploy`, `metadata`, `retire`) and the keys in `~/ziran-keys/devnet-3`; the steps are in `deploy/README.md`, "Deploying to devnet". The `devnet` build accepts the practice exchange's stand-in USDC. Devnet SOL for testing: QuickNode's faucet (`faucet.quicknode.com/solana/devnet`, 55A). Still open: the Jupiter route, for mainnet (see the open items in ARCHITECTURE.md).

---

## 4. Git and GitHub

### 4.1 Generating a GitHub Personal Access Token (PAT)

We need one of these for me to create the repo and push from this session, and you'll want one too for cloning/pushing from WSL if the repo is private.

1. github.com → your profile photo (top right) → **Settings**
2. Left sidebar, all the way down → **Developer settings**
3. **Personal access tokens** → **Fine-grained tokens** → **Generate new token**
4. **Repository access**: "Only select repositories" → pick `ziran-protocol` (or "All repositories" only if it doesn't exist yet and you can't select it — switch to single-repo scope once it does)
5. **Permissions** → Repository permissions → set **Contents: Read and write** (that's the one that matters for cloning/pushing). Leave everything else at "No access" unless something specific comes up.
6. Set an **expiration** — 30 or 90 days is plenty; short-lived is the point.
7. Generate, copy the token (starts `github_pat_...`) — GitHub only shows it once.

**Housekeeping reminder from ARCHITECTURE.md §7:** a PAT from an earlier session was pasted into chat and is considered exposed. If it's still active, revoke it now: Developer settings → Personal access tokens → find it → Delete.

### 4.2 Typical push walkthrough (what I'll ask you to do after I hand you a token, or what you'd do yourself from WSL)

```bash
cd ~/ziran-protocol
git status                 # see what changed
git diff                   # review the actual changes
git add <files>            # stage specific files (avoid `git add .` if you're not sure what's in the working tree)
git commit -m "short description of what changed"
git push origin <branch-name>
```

If it's a new branch that doesn't exist on GitHub yet:

```bash
git push -u origin <branch-name>
```

(`-u` sets the upstream so plain `git push`/`git pull` work without specifying the remote/branch every time after this.)

### 4.3 Opening a pull request

Once a branch is pushed, either:
- go to the repo on github.com — it usually shows a "Compare & pull request" banner for a recently-pushed branch, or
- if you have the `gh` CLI installed (`sudo apt install gh`, then `gh auth login`): `gh pr create --fill`

### 4.4 If a push is rejected ("updates were rejected because the remote contains work you do not have")

Someone (me, or you from another machine) pushed something you don't have locally yet. Don't force-push over it. Instead:

```bash
git pull --rebase origin <branch-name>
# resolve any conflicts if git tells you to, then:
git push origin <branch-name>
```

If you're not sure how to resolve a conflict, stop and paste me the output of `git status` — don't guess on a force-push.

---

## 5. Quick reference — what runs where

| Task | Runs in cloud sandbox (this Claude session) | Runs on your WSL machine |
|---|---|---|
| Write/edit Rust source | yes | yes |
| `cargo check` / `cargo clippy` (type-check, lint) | yes | yes |
| `anchor build` (BPF build) | usually (toolchain from GitHub release archives, see ARCHITECTURE.md §6) | yes |
| `solana-test-validator` / `anchor test` | usually (manually started validator: `anchor test --skip-local-validator --skip-build --skip-deploy`, because the sandbox has no IPv6) | yes |
| End-to-end checks (`daemons/scripts/e2e*.sh`), simulator | yes | yes |
| `anchor deploy` (devnet/mainnet) | no | yes |
| `git commit` / `git push` | yes (with a PAT) | yes |
| Tower scripts (`deploy/`: services, firewall) | no (no service manager or firewall there) | the tower |

So the rhythm is: I write the code and run the tests and end-to-end checks here, then hand you a patch; you apply it, run the tests on your side, commit and push, and update the tower.
