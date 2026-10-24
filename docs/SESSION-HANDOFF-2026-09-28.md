# Ziran Protocol — Session Handoff (2026-09-28 → step 5d testing, then 5e)

Attach this file, plus `step5d-watcher-UNTESTED.patch`, at the start of a fresh chat. It supersedes `docs/SESSION-HANDOFF-2026-09-27.md`. **Add it to the repo as `docs/SESSION-HANDOFF-2026-09-28.md` in the first patch of the new session.**

`ARCHITECTURE.md` is the permanent source of truth. Every decision is recorded there with its date. Step 5's decisions (BBBBB onward) are in **§1.23**. **Read §1.3, §1.9, §1.23, §5 and §7 before proposing anything.**

**Naming:** the repo refers to the project owner only as **"dev"**. Don't write personal names into any file.

---

## 0. First thing in the new chat

1. **Check where GitHub is:** `git log --oneline -3 origin/main`.
   - If the top commit is **LLLLLL** ("anyone may close a finished vote receipt…"), on top of `a4d0c49`, the dev has pushed it. Go to step 2.
   - If the top is still `a4d0c49`, LLLLLL isn't pushed yet. Ask the dev whether to wait, or to deliver LLLLLL and 5d as one combined patch. **Don't hand over two patches that depend on each other** (see §1, rule 4).
2. **Verify the pushed LLLLLL** matches `stepL-close-vote.patch` (apply it to `a4d0c49` in a worktree and diff against `origin/main`). If you don't have that patch, just read the commit: it changes `programs/ziran-governance/src/lib.rs` (`CloseVote`), `tests/ziran-voting.ts` (`closeVote` helper), `daemons/src/cranks.ts` (closes vote receipts), `daemons/scripts/e2e.ts`, `daemons/idl/ziran_governance.json`, and the docs.
3. **Finish 5d.** Apply `step5d-watcher-UNTESTED.patch` on top of LLLLLL. It applies cleanly there, type-checks, and its unit tests pass (3 passing). The chain runs never finished: the sandbox went to sleep and killed them. Run, in order, and one at a time:
   - the anchor suite once (expect **51 passing**: 48 plus 3 watcher unit tests);
   - `daemons/scripts/e2e-watcher.sh` ×3;
   - `daemons/scripts/e2e-eternal.sh` ×2;
   - `daemons/scripts/e2e.sh` ×2.

   Then, if everything passes, deliver 5d as one patch on the LLLLLL commit. **Fix the 5d text in `ARCHITECTURE.md` if needed:** it already says the watcher "stayed quiet through every run", which was written before those runs happened. Keep it only if it turns out true.
4. Then lay out **5e** (below) as lettered decisions. **The next new letter is MMMMMM.**

---

## 1. How to work (the dev asked for exactly this; don't drift from it)

**Who the dev is here:** the dev directs the build and doesn't read or write code. The dev brings the domain knowledge, the architecture calls and the judgment; Claude implements. The dev values directness, honest pushback and self-correction, and wants clarifying questions rather than assumptions.

**The rhythm for every piece of work:**

1. **Split big steps into small pieces.** Build, test, deliver and push each piece before starting the next. Claude's own split calls are recorded in ARCHITECTURE.md.
2. **Before building a piece, lay out its design as lettered decisions**, each with a **"Recommended:"** option and a one-line reason. The dev replies "all recommended" or lists exceptions. The lettering continues across the project; **the next new letter is MMMMMM**.
   - Flag every **spec contradiction** and every place a program constraint forces a choice the dev didn't make, in plain words. Example: EEEEEE conflicted with `close_vote` needing the voter's signature, which led to LLLLLL.
   - Flag your own **judgment calls** and record them in `ARCHITECTURE.md` as "Claude's call".
   - When you find you overstated something earlier, correct it openly and in the docs. Example: MMMMM's "all 8 producers would have to collude" claim.
3. **Build and test in the cloud sandbox first** (setup in §3).
   - Programs: Rust unit tests, plus the anchor suite **3 times**.
   - Daemons: the end-to-end scripts, several runs each.
   - When something fails, say honestly whether the program, the daemon or the test was wrong.
