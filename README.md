# Ziran Protocol

*Last updated 2026-10-12.*

A Solana protocol that reveals the Tao Te Ching one character at a time through passive crypto mining. No team allocation, no VC funding, 100M ZIRAN total supply.

**Start here:** [`ARCHITECTURE.md`](./ARCHITECTURE.md) — every architectural decision, the build order, and open items. Read it before touching any code in `programs/`.

**Setting up your machine / running tests / pushing to GitHub:** [`docs/WALKTHROUGHS.md`](./docs/WALKTHROUGHS.md).

## Layout

See ARCHITECTURE.md §4 for the repo layout and §5 for the build order. In short: `programs/` holds six Anchor programs, all built (and a seventh, `ziran-practice-exchange`, that exists only on practice chains and devnet and is never deployed on mainnet); `ziran-mining` is the security-critical core (blessing + passive mining + the delayed-blockhash anti-grinding fix). `daemons/` holds the keeper and indexer daemons and the site's server, `app/` the web app, `sim/` the simulator, `deploy/` the tower's scripts and the operator download.

## Status

**`ziran-mining` (build-order step 2) is complete and signed off.** Tested end to end against a local validator (`anchor test -- --features test-timing`; 12 passing at its sign-off, 180 in the whole suite today; the flag shortens 3-hour windows to 60 seconds — see docs/WALKTHROUGHS.md §3.3):

