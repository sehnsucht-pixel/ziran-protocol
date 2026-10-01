# The simulator (step 5f)

Simulated users on a **practice chain**: real wallets doing real transactions —
blessings, mining attempts, accelerations, swaps, liquidity, proposals and votes —
so the keepers, the indexer and the programs see them exactly as they'd see people.
Every user pays their own transaction fees, as a real wallet would (only a transaction
the blessed wallet pays for is a mining attempt, decision EEEEE).

## Running it on the tower

```bash
sudo /opt/tao/tao-protocol/deploy/sim-start.sh grassroots        # 10x speed, fresh chain at window 0
sudo /opt/tao/tao-protocol/deploy/sim-start.sh grassroots --seed 42   # replay a run exactly
sudo /opt/tao/tao-protocol/deploy/sim-stop.sh                    # stop the users (the chain keeps going)
journalctl -fu tao-sim@grassroots                                # watch the users arrive and act
```

`sim-start.sh` switches the tower to the right speed, updates the code, starts a fresh
practice chain (wiping the old one and its results), then the users. At 10x the first
window opens after the 2.4-hour Genesis countdown; the day-one users are there already
and bless as soon as it opens.

## Scenarios (`scenarios/*.json`)

- **grassroots** — the default: about 5 users on day one, growing roughly 2.3% a day
  (about doubling each month), with occasional "word got out" jumps and about 20%
  drifting away within a month; capped at 300.
- **stress** — the stress test (5f-ii-b): 90 new users every window up to 720, filling
  every blessing slot, each window's transactions per user 1.25x the previous window's, until
  more than 1% of transactions go unconfirmed in 2 windows in a row (the ceiling) or 18
  mining windows pass - or the chain stops moving (no window closed for 3 window-lengths,
  KKKKKKKK; on the tower's first stress run the keepers ran out of SOL and it waited forever).
  Then it stops the users and writes `stress-summary.json` with the reason. A stress
  test, not a forecast.
- **stress-quick** — a small stress run on test timing, used by `daemons/scripts/e2e-stress.sh`
  to check the mechanics (not a measure of capacity).
- **quick** — a short functional check (all user types from the start, busy traders
  and voters) used by `daemons/scripts/e2e-sim.sh` on test timing. Not a forecast.

A "day" is a protocol day: 8 windows (24 h in production, 2.4 h at 10x).

| Type | Behavior |
|---|---|
| casual | blesses on arrival; active in ~40% of windows, 1–2 transactions; ~25% of days off |
| regular | active in ~80% of windows, 1–4 transactions |
| heavy | every window, 10–30 transactions |
| hopingToLose | every window, a fixed count per user: 1, 2, 3, 5, 8, 13 or 20 (the BBBBB study) |
| accelerator | like regular; accelerates right after blessing and whenever allowed (up to 8) |
| trader | never blesses; swaps TAO/SOL a few times a day |
| whale | blesses, adds liquidity once, makes occasional large swaps |
| voter | like regular; votes on every proposal; now and then proposes a small AMM fee change |

## What it records

`$TAO_HOME/sim/sim.sqlite`: the seed, every user, every transaction a user paid for
(with the slot it landed in), each closed window's transactions per user counted by
the protocol's own rule (after the user's blessing, strictly inside the window's open
slots), every reward a user received, every action, and any failed check.
Every swap is also recorded in `trades` (user, window, buy or sell, the SOL and TAO that moved, read from the swap transaction's own token balance changes), and `status.json` sums them by user type (`trades`: swaps, buys, sells, SOL spent, TAO bought, TAO sold, SOL received), which the results view shows (decision HHHHHHHH). Only traders and whales swap today, and only on TAO/SOL; the arbitrage trader (IIIIIIII) comes with decision G.

`$TAO_HOME/sim/status.json` is a live summary, including the code version running. A restart resumes the same run, and each start is recorded with its code version (`starts`), so you can see when a fix went in.

## Per-window measurements

Once each window's voting closes, the simulator writes a row to `window_stats`: users,
planned, sent, too late, the users' transactions that count, the facts confirmed, how
long the indexer took to report them (median, 95th percentile, most), how many seconds
before the reporting deadline the last one was confirmed, what the keepers spent since
the previous row (fees, plus fact deposits they get back once a window settles), and the
machine's highest load and memory. `status.json` shows the latest row.

## Checks during every run (decision TTTTTTT, plus check 5)

1. a reward only goes to a user who made a successful transaction in that window;
2. nobody is paid twice for one window;
3. no window takes more blessings than it has slots;
4. the protocol's blessing and acceleration totals equal what the users paid.
5. every user transaction that counts by the protocol's rule became a confirmed fact. A miss records, per transaction, whether the indexer reported it, how many keeper votes it got, and whether the chain still has it (`missed_facts`).

A failed check is logged, recorded, shown in the results view's alerts, and sent to
your phone.
