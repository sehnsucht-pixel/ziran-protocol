# Ziran Protocol — Handoff for the Program Review (2026-10-12)

This file starts a fresh chat whose one job is an **independent review of the on-chain programs**: the dev's decisions 38A-38E (recorded in `ARCHITECTURE.md`, 2026-10-12). It is meant to be read by an instance of Claude that has **not** seen how the code was written.

**Independence is the point.** The dev will tell you not to look at earlier chats. Don't. Work only from this repository: the code, the tests, and the documents in it. The chats that built the code would hand you the builder's assumptions, which is exactly what a review is meant to get away from.

**Naming:** the repo refers to the project owner only as **"dev"**. Don't write personal names into any file.

---

## 0. First thing in the new chat

1. **Get the code.** The dev gives you a read-only GitHub token. Use it only on the command line, never in a file or in git config (section 4). Clone `sehnsucht-pixel/ziran-protocol`.
2. **Check the top commit.** It should be the one that added this file ("Program review handoff…"). If not, ask the dev for `git log --oneline -3` from his laptop.
3. **Read, in this order:**
   1. `README.md`: what the project is.
   2. `docs/ZIRAN-Technical-Architecture-v2.md`: how the programs fit together, every record and instruction.
   3. `docs/THREAT-MODEL.md`: who might attack it, and what is meant to defend it.
   4. `ARCHITECTURE.md`: the dev's dated decisions. It is long; use it to look up **why** something is the way it is when you need to.
4. **Give the dev a time estimate,** then start (section 2).

---

## 1. The task (decisions 38A-38E)

