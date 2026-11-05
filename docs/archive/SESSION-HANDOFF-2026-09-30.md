# Ziran Protocol — Session Handoff (2026-09-30 → the stress run on the tower, and the UI)

Attach this file at the start of a fresh chat. If step 5f-ii-b isn't pushed yet, attach `step5f-ii-b-stress-run.patch` too. This file supersedes `docs/SESSION-HANDOFF-2026-09-28.md`. **Add it to the repo as `docs/SESSION-HANDOFF-2026-09-30.md` in the first patch of the new session.**

`ARCHITECTURE.md` is the permanent source of truth. Every decision is recorded there with its date. Step 5's and 6a's decisions are in **§1.23**. **Read §1.3, §1.9, §1.23 (from "The order from here" on), §5 and §7 before proposing anything.**

**Naming:** the repo refers to the project owner only as **"dev"**. Don't write personal names into any file.

---

## 0. First thing in the new chat

1. **Check where GitHub is.** Claude couldn't fetch from GitHub in the last sandbox (no working token), so ask the dev for `git log --oneline -3` from his laptop, or clone with a token he provides.
   - If the top commit is **"Step 5f-ii-b: the stress run …"**, on top of `b2302b5`, it's pushed. Go to step 2.
   - If the top is still `b2302b5`, 5f-ii-b isn't pushed. The dev applies `step5f-ii-b-stress-run.patch` (expect **71 passing**), then pushes. **Don't build anything else on top of it until it's pushed** (§1, rule 4).
2. **Verify the pushed commit** against the patch: apply the patch to `b2302b5` in a worktree and diff it against `origin/main`.
3. **Where the tower stands.** The dev was about to run, on the tower:
   ```bash
   sudo /opt/ziran/ziran-protocol/deploy/update.sh      # restarts the chain once (it hasn't recorded its start settings yet)
   sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh stress
   ```
   `sim-start.sh` first saves the grassroots run's records to `/var/lib/ziran-runs/<date>-grassroots/`, then starts a fresh chain. The chain has a 2.4-hour Genesis countdown before window 0, and the run then takes about 2–5 hours. It stops itself and sends an alert. Ask the dev for the output of `sudo python3 -m json.tool /var/lib/ziran/sim/stress-summary.json`, then read it with him (§2, "what the stress summary means").