- **Window lifecycle (§1.8):** `start_genesis` → countdown → `open_window` → window duration → `close_window` reveals the character → next window (after a 12h meditation at chapter ends). Keeper-driven, on-chain timestamps.
- **Blessing (§1.5):** the wallet signs and pays exactly 0.1 SOL into the liquidity vault (a program PDA with no withdrawal path; later replaced by the treasury's pending SOL, paired into the pools - see below), only while a window is open, up to `82 − chapter` slots per window; also creates the wallet's ZIRAN account.
- **Maturation & acceleration (§1.7):** exactly 50% → 100% over 70 days (integer fixed-point); `accelerate` costs 0.1 SOL, then 1.5x each time (7 max; 40A) into the same vault, no wait before the first, 3 days between, refused at 100%.
- **Keepers (§1.9):** every keeper action checks the signer's active, staked registration in `ziran-keeper` (step 3a) and that it's on duty for the window (step 3b).
- **Win/loss engine (§1.3):** a blessed wallet's ordinary transaction (passive mining) → 2-of-3 keeper consensus → after the window's reporting deadline, one outcome roll from the next 32 blocks (since 2026-09-27; it replaced a per-transaction 150-slot delay) → on-chain outcome at 1/16 odds, independently re-derived off-chain by the test from the SlotHashes sysvar.
- **Settlement & ZIRAN token (§1.6):** 9-decimal SPL mint only this program can mint from, capped at exactly 100M ZIRAN on-chain; `finalize_window` → `draw_lottery` (future slot hash) → automatic `distribute_reward` per wallet (54% hash winners / 31.5% by attempts^0.7 / 4.5% lottery / 10% treasury, scaled by maturation) — the test re-derives every payout from the spec formulas and checks each window mints exactly its reward.
- **Guards, all tested:** blessing before any window / between windows / twice; bad fact seed, non-keeper, duplicate vote; resolving before consensus / before the delay / twice / after finalization; unblessed wallets; transactions before blessing or outside the window; windows opening during countdown / overlapping / closing early; finalizing early; drawing the lottery early; paying a wallet twice; closing a fact before its window is settled.
- **Rust unit tests** (`cargo test -p ziran-mining --lib`, 35): skipped-slot handling, the chapter/meditation rule across all 5,288 characters, blessing slots summing to 215,859, maturation/acceleration at production values, reward totals summing to exactly 100M ZIRAN, the pool split, attempts^0.7 accuracy, and every payout path.

**Step 3 complete** (ARCHITECTURE.md §1.9): **3a done** — `ziran-keeper` / `ziran-indexer` registries: operators stake at least 0.5 SOL (keepers) / 1.0 SOL (indexers) *(turned around on 2026-10-11, 31A: 1.0 SOL keepers / 0.5 SOL indexers)* into program-owned accounts, unstaking takes them off duty immediately and returns the stake after 7 days, and every keeper action in `ziran-mining` checks the signer's active registration; Genesis needs ≥1 keeper and ≥1 indexer *(3 keepers since operators piece 1, below; and since piece 4a the keepers start Genesis themselves)*. **3b done** — each window's 7 on-duty keepers are drawn from a future slot hash out of a list of up to 1,000 active keepers; the outgoing keepers stay on duty until the draw and then hand over; each fact is decided by 2/3 of the group on duty at its first vote; a 30-minute fallback lets any active keeper open/close an overdue window; keepers and indexers send one heartbeat per 3-hour period and their 7-day uptime (90% / 95%) is tracked for step 4's fee rewards. **3c done** — a keeper proven (from its own two on-chain votes) to have vouched for the same transaction twice loses its whole stake to protocol-owned liquidity and is barred for good; 2/3 of active keepers can pause new mining/blessing and resume it, while running windows still settle and pay out. Plus the backdating fix (decision O, §1.3): a fact's first report must arrive before its outcome slot. Step 3 signed off.

**Seasoning (2026-10-10, decisions 28B, 28E, 29A-29C, 29E):** a seat is cheap on purpose (a keeper's stake never exceeds 5 SOL), so the stake isn't what protects the protocol; time is. The keepers registered when Genesis starts are the founding keepers and serve from the first day. A keeper that registers later is active but off the duty list for 14 days: it heartbeats and does the chores anyone may do, but it isn't drawn for duty, can't signal a pause or a wind-down, and isn't paid. After 14 days, with 90% uptime over the last 7, anyone (its own software, in practice) puts it on the list. The pause's 2/3 is of the seasoned keepers. Leaving and registering again starts the 14 days over. A keeper on the duty list that misses 8 heartbeat periods in a row (a day) is stood down by the others and goes back on with its next heartbeat; nobody is stood down if that would leave fewer than 3 on the list, and nothing fills in for seasoned keepers that are missing - the protocol waits (30A, 30B). Stake follows responsibility since 2026-10-11 (28D): keepers 1–5 SOL, indexers 0.5–2.5. Still to build: punishing false facts (28C).

**Step 4** (ARCHITECTURE.md §1.11; complete, see 4e-ii). The pieces are 4a treasury · 4b AMM · 4c wiring · 4d governance · 4e Eternal Journey.

**4a done:** `ziran-treasury` holds the SOL and USDC reserves that back ZIRAN, plus a ZIRAN waiting room.
- The waiting room holds the protocol's ZIRAN until it's paired into the pools (4c). ZIRAN isn't a reserve.
- The waiting room belongs to `ziran-treasury`, so `ziran-mining` can mint into it but never move ZIRAN out.
- The reserves start empty and fill with fee income. USDC is pinned to the real mainnet mint in production builds.
- There is **no instruction that moves anything out**. The ways out come later as coded rules: reserves only at a sunset, and waiting ZIRAN only into the pools.
- `ziran-mining` publishes running totals of the waiting-room ZIRAN by source (the 10% allocation, unmatured, unclaimed pools, rounding dust). The test proves they add up to its balance exactly.

**4b done:** `ziran-amm`, the protocol's own ZIRAN/SOL and ZIRAN/USDC pools (ARCHITECTURE.md §1.13).
- Constant-product swaps with a 0.30% fee, bounded 0.10–0.50%; only governance can change it.
- A pool opens only with the protocol's first deposit, which sets its price.
- Anyone can add liquidity and keeps all the fees their liquidity earns. The protocol's operations cut (40% of what protocol-owned liquidity earns) is cashed out of the protocol's own LP position only.
- Every swap and withdrawal has a minimum-out.
- Each pool keeps a time-weighted price, and a read-only quote gives the backing per ZIRAN.

**4c-i-a done:** the protocol now funds its own liquidity (ARCHITECTURE.md §1.14).
- Blessing gifts, accelerations and slashed stake land in the treasury's pending SOL.
- When each window settles, a crank pairs **all** of it with **all** the waiting ZIRAN: 60% into the ZIRAN/SOL pool (the first pairing opens it), 40% queued for ZIRAN/USDC.
- Whatever doesn't match the pool's ratio is swapped in and deposited too.
- The protocol's fee cut is routed 50% to the treasury (reserves / waiting room), 40% to keepers and 10% to indexers, in SOL/USDC and ZIRAN (decision 16A, 2026-10-07; it was 40% indexers / 10% keepers before). Keepers also get the transaction fees of their protocol work back out of their daily SOL, first (decisions 17A-17E).

**4c-i-b done:** the ZIRAN/USDC side (ARCHITECTURE.md §1.15).
- Anyone can convert the queued SOL to USDC in one all-or-nothing transaction: the protocol lends the SOL, they swap it, and at least 99% of its value at Pyth's SOL/USD price must come back as USDC, or nothing happens.
- The swap goes through a route: on practice chains and devnet, the practice exchange (operators piece 4c, below); on mainnet, Jupiter, which isn't built yet (ARCHITECTURE.md decisions 13R, 20F). With no route, the conversion waits and the keeper says why.
- A crank then pairs the USDC with the queued ZIRAN into ZIRAN/USDC. The pool opens at ZIRAN/SOL's time-weighted price × Pyth, so the two pools start in line.
- Only the treasury can ever deposit protocol liquidity.

**4c-ii-a done:** keepers and indexers are paid daily (ARCHITECTURE.md §1.16).
- Each day, 80% of each operator pool is paid out in SOL, USDC and ZIRAN, and 20% rolls on as a reserve.
- Only operators who operated that day are paid, in proportion to the 3-hour periods they were present, as long as they're active and above their 7-day uptime.
- A crank runs the roll call and the payouts automatically, with no claiming.

**4c-ii-b done** (ARCHITECTURE.md §1.17). **Step 4c complete.**
- Operator stake now grows with the protocol: max(floor, min(cap, assets × rate ÷ SOL price)), priced with Pyth's averaged SOL/USD price and refreshed daily. Keepers pay 1–5 SOL at 0.10% of protocol assets, indexers 0.5–2.5 SOL at 0.05% (turned around on 2026-10-11, decisions 28D, 31A, 31B: stake follows responsibility; before that keepers paid 0.5–2.5 and indexers 1–5).
- An operator that falls short keeps working, but after 14 days it earns nothing until it tops up. It's never slashed.
- The keepers' emergency pause now also stops trading and new liquidity; withdrawals always keep working.

**4d-i-a done:** governance proposals and voting (ARCHITECTURE.md §1.18).
- Any blessed wallet can propose one change to one governable setting, within fixed bounds, with a 2 SOL bond. One open proposal per wallet and per setting.
- Voting lasts 7 days. Each blessed wallet votes once, finally, with 1–4 votes by time since blessing plus 1 if it mined in the last 30 days. Only wallets blessed before the proposal opened can vote on it.
- A proposal passes with a simple majority of weighted votes and a quorum of 5% of blessed wallets, then waits a 2-day timelock (applying it is 4d-i-b).
- The bond comes back if the proposal reaches quorum with at least 25% FOR; otherwise it goes to the treasury's pending SOL. Rent always comes back.

**4d-i-b done:** passed changes are applied (ARCHITECTURE.md §1.18). **Step 4d-i complete.**
- Once a passed proposal's 2-day timelock is over, anyone can apply it. The change goes through the program that owns the setting: the swap fee in the AMM, stake rates and uptime thresholds in the treasury, rotation size in mining. Each re-checks the bounds and accepts only governance.
- Applying closes the proposal: the bond and rent go back to the proposer, and the setting is open for new proposals.
- Governance keeps working while keepers have mining paused.

**4d-ii-a done:** how a wind-down starts, and what stops (ARCHITECTURE.md §1.19).
- Three ways in, all final: a vote where wallets FOR reach 60% of all blessed wallets (one wallet, one vote, no timelock); 2/3 of active keepers during a pause; or a pause still in force after 14 days.
- From then on there are no new blessings, windows, pauses or proposals (code-change proposals excepted, since 4d-ii-b), and the AMM stays paused (no swaps or new liquidity; withdrawals always work). The window already open still closes, settles and pays.
- Once every window has settled, anyone can end ZIRAN minting for good, fixing the supply for burn-to-claim (4d-ii-b).

**4d-ii-b done:** the terminal state and burn-to-claim (ARCHITECTURE.md §1.20). **Step 4d-ii complete.**
- Seven days after a wind-down begins, anyone can run the cranks. The protocol's LP comes out of both pools, all protocol SOL and USDC is pooled into two claim vaults, and all protocol-owned ZIRAN is burned. Operator payouts end.
- Once that's done and minting has ended, anyone can burn ZIRAN for amount ÷ supply of each vault, paid in kind as SOL and USDC. Every ZIRAN gets the same share whenever it's claimed. No deadline, and no price feed involved.
- LP withdrawals work forever, so an LP who misses the 7 days can still withdraw and then claim.

**4d-iii-a done:** the genesis record (ARCHITECTURE.md §1.21).
- A permanent on-chain record, written once, of the fixed economics and the exact Tao Te Ching text (by SHA-256 hash). Nothing can ever change it.
- The test re-derives the text hash and the hex-table hash from `data/chapters.json`, so the chain provably mines the canonical text.

**4d-iii-b done:** upgrades and the freeze (ARCHITECTURE.md §1.21). **Step 4d complete.**
- At launch every program's upgrade key goes to governance, so no person can change the code.
- Anyone can upload a patch. A proposal pins those exact bytes, and it needs 2/3 of weighted votes and a 10% quorum. After a 2-day timelock it installs itself.
- For the first 12 months, while the keepers have the protocol paused or it is winding down, an emergency lane lands a fix in about 3 days instead of 9.
- A freeze proposal (same bar) removes every upgrade key for good.

**4d-iv done** (ARCHITECTURE.md §1.21): once winding down, only code changes can be proposed, so a bug in burn-to-claim stays fixable. Normal upgrades and the freeze also need at least 100 wallets voting; the emergency lane is exempt.

**4e-i done:** the Eternal Journey begins (ARCHITECTURE.md §1.22).
- When the 5,288th character is revealed, a meditation follows and then the text cycles again from character 1. The Eternal Journey's windows are ceremonial: facts and matches are still recorded, but nothing is minted or paid.
- Blessing and acceleration end with Genesis, and ZIRAN minting ends for good once the last Genesis window settles.
- Each ceremonial chapter end is reported to the treasury, ready for the chapter burns (4e-ii).

**4e-ii done:** the Eternal Journey's burns (ARCHITECTURE.md §1.22). **Step 4 complete: all six on-chain programs are built.**
- After Genesis, the ZIRAN the treasury receives is split: half into a burn vault, half back into the pools.
- At the end of each chapter, anyone can trigger the burn. It never takes supply below 10M ZIRAN, so at most 90M ever burns.

**Step 5 started** (daemons and the simulation bot; decisions BBBBB–MMMMM in ARCHITECTURE.md §1.23).

**JJJJJ done: cold keys for keepers and indexers.**
- Each operator registers with two keys: the signing key its daemon holds, and a cold key kept offline.
- Only the cold key can start an unstake, withdraw the stake, receive daily pay, or name a new cold key. Anyone can add stake.
- A stolen signing key can't take any money; the worst it can do is get that operator slashed, and the stake then goes to protocol liquidity.

**KKKKK done: one outcome roll per window.**
- Keepers can report a window's transactions any time until about 30 minutes after it closes, so indexers can scan blessed wallets on any schedule.
- After that deadline no votes are accepted. The window's roll then comes from the next 32 blocks, and every attempt in the window is decided against it.
- The window can't be settled until every confirmed attempt is resolved.

**5a done: the keeper daemon** (`daemons/`, see `daemons/README.md`).
- One process per keeper signing key. It sends heartbeats, opens and closes windows, draws rotations, captures each window's outcome roll, resolves, finalizes, draws the lottery, pays out and closes facts, with no one touching it.
- Each chore has a lead keeper; the others step in one at a time only if it's overdue.
- 7 keepers carry 5 windows to settlement on a fresh local chain (one keeper is stopped and restarted midway), and every window settles with the ZIRAN supply exact.

**5b done: the fact pipeline.**
- The indexer daemon watches only blessed wallets and serves candidate facts: transactions that succeeded, paid for by the blessed wallet, while a window was open.
- Keepers check every candidate on the chain themselves before voting, and read from every indexer they know.
- `daemons/scripts/e2e.sh` runs everything on a fresh local chain, including a lying indexer. Every real mining transaction became a confirmed fact, and nothing else did.

**5c-i done: treasury and AMM chores.** Keepers now also pair settlements into the pools, collect trading fees, run the SOL → USDC conversion and ZIRAN/USDC pairing, refresh stake requirements daily, and run the daily operator payouts (paid to cold keys). A crank that keeps failing backs off and never blocks window work.

**5c-ii done: governance and Eternal Journey chores.** Keepers finalize proposals when their vote ends and execute passed ones after the timelock (every proposal kind). In the Eternal Journey they route the treasury's ZIRAN and burn it at each chapter end. `daemons/scripts/e2e-eternal.sh` checks the Eternal Journey end to end (jumping ahead with a test-only instruction). **Step 5c complete.**

**LLLLLL done:** anyone may close a finished vote receipt, and its rent always goes back to the voter. Keepers close them all, so no voter's deposit stays locked.

**5d done: the auto-pause watcher.** Every keeper checks seven accounting rules each cycle (for example: no more ZIRAN exists than was minted, every settled window minted exactly its reward, pool vaults hold their recorded reserves). A rule broken on two checks in a row makes that keeper signal a pause; the program pauses at 2/3 of keepers and never resumes on its own. `daemons/scripts/e2e-watcher.sh` proves the signal path.

**The 81 chapter pages and the token design** are in `app/public/`; all 81 pages are checked against `data/chapters.json` (10 were corrected).

**5e-i done: running the daemons as services.** `deploy/` has the install, setup, update and check scripts for the tower: its own `ziran` account and folders, signing keys encrypted and locked to the tower's TPM chip, automatic restarts, a capped system log, and phone alerts through ntfy. Walkthrough: `deploy/README.md`. Next: installing it on the tower (5e-ii).

**5e done on the tower:** installed from GitHub, all checks passed, every signing key locked to the tower's TPM chip.

**6a done: the results view.** A read-only page on the tower (`http://<tower-address>:8780`, on the home network) shows the protocol live: the current window, supply, pools, treasury, every keeper's uptime and watcher, settled windows, governance, alerts, and charts over the whole run. Code: `app/` (React) and `daemons/src/dashboard.ts`.

**5f-i done: the 10x build.** `anchor build -- --features sim-timing` builds programs where every duration runs exactly 10x faster (18-minute windows, 7-day maturation) and everything else is production, for long simulation runs on a practice chain. Like the test build, it can never pass for production.

**5f-ii-a done: simulated users.** `sim/` runs simulated users — real wallets on a practice chain — that arrive, bless, mine, accelerate, trade, add liquidity, propose and vote as their type says (casual, regular, heavy, "hoping to lose", accelerator, trader, whale, voter). The grassroots scenario starts with about 5 users and roughly doubles each month. (Since 12A it has no user limit: newcomers come in at the pace of the blessing slots.) Since piece 2 (12O-12S) the users make a market: miners hold, sell half, sell all or sell only to cover their costs; some also buy or pair ZIRAN with SOL; holders keep buying; half of those who leave sell out. Since piece 3 (12T-12W) there is a wallet-splitter, set beside the heavy users in the readout, and a daily rhythm of busy and quiet windows. Every run keeps its seed so it can be replayed, and checks all the time that each user's rewards match what they did. On the tower: `sudo deploy/sim-start.sh grassroots`. Walkthrough: `sim/README.md`.

**Hotfix after the first tower run:** after 54 heartbeats in a row the keepers' and indexer's heartbeat check failed every few seconds (a 64-bit record read as a plain number), flooding the log; fixed, and the end-to-end checks now fail on any failed check a daemon logs.

**Indexer fix after the first tower run:** the indexer now re-reads anything not yet in a finalized block, so a transaction the chain lists late is still reported (3 users' transactions went unreported on the tower). The simulator gained a fifth check (every transaction that counts becomes a confirmed fact, with the evidence saved on a miss), and the practice chain keeps about 2 days of history.

**5f-ii-b: the stress run.** `sudo deploy/sim-start.sh stress` fills every blessing slot each window and steps the load up until the keepers or the indexer fall behind, then stops itself and writes a summary: the busiest window with nothing missed, the indexer's lag, the keepers' margin to the deadline and fee spend, and the machine's load. Every run now records these per window.

**Trading report:** the results view shows trading in both pools — dollar prices side by side (and how far apart they are), volume per window worked out from the pools' own fee totals, fees and the protocol's share — and, during a simulation, the simulated traders by type.

**Stall alarm and pairing fix (after the tower's stress run stalled):** each keeper sends a "protocol stalled" phone alert when windows stop closing or settling, or pairing waits too long; a stress run stops and reports when the chain stops moving; and the pairing guard compares the price with the last 30 minutes' average (from a new per-pool price log), so a trending market can no longer lock pairing up.

**The program review is done (2026-10-12):** its fix list is in `ARCHITECTURE.md`, and the fixes go program by program. **ziran-indexer and ziran-amm done (39V-39X):** an indexer's "reached" marks count within one duty group; fee collection burns only the protocol LP it needs (it burned thousands of times more on large pools); nothing stays owed after the protocol's final withdrawal. Every review item is fixed but the devnet USDC, which opens the devnet piece. **ziran-governance done (39Q-39U, D1):** an upload is pinned only by its own uploader, once, and can't be swapped between the vote and the install; upgrades can be open side by side, so junk can't hold the way for a fix; a passed change that can't be applied expires after 30 days with its bond returned; an emergency upgrade installs only while the protocol is still paused; no wind-down by any way in for the first 12 months after Genesis starts. **ziran-mining 3b done (39K-39P, item 14):** pause, resume and wind-down signals count for a day from a round's first signal, so signals from keepers who have left can't pile up; challenges and accusations also lapse 24 hours after opening, so none stays open through a pause or after a wind-down; opening a window and starting Genesis need 3 keepers on the duty list; only a report about the current window or the two before can be accused, and a strike counts against the window it is upheld in, so three strikes take three windows; before window 0's draw an indexer is "reached" by 6 marks at most; only vouchers still on the duty list come off a challenge's jury. **ziran-mining 3a done (39H-39J):** a wallet that hands its ZIRAN account to someone else can no longer stop its window settling; a false first report can no longer block a transaction (a fact's address includes its wallet and landing slot); keeper work counts once per transaction, as 17E says; uncounted payout records are closed before a window is retired. **ziran-keeper done (39G):** a keeper's own record can no longer be passed twice to undo its unstake, stand-down or slash; the rotation is drawn only from the duty list as it stood when the window opened. **ziran-treasury done (39A-39F):** the ZIRAN/USDC opening priced from ZIRAN/SOL's 30-minute price log and its first pairings waiting for its own; an operator's pay can't be forfeited by passing a wrong account, nor blocked by SOL sent ahead to the refund's address; chores that do nothing aren't counted; the stake refresh values the protocol's LP at the averaged price; the 10x build takes only the practice exchange's stand-in USDC.

**Earlier: an independent review of the on-chain programs (2026-10-12, decisions 38A-38E).** A fresh chat, told to read only this repository, reviews all six production programs against a written checklist, with one separate reviewer per program, and writes `docs/PROGRAM-REVIEW.md` before any code changes. Its brief is `docs/SESSION-HANDOFF-2026-10-12-REVIEW.md`. Recorded for after it: the overnight speed run's keeper-throughput findings (keepers racing each other, batches topping out at about 4 facts, and an indexer fee refund).

**False facts can be challenged and punished - the programs (2026-10-11, decisions 28C, 36A-36I):** until now a keeper that vouched for a transaction that never happened lost nothing. Anyone can now challenge a confirmed fact with a 0.05 SOL bond; the seasoned keepers who didn't vouch for it judge; at two thirds the keepers that vouched lose their whole stake and are barred, and the bond comes back. Built lean on purpose: nothing is checked, voted or paid for while every fact is true, windows settle as before, and a false fact's reward is not undone. The one standing change: a window's fact records stay one window longer before they can be closed, so they can be challenged. **Since 2026-10-12 the software does it by itself (37A-37H):** a keeper that was on duty, or an indexer, notices a confirmed fact it never saw and that isn't on the chain, and challenges it; keepers judge by their own lookup and slash; nothing is read or sent while every fact is true; keepers vouch only for finalized transactions on the production and 10x builds. A new end-to-end check runs it with five keepers that really lie. `ARCHITECTURE.md` has the details and limits.

**Keepers get their transaction fees back where they paid them (2026-10-11, decisions 32A-32C, 35A, 35B):** the daily fee refund now goes to the keeper's signing key as plain SOL (it used to arrive at the owner's wallet as wrapped SOL, while the signing key ran down); every chore counts for it, not only window work - pairing, fee collection, conversions, price readings, the payouts, governance steps, seasoning and standing down, counted by a second small tally the treasury keeps; and refunds come first out of the day's keeper SOL, up to all of it (the cap of half is gone). Where the money comes from when swap volume is thin (32D) is still open. `ARCHITECTURE.md` has the details and limits.

**Window records are paid for by the protocol and given back (2026-10-11, decisions 33A, 33B):** opening a window used to cost the keeper that did it a deposit of 0.0073 SOL that never came back - 38.8 SOL over Genesis. The deposit float pays it now, and a window's record is retired 56 windows after it settles, its deposit returned.

**The protocol fronts the record deposits:** the rent for the records keepers create while mining (one per confirmed transaction, one per wallet per window) now comes from a treasury-owned deposit float, filled from blessing SOL at each pairing, and every record's refund goes back to it. Keepers pay only transaction fees. Only the mining program can pay out of the float, only for records it has just created, and the float's books balance exactly, so no operator can take float SOL for themselves. The results view shows the float, and keepers alert when it runs short.

**Batch voting:** keepers vote on, resolve and close many facts per transaction - about 2 keeper transactions per confirmed transaction where it was 7 - with the records and consensus rules unchanged. The deposit float now aims for three windows' worth of record rent and takes at most half of each pairing's SOL.

**6b-ii-a done: a practice wallet can receive a blessing.** On a practice chain the app offers a practice wallet whose key is kept in the browser (create, back up, restore, remove; always labeled "Practice"). It gets practice SOL from the practice chain's faucet and blesses itself from the Mining page, after a confirmation step that shows what leaves the wallet and what arrives. The browser builds and signs the transaction; the results server passes it on through one narrow route (only the actions built so far, signed by one wallet, for that wallet). (The node itself was later found to listen on every address the tower has; the tower's firewall decides who reaches it - operators piece 4b, below.) The server holds no keys but is no longer read-only.

**6b-ii-b done: the practice wallet swaps.** On the Swap page it buys and sells ZIRAN against SOL or USDC, with a slippage choice (0.5%, 1%, 3%) and the same confirmation step, which warns in red when a swap moves the price by 5% or more. Against SOL the swap wraps what it spends and unwraps what it gets inside one transaction, so the wallet only ever holds SOL. A blessed wallet's swaps are mining attempts.

**6b-ii-c done: the practice wallet provides liquidity.** On the Liquidity page it adds to either pool (type ZIRAN or the other token; the page fills in the rest) and withdraws 25%, 50%, 75% or everything, with the same slippage choice and confirmation step.

**6b-ii-d done: the practice wallet accelerates and votes.** On Mining → Blessing it buys an acceleration (the confirmation shows the cost, the maturation gained and the next one's doubled cost). On Governance it votes for or against a proposal, once and finally, with its weight shown; a wallet blessed after a proposal opened is told it can't vote on that one.

**6b-ii-e done: the practice wallet makes proposals.** On Governance it proposes a change to one of the governable settings (seven since operators piece 3), inside its allowed range, or a wind-down (which warns and asks for a second press). The confirmation shows the 2 SOL bond, when it comes back, and the refundable deposits.

**6b-iii done: the meditation is shown as one.** Between chapters the ring rests on 息 (rest, breath) and breathes slowly, Home and Mining say the chapter is complete and when the next begins, and the chapter card shows the completed chapter whole with a link to its own page.

**6c done: phone alerts for proposals.** The results server sends a phone alert when a proposal opens for voting and a reminder in the last tenth of the voting period, unless the wallet named in the tower's settings (`ZIRAN_MY_WALLET`) has voted. During a simulation the simulated voters hold their votes until that wallet has voted or the last tenth begins. Next: an operator kit.

**Operator kit, piece 1 done: what an operator costs to run.** Each keeper and indexer counts its own requests to the node and its transactions; the Results page shows, per operator per day, the lookups and fees for each role at this run's size and projected to 100, 10,000 and 215,859 blessed wallets (a model, with its assumptions stated). (Since 16B/16C the counters reach the site signed by each operator, wherever it runs.) Next: the one-command "join as an operator".

**Operator kit, piece 2 done: the practice wallet sends SOL.** From the wallet sheet: an address, an amount, a review step showing the address in full, then Sign and send. It is how a new operator's key gets funded in the rehearsal. Next: the one-command "join as an operator".

**22D-22H (2026-10-09), after the fresh run's first readout.** `check-tower.sh` asks `ziran-operator status` which operators wait for their owner's SOL and shows them as INFO, not as failures. The low-balance warning fires below 0.02 SOL (it fired every 10 minutes at the 0.05 SOL of running money the site sends). The simulated accelerator waits out the cooldown instead of being refused. The site's cost projection counts a keeper's steady watching once per quiet interval (a minute in production), not per poll. `sudo ziran-operator windows` now runs (it never did).

**23K-23L (2026-10-09): operators' updates and alerts.** `update.sh` and `setup-chain.sh` bring operators installed on the same machine up to the new download. `sudo ziran-operator alerts <channel>` sets an operator machine's phone alerts (a test is sent; on the tower the tower's channel is used unless one is set); an operator's service that keeps crashing sends an urgent alert; and every operator's alerts reach its site inside the signed reading it sends once a minute, listed once, named by operator.

**25A-26D (2026-10-09): fees and burns as the dev intends.** On the protocol's own liquidity, 60% of every fee stays in the pool; 40% of SOL/USDC fees goes to operations as SOL/USDC (treasury 50%, keepers 40%, indexers 10%); in the Eternal Journey 40% of ZIRAN fees goes straight to the burn vault. Carve-outs are paid by burning only the protocol's own LP, so no other LP loses.

**24E (2026-10-10): the token is ZIRAN** wherever a person sees it - the app, the site, alerts, status, the readout, the programs' log messages and the documents; the protocol is Ziran Protocol. Internal names (`ziran-*` programs, services and commands) are unchanged.

**27A-27E (2026-10-10): transactions are sent until they land.** After the quick scenario on the tower showed a keeper whose every transaction "timed out" for minutes on end, the daemons no longer wait to be told a transaction landed: they ask the node every 1.5 seconds and send the same signed transaction again every 3 seconds until it lands or its blockhash runs out. Five in a row that never land raise one alert ("transactions not landing"). The site's alert history shows a protocol-wide alert (a short float, a stall) once, naming every operator who reported it. The simulated accelerator no longer pays to accelerate a wallet already at 100%.

**The fresh run (2026-10-08).** The tower's chain was started fresh at 10x with `sim-start.sh grassroots`, on the tower alone; its operators, all installed from the download, were funded from the dev's practice wallet, and keeper-1 started Genesis with 7 keepers and 1 indexer. Fixed on the way: `setup-chain.sh` stopped at its closing message (a quote inside `${...}`), so `sim-start.sh` never started the simulated users; `deploy/messages.test.sh` now runs both scripts' closing messages.

**Node use (16B/16C, 2026-10-08).** A keeper reads the slow-changing records once per quiet interval (60 seconds in production, 10 at 10x) when nothing is due, and wakes early for what it knows is coming: an idle keeper's lookups fell from about 45,800 an hour to about 7,300 at 10x. `ziran-operator status` shows each operator's `node lookups` in the last 24 hours and what that comes to in a month. Five refusals from the node in ten minutes log `THE NODE IS REFUSING REQUESTS` and send an alert, at most once an hour. Each operator sends its counters to the site once a minute, signed with its key, so the site's cost figures cover operators on any machine.

**Operators, piece 4c done (2026-10-07): the practice exchange.** A seventh program, on practice chains and devnet only, is the only maker of stand-in USDC: it sells it for SOL at Pyth's price less 0.30%, and the SOL it takes never comes back out. A keeper converts the treasury's SOL through it in the middle of one transaction, holding no USDC of its own, as it will through Jupiter on mainnet. Nobody is handed stand-in USDC; the simulated users buy theirs there.

**Operators, piece 4b done (2026-10-07): operators on other machines.** The practice node was found to listen on every address the tower has, so the tower's firewall decides who reaches it. `deploy/open-chain.sh` lets the home network, and only it, reach the node, the site and indexers on the tower (or says how things stand when the firewall is off). The site hands a newcomer the node's address as that machine reaches it; the installer checks the node answers. Inside WSL, `ziran-operator` prints the two PowerShell commands that let keepers reach an indexer there.

**Operators, piece 4a done (2026-10-07): a chain with nobody running it.** The practice chain is set up with no operators of its own and Genesis not started. Any active keeper starts Genesis by itself once it sees 3 active keepers and an indexer that answers it with signed reports. The simulated users stay and wait. An operator carried over to a replaced chain sets its old records aside and registers again once funded. The faucet gives 5 practice SOL a press, up to 25 in a wallet, enough for one wallet to fund a full set of operators.

**Operators, piece 3 done (2026-10-07): pay.** The operations share is split keepers 40 / indexers 10 (16% and 4% of the fees the protocol's own liquidity earns), planned to move with the number of blessed wallets within limits set on devnet. Each keeper's transactions of protocol work are counted on the chain, and their fees are refunded first from the keepers' daily SOL (5,000 lamports each at launch, a governed setting of 1,000-50,000; never more than half the day's SOL). `ziran-operator status` shows a keeper's counted transactions.

**Operators, piece 2 done (2026-10-07): indexers sign what they report, are paid only when reached, and can lose their stake.** An indexer signs every answer and every report in it; keepers read nothing unsigned. Each period the keepers on duty mark the indexers they reached, and a period counts for an indexer's pay only if more than half of them did - heartbeating where nobody can read you no longer pays. A report that is an invention (no such transaction, the wrong wallet, the wrong slot) is put on the chain with the indexer's own signature and judged by the keepers on duty: 2/3 upholds it, at most one strike a window, and the third within 56 periods sends the whole stake to the protocol's liquidity. A keeper never accuses on one look or from a node that can't tell. The main end-to-end check's lying indexer is now accused, struck three times and slashed. Three programs changed: it needs a fresh chain. Next: pay (the moving split and the keepers' fee refund).

**Operators, piece 1 done (2026-10-06): indexers are found on the chain; a floor of 3 keepers.** The first real use of the operator kit showed that indexers joined from the download were staked, heartbeating and paid while no keeper read them (the site refused to list them, and nothing said so). Now each indexer records its own address in its record on the chain and keepers read the list from there: no site keeps one. `ziran-operator status` and the Keepers page say when an indexer isn't being read, and why. Genesis can't start and no new window opens with fewer than 3 active keepers. Logs say an outage once, drop the "nothing to do" lines, and show a failure's real reason. The operator end-to-end check now stops the chain's own indexer for two windows and requires the newcomer's to carry on alone. Two programs changed: it needs a fresh chain. See ARCHITECTURE.md, "The indexers nobody read". Next: signed reports, pay only when reachable, and slashing for indexers.

**Operator kit, piece 5 done: becoming an operator from the Keepers page.** "Become a keeper" (or an indexer) walks a visitor through it: the download and its checksum, the one command for the machine with the wallet's address filled in, then funding the operator from the wallet, with the stake, deposits and running money itemised. The wallet's operators then show on the card with "Send it more SOL", Leave and Withdraw - all signed by the wallet. See `deploy/README.md`.

**Operator kit, piece 4 done: the operator download.** The site serves one file (the keeper and indexer daemons already built, with their own runtime) and its checksum. Installed with one command, `sudo ziran-operator join keeper --owner <your wallet's address>` makes the operator's signing key and starts its service; the owner's wallet sends it its SOL on the site, and the operator registers itself, naming that wallet as the only one that can take the stake out. No wallet key and no money question is typed into the machine. This replaces piece 3's terminal flow.

**Operator kit, piece 2 done: the practice wallet sends SOL.** From the wallet sheet: an address, an amount, a review step showing the address in full, then Sign and send. It is how a new operator's key gets funded in the rehearsal. Next: the one-command "join as an operator".

**Operator kit, piece 3 done: joining and leaving as an operator.** `sudo deploy/operator.sh join` makes a keeper's or an indexer's keys (the withdrawal key is shown once and not kept), says how much SOL to send, waits for it, registers, locks the signing key to the machine and starts the service; `leave` and `withdraw` take it out again. (Replaced by piece 4's operator download; `deploy/operator.sh` is gone.) Next: the "Become an operator" page.

**6b-i done: the app, read-only (its decisions, EEEEEEEEE–MMMMMMMMM, confirmed by the dev 2026-10-03).** The twelve pages of `design/ui/` are built in `app/` and read live from the results server: Home (the unveiling), Swap, Liquidity, Mining, Personal Stats, Community Stats, Chapters, Treasury, Asset Backing, Keepers, Governance and How To, with the results view as a thirteenth page. "Watch a wallet" (any address, or one of a simulation's users) fills the "your wallet" parts. Nothing signs a transaction yet: blessing, swapping, liquidity, voting and staking are shown switched off until the wallet side (6b-ii) is decided and built. The results server keeps each wallet's history and checks every settled window's books against the window's own totals.


**Realistic simulated users:** miners sell rewards by habit (hold, sell half, sell all); traders buy and sell in both pools, sized as a share of the pool; a buy-and-hold type; and an arbitrage trader that keeps the two pools' prices together and shows what that takes out of the pools.

**The UI look is agreed** (`design/ui/`, sample data): the old UI's 12 pages in a sleeker look from the token design, with the unveiling of the text at the heart of Home and Mining. Open `design/ui/preview/index.html` in a browser.

**183 passing overall** (about 17 minutes when last timed, at 160), including checks that the daemons' copies of the program interfaces match the build and that every chapter page shows exactly its chapter's text.
