# Ziran Protocol daemons (step 5)

*Last updated 2026-10-25.*

Off-chain software that keeps the protocol running: keepers, indexers (5b) and the auto-pause watcher (5d). Decisions are recorded in `ARCHITECTURE.md` §1.23.

## What's here (step 5a)

| Path | What it is |
|---|---|
| `src/keeper.ts` | The keeper daemon. One process per keeper signing key. |
| `src/chain.ts` | Connection, programs, addresses, key files, the on-chain clock. |
| `src/store.ts` | Each daemon's own SQLite file (what it has seen and done). |
| `src/timing.ts` | Timing that isn't stored on-chain (heartbeat period, step-in delays). |
| `idl/` | Copies of the program interface files (`daemons/scripts/sync-idl.sh` refreshes them; `tests/daemons-idl.ts` fails if they drift). |
| `scripts/start-localnet.sh` / `stop-localnet.sh` | A fresh local validator with the six programs, the practice exchange and the outside DEX (the last two on practice chains only). |
| `scripts/localnet-setup.ts` | Sets up a fresh local chain: all programs, 7 keepers and 1 indexer (each with a cold key), Genesis started; windows counted one wallet at a time from the first (74A - `start_tallies(0)`, signed by the payer as the program's upgrade key; `ZIRAN_PER_TRANSACTION=1` keeps the per-transaction way). |
| `scripts/launch-keepers.ts` | Starts one keeper process per key. Ctrl-C stops them. |
| `src/indexer.ts` | The indexer daemon: watches blessed wallets, serves candidate facts on `http://127.0.0.1:8765/facts?window=N` and, in a window confirmed by wallet tallies (66), each wallet's signed list on `/tallies?window=N[&wallet=W]`; keeps both 7 days (69A). |
| `src/tallywork.ts` | How a keeper checks a wallet's list before voting its tally, and how jurors judge one (66C, 69B-69E). |
| `scripts/e2e.sh` | The end-to-end check in one command (indexer, 7 keepers, a lying indexer). |
| `scripts/e2e-sim.sh` | The simulator's end-to-end check: 30 simulated users of every type for 8 windows; every window's payouts must match what the users did (step 5f-ii-a, `sim/README.md`). |

## Where things live

Everything a chain needs lives in `$ZIRAN_HOME` (default `~/.ziran/localnet`), never in the repo:

- `keys/<name>.json` — signing keys (what a daemon holds)
- `cold/<name>.json` — cold keys. **Local chains only.** On a real network, cold keys never live on the machine that runs the daemons.
- `data/<name>.sqlite` — each daemon's database
- `logs/<name>.log` — each daemon's log
- `setup.json`, `e2e-report.json`
- `sim/sim.sqlite`, `sim/status.json` — a simulation run (users, their transactions and rewards, failed checks)

`start-localnet.sh` wipes `$ZIRAN_HOME`, because keys and databases belong to one chain.

## Running it by hand

```bash
anchor build -- --features test-timing
daemons/scripts/start-localnet.sh
npx ts-node daemons/scripts/localnet-setup.ts
npx ts-node daemons/src/indexer.ts --name indexer-1 &   # serves candidate facts on port 8765
npx ts-node daemons/scripts/launch-keepers.ts      # Ctrl-C to stop
daemons/scripts/stop-localnet.sh
```

**Speeds:** the daemons pick their pace from the chain's window length (`src/timing.ts`): 60-second windows = the test build, 18-minute windows = the 10x sim build (production / 10), 3-hour windows = production.

## What a keeper does

Every few seconds locally (2); in production every 10 seconds while something is due and every 5 minutes while nothing is (21B, 64A; 5 and 30 seconds at 10x), it reads the chain and does whatever is due:

- a heartbeat once per period;
- retiring old windows (33B): once 56 newer windows have opened, a settled window's record is closed and its deposit returned to whoever paid it - oldest first, at most four a round;
- standing down (30B): once a period it stands down any keeper on the duty list that has missed 8 heartbeat periods in a row (never below 3 on the list); a keeper that finds itself stood down goes back on with its next heartbeat and says so;
- seasoning (28B): a keeper that registered after Genesis started says once when it will join the duty list (14 days after registering, with heartbeats in at least 90% of its periods - 29C), and puts itself on it as soon as the program accepts; until then it doesn't mark indexers or signal a pause;
- opening the next window, drawing its rotation, closing it;
- after the reporting deadline: capturing the window's outcome roll, resolving every confirmed fact, finalizing;
- drawing the lottery, paying out every participant, closing facts for their rent;
- voting on facts: it reads candidates from every active indexer, at the address each has recorded in its own record on the chain (13A; no file or site keeps a list), checks each one on the chain itself (succeeded, the wallet paid, right slot, while the window was open, after the blessing), and votes only for those that hold up, only while it's on the fact's committee. It reads a fact's transaction once, and not before it is final where only finalized transactions are vouched for (production, 10x); a fact found true isn't read again (58A).
- in a window counted one wallet at a time (66 - from the window `start_tallies` names), no per-transaction votes: once the window closes it reads each wallet's signed list from every indexer, checks it (the wallet's list from its own node, 3 of the transactions opened at random, and, at the cap, that they are the first 50 by slot then signature - 66C), takes the longest true list where indexers differ (69B), and votes the tallies in batches. After the roll it proves each winning entry against the confirmed list (66D), waits out the proof time, finalizes, and closes the tallies once the window is settled. A false signed list gets its indexer accused (68F); a false tally other keepers vouched for gets challenged (68A).
- catching up (57B): a keeper more than 100 windows behind asks which of those windows exist, 100 to a request, and skips the missing ones instead of reading each; retiring then goes straight to the oldest window still there.

