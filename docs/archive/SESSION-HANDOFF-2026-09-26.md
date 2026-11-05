# Ziran Protocol — Session Handoff (2026-09-26 → start of step 4d)

Attach this file at the start of a fresh chat. It supersedes `docs/SESSION-HANDOFF-2026-09-23.md`.

This file covers three things:
1. **How to work with the dev.** This is the method that has worked through steps 2–4c. The dev asked for it to be kept exactly as it is.
2. **Where the project stands.** Steps 2, 3, 4a, 4b and 4c are complete and tested. Step 4d (governance) is next, and its first decisions are already laid out in §5 below.
3. **How the sandbox is set up and what has bitten us**, so nothing gets re-diagnosed from scratch.

`ARCHITECTURE.md` is the permanent source of truth. Every decision is recorded there with its date, in §1.1–§1.17. **Read §1.9–§1.17, §5 and §7 before proposing anything.** This file is about method and continuity; it isn't a spec.

**Naming:** the repo refers to the project owner only as **"dev"**. Don't write personal names into any file.

---

## 1. How to work (the dev asked for exactly this; don't drift from it)

**Who the dev is here:** the dev directs the build and doesn't read or write code. The dev brings the domain knowledge, the architecture calls and the judgment; Claude implements. The dev values directness, honest pushback and self-correction, and wants clarifying questions rather than assumptions.

**The rhythm for every piece of work:**

1. **Split big steps into small pieces.** Step 4 so far ran as 4a, 4b, 4c-i-a, 4c-i-b, FFF, 4c-ii-a and 4c-ii-b. Build, test, deliver and push each piece before starting the next.
2. **Before building a piece, lay out its design as lettered decisions**, each with a **"Recommended:"** option and a one-line reason. The dev replies "all recommended" or lists exceptions.
   - The lettering continues across the project. Step 4 has used P through VVV, so **the next new letter is WWW**.
   - Flag every **spec contradiction** between docs, and every place a Solana or Anchor constraint forces a choice the dev didn't make. Say it in plain words ("bends decision E") and offer the alternative.
   - Flag your own **judgment calls** and record them in `ARCHITECTURE.md` as "Claude's call".
   - When the dev's answer is ambiguous, ask one short clarifying question with options before building. This happened with HHH, where the dev picked (c): pay operators in proportion to the periods they were present.
   - When the dev proposes something better, adopt it and credit it in the docs.
   - If the dev skips a letter in a reply, say which one and how you're treating it. For example, WW was taken as recommended because it follows from PP (d) and QQ.
3. **Build and test in the cloud sandbox first** (setup in §3).
   - Pure logic goes into small functions with Rust unit tests at production values. Everything else gets integration tests on a local validator.
   - Run the full suite **3 times** and hand off only when it's stable.
   - When a test fails, say honestly whether the program or the test was wrong.
4. **Deliver each piece as a patch file** (via `SendUserFile`) plus exact copy-paste terminal blocks: apply, test (with expected results stated), then commit and push.
5. **Record the dev's decisions in `ARCHITECTURE.md`, dated, in the same patch.** Also update `README.md` "Status", and any whitepaper doc a change affects.
6. **Summarize in plain language:** what was built, what the tests *prove*, honest notes (test-side fixes versus program bugs, and limits), and the next piece's decisions.
7. **When you find a real problem, raise it with a recommendation and let the dev decide.** Two examples from 4c: the price impact of pairing, and the ZIRAN/USDC opening price, which led to decision FFF.
8. **Research outside dependencies from primary sources before building on them**, as was done for Pyth's account layout, program IDs and feed ID. State plainly what couldn't be verified.

**Terminal blocks for the dev** (WSL2/Ubuntu, repo at `~/ziran-protocol`):

```bash
cd ~/ziran-protocol
git pull
cp /mnt/c/Users/*/Downloads/<patch-name>.patch ~/ && git apply ~/<patch-name>.patch && echo "PATCH APPLIED"
cargo test -p ziran-amm -p ziran-mining -p ziran-keeper -p ziran-indexer -p ziran-treasury --lib 2>&1 | grep "test result"
anchor test -- --features test-timing 2>&1 | grep -v "anchor-debug" | tail -12
```

