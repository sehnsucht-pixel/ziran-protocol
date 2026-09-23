# Walkthroughs: WSL setup, building, testing, and git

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

This is the piece I could **not** install from the cloud sandbox (its installer domain is blocked there), so this is the first thing to run on your end:

```bash
sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
```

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
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
node --version && npm --version
```

(This project uses plain npm, not yarn - `Anchor.toml`'s test script runs `npx ts-mocha`.)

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
git clone https://github.com/sehnsucht-pixel/tao-protocol.git
cd tao-protocol
```

If the repo is private, you'll be prompted for a username + a **Personal Access Token (PAT) as the password** (GitHub stopped accepting real passwords for git operations years ago). See §4.1 for generating one.

### 2.2 After that: pulling my changes

Whenever I've pushed new work to a branch and you want it locally:

```bash
cd ~/tao-protocol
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
cd ~/tao-protocol
npm install
```

### 3.2 Build the Rust programs for Solana's BPF target

```bash
anchor build
```

First run will download the platform-tools toolchain (~a few hundred MB) — that's normal, it's cached after. This is the step that couldn't run in the sandbox.

If it succeeds, program keypairs get written to `target/deploy/*.json` and IDs printed. Compare those to the ones already in `Anchor.toml`/`declare_id!()` — if `anchor build` generated *new* keypairs (because `target/deploy/` didn't exist yet), copy the keypair files I generated into `target/deploy/` first so the program IDs stay consistent with what's already declared in code:

```bash
mkdir -p target/deploy
cp keys/*.json target/deploy/
# rename to match anchor's expected filenames, e.g. tao_mining.json -> tao_mining-keypair.json
```

(I'll call this out explicitly if/when it actually comes up — mentioning it now so it's not a surprise.)

### 3.3 Run the local validator + tests

```bash
anchor test -- --features test-timing
```

**Always include `-- --features test-timing` for tests.** It builds the programs with short durations (60-second windows, 30-second meditation, 8-second Genesis countdown) so a full window lifecycle runs in about a minute instead of 3 hours (the whole suite takes about 3 minutes). Plain `anchor test` builds real production timing, and the first test fails on purpose with a message telling you to add the flag. **Never deploy a `test-timing` build** — for devnet/mainnet, run plain `anchor build` (the deployed program records its durations on-chain in `ProtocolConfig`, so a wrong build would be publicly visible).

This spins up a fresh `solana-test-validator`, deploys all six programs to it, runs everything in `tests/*.ts`, and tears the validator down when done. This is "tier 1" from ARCHITECTURE.md §6 — where ~90% of iteration should happen, free and unlimited.

To keep the validator running and poke at it manually instead of the one-shot `anchor test`:

```bash
solana-test-validator --reset
# in another terminal tab:
anchor deploy
```

### 3.4 Devnet (tier 2 — occasional, not for rapid iteration)

```bash
solana config set --url devnet
solana airdrop 2                 # devnet SOL is free; rate-limited
anchor deploy --provider.cluster devnet
```

---

## 4. Git and GitHub

### 4.1 Generating a GitHub Personal Access Token (PAT)

We need one of these for me to create the repo and push from this session, and you'll want one too for cloning/pushing from WSL if the repo is private.

1. github.com → your profile photo (top right) → **Settings**
2. Left sidebar, all the way down → **Developer settings**
3. **Personal access tokens** → **Fine-grained tokens** → **Generate new token**
4. **Repository access**: "Only select repositories" → pick `tao-protocol` (or "All repositories" only if it doesn't exist yet and you can't select it — switch to single-repo scope once it does)
5. **Permissions** → Repository permissions → set **Contents: Read and write** (that's the one that matters for cloning/pushing). Leave everything else at "No access" unless something specific comes up.
6. Set an **expiration** — 30 or 90 days is plenty; short-lived is the point.
7. Generate, copy the token (starts `github_pat_...`) — GitHub only shows it once.

**Housekeeping reminder from ARCHITECTURE.md §7:** a PAT from an earlier session was pasted into chat and is considered exposed. If it's still active, revoke it now: Developer settings → Personal access tokens → find it → Delete.

### 4.2 Typical push walkthrough (what I'll ask you to do after I hand you a token, or what you'd do yourself from WSL)

```bash
cd ~/tao-protocol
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
| Write/edit Rust source | ✅ | ✅ |
| `cargo check` / `cargo clippy` (type-check, lint) | ✅ | ✅ |
| `anchor build` (BPF build) | ✅ usually (toolchain from GitHub release archives, see ARCHITECTURE.md §6) | ✅ |
| `solana-test-validator` / `anchor test` | ✅ usually (manually started validator) | ✅ |
| `anchor deploy` (devnet/mainnet) | ❌ | ✅ |
| `git commit` / `git push` | ✅ (with a PAT) | ✅ |
| Simulation bot (`sim/`) | Can write the TS, can't run it against a live validator | ✅ |

So the rhythm on anything past "does the Rust type-check" is: I write and review the code here, you run `anchor build` / `anchor test` on WSL and tell me what happened (paste errors, I'll fix and hand back updated files or push a branch).
