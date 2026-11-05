# Ziran Protocol — Session Handoff (2026-09-27 → after step 4, before step 5)

Attach this file at the start of a fresh chat. It supersedes `docs/SESSION-HANDOFF-2026-09-26.md`.

This file covers:
1. **How to work with the dev** — unchanged method; the dev asked for it to be kept exactly.
2. **Where the project stands** — steps 2, 3 and 4 (all six programs, including 4e, the Eternal Journey) are complete and tested on the sandbox and on the dev's machine. Next is step 5: the off-chain daemons and the simulation bot. Then the UI.
3. **Sandbox setup and what has bitten us.**

`ARCHITECTURE.md` is the permanent source of truth: every decision is recorded there with its date, in §1.1–§1.22. **Read §1.8, §1.10–§1.22, §5 and §7 before proposing anything.**

**Naming:** the repo refers to the project owner only as **"dev"**. Don't write personal names into any file.

---

## 1. How to work (the dev asked for exactly this; don't drift from it)

**Who the dev is here:** the dev directs the build and doesn't read or write code. The dev brings the domain knowledge, the architecture calls and the judgment; Claude implements. The dev values directness, honest pushback and self-correction, and wants clarifying questions rather than assumptions.

**The rhythm for every piece of work:**

1. **Split big steps into small pieces.** Step 4d ran as 4d-i-a, 4d-i-b, 4d-ii-a, 4d-ii-b, 4d-iii-a and 4d-iii-b. Build, test, deliver and push each piece before starting the next. (You may build the next piece on top of a delivered one while the dev tests it, but check `git fetch` before delivering it, and sync to the dev's commit.)
2. **Before building a piece, lay out its design as lettered decisions**, each with a **"Recommended:"** option and a one-line reason. The dev replies "all recommended" or lists exceptions.
   - The lettering continues across the project. Step 4 has used P through AAAAA, so **the next new letter is BBBBB**.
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
cargo test -p ziran-amm -p ziran-governance -p ziran-indexer -p ziran-keeper -p ziran-mining -p ziran-treasury --lib 2>&1 | grep "test result"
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

**Head:** the step 4e commit ("Step 4e: Eternal Journey … step 4 complete"), on top of `1451e3d` (4d-iii-b + 4d-iv). It includes the `Anchor.toml` fix `upgradeable = true` under `[test]` (see §3). Check `git log -3` on sync; if the 4e commit isn't there, ask the dev before building on anything. **Step 4 is complete: all six programs are built.**

**Tests at head:** unit `16, 16, 2, 7, 40, 25` (amm, governance, indexer, keeper, mining, treasury); integration **47 passing** in about **16 minutes**. Passed 3× in the sandbox and once on the dev's machine (2026-09-27).

**Step 4d in brief (details in §1.18–§1.21):**
- **Governance (§1.18):** blessed wallets propose one bounded setting change with a 2 SOL bond; time-weighted votes (1–4 by blessing age, +1 if mined in 30 days); 5% quorum, simple majority; 2-day timelock; a crank applies it through the owning program's governed setter.
- **Wind-down (§1.19):** by vote (60% of ALL eligible wallets, one wallet one vote), by 2/3 of keepers during a pause, or after a 14-day pause. Stops blessing, windows, pauses and proposals; the AMM stays paused; the open window settles; then the mint authority is retired.
- **Terminal state (§1.20):** 7 days after a wind-down, the protocol's LP comes out, the treasury is swept (SOL → pending SOL, USDC → USDC reserve, protocol ZIRAN burned), claims open, and `burn_to_claim` pays amount ÷ supply of each vault in kind.
- **Upgrades (§1.21):** a genesis record of the fixed economics and the text's SHA-256; governance holds every upgrade key; upgrades pin a governance-owned buffer and need 2/3 + 10%; a 12-month emergency lane (only while paused; 2-day vote + 1-day timelock); a freeze removes all keys for good.

**Decided 2026-09-27 (TTTT–VVVV, all as recommended; built in 4d-iv except VVVV):** code changes stay possible during a wind-down; normal upgrades and the freeze need at least 100 voters (the emergency lane is exempt); the Eternal Journey burns **50%** of ZIRAN fees at each chapter's end, 50% back to liquidity. 4e's decisions WWWW–AAAAA are in §1.22. **The next new letter is BBBBB.**

**Next build steps:**
1. **Step 4 is done** (4e built as §1.22). A good next session starts step 5.
2. **Step 5 — daemons and the simulation bot**, on the dev's **Athena** tower (Ubuntu 24.04, Ryzen 7 7700X, 64 GB, dual RTX 3090s, 6 TB): keepers/indexers that watch the chain, submit facts, heartbeat and crank everything; plus keeper software that **auto-signals a pause on impossible states**. The 3090s could give simulated users individual behaviour via a local model (optional).
3. **Step 6 — UI:** the old `ziran-ui.jsx` is the layout reference only; the look changes, in the spirit of the dev's token design. The **81 chapter pages** (`tao_chapter_N.html`, self-contained, generated by Claude in 2025 from the dev's design) go with the UI. Chapters 1–2 were verified character-for-character against `data/chapters.json`; check all 81 when the dev uploads them (an older package was built from a 5,205-character text). The character mapping is already in the repo.
4. **Before mainnet:** a long devnet run with production timing on Athena; mainnet-fork tests of Jupiter and Pyth (confirm the Pyth account's owner); an outside audit (recommended); the launch checklist in §7 (hand upgrade keys to governance's PDA; generous `--max-len`).