## Batch voting (piece 4, `src/batch.ts`)

A keeper's votes, outcomes and closings each carry many facts per transaction. The first keeper to report a transaction sends its signature and slot; later keepers vote "this record is right as written", after checking the on-chain record gives the wallet and slot they saw themselves. Each batch is built and measured against Solana's 1,232-byte transaction limit: 4 first reports or 7 agreeing votes fit in one, 14 outcomes, 27 closings (14 when each refund goes to a different keeper; the keeper stops at 12 and 20). The program skips a fact that is already confirmed or that this keeper already voted on, so racing keepers don't fail each other's batches; if a batch does fail for a real reason, its facts are sent one by one. Nothing waits to fill a batch: the indexer reports in passes, so a pass's transactions arrive together.

In the simulator check this takes the keepers from 7 transactions per confirmed fact to about 2. Most of what's left is keepers racing: all 7 vote and 5 are needed, so the slowest lose the race and their transaction does nothing.

Heartbeats and fact votes each run on their own loop, so a long stretch of payouts never makes a keeper miss a heartbeat or a window's voting deadline.

## What the indexer does

It refreshes the list of blessed wallets from the chain and scans them in batches (a full pass every 4 seconds locally, 20 minutes in production), asking each wallet only for transactions since it last looked. A wallet whose last 3 looks found nothing is looked at every third pass (anything new puts it back on every pass); every wallet is looked at once in the pass after a window closes, so a window's activity is still reported before its deadline (58C). It keeps transactions that succeeded, that the blessed wallet paid for, after its blessing, while a window was open. It never reports anything else, and keepers never trust it: they check everything.

**Who does a chore:** the window's on-duty keeper picked by the window's number (the lead). The other on-duty keepers step in one at a time if it's still undone after a delay (10 seconds locally, 5.5 minutes in production - longer than the quiet interval, 64A). Off-duty keepers step in last, and only where the program allows them.

## Treasury and AMM chores (5c-i, `src/cranks.ts`)