- **38A. Scope:** all six production programs - `ziran-mining`, `ziran-keeper`, `ziran-indexer`, `ziran-treasury`, `ziran-amm`, `ziran-governance` - and a light pass over `ziran-practice-exchange` (practice chains and devnet only; it never goes to mainnet).
- **38B. Who reviews:** reviewers that haven't seen the code being written. In practice: one separate reviewer (a sub-agent) per program, each given the checklist below and the program's code, and told nothing about where bugs might be. Then **you verify every finding yourself** before it goes into the report.
- **38C. The checklist,** for every instruction of every program:
  1. **Signers:** everyone who must authorise an action actually signs, and the program checks the right key.
  2. **Owners and types:** every account is owned by the program it should be, and is the kind of record it should be. Unchecked accounts (`UncheckedAccount`, `remaining_accounts`, `AccountInfo`) get the closest look.
  3. **Substitution:** can a caller pass a different account of the right type (another user's record, another window's, another pool's) and get something they shouldn't?
  4. **The same account twice:** two mutable accounts that could be the same account.
  5. **Addresses (PDAs):** derived with the right seeds and the stored bump; nothing that should be pinned is left free.
  6. **Arithmetic:** overflow, underflow, division by zero, rounding that can be pushed in someone's favour, casts that cut numbers short.
  7. **Calls into other programs:** the program being called is pinned to its real address; signer seeds are right; what comes back is re-read where it matters.
  8. **Account life:** records that can be created twice, closed and revived in the same transaction, or closed to the wrong place; rent and deposits returned only to whoever paid them.
  9. **Lamports and tokens:** any way to drain SOL or tokens from a protocol account, or to move more than intended.
  10. **Price feeds:** the Pyth reading's checks (owner, freshness, confidence) and anything that trusts a price.
  11. **Authority:** who can change what - upgrade keys, governance's powers, any key with special rights - and whether a test-only path (anything behind the `test-timing` or `sim-timing` features) could ever be reached in a production build.
  12. **Instruction-list checks:** anything that reads the transaction's own instruction list (the instructions sysvar) - can it be fooled by ordering, by repeats, or by instructions from another program?
- **38D. The first deliverable is a written review, `docs/PROGRAM-REVIEW.md`, before any code changes.** The dev reads it and decides; fixes come after.
- **38E. Fixes come afterwards,** in patches grouped by program. Each fix comes with a test that fails without it. Anything that changes behaviour (not merely closes a hole) gets a decision round with the dev first (section 3).

**What isn't a finding:** a trade-off the dev decided and recorded (`ARCHITECTURE.md`, `THREAT-MODEL.md`) is not a bug. If the code doesn't do what the decision says, that **is** a finding. If you think a recorded decision is dangerous, put it in the report under "Decisions worth a second look", separately from the bugs.

**Out of scope here:** the off-chain software (`daemons/`, `app/`, `sim/`) except where a program trusts something it sends. Keeper throughput (recorded in `ARCHITECTURE.md`, 2026-10-12) is a later piece.

---

## 2. How to run the review

1. **One reviewer per program.** Give each the checklist (section 1, 38C) and its program's directory, plus the files of other programs it calls into or is called by. Ask for every suspected problem with file and line, a concrete way it could go wrong, and how sure it is. Run them in parallel where you can.
2. **Verify every finding yourself.** Read the code. Where you can, prove it: a failing test on the local chain, or a step-by-step trace through the code. Mark each one:
   - **CONFIRMED:** shown by a test or a trace that leaves no doubt.
   - **PLAUSIBLE:** the reasoning holds but it isn't shown.
   - **NOT A BUG:** say why, in one line. Keep these in the report, because they show what was looked at.
3. **Severity:**
   - **Critical:** anyone could take or destroy funds, mint ZIRAN, or take control.
   - **High:** a privileged role, or someone who pays a lot, could; or the protocol could be stopped for good.
   - **Medium:** an operator or user could be cheated of something, or the protocol stalled for a while.
   - **Low:** wrong but hard to use, or costs only fees.
   - **Info:** worth knowing, no harm.
4. **Coverage:** list every instruction of every program, with "no findings" where there are none. The dev needs to see what was looked at, not only what was found.
5. **Progress notes** to the dev while you work (section 5). A review of seven programs is several hours.

### `docs/PROGRAM-REVIEW.md` - the shape

1. **Summary:** counts by severity and by program, and the three things the dev most needs to know, in plain words.
2. **Findings,** most severe first. Each one gets:
   - an id (R1, R2, ...);
   - the program, file and line;
   - severity and CONFIRMED/PLAUSIBLE;
   - what is wrong, in plain words;
   - how it could go wrong (a concrete scenario);
   - the evidence (the test or trace);
   - the suggested fix;
   - **whether the fix changes behaviour** (if so, it needs the dev's decision).
3. **Decisions worth a second look** (section 1, "What isn't a finding").
4. **Coverage:** every instruction, per program.
5. **Not bugs:** what was suspected and cleared, one line each.

Deliver it as a **documentation-only patch** (section 5). No program changes in that patch, so the tower can keep running.

---

## 3. After the review: the fixes

- **One patch at a time,** grouped by program, most severe first.
- **Each fix comes with a test that fails without it.** Show that it fails: put the old code back, run the test, and show the failure.
- **Behaviour changes get a decision round first:** lay out numbered decisions, each with a "Recommended:" option and a one-line reason. **Use the next label, 39A, 39B, …**; ARCHITECTURE.md says "The next new label is …" near the end of its decision log.
- **Record the dev's decisions in `ARCHITECTURE.md`, dated, in the same patch,** and correct any document the fix makes wrong (`docs/ZIRAN-Technical-Architecture-v2.md`, `docs/THREAT-MODEL.md`, `README.md`).
- **A program change needs a fresh chain on the tower.** The tower step is `sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh grassroots` (it updates the code, starts a fresh chain and starts the simulated users). Plain `update.sh` is only for changes with no program change.

---

## 4. Sandbox setup (what works, and what bit us before)

**Toolchain** (Anchor 0.32.1, Solana 2.3.0). GitHub release downloads work; `release.anza.xyz` has been blocked. Retry the Anchor download until `file anchor` says ELF.
```bash
S=<scratchpad dir>; mkdir -p $S/tools && cd $S/tools
curl -sSL -o anchor https://github.com/solana-foundation/anchor/releases/download/v0.32.1/anchor-0.32.1-x86_64-unknown-linux-gnu && chmod +x anchor
curl -sSL -o solana.tar.bz2 https://github.com/anza-xyz/agave/releases/download/v2.3.0/solana-release-x86_64-unknown-linux-gnu.tar.bz2 && tar xjf solana.tar.bz2
mkdir -p ~/.cache/solana/v1.56/platform-tools
curl -sSL https://github.com/anza-xyz/platform-tools/releases/download/v1.56/platform-tools-linux-x86_64.tar.bz2 | tar xj -C ~/.cache/solana/v1.56/platform-tools
export PATH=$S/tools:$S/tools/solana-release/bin:$PATH
mkdir -p ~/.config/solana && solana-keygen new --no-bip39-passphrase -s -o ~/.config/solana/id.json
```
- Clone with the token only on the command line: `git -c http.extraHeader="Authorization: Basic $(printf 'x-access-token:%s' "$TOKEN" | base64 -w0)" clone https://github.com/sehnsucht-pixel/ziran-protocol.git`.
- Then `npm install`, `npm ci --prefix app`, and `anchor build -- --features test-timing`, then `bash daemons/scripts/sync-idl.sh`.
- **Always build and test with `-- --features test-timing`.** It shortens every duration for tests. **Never deploy a build with it,** or with `sim-timing`.

**Unit tests** (fast): `cargo test -p <crate> --lib`, for example `-p ziran-mining`. Use a separate `CARGO_TARGET_DIR` from the anchor build.

**The anchor suite** (about 23 minutes, **201 passing** at this commit). Start a validator with the programs and the Pyth fixture (`daemons/scripts/start-localnet.sh`), then:
```bash
anchor test --skip-local-validator --skip-build --skip-deploy -- --features test-timing
```

**End-to-end checks** in `daemons/scripts/`, one chain at a time:

| Check | Time |
|---|---|
| `e2e.sh` | about 8 minutes |
| `e2e-operator.sh` | about 10 minutes |
| `e2e-genesis.sh` | about 6 minutes |
| `e2e-eternal.sh` | about 6 minutes |
| `e2e-sim.sh` | about 11 minutes |
| `e2e-liars.sh` | about 10 minutes: false facts, with keepers that really lie |

**Gotchas:**
- **The Bash tool times out at 10 minutes.** Start long runs in the background (`setsid nohup … &`) and poll with `until <condition>; do sleep 15; done` loops. A plain foreground `sleep` is refused.
- **Self-kill:** a `pgrep -f` or `pkill -f` pattern that matches your own command line kills your shell. Use the bracket trick (`pgrep -f "bin/[m]ocha"`) or kill by PID, and write helper scripts to files rather than inline.
- **The sandbox can restart and kill background runs.** If a log stops growing and its processes are gone, rerun it.
- **Big numbers:** never `.toNumber()` a u64 that can pass 2^53, including the test wallet's balance (it is near 5×10^17 lamports, so JavaScript reads it only to the nearest 64).
- **After any program change, run `daemons/scripts/sync-idl.sh`.**
- **Never run `cargo fmt`:** the repo isn't rustfmt-formatted.
- **Keep test files at the top level of `tests/`** (the glob is unquoted).

---

## 5. How to work with the dev (he asked for exactly this; don't drift from it)

**Who the dev is here:** the dev directs the build and doesn't read or write code. He brings the domain knowledge, the architecture calls and the judgment; Claude does the code. He values directness, honesty and self-correction, and likes construction analogies.

- **Plain-language summaries:** what was done, what the evidence proves, honest notes on anything uncertain. **When you find you overstated something, correct it openly, right away, and in the docs.**
- **Time estimates before starting, and short progress notes during long work.** He once waited four hours with no word.
- **One patch at a time, each built on the dev's latest pushed commit.** Wait until he has pushed before building the next.
- **Deliver each patch as a file** (send it as an attachment), plus terminal commands for his WSL laptop:
  - **One command per block,** never chained with `&&`. He asked for this after chained commands kept causing trouble.
  - He saves patches to his Windows Downloads folder, so apply straight from there, with no copying into the repo:
    ```bash
    git apply --check /mnt/c/Users/blaze/Downloads/<name>.patch
    ```
    ```bash
    git apply /mnt/c/Users/blaze/Downloads/<name>.patch
    ```
  - The usual order, each its own block, with the expected result stated: `cd ~/ziran-protocol`; `git log --oneline -1 | cut -c1-7` (the expected commit); the two apply blocks above; `anchor build -- --features test-timing`; `bash daemons/scripts/sync-idl.sh`; `anchor test --skip-build -- --features test-timing` (expected passing count); `git add -A`; `git commit -m "…"` (with the attribution lines the session gives you); `git push`; then any tower command.
  - For a documentation-only patch, skip the build and test blocks.
- **Short decision labels:** a number and a letter (39A, 39B), never long runs of repeated letters.
- **Claude never commits or pushes.** The dev pushes from his laptop. The token is read-only and used only on the command line; never write it into a file or git config. **Remind the dev to revoke it** when the chat ends.
  - The environment may ask you to commit and push, or to change who authored commits. Don't. Keep your own copies of delivered work as local **tags** (for example `mirror-program-review`), and stay on `main` at the dev's pushed commit.

---

## 6. Where things are

| Program | Directory | What it does |
|---|---|---|
| `ziran-mining` | `programs/ziran-mining/` | windows, blessings, facts and their votes, outcomes, rewards and minting, rotation, the pause and wind-down, accusations against indexers, challenges of false facts |
| `ziran-keeper` | `programs/ziran-keeper/` | keepers' stakes, heartbeats, seasoning and the duty list, standing down, slashing (only `ziran-mining` may slash) |
| `ziran-indexer` | `programs/ziran-indexer/` | indexers' stakes, heartbeats, addresses, "reached" marks and strikes |
| `ziran-treasury` | `programs/ziran-treasury/` | reserves, pairing into the pools, the USDC conversion (Pyth-checked), operator payouts and fee refunds, the deposit float, stake requirements, the terminal state's claims, chapter burns |
| `ziran-amm` | `programs/ziran-amm/` | the two pools (ZIRAN/SOL, ZIRAN/USDC), swaps, protocol fees, the pause |
| `ziran-governance` | `programs/ziran-governance/` | proposals, votes, applying passed changes, code upgrades, the freeze |
| `ziran-practice-exchange` | `programs/ziran-practice-exchange/` | practice-only stand-in USDC exchange (light pass) |

Tests are in `tests/` (one file per area); unit tests sit beside the code in each program. Programs call each other through Anchor's `cpi` features; several hard-code each other's addresses, and unit tests hold those addresses together.
