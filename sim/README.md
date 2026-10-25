# The simulator (step 5f)

*Last updated 2026-10-25.*

Simulated users on a **practice chain**: real wallets doing real transactions —
blessings, mining attempts, accelerations, swaps, liquidity, proposals and votes —
so the keepers, the indexer and the programs see them exactly as they'd see people.
Every user pays their own transaction fees, as a real wallet would (only a transaction
the blessed wallet pays for is a mining attempt, decision EEEEE).

## Running it on the tower

```bash
sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh grassroots        # 10x speed, fresh chain at window 0
sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh grassroots --seed 42   # replay a run exactly
sudo /opt/ziran/ziran-protocol/deploy/sim-stop.sh                    # stop the users (the chain keeps going)
journalctl -fu ziran-sim@grassroots                                # watch the users arrive and act
```

`sim-start.sh` switches the tower to the right speed, updates the code, starts a fresh
practice chain (wiping the old one and its results), then the users. The chain has
**no operators of its own**: the users wait until you join 3 keepers and an indexer from
the site's Keepers page (funded from your practice wallet; see `deploy/README.md`). The
keepers then start Genesis themselves. At 10x the first window opens after the 2.4-hour
Genesis countdown; the day-one users are there already and bless as soon as it opens.

On the current tower (54E) the practice chain and the simulator run the pre-rename code under
`/opt/tao`, and the `/opt/ziran` commands above refuse there; see the "This tower today" note
at the top of `deploy/README.md`.

## Scenarios (`scenarios/*.json`)

- **grassroots** — the default: about 5 users on day one, growing roughly 2.3% a day
  (about doubling each month), with occasional "word got out" jumps and about 20%
  drifting away within a month. **No limit on users (12A): the blessing slots are the
  limit** — see "Arrivals" below.