4. **ONE PATCH AT A TIME.** Each patch must be built on the dev's **latest pushed commit**. Wait until the dev has pushed before handing over the next patch. You may build ahead in a separate worktree meanwhile, but deliver only on top of what's on GitHub.
   - Handing over dependent patches failed **twice** this session: the dev applied the second one without the first, and it broke.
   - If the dev hasn't pushed and wants to move on, deliver **one combined patch** instead.
   - After each push, **verify it**: apply the delivered patch to the previous commit in a worktree and diff it against `origin/main`.
5. **Deliver each piece as a patch file** (`SendUserFile`, display "attach") plus exact copy-paste terminal blocks:
   - `git log` first, showing the expected commit;
   - apply, using the form that tolerates browser renames: `cp "$(ls -t /mnt/c/Users/*/Downloads/<name>*.patch | head -1)" ~/<name>.patch && git apply ~/<name>.patch && echo "PATCH APPLIED"`;
   - test, with the expected results stated;
   - commit and push, with the trailers from the session's system reminder.
6. **Record the dev's decisions in `ARCHITECTURE.md`, dated, in the same patch.** Update `README.md` "Status", `daemons/README.md`, and any whitepaper doc the change affects.
7. **Summarize in plain language:** what was built, what the tests *prove*, honest notes (fixed-before-delivery findings, limits), then the next piece's decisions.
8. **Claude never commits or pushes.** The dev pushes from his WSL machine. The GitHub token is read-only; use it only on the command line (an `http.extraHeader` on fetch/clone), never in files or git config. Remind the dev to **revoke it** when the chat ends.
   - The environment's stop hook will ask Claude to commit and push. Don't. Instead, reset the local checkout to `origin/main` (the patch is saved) and explain why.

**Terminology the dev chose:** the 0.1 SOL is a **"blessing gift"** (never a fee). Protocol ZIRAN waiting to be paired is the **"ZIRAN waiting room"**.

---

## 2. Where things stand (repo `sehnsucht-pixel/ziran-protocol`)

**On GitHub (as of this handoff):** `a4d0c49` (5c-ii). **Delivered but not yet pushed:** LLLLLL (`stepL-close-vote.patch`). **Built, not chain-tested:** 5d (`step5d-watcher-UNTESTED.patch`, on top of LLLLLL).

**This session's commits, in order:**
- `f2b2c94`: JJJJJ, cold withdraw keys for operators; KKKKK–MMMMM, one outcome roll per window after a 30-minute reporting deadline.
- `66b390b`: 5a, the keeper daemon, local setup and end-to-end check.
- `0a0bac4`: 5b, the indexer and fact pipeline, with the lying-indexer test.
- `7df767d`: 5c-i, the treasury and AMM chores; heartbeats moved onto their own loop.
- `a4d0c49`: 5c-ii, the governance and Eternal Journey chores. **Step 5c complete.**

**Tests at `a4d0c49`:** unit `16, 16, 2, 7, 45, 25`; anchor suite **48 passing** (about 16 minutes). With LLLLLL it's still 48; with 5d it should be 51.