After its window work each tick, a keeper also: pairs settlements into ZIRAN/SOL, collects the protocol's fee share from each open pool, converts queued SOL to USDC in the middle of one transaction (it borrows the queued SOL and swaps it through the practice exchange on a practice chain or devnet; through Jupiter on mainnet, not built yet - the keeper holds no USDC, 13Q, 20E), pairs USDC into ZIRAN/USDC, refreshes stake requirements once a day and marks operators below them, and runs each day's payouts for keepers and indexers (open, roll call, pay to cold keys, close). It also takes a price reading of each open pool every few minutes (5 in production, 30 seconds at 10x) for the pairing guard (LLLLLLLL: pairing is refused while a pool's price is more than 5% off its average over about the last 30 minutes; the first time a pool is read, its price log is created, about 0.004 SOL once). A chore that keeps failing is retried with growing delays and never blocks window work.

## The stall alarm (JJJJJJJJ, `src/stall.ts`)

Each keeper also watches for the clock stopping and sends a **high** phone alert ("protocol stalled") when: a window is more than an hour past its closing time, or the next window hasn't opened an hour after it may (6 minutes at 10x); a closed window hasn't settled its reporting deadline plus one window-length after closing (about 3½ hours; 21 minutes at 10x; 4 minutes in test builds); or pairing has waited more than a window. Reading the chain is free, so it works when every keeper is out of SOL. A stall never counts toward a pause. Each keeper sends its own alert (the 10-minute repeat rule applies per keeper). `scripts/e2e-stall.sh` replays the tower's stall: keepers drained, every keeper alerts, nobody pauses, a refill brings the clock back.

## The deposit float (MMMMMMMM-QQQQQQQQ)

Keepers no longer pay for the records they create while voting, nor (since 33A, 2026-10-11) for the record of each window they open; a keeper retires a window's record 56 windows after it settles, and the deposit goes back to the float (33B). When a vote creates a fact (one per confirmed transaction) or a wallet's payout record (one per wallet per window), the keeper puts the rent up inside its transaction and the treasury's deposit float pays it back in the same instruction; the record's refund returns to the float when it closes. Pairing tops the float up from blessing SOL, to three times the busiest window's record rent (at least 1 SOL; 0.5 in test builds), taking at most half of what is about to be paired so the pools always get some. If the float can't cover a record, the keeper pays as before and gets that refund itself, and the stall check sends a **high** "deposit float short" alert when the treasury's shortfall count rises. The results page shows the float's balance, top-ups, payouts and shortfalls; the main and simulator checks confirm its books balance exactly (balance + the open records it paid for = everything topped up).

## Governance and Eternal Journey chores (5c-ii)

Keepers finalize every proposal whose vote has ended and execute every passed one once its timelock is over (settings, rotation size, wind-down, code upgrades, the freeze). In the Eternal Journey they create the burn vault, collect each pool's ZIRAN carve-out into it (40% of the protocol-owned part of every fee paid in ZIRAN, 25B), route any other ZIRAN the treasury receives to the pools (26C), and burn the vault at each chapter end - never below the 10M floor; what can't be burned goes back to the pools.

`scripts/e2e-eternal.sh` checks the Eternal Journey end to end. It jumps near the end of Genesis with the test-only fast-forward, so it needs a test-timing build.

## The auto-pause watcher (5d, `src/watcher.ts`)

Every keeper checks seven accounting rules each cycle, reading everything in one call so it's all from the same slot. A rule broken on two checks in a row: the keeper logs `ALERT` and signals a pause with its own key (the program pauses at 2/3 of keepers). It never resumes on its own. Each check writes `$ZIRAN_HOME/status/<keeper>.json`.

`ZIRAN_TEST_INJECT_VIOLATION_AT=<unix time>` makes a keeper report a fake violation from that time, for `scripts/e2e-watcher.sh` only. **Never set it on a real network.**

`ZIRAN_TEST_INDEXER_SKIP_EVERY=<n>` makes the indexer drop every nth transaction it would report, to prove the simulator's fact check (check 5) catches a miss. **Never set it on a real network.**

## Running as services (5e)

On the tower the daemons run as systemd services under their own `ziran` account. Install, setup and everyday commands: `deploy/README.md`.

- **Signing keys:** as a service, a daemon reads its key from `$CREDENTIALS_DIRECTORY` (systemd decrypts it there at start, from a credential locked to the machine's TPM); otherwise from `$ZIRAN_HOME/keys/<name>.json`.
- **Phone alerts** (`src/alerts.ts`): set `ZIRAN_ALERT_URL` to an ntfy channel URL. Urgent: a pause signal. High: an impossible state. Default: a low signing-key balance. The same alert at most once every 10 minutes. Unset: alerts off.
- **`ZIRAN_LOG_FILES=0`:** no separate log files (the system log keeps every line, capped).
- **`ZIRAN_TALLY_IN_FLIGHT`** (default 4) and **`ZIRAN_INDEXER_IN_FLIGHT`** (default 8): in windows counted one wallet at a time, every vote goes out after the close, inside the reporting deadline, so a keeper keeps this many vote batches in flight at once (and checks twice as many lists at once), and an indexer looks at this many wallets at once right after a close (71A). Higher needs a node plan that takes the sends; lower if the node turns requests away. A keeper alerts (high) when wallets were left without a confirmed tally, and warns when the last one was confirmed in the deadline's final quarter (71F). Each tally window has its own reporting deadline, longer when many wallets are blessed (72A; read from the window's record, `daemons/src/deadlines.ts`).
- **`ZIRAN_PRECHECK_IN_FLIGHT`** (default 2) and **`ZIRAN_PRECHECK_MOST`** (default 5,000): while a tally window is open, a keeper opens the transactions the indexers have seen so far, in the background, this many at once and at most this many each time it looks (at the indexers' pace, every 20 minutes in production), and remembers them - so after the close only what landed since is left (72G). Lower the first if the node turns requests away.
- **Alert history:** every alert that goes out is also written to `$ZIRAN_HOME/alerts.jsonl`.

## The results view's server (6a, `src/dashboard.ts`)

Holds no keys. Its views are GET; three POST routes are described below (`/api/send`, `/api/practice-sol`, `/api/cost-reading`). Serves the page in `app/dist` and `/api/state`, `/api/history`, `/api/alerts`, `/api/costs` on port 8780 (`--port`, `--host`; default 0.0.0.0). Keeps its history in `$ZIRAN_HOME/data/dashboard.sqlite`. The main end-to-end check runs it and compares what it serves with the chain.

**The outside market (`src/market.ts`, `src/raydium.ts`, `scripts/market.ts`; 61A-61H):** the devnet shakedown's trading outside the protocol, on Raydium's standard pools through Raydium's own SDK (pinned; instruction builders, layouts and curve only, nothing from Raydium's web API). `setup` makes two test tokens and a Raydium pool for each; the activity bot (`run`, the tower's `ziran-market` service) blesses 3 wallets and swaps small amounts about every 20 minutes, each swap at most 1% of its pool's SOL; `ziran-pool` opens an outside ZIRAN/SOL pool at the protocol pool's price; `status` compares the wallets' transactions in closed windows (each labelled by the slot it landed in) with the attempts the chain counted. Devnet only, or a practice chain whose check names Raydium's program. `tests/market-plan.ts` checks the planning; `scripts/e2e-market.sh` runs it all against Raydium's real program, built from its source by `scripts/build-raydium.sh`. **Arbitrage** (`src/arb.ts`; `scripts/market.ts arb`, the tower's `ziran-arb` service; 62A-62H): every 2 minutes (64E) the protocol's two pools and the outside ZIRAN pool are compared, every pair (the simulator's `bestArb`, 47E), and the widest gap that beats both pools' fees plus 0.4% is traded in one transaction - bought in the cheaper pool, sold in the dearer with a minimum that refuses the whole transaction unless it comes back with at least what went in (SOL between the SOL pools, dollars at Pyth's price otherwise). Its own wallet, not blessed; stand-in USDC bought at the practice exchange for about a quarter of its value. **The site's card** (`src/marketview.ts`; `/api/outside-market`; 63A-63G): the results server reads the market's records read-only (`ZIRAN_MARKET_DIR`; `state.json` with its wallets' public addresses, never the keys) and the pools from the chain, at most every 30 seconds, for the Results page's "Trading outside the protocol" card; the attempt count is shared with `market.sh status`. On the tower: `deploy/market.sh` (deploy/README.md).

**The operator kit (`src/operator.ts`, `scripts/operator.ts`, `deploy/package/`):** how someone runs a keeper or an indexer on a machine of their own. `deploy/package.sh` builds the download (the daemons bundled, their runtime, the installer, the `ziran-operator` command); the results server serves it (`/download/…`, `/api/download` for its checksum) with what a newcomer's machine needs to know (`/api/network`, `/api/operator-plan`). A daemon set up this way has a record naming its owner's wallet: at start, if its signing key isn't registered, it waits until the key holds what registering takes and registers itself (`ensureRegistered`). Every keeper finds the indexers on the chain: each indexer records its own address there (`set_endpoint`, signed by its signing key; `ZIRAN_PUBLIC_HOST` with its port, or `ZIRAN_INDEXER_URL`) and keeps it current, so an indexer on any machine is read by every keeper (13A, 14A-14C; the site's list and announce route of 2026-10-05 are gone). An indexer signs every answer and every report in it (`src/reports.ts`); a keeper reads nothing unsigned, marks the indexers it reached once a period (pay needs more than half of the keepers on duty to have), and puts a report that is an invention on the chain as an accusation for the keepers on duty to judge - three upheld within 56 periods take the indexer's stake (`src/conduct.ts`; 13K-13M, 15A-15G). `tests/operator.ts` checks the rules; `scripts/e2e-operator.sh` runs a stranger's keeper and indexer from the download on a live chain (about 10 minutes; needs `npm ci --prefix app` for the bundler).

**The readout (`scripts/report.ts`, run by `deploy/report.sh`):** one text file on the run so far - each kind of alert taken apart (the simulator's checks 4 and 5 against the chain, wallet by wallet and window by window), every window against its schedule, the operators' own records of their work, the simulation, the pools and the price gap, costs, the machine. Read-only; each section stands alone. The results server serves the newest at `/api/report`.

**Operator costs (`src/meter.ts`, `src/costs.ts`):** every keeper and indexer counts its requests to the node, by kind, and the transactions it sends, into `$ZIRAN_HOME/costs/<name>.json` (every 15 seconds; totals carry across restarts). The results server reads those about once a minute, counts each signing key's landed transactions from the chain, and serves `/api/costs`: measured work per operator, and a projection per production day at 100, 10,000 and 215,859 blessed wallets. The model's assumptions are at the top of `src/costs.ts`; `tests/costs.ts` checks the arithmetic. Daemons on the results server's machine are read from their files; every other operator sends its counters to the site once a minute, signed with its key, and the site takes them only from registered operators (`POST /api/cost-reading`, 21A).

**Trading (FFFFFFFF–HHHHHHHH):** volume isn't kept on the chain, but each pool keeps running totals of the swap fees it has charged, by the token paid in (SOL/USDC = buys, ZIRAN = sells). Every snapshot saves those totals, the fee rate and SOL's dollar price (read from the Pyth account the treasury uses), and the server takes an extra snapshot as each window closes or opens. Volume between two snapshots = fee growth ÷ fee rate at the time; a window's volume is the growth between the snapshots at its close and the previous window's close (`tradingFrom`, unit-tested in `tests/dashboard-trading.ts`). Close to exact: the fee's rounding up adds under 334 base units a swap at 0.30%, and the one step in which governance changes the fee reads slightly off. The number of swaps isn't on chain, so it isn't shown. During a simulation, `/api/state` also carries the simulator's trades by user type (`sim`). Snapshots from before this change have no fee totals; volume counts from the first one that does.

**The practice wallet's way to the chain (6b-ii-a, `src/relay.ts`):** `POST /api/send` passes on one signed transaction on a practice chain (any chain whose first-block hash isn't mainnet's, devnet's or testnet's) and, since 51C, on devnet, where the visitor's own wallet signed it; on a practice chain only, `GET /api/practice` tells the browser what it needs to build a transaction and `POST /api/practice-sol` asks the chain's faucet for 5 SOL (a wallet holding 25 or more is refused). `relay.ts` is the whole rulebook, with no chain in it: one listed action (blessing, swapping, adding or removing liquidity, acceleration, a vote, a proposal for a setting or a wind-down, sending SOL, or an operator's owner leaving or withdrawing its stake), one signer, a valid signature, for that wallet; with a pool action, four kinds of helper step on the wallet's own accounts (so it only ever holds SOL) and nothing else; from the app's own page only; small JSON bodies; a few a minute per wallet. `src/appcode.ts` lets the checks run the browser's own transaction code (`app/src/tx.ts`). The server still holds no keys.

**The app's views (6b-i, `src/appviews.ts`):** four more read-only views for the app's pages: `/api/chapters` (the chapters as revealed so far; never a character still to mine), `/api/app` (fixed values from the genesis record, community figures, how ZIRAN is held), `/api/wallet?address=` (one wallet: balances, blessing, maturation, this window's attempts, its history) and `/api/wallets` (wallets to pick from: a simulation's users, or the blessed wallets). A wallet's record for a window and each transaction's fact are closed on the chain once the window is paid out, so the server copies them into `dashboard.sqlite` (`parts`, `facts`) on every tick while they exist. When a window settles it works out each wallet's reward with the program's own arithmetic and checks the books (`winfo`): wallets, hash wins and attempts must equal the window's own totals (in a window counted one wallet at a time, which keeps no attempt total, the wallets' scores must add up to its total score instead - 70A; it copies each wallet's tally records into `tallies`, and keeps the list behind its confirmed tally in `tally_lists` as an indexer hands it over, only when it matches what the keepers confirmed - 70C), and the rewards its pools less rounding. A window that doesn't check out is logged, marked incomplete and shown as such. The simulator's database is opened read-only for the user list; only type and address are read, never the keys.


To work on the page: run the server, then `npm run dev --prefix app` (it forwards `/api` to port 8780); `npm run build --prefix app` makes `app/dist`.