```bash
git add -A programs tests README.md ARCHITECTURE.md docs Anchor.toml Cargo.lock
git commit -m "<summary>" \
  -m "Co-Authored-By: <model trailer from this session's system reminder>" \
  -m "Claude-Session: <this session's URL from its system reminder>"
git push
```

Take the commit trailer lines from the new session's system reminder. Don't copy them from this file.

**Style:** short bold-led sections, "What's new" bullets, decision lists with **Recommended:**, and code blocks only for commands. Explain any jargon. Keep it concise and factual.

**Terminology the dev chose:**
- The 0.1 SOL is a **"blessing gift"**, never a "fee". People gift, and the protocol blesses the wallet.
- Protocol ZIRAN waiting to be paired is the **"ZIRAN waiting room"**. It is not a reserve.

---

## 2. Where things stand (repo `sehnsucht-pixel/ziran-protocol`)

**Head:** `de3a3e6` (4c-ii-a) plus the delivered **4c-ii-b patch** (`step4c-ii-b-stake-pause.patch`, which also carries this file). Check `git log -1` on sync. If 4c-ii-b isn't in yet, ask the dev before building anything on top.

**Tests after 4c-ii-b:**
- Unit tests: **16, 2, 7, 35, 16** for amm, indexer, keeper, mining and treasury.
- Integration: `anchor test -- --features test-timing` gives **31 passing** in about **7 minutes**.

**Commits in step 4, oldest first:**

```
9ad965f Add session handoff for step 4
5e0ef21 Step 4a: ziran-treasury - SOL/USDC reserves + ZIRAN waiting room; nothing can leave
40d3c4d Docs: AMM fee floor 0.10%; fair fee model; "blessing gift"; decisions attributed to "dev"
a4ff13a Step 4b: ziran-amm - two pools, fair fee model, min-out, time-weighted price, backing quote
a7be37e Step 4c-i-a: pending SOL in treasury, settlement-driven pairing into ZIRAN/SOL (zap), fee routing 50/40/10
2095e11 Step 4c-i-b: flash-fill USDC conversion checked against Pyth, ZIRAN/USDC pairing
f97bc52 FFF: ZIRAN/USDC opens anchored to ZIRAN/SOL time-weighted price x Pyth
de3a3e6 Step 4c-ii-a: daily operator payouts by heartbeat periods present, 20% runway
(4c-ii-b delivered as a patch: variable stake + 14-day grace; pause relayed to the AMM)
```

**What each program does now:**
- **`ziran-mining`** (complete since step 2; wired to the rest in step 4):
  - Blessing gifts and acceleration payments go to the treasury's **pending SOL**.
  - Each fully settled window **notifies the treasury** (`record_settlement`), which allows one pairing.
  - The keepers' 2/3 emergency pause is **relayed to the AMM**.
- **`ziran-keeper` / `ziran-indexer`:**
  - Registries, staking, unstaking and heartbeats as before. Test builds now use **8-second** heartbeat periods.
  - Slashed stake goes to the treasury's pending SOL.
  - The registries hold a **stake requirement** that only the treasury can set. Operators carry an **underfunded mark** (`check_stake`), cleared by `add_stake`.
- **`ziran-amm`:**
  - Two independent constant-product pools, ZIRAN/SOL (wrapped SOL) and ZIRAN/USDC.
  - A 0.30% fee, bounded 0.10–0.50%; only governance can change it (`set_fee`).
  - **Fair fee model:** outside LPs keep all the fees their liquidity earns. Of protocol-owned liquidity's fees, 40% is cashed out of the protocol's own LP position and routed 50/40/10 (treasury / indexers / keepers) in both tokens.
  - A **zap** pairs everything. Every swap and withdrawal has a minimum-out.
  - A time-weighted price accumulator, and a read-only `quote_backing`.
  - The **pause** stops swaps and new liquidity only, never withdrawals.
  - Only the treasury's authority can deposit protocol liquidity.