**Housekeeping:** the dev pastes a short-lived, read-only GitHub token at the start of a chat so Claude can clone the private repo. Use it only on the command line (clone/fetch), never in files or git config; reset the remote to the plain URL after cloning. Remind the dev to **revoke it** when the chat ends. Claude never commits or pushes: the dev pushes from his own machine.

**Starting step 5 — what the first decisions (BBBBB onward) will need to settle.** These are open questions, not decisions yet; research and lay them out with **Recommended:** options:
- **Language and layout:** TypeScript (reuses the Anchor client and IDLs from `target/types`) versus Python or Rust; one repo folder per daemon or one package.
- **What each daemon does:** keeper (open/close/finalize windows, draw rotation, heartbeat, crank governance and treasury), indexer (submit facts), and the auto-pause watcher that signals a pause on impossible states. Which checks count as "impossible" is a design decision for the dev.
- **Running on Athena:** systemd services versus Docker; logs; restart policy; where keeper keypairs live and how they're protected.
- **Which chain:** a local validator on Athena with `test-timing` for fast loops, then devnet with production timing.
- **Simulation bot:** how many simulated wallets, what behaviours (bless, mine, trade, propose, vote, attack patterns), randomness with a recorded seed so failures replay; the local model on the 3090s is optional.
- **What "passing" means** for a long run: invariants checked continuously (supply, vault balances, window settlement) and a report.

---

## 3. Sandbox setup (changes since the last handoff)

Everything in the previous handoff's §3 still applies, with these changes:
- **The test validator loads programs as upgradeable**, with the provider wallet as upgrade authority (the governance tests hand the keys to governance's PDA, as at launch). In the run script, replace `--bpf-program $id $so` with:
  ```bash
  AUTH=$(solana-keygen pubkey ~/.config/solana/id.json)
  ... --upgradeable-program $id target/deploy/$p.so $AUTH
  ```
  On the dev's machine, `anchor test` does the same because `Anchor.toml` sets `upgradeable = true` under `[test]`. Without that line, Anchor loads the programs with `--bpf-program`, and the code-change test fails with "Incorrect upgrade authority provided" (found 2026-09-27 on the dev's machine; the sandbox script had hidden it).
- **The suite takes about 16 minutes**, longer than the Bash tool's 10-minute limit. Always run it in the background (`nohup ... &`) and poll the log in separate calls. The log stays empty until the end (grep buffers it).
- **Never edit `tests/` or rebuild while a run is going:** a later run in a chain picks up the half-edited files. This happened once in 4d-iii-a; that run didn't count.
- **Never run `cargo fmt`:** the repo isn't rustfmt-formatted, and it rewrites whole files into a noisy diff.
- **`pkill -f` self-kill:** never put a `pkill -f <pattern>` in a command whose own text contains the pattern. That includes chained `bash -c "..."` strings. Use a script file and `pgrep`/`kill` by pid.

## 4. New gotchas (don't re-diagnose)

- **Test files and shared state:** governance tests live in `tests/ziran-voting.ts`, which runs last and gets its wallets and helpers from `ziran-mining.ts` through `globalThis.ziranMining` (set in that file's `after` hook). Add to that object when a later test needs more.
- **Proposal ids are sequential:** `create_proposal` requires the next id, and failed attempts don't consume one. Keep the ids in `ziran-voting.ts` in order when adding tests.
- **Instruction-list guard:** `ziran-mining.ts` asserts ziran-treasury's full instruction list. Adding a treasury instruction means updating that list, on purpose.
- **Remaining accounts:** governance's wind-down, upgrade and freeze paths pass extra accounts as remaining accounts; each instruction's doc comment lists them in order.
- **Loader CPI works for `Upgrade`, `SetAuthority` and `Close`** from a program, including governance upgrading **itself** (tested).
- **Paying claims in plain SOL:** the treasury closes wrapped-SOL token accounts into pending SOL (a system account PDA); `burn_to_claim` pays from it with a PDA-signed system transfer.