- **stress** — the stress test (5f-ii-b): 90 new users every window up to 720, filling
  every blessing slot, each window's transactions per user 1.25x the previous window's, until
  more than 1% of transactions go unconfirmed in 2 windows in a row (the ceiling) or 18
  mining windows pass - or the chain stops moving (no window closed for 3 window-lengths,
  KKKKKKKK; on the tower's first stress run the keepers ran out of SOL and it waited forever).
  Then it stops the users and writes `stress-summary.json` with the reason. A stress
  test, not a forecast. The keepers and indexers are the ones you joined, so how many
  there are and which machines they run on is part of what it measures.
- **stress-quick** — a small stress run on test timing, used by `daemons/scripts/e2e-stress.sh`
  to check the mechanics (not a measure of capacity).
- **cap-quick** — one bot at 60 transactions a window, for `daemons/scripts/e2e-cap.sh`
  (the attempt cap, 49A).
- **quick** — a short functional check (all user types from the start, busy traders
  and voters) used by `daemons/scripts/e2e-sim.sh` on test timing. Not a forecast.

A "day" is a protocol day: 8 windows (24 h in production, 2.4 h at 10x).

| Type | Behavior |
|---|---|
| casual | blesses on arrival; active in ~40% of windows, 1–2 transactions; ~25% of days off |
| regular | active in ~80% of windows, 1–4 transactions |
| heavy | every window, 10–30 transactions |
| hopingToLose | every window, a fixed count per user: 1, 2, 3, 5, 8, 13 or 20 (the BBBBB study) |
| accelerator | like regular; accelerates right after blessing and whenever allowed (up to 7, the protocol's limit) |
| trader | never blesses; swaps a few times a day in either pool, buying and selling, 0.5–3% of the pool a swap |
| whale | blesses, adds liquidity once, makes occasional large swaps (5–15% of the pool) |
| voter | like regular; votes on every proposal; now and then proposes a small AMM fee change |
| holder | never blesses; buys a little ZIRAN once or twice on arriving, then again every 2–5 days, double the size after a 15% dip (12Q) |
| splitter | 12T: one person running 10 blessed wallets, spreading a heavy user's 10–30 transactions a window evenly over them; holds everything and stays |
| arbitrageur | not part of the mix: one from day one, a second once 100 users have arrived; trades the two pools against each other |
| outsideLp | 47B/47C: not part of the mix - one arrives each time the protocol's ZIRAN/SOL pool reaches 25, 50 and 100 SOL; buys its ZIRAN in the protocol's pool, then makes (or adds to) the outside pool with it |
| outsideTrader | 47D: not part of the mix - 5% of the scenario's arrivals once a provider is in (at least one); trades only in the outside pool, a few times a day, leaning against its price like the traders (`buyBias` 0.5: neutral) |
| bot | 46A: 3% of arrivals; blesses, then keeps its own steady rate of 100–3,000 transactions a day (drawn on arrival), spread over every window; holds, never trades |

## Arrivals (12A–12C)

- **By the window.** A day's ordinary newcomers are spread over its 8 windows. A "word
  got out" jump's newcomers land together, inside one or two windows (`spikeWindows`) -
  so a jump bigger than a window's blessing slots fills them, and the rest are turned
  away ("no blessing slots left") and try again next window.
- **The line.** Newcomers who mean to bless and haven't yet are waiting. New users come
  in only while that line is shorter than `waitingWindows` windows' worth of slots (2 in
  grassroots: 162 in chapter 1, 2 in chapter 81). The rest are still owed by the curve
  and come as soon as the line moves. So once the curve outgrows the slots, every
  window's slots fill and arrivals run at the slots' pace - up to the protocol's 215,859.
- **The safety** (`hold`). If more than 1% of the users' transactions go unconfirmed in
  2 windows in a row, new users stop arriving and your phone gets an alert; they start
  again after 8 windows in a row with nothing missed. That number of users is about
  where the machine stops keeping up. The users already there carry on.
- Each window's log line says how many are waiting to bless, the slots, and how many more
  the curve owes; `status.json` has the same under `arrivals`, and the readout prints it.
- A scenario can still set a `cap` (the quick check does). Stress runs keep their own
  rule: a set number of users per window, straight in.

## The splitter and the daily rhythm (12T–12W)

- **The splitter** tests whether spreading activity over many wallets pays (rewards by
  participation go by transactions^0.7, so ten wallets with 2 each weigh more than one
  with 20 - at a cost of 0.1 SOL a wallet). 2% of arrivals. Each is one arrival on the
  curve and 10 wallets; it takes 10 blessing slots. `status.json` has `mined.splitting`:
  heavy users beside splitters - people, wallets, transactions that counted, ZIRAN mined,
  SOL spent, ZIRAN per transaction, per SOL spent and per person - and the readout prints
  it as "does splitting pay?".
- **The rhythm** (`rhythm.byWindow`): casual, regular, accelerator and voter users make
  half their usual transactions in a day's first two windows and half as many again in
  its sixth and seventh; a day's total is unchanged on average. Heavy and "hoping to
  lose" users and splitters keep their own pace.

## Bots and their ceiling (46A, 46H)

- **Bots** are the heavy end the operators pay for: wallets running scripts, hundreds or
  thousands of transactions a day. Each keeps its rate every window (its day's count over
  the 8 windows, the odd fraction going one way or the other), whatever the daily rhythm.
- **The ceiling** (`bots.ceilingPerWindow`; grassroots 5,000, not measured) is a safety
  for the tower: if all the bots together ask for more in a window, each is cut in
  proportion so the window takes exactly the ceiling, and the log says so. Each window's
  bots, what they wanted and what was planned are in `bot_windows`; `status.json`'s `bots`
  sums it up (how many, their rates, their share of everything planned for mining, windows held)
  and the results page and the readout show it.
- What they cost the operators is on the results page's "Is operating worth it?" table
  (46G): pay against the node plan and fees, at this run's size.
- **The cap (49A):** only a wallet's first 50 transactions in a window count. What lands past
  50 is in `window_tx.over_cap` and `status.json` `bots.overCap`, and isn't checked by the
  operators. A bot's attempts go out up to 8 at once (`BOT_IN_FLIGHT`), beside everyone
  else's. The `cap-quick` scenario (one bot at 60 a window) is the cap's own check:
  `daemons/scripts/e2e-cap.sh`.

## The outside pool (47A-47F)

- **What it is:** a practice-only program, `ziran-outside-dex` - plain pools anyone can make,
  a 0.25% fee that stays with the pool's own providers, nothing to the protocol. It stands
  for the markets ZIRAN will trade in on mainnet that the protocol doesn't own. Never on
  mainnet (and not on devnet yet). The app doesn't show it.
- **Who uses it:** outside providers (who buy their ZIRAN in the protocol's pools first, a
  real purchase) and outside traders (`outside` in the scenario; grassroots: providers at
  25, 50 and 100 SOL in the protocol's ZIRAN/SOL, each 10-30% of its size; traders 5% of
  arrivals). How much outside demand there is, is a dial - not a forecast.
- **The arbitrageur** now compares all three pools - the protocol's ZIRAN/SOL and
  ZIRAN/USDC and the outside ZIRAN/SOL - and trades the pair that leaves the most, when the
  gap beats both pools' own fees plus its margin; still one transaction that can't lose.
- **What it shows** (`status.json` `market.outside` and `market.arbitrage`, the results page,
  the readout): the outside pool's price and its gap to the protocol's ZIRAN/SOL, its
  providers and traders; the fees arbitrage paid the protocol's pools beside all their swap
  fees, what the protocol's own liquidity earned of them, and the operators' part (20% of
  what the protocol's liquidity earns in SOL or USDC, in both phases; its ZIRAN-side fees stay
  in the pool in Genesis, and in the Eternal Journey 40% of them go to the chapter burn). In dollars at today's prices.
- Trades there are in `trades` with pool `out`; each deposit in `outside_lp`; arbitrage
  round trips in `arbs` with the pool bought in and the one sold in.

## Realistic users (piece 3)

- **Miners sell.** Each mining user gets one habit on arrival (`selling` in the scenario):
  30% hold everything, 30% sell half of each reward, 20% sell all of it, 20% **cover their
  costs** (12G, 12P) - they sell only enough to earn back their blessing gift, any
  accelerations and their fees, and hold the rest; as fees add up they sell a little more,
  never for less than 0.01 SOL at a time (`coverMinSol`). A reward's share is sold some time
  in the next window, in whichever pool pays more dollars for it. The sale is a transaction
  the miner pays for, so it counts as a mining transaction in its window. "Hoping to lose"
  users and whales always hold. Stress runs: everyone holds (the load there is the mining
  transactions).
- **Some miners also buy (12O).** 20% of the mining users (`minerBuys`), whatever their
  selling habit, buy a little ZIRAN with SOL about every 2–5 days (each keeps its own
  interval): 0.2–1% of the pool's SOL a time. What their sales brought in is spent first.
- **Holders keep buying (12Q).** 10% of arrivals. After their first purchases they buy
  again every 2–5 days, and twice the size when the price is 15% or more under its average
  over about the last day.
- **Small liquidity providers (12R).** 10% of the mining users (`minerPairs`) pair half of
  the ZIRAN they hold free with the SOL that matches it in ZIRAN/SOL, once the SOL side is
  worth 0.2 SOL - once each. A quarter of them take it all out again 10–40 days later.
- **Leaving (12E, 12S).** Half of the users who drift away (`leaving`) sell out over their
  last day: any liquidity comes out, and an eighth of what they hold is sold each window,
  all of it by the last. "Hoping to lose" users never do (their transactions per window are
  fixed).
- **Sizes follow the pool** (`swapPoolShare`): a buy is that share of the pool's quote side,
  a sell that share of its ZIRAN side. A whale's liquidity deposit is capped so its buy is
  at most 15% of the pool's SOL.
- **Traders** hold SOL and stand-in USDC, pick an open pool at random, and lean against the
  price: an even chance of buying at the average over about the last window, less after a
  rise, more after a dip.
- **The arbitrageur** looks at both pools several times a window (`checksPerWindow`). When
  their dollar prices are more than 1% apart (both fees plus `minGap`), it buys ZIRAN in the
  cheaper pool and sells it in the dearer one in one transaction, sized for the most
  profit - which leaves the prices about 0.6% apart. The transaction fails as a whole
  unless the sale brings back at least what it paid, so a round trip never loses. What it
  takes (dollars out minus in) comes out of the pools; `status.json` and the results page
  show the total.
- **Stand-in USDC** for traders and arbitrageurs is bought by the simulator's own wallet
  at the practice exchange, with SOL, at Pyth's price less 0.30% - the only way stand-in
  USDC is made; the setup hands none out. On a chain with no practice exchange, users get
  no USDC, so nobody trades ZIRAN/USDC and there is no arbitrage. Top-ups of SOL and USDC
  are the outside world's money coming in.
- **Accelerators** wait out the cooldown between accelerations (3 days; 7.2 hours at 10x;
  read from the chain) rather than trying and being refused.

## What it records

`$ZIRAN_HOME/sim/sim.sqlite`: the seed, every user, every transaction a user paid for
(with the slot it landed in), each closed window's transactions per user counted by
the protocol's own rule (after the user's blessing, strictly inside the window's open
slots), every reward a user received, every action, and any failed check.
Liquidity a small provider adds, and any that is taken out, is recorded in `lp_moves`. Every swap is also recorded in `trades` (user, window, buy or sell, the SOL and ZIRAN that moved, read from the swap transaction's own token balance changes), and `status.json` has **ZIRAN mined against ZIRAN sold** (`mined`, 12M: by user type and by the mining users' selling habit - users, mined, sold, bought, put into liquidity, holding now; the readout prints both tables), and sums them by user type (`trades`: swaps, buys, sells, SOL spent, ZIRAN bought, ZIRAN sold, SOL received), which the results view shows (decision HHHHHHHH). Each trade records its pool (`pool`: `sol` or `usdc`; the `sol` column holds the quote token that moved - lamports or USDC units). An arbitrage round trip is one transaction and two trades, with its dollars in and out in `arbs`; `gaps` samples how far apart the two pools' dollar prices are; `status.json`'s `market` sums them up (the gap now, typical over the run and lately; round trips and what they took).

`$ZIRAN_HOME/sim/status.json` is a live summary, including the code version running. A restart resumes the same run, and each start is recorded with its code version (`starts`), so you can see when a fix went in.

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
4. the protocol's blessing and acceleration totals equal what the users paid, plus what
   wallets the simulator doesn't run paid.
5. every user transaction that counts by the protocol's rule became a confirmed fact. A miss records, per transaction, whether the indexer reported it, how many keeper votes it got, and whether the chain still has it (`missed_facts`).

**Wallets the simulator doesn't run (12L).** Your own practice wallets bless, accelerate
and get mined like anyone's. Checks 4 and 5 leave them out: their gifts and
accelerations are counted from the chain's blessing records, and their facts from the
indexer's list (each looked up on the chain). `window_stats.outside` is how many of a
window's facts were theirs. A check fails only for what they don't explain.

A failed check is logged, recorded, shown in the results view's alerts, and sent to
your phone.