- **`ziran-treasury`:**
  - **Holdings:** SOL reserve (wrapped) and USDC reserve; pending SOL; the ZIRAN waiting room; keeper and indexer fee pools (SOL, USDC and ZIRAN each); the USDC-side queue.
  - **`pair_liquidity`:** once per settlement, pairs all pending SOL and all waiting ZIRAN, 60% into ZIRAN/SOL and 40% queued for USDC, behind a 5% price guard.
  - **Flash-fill USDC conversion:** `begin_usdc_conversion` → the keeper's Jupiter swap → `finish_usdc_conversion`, with at least 99% of Pyth's SOL/USD value required back. Pyth is read from its pinned sponsored account, fully verified, no older than 60 seconds, confidence within 1%.
  - **`pair_usdc_liquidity`:** opens ZIRAN/USDC at ZIRAN/SOL's time-weighted price × Pyth, then pairs once per conversion.
  - **Daily operator payouts:** `open_payout_day` → `roll_call` → `pay_operator` → `close_payout_day`. Each day pays 80% of the pool, weighted by periods present.
  - **`refresh_stake_requirements`:** daily, using Pyth's averaged price.
- **`ziran-governance`:** still a stub. **That's step 4d.**

**Open items and flags to keep in mind** (all in `ARCHITECTURE.md`):
- **Pairing moves the price hard early in Genesis.** The protocol receives far more ZIRAN than there is blessing SOL. The dev accepted this ("pair everything, no holding back"). Recorded in §1.14.
- **ZIRAN/USDC opening anchored to a time-weighted average** can lag the live price after sharp moves (§1.15).
- **Before mainnet:** test real Jupiter routes and the real Pyth account on devnet or a mainnet fork, and **confirm which program owns the Pyth account on mainnet**. The sandbox couldn't reach mainnet to check (§1.15, §7).
- **Eternal Journey burn share:** Tokenomics says 50% of ZIRAN fees burn; the dev recalls all of them. To settle in **4e**.
- **Eternal Journey switch (RR a):** after Genesis, the treasury's ZIRAN goes to the chapter burn vault instead of pairing. To build in **4e**.
- **Upgrade authority (X):** tiered, with the honest caveat that an immutable config only binds code that reads it (§1.12). To design in **4d-iii**.
- **Only unit-tested:** the grace-expiry refusal in the roll call, and the pairing price guard's refusal path.
- **Housekeeping:**
  - The dev pasted a read-only GitHub token in the previous chat. Remind the dev to **revoke it and make a fresh, short-lived one** (Contents: Read-only, this one repo only).
  - The §7 "old repo can be deleted" item still stands.

---

## 3. Sandbox setup (copy this; it works)

`release.anza.xyz` is blocked, but GitHub release downloads work. The Anchor download sometimes returns a short error body, so retry until `file anchor` reports an ELF binary.

```bash
S=<scratchpad dir>; mkdir -p $S/tools && cd $S/tools
curl -sSL -o anchor https://github.com/solana-foundation/anchor/releases/download/v0.32.1/anchor-0.32.1-x86_64-unknown-linux-gnu && chmod +x anchor
curl -sSL -o solana.tar.bz2 https://github.com/anza-xyz/agave/releases/download/v2.3.0/solana-release-x86_64-unknown-linux-gnu.tar.bz2 && tar xjf solana.tar.bz2
mkdir -p ~/.cache/solana/v1.56/platform-tools
curl -sSL https://github.com/anza-xyz/platform-tools/releases/download/v1.56/platform-tools-linux-x86_64.tar.bz2 | tar xj -C ~/.cache/solana/v1.56/platform-tools
export PATH=$S/tools:$S/tools/solana-release/bin:$PATH
mkdir -p ~/.config/solana && solana-keygen new --no-bip39-passphrase -s -o ~/.config/solana/id.json
```

**Cloning the private repo:** use the dev's fine-grained, read-only, single-repo token. Pass it only on the command line, never into the repo or git config:

```bash
H=$(printf 'x-access-token:%s' "$TOKEN" | base64 -w0)
git -c http.extraHeader="Authorization: Basic $H" clone -q https://github.com/sehnsucht-pixel/ziran-protocol.git tp
# later: git -c http.extraHeader="Authorization: Basic $H" fetch -q origin
```

Then run `npm install` and `anchor build -- --features test-timing`.

**Running tests in the sandbox:** `anchor test` can't start its own validator here, because its port check trips on the disabled IPv6. Use this script and run it by path. **Never** put `pkill -f solana-test-validator` inline in a Bash tool command: the pattern matches the tool's own command line and kills it.

