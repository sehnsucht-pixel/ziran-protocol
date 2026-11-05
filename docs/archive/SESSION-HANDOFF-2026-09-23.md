# Ziran Protocol — Session Handoff (2026-09-23 → start of step 4)

> **Superseded by `docs/SESSION-HANDOFF-2026-09-26.md`** (start of step 4d). Kept for the record.

Attach this file at the start of a fresh chat. It carries three things:
1. **How to work with the dev** — the method that made the 2026-09-22/23 session go well. The dev asked explicitly for it to be kept identically. Follow it exactly.
2. **Where the project stands**: steps 2 and 3 complete, tested and pushed.
3. **How the sandbox was set up and what bit us**, so nothing gets re-diagnosed from scratch.

`ARCHITECTURE.md` in the repo is the permanent source of truth for the protocol and records every decision with its date. This file covers method and continuity; it isn't a spec. Read `ARCHITECTURE.md` §1 (all of it), §5, §7 and `README.md` "Status" before proposing anything.

---

## 1. How to work (the dev asked for exactly this; don't drift from it)

**Who the dev is here:** he directs the build and doesn't read or write code. He brings the domain knowledge, the architecture calls and the judgment; Claude implements. He values directness, honest pushback and self-correction, and wants clarifying questions rather than assumptions.

**The rhythm for every piece of work:**

1. **Split big steps into small pieces.** For example, step 2 was 2a–2d and step 3 was 3a–3c. Each piece gets built, tested, delivered and pushed before the next begins.
2. **Before building each piece, lay out the design as lettered or numbered decisions**, each with a **"Recommended:"** option and a one-line reason. The dev replies "all recommended" or lists exceptions (e.g. "K: …, M: recommended"). Continue the lettering across a step: step 3 used A–O.
   - Flag every **spec contradiction** between the docs, and every place a Solana or Anchor constraint forces a choice he didn't make. When the cleanest build *bends* one of his decisions, say so in plain words ("bends decision E") and offer the alternative.
   - Flag your own **judgment calls** on things the spec doesn't cover, and record them as "Claude's call" in `ARCHITECTURE.md`.
   - When he proposes something better (he did in 3b, decision K, the keeper handover), say so, adopt it, and credit it to him in the docs.
3. **Build it in the cloud sandbox and test it there first** (setup in §3 below). Pure logic goes into small functions with Rust unit tests at *production* values. Everything else gets integration tests on a local validator. Run the full suite **at least 3 times** and only hand off when it's stable. If a test fails, work out whether the program or the test is wrong, and say which honestly.
4. **Deliver each piece as a patch file** (`SendUserFile`) plus exact copy-paste terminal blocks:
   - apply the patch;
   - run the unit tests and integration tests, **stating the expected results** (e.g. "three `test result: ok` lines (2, 6, 34), then **16 passing**");
   - commit and push, with the full commit command.
5. **Record his decisions in `ARCHITECTURE.md`, dated, in the same patch.** Also update `README.md` "Status", and the whitepaper docs if a number changes.
6. **Summarize in plain language:**
   - what was built;
   - what the tests *prove*;
   - honest notes on problems found, including test-side fixes that weren't program bugs;
   - what's next, with that piece's decisions laid out for him.
7. When you find a real problem, like the fact-rent cost or the backdating gap, **raise it with a recommendation and let him decide**. Don't fix it silently.