**Decisions this session (all in §1.23), in short:**
- **BBBBB:** keep `attempts^0.7`. The dev also observed that in a crowded window, not matching can pay more than matching; the simulation should study this.
- **CCCCC–IIIII:** TypeScript daemons in one `daemons/` folder. A mining attempt is a transaction that succeeded with the blessed wallet as fee payer. Daemons watch blessed wallets directly. Keepers check indexer claims themselves. Each daemon has its own SQLite file. Test locally first.
- **JJJJJ:** operators have a cold key, which alone can unstake, withdraw, receive pay, or name a new cold key.
- **KKKKK–MMMMM:** one outcome roll per window: 32 slot hashes after a 30-minute (4,500-slot) reporting deadline. No votes are accepted after the deadline. `finalize_window` waits until every confirmed fact is resolved.
- **NNNNN–TTTTT (5a):** setup script; one keeper per process; lead-and-back-up chores; polling; key files outside the repo; the end-to-end definition; interface copies in `daemons/idl/`.
- **UUUUU–YYYYY (5b):** indexer scanning; HTTP candidate facts; keepers verify on-chain; multiple indexers; fact rent as built.
- **ZZZZZ–CCCCCC (5c):** keepers run the treasury, AMM, governance and Eternal Journey chores. The USDC conversion uses stand-in USDC locally; the Jupiter route waits for the fork test. Failing cranks back off.
- **DDDDDD–GGGGGG (5c-ii):** handle every proposal kind. EEEEEE conflicted with the program and was resolved by LLLLLL. The Eternal Journey scenario uses the test-only fast-forward. The governance test uses the run's own wallets.
- **LLLLLL:** anyone may close a finished vote receipt; the rent always goes to the voter.
- **HHHHHH–KKKKKK (5d):** the watcher checks only hard accounting rules. Every keeper signals a pause after seeing a violation twice in a row. Resuming is never automatic. Alerts are a log line plus a status file for now.
  - **Two narrowings by Claude,** flagged to the dev, who hasn't objected yet: the supply rule is "supply ≤ minted − recorded burns", and the floor rule checks the protocol's own accounting. Both are because holders can burn their own ZIRAN.

**The daemons (`daemons/`, see `daemons/README.md`):**
- `src/keeper.ts`: heartbeats on their own loop; window duty; roll, resolve, finalize, lottery and payouts; fact voting; cranks; the watcher (5d).
- `src/indexer.ts`: watches blessed wallets and serves `GET /facts?window=N` on port **8765**.
- `src/cranks.ts`: pair, fees, convert, pair-usdc, stake, payouts, governance, eternal.
- `src/watcher.ts`: 5d.
- `src/chain.ts`, `store.ts`, `timing.ts`.
- Scripts: `start-localnet.sh`, `stop-localnet.sh`, `localnet-setup.ts` (7 keepers and 1 indexer with cold keys; governance initialized; stand-in USDC for keepers), `launch-keepers.ts`, `sync-idl.sh`, `e2e.sh` (about 10–12 minutes), `e2e-eternal.sh` (about 6 minutes), and `e2e-watcher.sh` (5d, about 4 minutes).
- Everything a daemon stores lives under `$ZIRAN_HOME` (default `~/.ziran/localnet`). `start-localnet.sh` wipes it.

**What's next:**
1. **5d:** finish testing and deliver it (§0).
2. **5e, running on Athena:** systemd or Docker; logs and restarts; where signing keys live and how they're protected (cold keys never on Athena); phone or email alerts (KKKKKK); the RPC endpoint.
   - The launch risk from §1.23: if one machine holds most keeper keys, it's the protocol's weak point. Independent operators are the real fix.
3. **5f, the simulation bot:** hundreds of user profiles, including the dev's "hoping to lose" attempt-count strategy (BBBBB); long runs with invariants; a report. Scale-test the indexer (so far only 6 wallets at test speed).
4. **Scenarios not yet run by a daemon:** executing a wind-down, an upgrade, or the freeze. Each needs its own run, because each one ends it.
5. **Step 6, the UI:** the old `ziran-ui.jsx` is the layout reference only. It includes the 81 chapter pages, to be verified against `data/chapters.json`, and a vote-receipt "reclaim" isn't needed any more thanks to LLLLLL.
6. **Before mainnet:** a long devnet run with production timing; a mainnet-fork test of the Jupiter route (the conversion crank) and the real Pyth account; an outside audit; the launch checklist in §7. Each keeper should use its own RPC provider, not one shared with an indexer.

---

## 3. Sandbox setup (what works, and what bit us)