```bash
#!/bin/bash
export PATH=$S/tools:$S/tools/solana-release/bin:$PATH
cd $S/tp
pkill -f solana-test-validator; sleep 2
ARGS=""; for p in ziran_mining ziran_keeper ziran_indexer ziran_treasury ziran_amm ziran_governance; do
  id=$(grep "^$p = " Anchor.toml | cut -d'"' -f2); ARGS="$ARGS --bpf-program $id target/deploy/$p.so"; done
rm -rf $S/ledger; nohup solana-test-validator --reset --quiet --ledger $S/ledger $ARGS \
  --account 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE tests/fixtures/pyth-sol-usd.json > $S/validator.log 2>&1 &
for i in $(seq 1 60); do solana slot -u localhost >/dev/null 2>&1 && break; sleep 1; done
anchor test --skip-local-validator --skip-build --skip-deploy 2>&1 | grep -v -E 'MODULE_TYPELESS|Reparsing|To eliminate|trace-warnings|punycode'
```

- The `--account` line loads the **Pyth SOL/USD fixture**. On the dev's machine, `Anchor.toml`'s `[[test.validator.account]]` does the same.
- The suite takes about **7 minutes**. The Bash tool times out at 10 minutes, so run **one suite per call**.
- To get 3 runs: start two in the background, `nohup bash -c "$S/runtests.sh > run2.log; $S/runtests.sh > run3.log" &`, then wait on each log in its own call. Don't touch the working tree while they run.

**Packaging a patch:**
1. Run `git add -N <new files>` so new files appear in the diff.
2. Run `git diff HEAD > $S/<name>.patch`.
3. Verify it in a worktree: `git worktree add $S/verify HEAD`, then `git apply`, then `cargo test` with `CARGO_TARGET_DIR=$S/tp/target`. Remove the worktree afterwards.
4. Send it with `SendUserFile`.

**Once the dev has pushed a patch:** run `git fetch`, then check that `origin/main` equals the previous head plus the delivered patch. Apply the patch in a worktree and diff that against `origin/main`. Then `git reset --mixed origin/main`, so the next patch is based on the dev's real commit.

---

## 4. Gotchas already solved (don't re-diagnose)

**Toolchain and builds**
- **Pinned versions:** `[workspace.metadata.solana] tools-version = "v1.56"`, Anchor CLI 0.32.1, and `anchor-lang`/`anchor-spl` 0.32.2 in the lockfile.
- **Every program needs `idl-build`**, and it must list the `idl-build` of each dependency program (for example `ziran-amm/idl-build`).
- **`anchor-spl` needs its default features**, because the generated code references `token_2022`. We use classic SPL Token only.
- **The anchor-syn IDL bug:** no expressions on `[u8; 64]` arguments inside `seeds`. Pass a precomputed 32-byte seed instead.
- **Seeds expressions that do work:** `if`-expressions and function calls in `seeds = [...]` (for example `role_pool_seed(role)`) compile and generate IDLs fine. So does `role.to_le_bytes().as_ref()`.
- **IDL name clashes:** two programs whose account types a third program reads can't share names.
- **Heap limit (32 KB):** never deserialize large lists.

**Program dependencies (no cycles)**
- The dependency chain: `ziran-mining` → `ziran-keeper`, `ziran-indexer`, `ziran-treasury`, `ziran-amm`; `ziran-treasury` → `ziran-amm`, `ziran-keeper`, `ziran-indexer`; `ziran-amm` → nothing of ours.
- A lower program never depends on a higher one. It hardcodes the higher program's ID and checks a PDA signer instead: `slasher` and `treasury_notifier` (mining), `amm_pauser` (mining → AMM), `authority` (treasury → AMM and registries), and `governance_authority` (governance → AMM, not built yet).

**Features and account setup**
- **`test-timing` must be forwarded to dependency crates whose constants you rely on.** For example, `ziran-treasury`'s `test-timing = ["ziran-keeper/test-timing", "ziran-indexer/test-timing"]`, so the treasury counts periods exactly as they do.
- **`init_if_needed`** needs `anchor-lang` with `features = ["init-if-needed"]` (mining and treasury have it).
- **Borrow checker with `ctx.accounts`:** take `let bump = ctx.bumps.x; let a = ctx.accounts;` before borrowing mutably.
- **SlotHashes, `find_outcome_slot`, and the `test-timing` feature** work as described in the old handoff. **Never deploy a test-timing build.**