**Terminal blocks for the dev** (he's on WSL2/Ubuntu, repo at `~/ziran-protocol`):

```bash
cd ~/ziran-protocol
cp /mnt/c/Users/*/Downloads/<patch-name>.patch ~/ && git apply ~/<patch-name>.patch && echo "PATCH APPLIED"
cargo test -p ziran-mining -p ziran-keeper -p ziran-indexer --lib 2>&1 | grep "test result"
anchor test -- --features test-timing 2>&1 | grep -v "anchor-debug" | tail -12
```

```bash
git add -A programs tests README.md ARCHITECTURE.md docs   # plus Cargo.lock / Anchor.toml if changed
git commit -m "<summary>" \
  -m "Co-Authored-By: <model trailer from this session's system reminder>" \
  -m "Claude-Session: <this session's URL from its system reminder>"
git push
```

Use the commit trailer lines exactly as the new session's system reminder gives them. Don't copy them from this file.

**Style:** use the layout from this thread. Short bold-led sections, "What's new" bullets, decision lists with **Recommended:**, and code blocks only for commands. Avoid jargon without explanation. Keep it concise and factual.

---

## 2. Where things stand (repo `sehnsucht-pixel/ziran-protocol`, HEAD `153e5e6`)

**Tests:** `anchor test -- --features test-timing` gives **16 passing** (about 4 minutes). Unit tests: `ziran-mining` 34, `ziran-keeper` 6, `ziran-indexer` 2.

**Commits this session, oldest first:**

```
6c622f8 Switch test runner from yarn to npm; first anchor test run passes
56e9ad5 End-to-end win/loss test; resolve_outcome waits past target slot
683b33c Skipped target slots -> first produced slot; on-chain blessing check
db3aa8c Step 2a: window lifecycle (genesis countdown, open/close, meditation)
9445658 Step 2b: blessing economics (0.1 SOL, 82-chapter slots per window)
2f17aaa Step 2c: maturation formula + accelerate
aae39d8 Step 2d: ZIRAN SPL mint (100M cap), finalize_window, draw_lottery, distribute_reward
517636e close_fact (fact rent refunded after settlement)
b9810f8 Step 3a: ziran-keeper / ziran-indexer registries, staking, 7-day unstake
5c4676e Step 3b: rotation with handover, committee consensus, liveness fallback, heartbeats/uptime
00e747a Step 3c: slashing for double-reporting, emergency pause/resume
153e5e6 Decision O: first fact report before outcome slot; resolution delay 150 slots
```

**Built:**
- **`ziran-mining`: complete.** Genesis countdown, 3-hour windows and 12-hour meditations. Blessing: 0.1 SOL paid by the wallet itself, `82 − chapter` slots per window. Maturation and acceleration. Passive-mining facts decided by 2/3 of the on-duty keeper committee, with the outcome computed from SlotHashes (anti-grinding, including the no-backdating rule). The 9-decimal ZIRAN mint with the 100M cap enforced on-chain. Finalization, the lottery, automatic payouts and fact rent refunds. The emergency pause, and the slashing entry point.
- **`ziran-keeper` / `ziran-indexer`:**
  - registries with staking floors (0.5 and 1.0 SOL) and a 7-day unstake cooldown;
  - the keeper list, up to 1,000 keepers;
  - 7-keeper rotation drawn from a future slot hash, with the handover;
  - heartbeats and 7-day uptime, with fee eligibility at 90% (keepers) and 95% (indexers);
  - `slash`, callable only by `ziran-mining`.
- **`ziran-treasury`, `ziran-amm`, `ziran-governance`:** still stubs. That's step 4.

**Temporary stand-ins that step 4 must replace** (listed in `ARCHITECTURE.md` §7):
- The **`liquidity_vault` PDA** in `ziran-mining` holds all blessing, acceleration and slashed SOL. Nothing can withdraw from it. It should become direct deposit into `ziran-amm`'s pools.
- The **`treasury_ziran` token account** (authority `treasury_authority` PDA, never signed for) holds the treasury's 10% of ZIRAN plus unmatured remainders. It should move into `ziran-treasury`.
- Operator **fee payouts** (4% keepers, 16% indexers of AMM fees) aren't built. Eligibility tracking is ready (`is_fee_eligible`).
- The **variable part of operator stake** (a share of protocol assets) needs a SOL price from the AMM.
- **`pause_expired()`** (7 days) is ready for governance's wind-down to act on.

**Housekeeping to raise with the dev early:** the read-only GitHub token he created for this session was pasted in chat, so remind him to revoke it and make a fresh short-lived one for the new session. The §7 "old repo can be deleted" item still stands.

---

## 3. Sandbox setup (copy this; it works)

The cloud sandbox **can** run the full toolchain. `release.anza.xyz` is blocked, but GitHub release downloads work:

```bash
S=<scratchpad dir>; mkdir -p $S/tools && cd $S/tools
curl -sSL -o anchor https://github.com/solana-foundation/anchor/releases/download/v0.32.1/anchor-0.32.1-x86_64-unknown-linux-gnu && chmod +x anchor
curl -sSL -o solana.tar.bz2 https://github.com/anza-xyz/agave/releases/download/v2.3.0/solana-release-x86_64-unknown-linux-gnu.tar.bz2 && tar xjf solana.tar.bz2
mkdir -p ~/.cache/solana/v1.56/platform-tools
curl -sSL https://github.com/anza-xyz/platform-tools/releases/download/v1.56/platform-tools-linux-x86_64.tar.bz2 | tar xj -C ~/.cache/solana/v1.56/platform-tools
export PATH=$S/tools:$S/tools/solana-release/bin:$PATH
solana-keygen new --no-bip39-passphrase -s -o ~/.config/solana/id.json
```

**Cloning the private repo:** ask the dev for a fine-grained, read-only, single-repo token with a 7-day expiry. Pass it only on the command line, never into the repo or git config:

```bash
H=$(printf 'x-access-token:%s' "$TOKEN" | base64 -w0)
git -c http.extraHeader="Authorization: Basic $H" clone -q https://github.com/sehnsucht-pixel/ziran-protocol.git tp
# later: git -c http.extraHeader="Authorization: Basic $H" pull -q --ff-only
```

Then `npm install` and `anchor build -- --features test-timing`.

**Running tests in the sandbox:** `anchor test` can't start its own validator here, because its port check trips on the sandbox's disabled IPv6. Use a script like this (programs loaded at their `Anchor.toml` IDs):

```bash
#!/bin/bash
export PATH=$S/tools:$S/tools/solana-release/bin:$PATH
cd $S/tp
pkill -f solana-test-validator; sleep 2
ARGS=""; for p in ziran_mining ziran_keeper ziran_indexer ziran_treasury ziran_amm ziran_governance; do
  id=$(grep "^$p = " Anchor.toml | cut -d'"' -f2); ARGS="$ARGS --bpf-program $id target/deploy/$p.so"; done
rm -rf $S/ledger; nohup solana-test-validator --reset --quiet --ledger $S/ledger $ARGS \
  --account 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE tests/fixtures/pyth-sol-usd.json > $S/validator.log 2>&1 &   # Pyth fixture since 4c-i-b
for i in $(seq 1 60); do solana slot -u localhost >/dev/null 2>&1 && break; sleep 1; done
anchor test --skip-local-validator --skip-build --skip-deploy 2>&1 | grep -v -E 'MODULE_TYPELESS|Reparsing|To eliminate|trace-warnings|punycode'
```

Keep it in a file and run it by path. **Never** put `pkill -f solana-test-validator` inline in a Bash tool command: the pattern matches the tool's own command line and kills it (exit 144). The Bash tool times out at 10 minutes, so run the ~4-minute suite **once per call**.

**Packaging a patch:**
1. `git add -N <new files>` so new files appear in the diff.
2. `git diff HEAD > $S/<name>.patch`. Use `HEAD` so deletions made with `git rm` are included.
3. Verify it: `git worktree add $S/verify HEAD`, then `git apply` and `cargo test` there, then remove the worktree.
4. Send it with `SendUserFile`.

---

## 4. Gotchas already solved (don't re-diagnose)

- **Toolchain:** `[workspace.metadata.solana] tools-version = "v1.56"` is required (edition2024). Anchor CLI is 0.32.1 and the lockfile has `anchor-lang`/`anchor-spl` 0.32.2. Every program needs `idl-build = ["anchor-lang/idl-build", …]`.
- **`anchor-spl`** needs its **default features**, because Anchor's generated code references its `token_2022` module. ZIRAN still uses classic SPL Token only.
- **The anchor-syn IDL bug:** any expression on a `[u8; 64]` instruction argument inside `seeds = [...]` breaks the IDL build. Pass a precomputed `fact_seed: [u8; 32]` and verify it in the handler.
- **IDL name clashes:** two programs whose account types are read by a third can't share names. That's why the registries use `KeeperRegistry`/`IndexerRegistry` and `KeeperOperator`/`IndexerOperator`.
- **Heap limit (32 KB):** never deserialize big lists. `KeeperList` is a small header plus raw 32-byte entries, grown with `resize`.
- **SlotHashes:** at slot N it holds entries for slots below N only, and only *produced* slots, the last 512. Use `find_outcome_slot` (first produced slot at or after the target). Every future-hash draw (outcome, lottery, rotation) uses it and re-arms if the hash expires.
- **Cross-program calls:** `ziran-keeper` must not depend on `ziran-mining` (a cycle). It hardcodes `ZIRAN_MINING_ID` and checks a `slasher` PDA signer. `ziran-mining` depends on `ziran-keeper`/`ziran-indexer` with `features = ["cpi"]`.
- **`test-timing` feature:** it's in every program's `Cargo.toml` and shortens durations (60-second windows and so on). Tests fail on purpose without it. **Never deploy a test-timing build.** The durations and resolution delay are recorded in `ProtocolConfig`. `Anchor.toml` has `[test] startup_wait = 20000` because the validator starts slowly on WSL.
- **Tests:**
  - Read balances at `"processed"`, which is what `.rpc()` confirms at.
  - Retry "Blockhash not found" when funding in bursts.
  - The provider's SOL balance drifts about ±30 lamports on the local validator, so compare its changes approximately.
  - The sandbox runs Node 22 (test files load as ES modules), while the dev's machine runs Node 20. Use `import BN from "bn.js"`, `process.cwd()` rather than `__dirname`, and `const program: any`.
  - Timing-sensitive tests poll the chain's clock (`getBlockTime`) and slots rather than sleeping.

---

## 5. Step 4: what the next session should do first

1. Sync the repo and confirm HEAD is `153e5e6` or later.
2. Read `ARCHITECTURE.md` §1.4–1.10, §5 and §7, and these doc sections:
   - `docs/ZIRAN-Tokenomics-v2.md`: *AMM Fee Structure*, *Treasury Economics*, *Operator Economics*, *Burn Mechanics*, *Blessing Fund Flow*;
   - the governance and wind-down sections of `ZIRAN-Vision-Whitepaper-v2.md` and `ZIRAN-Technical-Architecture-v2.md`.
3. **Propose a split of step 4 into pieces**, then lay out the **first piece's decisions** in the lettered **Recommended:** format. Continue the lettering from P, since step 3 used A–O. A likely split, for the dev to confirm:
   - **4a `ziran-treasury`:** takes over the treasury ZIRAN and protocol SOL/USDC reserves; asset backing.
   - **4b `ziran-amm`:** dual ZIRAN/SOL and ZIRAN/USDC constant-product pools. Fee 0.30% default, governable between 0.10% and 0.50% (floor changed from 0.15% on 2026-09-24, see ARCHITECTURE.md §1.4). 60% to LPs, 40% to the protocol.
   - **4c wiring:** blessing, acceleration and slashed SOL go into the pools; the 60/40 SOL/USDC blessing split; operator fee payouts; the variable stake part.
   - **4d `ziran-governance`:** time-weighted voting, bounded governable parameters, voluntary wind-down (60%), and what happens after an expired pause.
   - **4e the Eternal Journey:** ceremonial mining, and chapter-transition burns (floor 10M).
4. Decisions already made that step 4 must honour (all in `ARCHITECTURE.md`):
   - **AMM fee floor 0.10%** (was 0.15% when this handoff was written; changed 2026-09-24, see ARCHITECTURE.md §1.4).
   - **Bootstrap liquidity only from blessing gifts and acceleration fees.**
   - **Converting SOL to USDC is fine.** dev: "the protocol is simply making a trade to fund itself."
   - **An immutable genesis config for the economic constants**, plus a tiered upgrade authority. This is from the roadmap chat; check `ARCHITECTURE.md` or ask if it's not recorded there.
   - **No admin keys.**
   - **Slashed SOL and unmatured ZIRAN go to the treasury.**
5. Open design issue to raise in 4c: the **40% ZIRAN/USDC share of blessing SOL** needs an actual SOL→USDC trade. Before the protocol's own ZIRAN/USDC pool has liquidity, that means an external market or a deferred conversion. The dev hasn't picked a mechanism yet.