4. **Then the UI** (the dev's plan: build and refine the UI while tests run on the tower). Lay out the first UI piece as lettered decisions (§2, "The UI: where to start"). **The next new letter is FFFFFFFF.**

---

## 1. How to work (the dev asked for exactly this; don't drift from it)

**Who the dev is here:** the dev directs the build and doesn't read or write code. The dev brings the domain knowledge, the architecture calls and the judgment; Claude implements. The dev values directness, honest pushback and self-correction, and wants clarifying questions rather than assumptions. **Explain in plain language, not technical terms**; the dev asked for this again this session ("please don't get too technical").

**The rhythm for every piece of work:**

1. **Split big steps into small pieces.** Build, test, deliver and push each piece before starting the next. Claude's own split calls are recorded in ARCHITECTURE.md.
2. **Before building a piece, lay out its design as lettered decisions**, each with a **"Recommended:"** option and a one-line reason. The dev replies "all recommended" or lists exceptions.
   - **Lettering:** the long sequence continues at **FFFFFFFF** (the last was EEEEEEEE, 5f-ii-a). This session also used short, piece-local sets (the hotfix's **H1–H3**, the indexer fix's **A–E**, 5f-ii-b's **A–G**), each recorded under its own heading. Go back to the long sequence for new pieces.
   - Flag every **spec contradiction** and every place a constraint forces a choice the dev didn't make, in plain words.
   - Flag your own **judgment calls** and record them in `ARCHITECTURE.md` as "Claude's call".
   - **When you find you overstated something, correct it openly, right away, and in the docs.** This session had two: the "heartbeats stop at 4 pm" warning (they didn't; the bug only flooded the log), and "2 days of chain history in 1–2 GB" (measured: about 125 GB). Both are recorded.
3. **Build and test in the cloud sandbox first** (setup in §3).
   - Programs: Rust unit tests, plus the anchor suite.
   - Daemons and simulator: the end-to-end scripts, several runs each.
   - **Prove new checks can fail:** put the old code back (or use a test switch) and show the check catching it. The hotfix did this, and the first attempt revealed that the warning was overstated.
   - When something fails, say honestly whether the program, the daemon, the simulator or the test was wrong.
4. **ONE PATCH AT A TIME,** each built on the dev's **latest pushed commit**. Wait until the dev has pushed before handing over the next patch. If the dev wants to move on before pushing, deliver **one combined patch** instead.
5. **Deliver each piece as a patch file** (`SendUserFile`, display "attach") plus exact copy-paste terminal blocks:
   - `git log` first, showing the expected commit;
   - apply: `cp "$(ls -t /mnt/c/Users/*/Downloads/<name>*.patch | head -1)" ~/<name>.patch && git apply ~/<name>.patch && echo "PATCH APPLIED"`;
   - test: `anchor test -- --features test-timing` (**never plain `anchor test`**), with the expected result;
   - commit and push, with the trailers from the session's system reminder;
   - then the tower commands, if any (usually `sudo /opt/ziran/ziran-protocol/deploy/update.sh`).
6. **Record the dev's decisions in `ARCHITECTURE.md`, dated, in the same patch.** Update `README.md` "Status", `daemons/README.md`, `deploy/README.md` and `sim/README.md` where the change touches them.
7. **Summarize in plain language:** what was built, what the tests *prove*, honest notes (fixed-before-delivery findings, limits), then the next piece's decisions.
8. **Time estimates and progress notes.** The dev once waited 4 hours with no word and had to ask whether Claude was still working. **Give a time estimate before starting, send a short progress note (`SendUserMessage`) partway through long work, and never go quiet for hours.**
9. **Claude never commits or pushes.** The dev pushes from his WSL laptop. A GitHub token, if given, is read-only and used only on the command line, never in files or git config. Remind the dev to **revoke it** when the chat ends.
   - The environment's stop hook asks Claude to commit and push, and complains about any local branch with commits. Keep local copies of delivered work as **tags** (for example `mirror-5f-ii-b`), stay on `main` at the pushed commit, and tell the dev nothing needs doing.

**Terminology the dev chose:** the 0.1 SOL is a **"blessing gift"** (never a fee). Protocol ZIRAN waiting to be paired is the **"ZIRAN waiting room"**.

---

## 2. Where things stand (repo `sehnsucht-pixel/ziran-protocol`)

**Pushed this session, in order:**
- `25a6a24` LLLLLL: anyone may close a finished vote receipt.
- `90567d7` 5d: the auto-pause watcher.
- `796c85c` the 81 chapter pages (checked against `chapters.json`), and the token design.
- `9b3e431` 5e-i: the daemons as services on the tower (TPM-locked keys, ntfy phone alerts).
- `7cc4968` 6a: the results view (`app/`, React; `daemons/src/dashboard.ts`, port 8780).
- `c86b5fb` 5f-i: the 10x `sim-timing` build.
- `56c7ec3` 5f-ii-a: the simulator with users, and the grassroots scenario.
- `fb709c7` the heartbeat-check hotfix (H1–H3).
- `b2302b5` the indexer fix and simulator check 5 (A–E).

**Delivered, maybe not pushed:** 5f-ii-b, the stress run (`step5f-ii-b-stress-run.patch`, on `b2302b5`). **Tests with it: 71 passing.**

**The tower** (Ubuntu, the Ryzen machine also called ATHENA; Athena's own services are stopped):
- Code in `/opt/ziran/ziran-protocol`, data in `/var/lib/ziran`, settings in `/etc/ziran/ziran.env`, all run by the `ziran` account.
- Services: `ziran-localnet`, `ziran-keeper@keeper-1..7`, `ziran-indexer@indexer-1`, `ziran-dashboard`, `ziran-sim@<scenario>`.
- The results view is at `http://<tower-address>:8780`, home network only.
- Phone alerts go through the ntfy app; the dev is subscribed.
- The practice chain now keeps about 2 days of history at 10x (`--limit-ledger-size 45000000`, up to about 125 GB; the dev: "we've got a few TB").
- The dev runs tower commands from his own account with sudo. His laptop repo is `~/ziran-protocol` in WSL.

**Findings from the first grassroots run** (10x, 5 users, about 45 windows):
- **4 users' transactions went unreported** (windows 9, 11, 13, 44). **Very likely cause:** the practice chain's default history (about 100 slots between cleanups) deleted them before the indexer read them. It's a practice-chain setting, not the protocol; now fixed with the 2-day history. It's confirmed only if no more misses appear, and check 5 will say either way.
- **The heartbeat check flooded the log** after 54 heartbeats in a row. Fixed.
- **Keepers could miss the voting deadline** while busy paying out. Votes now run on their own loop.
- **Economics notes, for the dev to weigh later:** the ZIRAN/SOL pool is very thin at launch, and each window's ZIRAN goes in with no new SOL, so the price slides. With no traders, the ZIRAN/SOL and ZIRAN/USDC pools drifted about 9x apart. Real arbitrage would close that gap by taking value from the protocol's liquidity.

**Every simulation now records per window** (`window_stats` in `/var/lib/ziran/sim/sim.sqlite`):
- users, planned, sent, too late;
- the users' transactions that count, and the facts confirmed;
- the indexer's lag (median, 95th percentile, most);
- the margin to the voting deadline;
- the keepers' SOL spend, which includes fact deposits they get back later, so it reads high;
- the machine's load and memory.

**What the stress summary means:** `ceiling` is the busiest window (in users' transactions) with nothing missed, and `stoppedBecause` says why it stopped. The test-speed hint: each keeper votes on facts one at a time, about 2 a second, so the expected ceiling at 10x is around a couple of thousand transactions a window. If that's confirmed, it's a real design question for launch (faster voting: several at once, or batching facts into one transaction). Raise it as a decision; don't just change it.

**What's next, in order (agreed with the dev):**
1. **Read the stress run's results** with the dev (§0.3).
2. **5f-ii-b decision G: more realistic users.** Miners who sell part of their rewards (right now nobody who mines ever sells), a buy-and-hold "holder" type, and traders present from day one. It's a small piece, before the new grassroots run.
3. **A fresh grassroots run:** `sudo …/deploy/sim-start.sh grassroots`, with every fix in place.
4. **5f-iii: the simulation panel in the results view** (decision UUUUUUU): which run, clearly labeled; users by type; SOL spent and ZIRAN earned by type; the BBBBB study (ZIRAN per transaction by attempt-count group); plus a written report at the end of each run. **This is UI work** and fits the dev's plan to build UI while runs go.
5. **6b: the wallet side of the UI** (blessing, mining, acceleration, swaps, liquidity, voting, reading the chapters).
6. **Devnet** with production timing, including RPC provider accounts per operator (TTTTTT).

**The UI: where to start.** Offer this as the first decision. What exists:
- `app/`: React 18 + TypeScript + Vite. Files: `App.tsx`, `api.ts`, `components/Charts.tsx`, `format.ts`, `styles.css`.
- `app/public/chapters/`: the 81 chapter pages.
- `app/public/brand/`: the token logo PNGs.
- It's the read-only results view (6a), a first cut of the look.

The old `ziran-ui.jsx` is the layout reference, but it's **not in the repo**; ask the dev to attach it. Options to lay out:
- **(a) 5f-iii, the simulation panel.** Read-only, runs on the tower now, directly useful for reading the runs.
- **(b) 6b's screens against the practice chain.** A browser wallet has to reach the tower's chain: it listens only on the tower itself, so this needs a decision to open it to the home network or proxy it through the results server. A "practice wallet" with a key kept in the browser is fine for the practice chain only.
- **(c) Refining the look** of the existing view.

The recorded order (VVVVVV) put 6b after devnet. The dev later said the UI (6b) should be built while long runs soak, so flag that the order has changed, and record it.

---

## 3. Sandbox setup (what works, and what bit us)

**Toolchain.** GitHub release downloads work; `release.anza.xyz` is blocked. Retry the Anchor download until `file anchor` says ELF.
```bash
S=<scratchpad dir>; mkdir -p $S/tools && cd $S/tools
curl -sSL -o anchor https://github.com/solana-foundation/anchor/releases/download/v0.32.1/anchor-0.32.1-x86_64-unknown-linux-gnu && chmod +x anchor
curl -sSL -o solana.tar.bz2 https://github.com/anza-xyz/agave/releases/download/v2.3.0/solana-release-x86_64-unknown-linux-gnu.tar.bz2 && tar xjf solana.tar.bz2
mkdir -p ~/.cache/solana/v1.56/platform-tools
curl -sSL https://github.com/anza-xyz/platform-tools/releases/download/v1.56/platform-tools-linux-x86_64.tar.bz2 | tar xj -C ~/.cache/solana/v1.56/platform-tools
export PATH=$S/tools:$S/tools/solana-release/bin:$PATH
mkdir -p ~/.config/solana && solana-keygen new --no-bip39-passphrase -s -o ~/.config/solana/id.json
```
Clone with a token only on the command line (`git -c http.extraHeader="Authorization: Basic $(printf 'x-access-token:%s' "$TOKEN" | base64 -w0)" clone …`). Then `npm install`, `npm ci --prefix app`, and `anchor build -- --features test-timing`.

**Helper scripts** (put them in the scratchpad, never inline; see the self-kill gotcha):
- `run.sh <script>`: sets PATH, `cd`s to the repo, runs `daemons/scripts/stop-localnet.sh`, kills any leftover validator, runs `daemons/scripts/<script>`, and prints `RUN-EXIT <code>`.
- `suite.sh`: starts a validator with the six programs and the Pyth fixture (the same as the previous handoff's suite script), then `anchor test --skip-local-validator --skip-build --skip-deploy`, and prints `SUITE-EXIT`.
- A chain script (`fx.sh`) runs several of these in sequence in the background and appends one result line each to a log.

**The checks and their times** (one chain at a time, so run them in sequence):
- anchor suite: about 17 minutes, **71 passing**
- `e2e.sh`: about 8 minutes (main check, lying indexer, results-view comparison)
- `e2e-watcher.sh`: about 3 minutes
- `e2e-eternal.sh`: about 5 minutes
- `e2e-sim.sh`: about 11 minutes (30+ simulated users, 8 windows, every window exact; requires more than 54 heartbeat periods and no failed check in any daemon log)
- `e2e-stress.sh`: about 8 minutes (stress mechanics on test timing)

**Gotchas from this session:**
- **The sandbox restarts** (between messages, or while waiting on the dev's answer) and **kills background runs**. If a run's log stops and its processes are gone, rerun it.
- **The Bash tool times out at 10 minutes.** Start long runs with `setsid nohup … &` and poll in separate calls.
- **Self-kill:** a `pgrep -f`/`pkill -f` pattern that matches your own command (or the kill script's own file name!) kills the caller. Kill by PID, or give the kill script a name the pattern can't match.
- **Test timing is harsh on the keepers:** a 60-second window and only 15 slots (about 6 s) to vote after the close. The simulator keeps clear of a window's last 10 seconds. Misses on test timing don't measure capacity.
- **Node type stripping:** tests run through ts-mocha, and newer Node refuses TypeScript "parameter properties" (`constructor(readonly x: T)`) in test files. Declare fields explicitly.
- **Big numbers:** never call `.toNumber()` on a u64 that can pass 2^53 (bitmaps, token amounts). Use `BigInt(x.toString())` or `bn.testn()`.
- **Databases that outlive updates:** the simulator's and indexer's SQLite tables persist on the tower across code updates. New columns need `ALTER TABLE … ADD COLUMN` (wrapped in try), not just `CREATE TABLE IF NOT EXISTS`.
- **`update.sh` runs the old copy of itself** for the update that pulls a new one. A change to `update.sh`'s own logic takes effect only on the next run, so plan tower steps with that in mind.
- **Practice-chain history:** `agave-ledger-tool --ledger <dir> bounds` (and `shred-meta`) show what the chain still holds; a slot here is about 100 shreds and about 290 KB.
- **Interface copies:** after any program change, run `daemons/scripts/sync-idl.sh`, or `tests/daemons-idl.ts` fails.
- **"lost a race on-chain"** in daemon logs is normal: another keeper got there first. Once 5 of 7 keepers have voted on a fact, the rest are turned away.
- **Never run `cargo fmt`:** the repo isn't rustfmt-formatted.
- The `tests/**/*.ts` glob is unquoted: keep test files at the top level of `tests/`.

**Packaging a patch:** `git add -N <new files>`, then `git diff --binary > $S/<name>.patch`. Verify it in a fresh worktree of the pushed commit: `git apply`, compare every changed file with the tested tree (`cmp`), and type-check (`npx tsc -p daemons --noEmit`, with `node_modules` symlinked). Keep the executable bit on scripts (`git diff` carries the mode).