**Wallets, keys and outside dependencies**
- **Wrapped SOL:** create the token account with lamports and `InitializeAccount3`; the amount is set automatically. Moving lamports into it later needs `SyncNative`.
- **Never commit key files**; `.gitignore` forbids it. For a test-only key, derive it in the test from a published phrase.
- **Pyth:** read `PriceUpdateV2` bytes directly (`ziran-treasury/src/pyth.rs`). Pyth's SDK crate only supports Anchor up to 0.31. The fixture generator is `tests/fixtures/make-pyth-fixture.cjs`.
- **Jupiter:** Jupiter itself warns that calling it from inside a program often fails on Solana's transaction size limit, so use flash-fill. The program never calls Jupiter; it checks the instruction list for its own finishing step.

**Test-side gotchas**
- **The TS client camel-cases IDL names** (`initializeOperatorPools`). Normalize before comparing.
- **`getTransaction(sig, "confirmed")`** can return `null` right after `.rpc()`, so poll.
- **Owner before address:** for a non-existent account, the owner check fires before the address check. Match on `"Constraint"`, not a specific constraint name.
- **Other test habits:** read balances at `"processed"`; retry "Blockhash not found"; the sandbox runs Node 22 as ES modules (use `import BN from "bn.js"` and `process.cwd()`); poll the chain clock rather than sleeping.
- **Test files run alphabetically and share one validator:** `ziran-mining.ts` → `ziran-operators.ts` → `ziran-pools.ts` → `ziran-treasury-payouts.ts`.
  - The mining test sets up the treasury, the AMM, the pools and both pairings.
  - The pools test gets ZIRAN by buying it, converts USDC and opens ZIRAN/USDC.
  - The payouts test lives through one test "day" (64 seconds) and one more for the stake refresh.

---

## 5. Step 4d: what the next session does first

1. Sync, confirm the head includes 4c-ii-b, and rebuild.
2. Read `ARCHITECTURE.md` §1.10 (governance and wind-down), §1.12 (upgrade authority, decision X and its caveat), §1.9 (governable bounds), and the governance, wind-down and terminal-state sections of the whitepapers.
3. **Proposed split (confirm with the dev):**
   - **4d-i:** voting power, parameter proposals, bounded execution.
   - **4d-ii:** the voluntary wind-down (60%) and the emergency wind-down (2/3 of keepers, including after a pause expires at 7 days); the terminal state (7 days for LP withdrawal, then protocol ZIRAN burned); burn-to-claim for a proportional share of SOL/USDC.
   - **4d-iii:** the upgrade process (genesis config, public patch, vote plus timelock), per X.
4. **4d-i decisions as laid out to the dev on 2026-09-26. Awaiting the dev's answer; don't build until it comes:**
   - **RRR. Voting power:** any blessed wallet, 1–4 by time since blessing (0–6 months, 6–12 months, 1–2 years, 2+ years), plus 1 if it mined in the last 30 days. Needs a "last mined" time on each blessing record, updated when one of its attempts reaches consensus. *Recommended: yes.*
   - **SSS. Proposals:** one bounded parameter change each, 7-day voting, simple majority of weighted votes, and a **5% quorum** of blessed wallets. The quorum is Claude's call; the docs set none. *Recommended: yes.*
   - **TTT. Execution:** a 2-day timelock, then a permissionless crank applies the change, signed by governance's `governance_authority` PDA. Rotation size becomes a stored setting instead of a mining constant. *Recommended: yes.*
   - **UUU. Votes:** one per wallet per proposal, final. *Recommended: yes.*
   - **VVV. A question for the dev:** is only the stake's **variable rate** governable, or the floor and cap too? *Recommended: only the rate, 0 to double today's rate (keepers 0–0.10%, indexers 0–0.20%).* The rest is clear: fee 0.10–0.50%, uptime 85–99% (keepers) and 90–99% (indexers), rotation 3–11.
5. **Decisions already made that step 4d must honour:**
   - No admin keys.
   - Governance changes only what's listed as governable, within its bounds.
   - The immutables in §1.10 never change.
   - The expired-pause handover (`pause_expired()` in mining, 7 days).
   - The AMM's `set_fee` already expects governance's `governance_authority` PDA.