**Toolchain.** `release.anza.xyz` is blocked; GitHub release downloads work. Retry the Anchor download until `file anchor` says ELF.
```bash
S=<scratchpad dir>; mkdir -p $S/tools && cd $S/tools
curl -sSL -o anchor https://github.com/solana-foundation/anchor/releases/download/v0.32.1/anchor-0.32.1-x86_64-unknown-linux-gnu && chmod +x anchor
curl -sSL -o solana.tar.bz2 https://github.com/anza-xyz/agave/releases/download/v2.3.0/solana-release-x86_64-unknown-linux-gnu.tar.bz2 && tar xjf solana.tar.bz2
mkdir -p ~/.cache/solana/v1.56/platform-tools
curl -sSL https://github.com/anza-xyz/platform-tools/releases/download/v1.56/platform-tools-linux-x86_64.tar.bz2 | tar xj -C ~/.cache/solana/v1.56/platform-tools
export PATH=$S/tools:$S/tools/solana-release/bin:$PATH
mkdir -p ~/.config/solana && solana-keygen new --no-bip39-passphrase -s -o ~/.config/solana/id.json
```
Clone with the token only on the command line (`git -c http.extraHeader="Authorization: Basic $(printf 'x-access-token:%s' "$TOKEN" | base64 -w0)" clone …`). Then run `npm install` (it brings in `better-sqlite3` and `ts-node`) and `anchor build -- --features test-timing`.

**Anchor suite in the sandbox.** `anchor test` can't start its own validator here, so use a script file (never inline; see the kill gotcha below):
```bash
#!/bin/bash
export PATH=$S/tools:$S/tools/solana-release/bin:$PATH
cd <repo>
for p in $(pgrep -f solana-test-validator); do kill $p; done; sleep 2
AUTH=$(solana-keygen pubkey ~/.config/solana/id.json)
ARGS=""; for p in ziran_mining ziran_keeper ziran_indexer ziran_treasury ziran_amm ziran_governance; do
  id=$(grep "^$p = " Anchor.toml | cut -d'"' -f2); ARGS="$ARGS --upgradeable-program $id target/deploy/$p.so $AUTH"; done
rm -rf $S/ledger; nohup solana-test-validator --reset --quiet --ledger $S/ledger $ARGS \
  --account 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE tests/fixtures/pyth-sol-usd.json > $S/validator.log 2>&1 &
for i in $(seq 1 60); do solana slot -u localhost >/dev/null 2>&1 && break; sleep 1; done
anchor test --skip-local-validator --skip-build --skip-deploy 2>&1
```

**Gotchas from this session:**
- **Background runs:** the suite takes about 16 minutes and the end-to-end checks 4–12 minutes, all over the Bash tool's 10-minute limit. Start them with `setsid nohup … &` and poll the log in separate calls.
- **The sandbox can sleep** between the dev's messages, and that **kills background runs**. When a run's log stops growing and the process is gone, rerun it.
- **Leftover validator:** the suite script leaves its validator running, so the next `e2e*.sh` refuses to start ("already running"). Run `daemons/scripts/stop-localnet.sh` first. The dev needs the same after `anchor test`.
- **One chain at a time:** never run the suite and an end-to-end check together; both use port 8899.
- **Port 8900** is the validator's websocket port. The indexer uses **8765**, and the e2e lying indexer uses 8766.
- **Self-kill:** never put `pgrep`/`pkill -f solana-test-validator` inside a command whose own text contains that pattern, including a `bash -c "…"` string. Use a script file.
- **Don't touch files a run is using:** build the next piece in a separate `git worktree` while tests run. Copy `target/deploy` and `target/idl` into the worktree if its programs are the same, and symlink `node_modules`.
- **Hidden test glob trap:** `tests/**/*.ts` in `Anchor.toml` is unquoted. Put test helpers at the **top level** of `tests/` (for example `tests/cold-keys.ts`), never in a subfolder: the shell glob would then match only the subfolder and silently skip the real tests.
- **Interface copies:** after any program change, run `daemons/scripts/sync-idl.sh`, or `tests/daemons-idl.ts` fails.
- **"lost a race on-chain":** in daemon logs this means a transaction passed simulation, then failed because another keeper got there first. It costs about 0.000005 SOL. It's expected in small numbers.
- **Never run `cargo fmt`:** the repo isn't rustfmt-formatted.

**Packaging a patch:** `git add -N <new files>`, then `git diff <pushed commit> > $S/<name>.patch`. Verify it in a fresh worktree of `origin/main`: `git apply`, type-check with `npx tsc -p daemons --noEmit` (symlink `node_modules`), run the unit tests, and `diff -r` against the tested tree.
