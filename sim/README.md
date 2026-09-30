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
`$TAO_HOME/sim/status.json` is a live summary, including the code version running. A restart resumes the same run, and each start is recorded with its code version (`starts`), so you can see when a fix went in.

## Checks during every run (decision TTTTTTT, plus check 5)

1. a reward only goes to a user who made a successful transaction in that window;
2. nobody is paid twice for one window;
3. no window takes more blessings than it has slots;
4. the protocol's blessing and acceleration totals equal what the users paid.
5. every user transaction that counts by the protocol's rule became a confirmed fact. A miss records, per transaction, whether the indexer reported it, how many keeper votes it got, and whether the chain still has it (`missed_facts`).

A failed check is logged, recorded, shown in the results view's alerts, and sent to
your phone.
