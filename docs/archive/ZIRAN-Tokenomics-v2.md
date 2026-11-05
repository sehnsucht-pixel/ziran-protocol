# Ziran Protocol
## Tokenomics v2.0: Complete Economic Specification

*Last updated 2026-10-31.*

> "Know contentment, and you will not be disgraced.  
> Know when to stop, and you will not be in danger."  
> *— Lao Tzu, Tao Te Ching, Chapter 44*

---

## Executive Summary

Ziran Protocol is a token economy with a fixed supply and a fair launch: no team allocation, no pre-sale, no admin keys. This document describes every economic rule as the on-chain programs build it. The formulas are plain arithmetic. Figures marked **estimate** are worked examples; their assumptions are stated next to them.

**Key Metrics:**
- Total Supply: 100,000,000 ZIRAN (fixed; minted only by mining, during Genesis)
- Burn Floor: 10,000,000 ZIRAN (chapter burns in the Eternal Journey stop there)
- Blessing Gift: 0.1 SOL (one-time, permanent)
- Max Blessed Wallets: 215,859
- Mining Odds: 1/16 (6.25%) per counted transaction

---

## Table of Contents

1. [Supply Mechanics](#supply-mechanics)
2. [Emission Schedule](#emission-schedule)
3. [Reward Distribution](#reward-distribution)
4. [Maturation System](#maturation-system)
5. [Blessing Economics](#blessing-economics)
6. [AMM Fee Structure](#amm-fee-structure)
7. [Burn Mechanics](#burn-mechanics)
8. [Treasury Economics](#treasury-economics)
9. [Operator Economics](#operator-economics)
10. [Governance, Upgrades and Sunset](#governance-upgrades-and-sunset)
11. [Economic Scenarios](#economic-scenarios)

---

## Supply Mechanics

### Fixed Supply

```
TOTAL_SUPPLY = 100,000,000 ZIRAN   (9 decimals, classic SPL token)
```

ZIRAN is minted only by mining, one character's reward at a time, and only by the mining program. The program enforces the 100M cap on every mint. Once every Genesis window has settled, the mint authority is removed for good. If a wind-down begins during Genesis, minting also ends for good once the open windows settle, so the supply then stays below 100M forever.

### Supply States

| State | Supply | What happens |
|-------|--------|--------------|
| Genesis | 0 → 100M | One character revealed per 3-hour window; each pays its reward |
| Eternal Journey | 100M → down toward 10M | No minting; chapter burns of the protocol's ZIRAN fee carve-out |
| At the burn floor | 10M | Chapter burns stop; the burn vault goes back to the pools |

The 10M floor limits **chapter burns only**. Holders may burn their own ZIRAN at any time. At sunset (see Governance), all protocol-owned ZIRAN is burned and holders burn ZIRAN to claim the protocol's assets; those exit burns ignore the floor.

### Circulating Supply

```
Supply = Total minted − Total burned (by chapter burns, holders, and at sunset)
```

---

## Emission Schedule

### Base Parameters

```
Reward per character  = 100,000,000 / 5,288 = 12,500,000 / 661 = 18,910.741301059 ZIRAN
Total characters      = 5,288 (Wang Bi edition)
Total chapters        = 81
```

The program works with the exact fraction. The last character also receives the 8-base-unit remainder, so exactly 100,000,000 ZIRAN is minted in all.

### Chapter-by-Chapter Emission

Every character pays the same flat reward. Chapter position doesn't change it. Scarcity comes from the shrinking number of blessing slots (see Blessing Economics), not from front-loaded rewards.

| Chapter | Characters | Reward/Char | Chapter Total | Cumulative |
|---------|------------|-------------|---------------|------------|
| 1 | 59 | 18,910.74 | 1,115,734 | 1,115,734 |
| 2 | 88 | 18,910.74 | 1,664,145 | 2,779,879 |
| 3 | 67 | 18,910.74 | 1,267,020 | 4,046,899 |
| 5 | 45 | 18,910.74 | 850,983 | 5,692,133 |
| 10 | 69 | 18,910.74 | 1,304,841 | 10,079,425 |
| 20 | 132 | 18,910.74 | 2,496,218 | 22,995,461 |
| 40 | 21 | 18,910.74 | 397,126 | 50,321,483 |
| 60 | 48 | 18,910.74 | 907,716 | 73,978,820 |
| 80 | 75 | 18,910.74 | 1,418,306 | 98,922,088 |
| 81 | 57 | 18,910.74 | 1,077,912 | 100,000,000 |

### Timing

- One window per character: 3 hours.
- A 12-hour meditation after each chapter: no mining, no blessing.
- Genesis lasts about 701.5 days (5,288 windows × 3 hours = 661 days, plus 81 meditations of 12 hours = 40.5 days, the last after chapter 81), a little under two years.
- Genesis can start only once at least 3 keepers are on the duty list and at least one indexer has joined; then a 24-hour countdown runs.

### Character Length by Chapter (Wang Bi Edition)

```
Chapter  1:  59 chars | Chapter 28:  86 chars | Chapter 55:  79 chars
Chapter  2:  88 chars | Chapter 29:  58 chars | Chapter 56:  66 chars
Chapter  3:  67 chars | Chapter 30:  75 chars | Chapter 57:  88 chars
Chapter  4:  42 chars | Chapter 31: 117 chars | Chapter 58:  70 chars
Chapter  5:  45 chars | Chapter 32:  70 chars | Chapter 59:  64 chars
Chapter  6:  25 chars | Chapter 33:  38 chars | Chapter 60:  48 chars
Chapter  7:  49 chars | Chapter 34:  61 chars | Chapter 61:  82 chars
Chapter  8:  50 chars | Chapter 35:  43 chars | Chapter 62:  80 chars
Chapter  9:  39 chars | Chapter 36:  56 chars | Chapter 63:  79 chars
Chapter 10:  69 chars | Chapter 37:  50 chars | Chapter 64: 125 chars
Chapter 11:  49 chars | Chapter 38: 129 chars | Chapter 65:  69 chars
Chapter 12:  49 chars | Chapter 39: 134 chars | Chapter 66:  78 chars
Chapter 13:  81 chars | Chapter 40:  21 chars | Chapter 67:  99 chars
Chapter 14:  94 chars | Chapter 41:  95 chars | Chapter 68:  43 chars
Chapter 15:  96 chars | Chapter 42:  73 chars | Chapter 69:  54 chars
Chapter 16:  67 chars | Chapter 43:  39 chars | Chapter 70:  47 chars
Chapter 17:  44 chars | Chapter 44:  37 chars | Chapter 71:  28 chars
Chapter 18:  26 chars | Chapter 45:  40 chars | Chapter 72:  45 chars
Chapter 19:  45 chars | Chapter 46:  45 chars | Chapter 73:  64 chars
Chapter 20: 132 chars | Chapter 47:  36 chars | Chapter 74:  59 chars
Chapter 21:  71 chars | Chapter 48:  40 chars | Chapter 75:  54 chars
Chapter 22:  78 chars | Chapter 49:  64 chars | Chapter 76:  54 chars
Chapter 23:  88 chars | Chapter 50:  80 chars | Chapter 77:  79 chars
Chapter 24:  47 chars | Chapter 51:  72 chars | Chapter 78:  65 chars
Chapter 25:  85 chars | Chapter 52:  72 chars | Chapter 79:  40 chars
Chapter 26:  47 chars | Chapter 53:  52 chars | Chapter 80:  75 chars
Chapter 27:  91 chars | Chapter 54:  91 chars | Chapter 81:  57 chars

TOTAL: 5,288 characters
```

---

## Reward Distribution

### What counts as a mining attempt

Any successful transaction that a blessed wallet pays the fee for, landing while a window is open, after the wallet was blessed. Failed transactions and transactions the wallet only co-signed don't count. Indexers report these; the keepers on duty check each one against the chain and confirm it by a 2/3 vote. Only a wallet's first 50 confirmed transactions in a window count (in practice its first 50 by slot); any more are ignored. The cap is fixed and recorded in the genesis record. Once the window's reporting deadline (about 30 minutes after it closes) has passed, the program takes one outcome roll from the next 32 blocks. Each attempt matches when the last hex digit of SHA-256(transaction signature ‖ roll) equals the character's digit: 1 chance in 16.

### Per-Character Allocation

Each window's full character reward is minted and shared like this:

```
Character reward: 18,910.74 ZIRAN
├─ Treasury: 10%                       → paired into the protocol's own pools
└─ Community: 90%
    ├─ Hash winner pool: 54%           → split equally among wallets that matched
    ├─ Participation pool: 31.5%       → non-winners, weighted by attempts^0.7
    └─ Lottery pool: 4.5%              → one wallet, drawn at random
```

Every payout is then multiplied by the receiving wallet's **maturation** (see below). The matured part goes to the wallet; the rest goes to the treasury and is paired into the pools. Payouts are automatic: keepers send them, nobody claims.

### Hash Winner Pool (54%)

```
Per winner        = Hash pool / number of winning wallets
Paid to wallet    = Per winner × wallet maturation
To treasury       = Per winner − paid to wallet
```

A wallet counts once as a winner however many of its attempts matched. If nobody matched, the whole 54% joins the participation pool (85.5% in all for that character).

### Participation Pool (31.5%)

```
Score(wallet)     = attempts ^ 0.7         (attempts = its confirmed attempts in the window, at most 50)
Share(wallet)     = Score / sum of all non-winners' scores × Participation pool
Paid to wallet    = Share × wallet maturation
```

The 0.7 power gives diminishing returns per wallet: twice the attempts earns about 1.6 times the score. At most 50 attempts count, so the score tops out at 50^0.7 ≈ 15.5.

### Lottery Pool (4.5%)

One wallet takes the whole pool. Every participant has one entry, hash winners included. The draw uses the hash of a block produced at least 32 slots after the window is finalized, so nobody can pick the moment. The payout is multiplied by the winner's maturation.

### When a pool has nobody to pay

If a window has no non-winning participants, the participation pool goes to the treasury. If it has no participants at all, the whole reward goes to the treasury. Every character's full reward is therefore always minted.

### What holds against one large player

- Per wallet: at most 50 attempts count in a window; attempts^0.7 shrinks each extra attempt's weight; a wallet has one lottery entry; the hash pool is split per winning wallet, not per matching transaction.
- A person can bless many wallets (within the window's slots) and spread attempts across them. Per-wallet counting helps that person. The participation weight grows slower than attempts (attempts^0.7), so 10 wallets with 2 attempts each outweigh 1 wallet with 20. The hash pool and the lottery count wallets, so more wallets mean more chances on both. The 50-attempt cap gives a very heavy user one more reason to split.
- What stands against splitting is cost: each wallet takes a 0.1 SOL blessing gift and one of the window's slots, and each new wallet starts at 50% maturation. Whether splitting pays overall is still being measured. No claim is made either way.

### Example Distribution (any character)

```
Character reward: 18,910.74 ZIRAN

Treasury (10%):   1,891.07 ZIRAN
Community (90%): 17,019.67 ZIRAN

With 5 hash winners, each at 75% maturation:
├─ Hash pool: 10,211.80 ZIRAN
│   ├─ Per winner, paid:      2,042.36 × 0.75 = 1,531.77 ZIRAN
│   └─ Per winner, unmatured: 2,042.36 × 0.25 =   510.59 ZIRAN → treasury
├─ Participation pool: 5,956.88 ZIRAN (by score, to non-winners, × maturation)
└─ Lottery: 850.98 ZIRAN (one wallet, × maturation)
```

---

## Maturation System

### Base Maturation Curve

```
Natural maturation = 50% + 50% × (time since blessing / 70 days)     (about 0.714% a day)
Total maturation   = min(100%, natural maturation + 5% × accelerations bought)
```

Time is measured from on-chain timestamps, to the second. The rate is exactly 50% over 70 days, so a wallet reaches exactly 100% on day 70. For a payout, the wallet's maturation is read each time keepers confirm one of its attempts in that window, and the last reading is used. Confirmations can come up to 30 minutes after the window closes, so a boost bought in that half hour counts for that window only if one of the wallet's attempts is confirmed after it. A boost bought after the reporting deadline never counts for that window. Maturation belongs to the wallet, not to the tokens.

### Maturation Timeline (Natural)

| Day | Maturation | Day | Maturation |
|-----|------------|-----|------------|
| 0 | 50.0% | 40 | 78.6% |
| 7 | 55.0% | 50 | 85.7% |
| 14 | 60.0% | 60 | 92.9% |
| 21 | 65.0% | 70 | 100.0% |
| 28 | 70.0% | 70+ | 100.0% |
| 35 | 75.0% | | |

### Acceleration

- Up to 7 accelerations per wallet, each adding +5% at once.
- The first costs 0.1 SOL; each one after costs 1.5 times the last.
- At least 3 days between accelerations; no wait before the first.
- A boost that would pass 100% is capped at 100%. A wallet already at 100% can't buy one.
- Acceleration SOL goes to the treasury's pending SOL and from there into the protocol's pools, like blessing gifts.
- No accelerations in the Eternal Journey.

| Acceleration | Cost (SOL) | Cumulative Cost | Total Bonus |
|--------------|------------|-----------------|-------------|
| 1 | 0.1 | 0.1 | +5% |
| 2 | 0.15 | 0.25 | +10% |
| 3 | 0.225 | 0.475 | +15% |
| 4 | 0.3375 | 0.8125 | +20% |
| 5 | 0.50625 | 1.31875 | +25% |
| 6 | 0.759375 | 2.078125 | +30% |
| 7 | 1.1390625 | 3.2171875 | +35% |

**Fastest path, starting at blessing (day 0):**

| Day | Acceleration # | Maturation (natural + bonus) |
|-----|---------------|---------------------------|
| 0 | 1st | 50.0% + 5% = 55.0% |
| 3 | 2nd | 52.1% + 10% = 62.1% |
| 6 | 3rd | 54.3% + 15% = 69.3% |
| 9 | 4th | 56.4% + 20% = 76.4% |
| 12 | 5th | 58.6% + 25% = 83.6% |
| 15 | 6th | 60.7% + 30% = 90.7% |
| 18 | 7th | 62.9% + 35% = 97.9% |
| 21 | — | 65.0% + 35% = 100% |

Full maturation takes about 21 days at the fastest, for about 3.22 SOL. There is no 8th acceleration: after the 7th, time alone closes the last 2.1% in 3 days, the same day an 8th would have reached.

### Unmatured Rewards

Unmatured parts go to the treasury and are paired into the pools at the next settlement.

```
Estimate: 1,000,000 ZIRAN paid out to wallets averaging 55% maturation
├─ To wallets:  550,000 ZIRAN
└─ To treasury: 450,000 ZIRAN → paired into the pools
```

Early in Genesis, the 10% allocation plus unmatured parts can be more than half of each character's reward: 55% when every wallet paid is fresh at 50% maturation.

---

## Blessing Economics

### Blessing Gift

```
Blessing gift = 0.1 SOL per wallet, one time, permanent. Immutable.
```

It's a gift to the protocol, not a fee. The wallet being blessed signs and pays for itself. Blessing happens only while a window is open. There's none during meditations, and none in the Eternal Journey: the blessed set is fixed when Genesis ends.

### Slot Availability

Slots open per window (one window per character) and shrink by chapter. Slots a window doesn't use are gone for good.

```
Slots in a window = max(1, 82 − chapter)

Each window in Chapter 1:  81 slots
Each window in Chapter 10: 72 slots
Each window in Chapter 40: 42 slots
Each window in Chapter 81:  1 slot
```

With rewards flat, the shrinking slots are the protocol's only scarcity mechanism. Blessing early secures a *place* in mining while slots are plentiful, not a larger *share*.

### Total Blessed Wallet Capacity

```
MAX_BLESSED_WALLETS = Σ over chapters (characters in chapter × (82 − chapter)) = 215,859
```

This is a ceiling, reached only if every window's slots fill.

### Where Blessing SOL Goes

```
0.1 SOL blessing gift → treasury's pending SOL → paired at the next window settlement:

1. The deposit float is topped up first (at most half of the SOL being paired; see Treasury).
2. The rest splits 60 / 40:
   ├─ 60% → ZIRAN/SOL pool, paired with the treasury's waiting ZIRAN
   └─ 40% → converted to USDC → ZIRAN/USDC pool
```

None of it goes to any team or to operations. The float's SOL isn't spent: it comes back as the records it paid for close. The USDC conversion only has to return 99% of the SOL's value at the Pyth oracle price, and whatever the swap returns above that is the converting keeper's pay (see Treasury).

---

## AMM Fee Structure

### Pools

Two independent constant-product pools, **ZIRAN/SOL** and **ZIRAN/USDC**. Each swap uses the pool the trader picks. Their prices are not synced by the program; arbitrage between them keeps them close. Anyone can add or remove liquidity at the pool's ratio and receives standard LP tokens. Every swap and withdrawal carries a minimum-out, and there's no cap on trade size.

The 60/40 split is how the **protocol's own pairings** are divided between the two pools. It's not a rule for all liquidity.

### Trading Fee

```
Swap fee = 0.30% by default, governable between 0.10% and 0.50%. One fee for both pools.
```

The fee is paid in the token the trader puts in and stays in the pool's reserves (so it compounds for every LP).

### The Protocol's Share (as built)

The protocol is itself a liquidity provider. It takes a share only of the fees its **own** liquidity earns. **Outside LPs keep 100% of the fees their liquidity earns, on both sides.**


Of the fees that protocol-owned liquidity earns, 60% always stays in the pool, reinvested for every LP. The other 40% is the **carve-out**. What happens to it depends on which token the fee was paid in:

```
Fees paid in SOL or USDC (by buyers), Genesis and Eternal Journey alike:
  60% stays in the pool
  40% carve-out, paid out as SOL/USDC:
     ├─ 50% → Treasury reserve (the backing)
     ├─ 40% → Keeper pool
     └─ 10% → Indexer pool

Fees paid in ZIRAN (by sellers):
  Genesis:          100% stays in the pool
  Eternal Journey:  60% stays in the pool
                    40% carve-out → the burn vault, burned at each chapter's end

On each swap, the carve-out owed = 40% × fee × (protocol LP ÷ all LP)
```

So of the SOL/USDC fees that protocol-owned liquidity earns: treasury reserve 20%, keepers 16%, indexers 4%, and 60% stays in the pool. Operators and the treasury get **no ZIRAN** from fees. The keeper/indexer split is 40/10 of the carve-out today. It is planned to move with the number of blessed wallets, within limits set on devnet.

### How a carve-out is taken

A permissionless crank (keepers run it about every 10 minutes) takes what is owed **out of the pool, in its own token**: SOL/USDC for the operations carve-out, ZIRAN for the burn carve-out. To pay for it, the pool burns just enough of the **protocol's own** LP units that no other LP unit loses value: the pool's √(reserve × reserve) per LP unit never goes down. Outside LPs are never touched.

Because each carve-out takes only one token out of the pool, it moves the price very slightly. Taking SOL/USDC out nudges the ZIRAN price down a hair. Taking ZIRAN out (to burn) nudges it up a hair. Each nudge is the size of a fee: tiny.

No ZIRAN is ever minted for operators, and none is paid to them.

### Fee Example (estimate)

```
Assumptions: $10,000 of swaps, half buys (SOL/USDC in) and half sells (ZIRAN in),
             fee 0.30%, the protocol owns all the liquidity (as at launch), ZIRAN at $0.01.

Fees on buys:  $5,000 × 0.30% = $15.00
├─ Stays in pool (60%):  $9.00
└─ Carve-out (40%):      $6.00, paid in SOL/USDC
    ├─ Treasury (50%):   $3.00 → reserve
    ├─ Keepers  (40%):   $2.40
    └─ Indexers (10%):   $0.60

Fees on sells: $5,000 × 0.30% = $15.00
├─ Genesis:          all $15.00 stays in the pool
└─ Eternal Journey:  $9.00 stays in the pool;
                     $6.00 (600 ZIRAN) → burn vault, burned at the chapter's end
```

As outside LPs join, the protocol's share of the LP falls, and both carve-outs shrink in proportion.

---

## Burn Mechanics

### What burns (as built)

Burns happen only in the **Eternal Journey**, at the end of each chapter. What burns is the ZIRAN carve-out described above: 40% of the ZIRAN fees that protocol-owned liquidity earns. It goes straight from the pools into the burn vault.

```
On each ZIRAN-in swap in the Eternal Journey:
  burn carve-out owed += 40% × fee × (protocol LP ÷ all LP)
  (taken out of the pool into the burn vault by the fee crank)

At each chapter's end (a permissionless crank):
  burn the whole vault, but never below 10,000,000 ZIRAN supply;
  anything that can't be burned goes back to the pools.

Once supply is at the floor: the vault goes back to the pools.
```

The pools learn that the Eternal Journey has begun from the treasury. It is a one-time step that anyone can run; keepers do it automatically.

During Genesis nothing burns: all ZIRAN fees stay in the pools. Any other ZIRAN that reaches the treasury's waiting room in the Eternal Journey goes back to the pools; none of it is burned.

### How big burns are

```
Burned per day (in dollars of ZIRAN) = Sell-side volume × fee × protocol LP share × 40%

Burned per day (in ZIRAN) = that ÷ ZIRAN price
```

**Estimates, not forecasts.** Assumptions: fee 0.30%; half of volume is sells; the protocol owns all the liquidity; ZIRAN at $0.01; a chapter (65.3 characters on average × 3 hours, plus a 12-hour meditation) lasts about 8.7 days.

Worked example: $100,000 a day of volume, half of it sells: $50,000 × 0.003 × 1 × 0.4 = $60 a day = 6,000 ZIRAN a day, about 2.2M ZIRAN a year.

| Daily volume | Burned per day | Per chapter (~8.7 days) | Per year |
|--------------|----------------|-------------------------|----------|
| $10,000 | $6 = 600 ZIRAN | ~5,200 ZIRAN | ~219,000 ZIRAN |
| $100,000 | $60 = 6,000 ZIRAN | ~52,000 ZIRAN | ~2.19M ZIRAN |
| $1,000,000 | $600 = 60,000 ZIRAN | ~522,000 ZIRAN | ~21.9M ZIRAN |
| $10,000,000 | $6,000 = 600,000 ZIRAN | ~5.2M ZIRAN | ~219M ZIRAN (more than the 90M that can ever burn) |

How to adjust: the figures scale in a straight line with sell volume and with the protocol's share of the liquidity. Halve them if the protocol owns half the liquidity. Divide the ZIRAN figures by 10 if ZIRAN is at $0.10 instead of $0.01. Burns in dollars grow with selling volume; burns in ZIRAN shrink as the price rises.

### What this means

At these rates the 10M floor is still decades away unless volume is very large. At the $100,000-a-day row, burning 90M ZIRAN would take about 41 years. At the $1,000,000-a-day row it would take about 4 years at $0.01, or about 41 years at $0.10. Only at very large volume, like the $10,000,000-a-day row, would the floor be reached within a few years (about 5 months at $0.01, about 4 years at $0.10). The burn is real, but at ordinary volumes it is small next to the supply.

### At the Floor

Once supply reaches 10M, chapter burns stop and the burn vault goes back to the pools. Fee income continues: the SOL/USDC carve-out keeps adding to the reserve and paying operators.

### Supply Over Time

Supply falls only while the Eternal Journey runs, by the amounts above, plus whatever holders burn themselves. How fast depends on selling volume, the protocol's share of the liquidity, and the ZIRAN price. None of these can be predicted, so no timeline is given here.

---

## Treasury Economics

### Treasury Income Sources

| Source | Where it goes |
|--------|---------------|
| Blessing gifts (0.1 SOL each) | Pending SOL → deposit float top-up, then pools (60% ZIRAN/SOL, 40% via USDC to ZIRAN/USDC) |
| Accelerations | Pending SOL → pools, as blessing gifts |
| Slashed operator stakes | Pending SOL → pools |
| Forfeited proposal bonds (2 SOL) | Pending SOL → pools |
| Forfeited challenge bonds (0.05 SOL) | Pending SOL → pools |
| 10% of each character's reward | ZIRAN waiting room → paired into the pools |
| Unmatured parts of payouts | ZIRAN waiting room → paired into the pools |
| Pools with nobody to pay, rounding dust | ZIRAN waiting room → paired into the pools |
| Treasury's share of protocol fees (20% of protocol-owned liquidity's SOL/USDC fees) | All to the SOL/USDC reserves, paid as SOL/USDC. No ZIRAN from fees reaches the waiting room |

### Pairing

A keeper cranks pairing once a window has fully settled. All pending SOL (after the float's top-up) and all waiting ZIRAN split 60/40. 60% goes into ZIRAN/SOL now. 40% of the SOL is queued for conversion to USDC, and 40% of the ZIRAN is queued for ZIRAN/USDC. Whatever doesn't match the pool's ratio is partly swapped in and then deposited too. The protocol never holds ZIRAN back to steer the price.

- **Consequence:** early in Genesis the treasury gets far more ZIRAN than there is blessing SOL to pair it with. So early pairings push the ZIRAN price down, sometimes hard. In one test, a window with no participants sent its whole reward to the treasury, and pairing 60% of it into a small pool dropped the price about 76%. Prices are expected to be volatile early and to steady as the pools grow.
- **Price guard:** pairing is refused while a pool's spot price is more than 5% away from its average over about the last 30 minutes (readings every 5 minutes). A sudden push just before pairing is refused; a steady trend passes.
- **First deposits:** the first pairing opens ZIRAN/SOL at whatever ratio came in. ZIRAN/USDC opens at ZIRAN/SOL's recent average price × the Pyth SOL/USD price.
- **In the Eternal Journey** any ZIRAN reaching the waiting room is set aside for the pools and paired as usual. The burn vault is filled only by the pools' ZIRAN carve-out, never from the waiting room.

### The USDC Conversion

A keeper runs it in one transaction:
1. The treasury lends the queued SOL.
2. The keeper swaps it.
3. The treasury must receive at least 99% of the SOL's value at the Pyth SOL/USD price, or the whole transaction is undone.

The price must be no older than 60 seconds, with a confidence band within 1%. The treasury always takes exactly 99% of the SOL's Pyth value; anything the swap pays above that is the keeper's.

- **Mainnet:** the swap is meant to go through Jupiter. That route is not built yet.

### The Deposit Float

Keepers create three kinds of records: one for each window itself, one tally per wallet per window (in older windows, one per confirmed transaction instead), and one payout record per wallet per window. Each needs a small rent deposit. The treasury's **deposit float** fronts that rent, and gets it back when each record closes - tallies, facts and payout records after their window settles, the window's own record 56 windows (7 days) later.

- **Target:** three times the busiest window's record rent so far, at least 1 SOL.
- **Topped up at pairing,** from pending SOL, before the 60/40 split, taking at most half of what is about to be paired. The other half (at least) is paired at once, so the pools open at the first pairing; early on they simply get less SOL until the float has filled.
- **Gifts:** anyone may also give SOL to the float directly (the Keepers page's "Give to the float"). It is spent only on record rent and returns as records close.
- **When the float can't cover a record,** the keeper pays, and that record's refund goes to the keeper.
- No keeper can keep float SOL: refunds return only to whoever paid. The float's balance, top-ups, payouts and shortfalls are public.
- **Open question:** what happens to the float's SOL at wind-down, and whether it counts as backing, is not yet decided. Today it is neither swept into the claim vaults nor counted.

### What the Treasury Holds

- **Reserves (the backing):** the SOL reserve (held as wrapped SOL) and the USDC reserve.
- **The protocol's LP tokens** in both pools. No instruction can withdraw them except at sunset.
- **Working accounts:** pending SOL, the USDC conversion queues (SOL, ZIRAN, USDC), the ZIRAN waiting room, the Eternal Journey burn vault, the deposit float.
- **Operator pools:** a keeper pool and an indexer pool. Fees fill them with SOL and USDC only; operators get no ZIRAN.

ZIRAN held by the protocol is never counted as backing.

### Backing

```
Backing per ZIRAN = (SOL reserve + USDC reserve
                   + SOL/USDC side of the protocol's LP positions) ÷ ZIRAN supply
```

The figure the protocol quotes prices SOL through its own two pools. Backing is **not** a price floor while the protocol runs, and ZIRAN earns no yield from it. The reserves can leave the treasury only one way: at sunset, through burn-to-claim, paid in kind (see Governance). Backing tells you what each ZIRAN would claim then.

### No Discretionary Spending

No admin key exists. No instruction pays out the reserves for marketing, grants, partnerships, sponsorships, airdrops or anything else. The only outflows are coded rules:
- operator pay from the operator pools;
- pairing into the pools;
- chapter burns;
- at sunset, burn-to-claim.

---

## Operator Economics

### Who operates

- **Keepers** take turns on duty. They check every reported transaction against the chain, vote, open and close windows, settle and pay rewards, and run the treasury and governance chores. 7 are on duty per window (governable 3-11). At least 3 must be on the duty list for Genesis to start or a window to open.
- **Seasoning:** keepers registered before Genesis starts are the founding keepers and go on duty at once. A keeper that joins later works for 14 days (seasoning) before it can be drawn for duty, vote on challenges or pauses, or be paid.
- **Standing down:** a keeper that misses 8 heartbeats in a row (a whole day) can be stood down from duty by anyone until its next heartbeat. At least 3 always stay on the duty list.
- **Indexers** watch the blessed wallets, sign each wallet's list of transactions for every window, and serve them to keepers. One indexer is enough to run, since keepers verify everything; more is better.

### Stake

Stake follows responsibility. Keepers decide which transactions count, so theirs is the larger stake. An indexer cannot forge anything (keepers check every report against the chain), so its stake is a bond for honest reports and half the size.

```
Required stake = max(floor, min(cap, protocol assets × rate ÷ SOL price))

Protocol assets = SOL/USDC reserves + SOL/USDC side of the protocol's LP,
                  valued at Pyth's averaged (EMA) SOL/USD price, refreshed at most once a day
```

| | Keeper | Indexer |
|---|---|---|
| Floor (fixed) | 1.0 SOL | 0.5 SOL |
| Rate (launch; governable) | 0.10% (0–0.20%) | 0.05% (0–0.10%) |
| Cap (fixed) | 5.0 SOL | 2.5 SOL |
| Uptime threshold for pay (governable) | 90% (85–99%) | 95% (90–99%) |
| Unstake cooldown | 7 days | 7 days |
| Grace when the requirement rises above the stake | 14 days, then no pay until topped up | same |

Examples, with SOL at $200:
- At $100,000 of protocol assets, the keeper requirement is 0.5 SOL, so the floor applies: 1.0 SOL (about $200). The indexer requirement is 0.25 SOL, so its floor applies: 0.5 SOL (about $100).
- At $10,000,000 of assets, the requirements are 50 SOL and 25 SOL, so the caps apply: 5.0 SOL and 2.5 SOL.

Stake is never slashed for downtime; low uptime only costs pay. Each operator has a separate withdrawal (cold) key: only it can unstake and withdraw, and the share of pay goes to it (a keeper's fee refund goes to its signing key, which paid the fees).

### Slashing

- **Keeper:** the whole stake, for vouching for a wallet's tally (or, in older windows, a transaction) that a challenge finds false, or for provable double-reporting in older windows (vouching for two versions of one transaction) (2/3 of the seasoned keepers who didn't vouch; anyone may challenge, with a 0.05 SOL bond that returns if they are right).
- **Indexer:** the whole stake, after 3 upheld bad reports within 56 three-hour periods, at most one per window. A bad report is a signed wallet list that 2/3 of the keepers on duty vote is false - an entry that isn't the wallet's, failed, or landed elsewhere - or that the indexer won't hand over (in older windows: a signed transaction report that was invented).

Slashed stake goes to the treasury's pending SOL and is paired into the pools. Nobody is paid for catching it.

### Daily Pay

A payout day is 8 periods of 3 hours. After each day, keepers crank a roll call and then the payouts:

- Each role's day pays **80%** of its pool's free balance (in SOL and USDC); 20% rolls on as a reserve.
- To be paid for a day, an operator must be active (a keeper must also be seasoned), meet its uptime threshold over the last 56 periods, be present in at least one of the day's periods, and not be past its stake grace.
- Pay is shared by **periods present** (1–8 of the day's 8).
- An indexer counts as present in a period only if it heartbeated *and* more than half of the keepers on duty marked that they reached it.
- **Keeper fee refund:** out of the keepers' SOL for the day, each keeper is first paid back 5,000 lamports for each counted transaction of protocol work (governable 1,000–50,000) - window work and the treasury, pool and governance chores alike - up to all of the day's SOL. The refund goes to the keeper's signing key, which paid the fees. If the day can't cover all refunds, every keeper gets the same fraction. The rest of the SOL, and all the USDC, is shared by periods present.

### Revenue Estimates

```
Keepers' daily pool inflow  = Buy volume × fee × protocol LP share × 16%   (paid in SOL/USDC)
Indexers' daily pool inflow = Buy volume × fee × protocol LP share × 4%    (paid in SOL/USDC)

Estimate: $100,000 daily volume, half of it buys, fee 0.30%, protocol owns all the liquidity:
  Buy-side fees      = $50,000 × 0.30% = $150 a day
  Keepers (16%)      = $24 a day → 5 keepers present all day: about $4.80 each
  Indexers (4%)      = $6 a day  → 3 indexers present all day: about $2.00 each
```

These are inflows. Each day pays 80% of the pool, so the pay settles at about the inflow once running. Pay is all in SOL and USDC, so it doesn't depend on ZIRAN's price.

### Costs

An operator's costs are its node provider's plan (the chain lookups it needs) and transaction fees; keepers carry most of both. The fee refund covers counted transaction fees, as far as the day's keeper SOL reaches. It doesn't cover lookups. Real break-even figures will be measured on devnet; none are claimed here. The results site's pay-vs-costs panel shows each operator's pay against its reported node costs as they run.

---

## Governance, Upgrades and Sunset

### Voting

- Any blessed wallet votes.
- **Vote weight:** 1–4 votes by time since blessing (under 6 months: 1; 6–12 months: 2; 1–2 years: 3; over 2 years: 4), plus 1 if the wallet mined in the last 30 days. Maximum 5.
- Only wallets blessed before a proposal opened may vote on it. One vote per wallet, final.

### Setting Changes

- **Governable:** swap fee (0.10–0.50%), keeper stake rate (0–0.20%), indexer stake rate (0–0.10%), keeper uptime (85–99%), indexer uptime (90–99%), keepers on duty (3–11), keeper fee refund (1,000–50,000 lamports).
- **Proposing:** any blessed wallet, one open proposal per wallet, and one per setting (upgrade proposals may be open side by side), with a 2 SOL bond.
- **Voting:** 7 days. Passes with a simple majority of weighted votes and a quorum of 5% of blessed wallets voting.
- **Timelock:** 2 days, then anyone applies it. A passed change not applied within 30 days after its timelock ends can be closed by anyone.
- **The bond** comes back if quorum is reached and at least 25% of the weighted vote is FOR. Otherwise it goes to pending SOL.

### Code Upgrades

The economic constants (supply, reward and split, blessing gift and cap, maturation and acceleration, odds, the 50-attempt cap, timing, the burn floor, the text) are recorded once in a permanent genesis record. Program code can still be upgraded, but only through governance:

- 2/3 of weighted votes FOR, a quorum of 10% of blessed wallets, and at least 100 wallets voting.
- A 7-day vote, then a 2-day timelock.
- **Emergency lane:** before Genesis and for the first 12 months after it starts, and only while keepers have paused the protocol or it is winding down. The vote lasts 2 days and the timelock 1 day, with the same 2/3 and 10% bar, and no 100-voter minimum.
- A **freeze** vote, with the same bar, removes every upgrade key for good.

No team key and no admin key can change anything. On devnet the deploying wallet still holds the programs' upgrade keys; they are handed to governance at mainnet launch. The genesis record binds only code that honours it. The real protection is that every change is public, voted on, and delayed long enough for anyone to read it and leave.

### Wind-Down and Sunset

No wind-down can start before Genesis or in the first 12 months after it starts, by any route. In that year a long pause simply lasts until the keepers resume.

After that, there are two ways in:

- **Voluntary:** a wind-down proposal passes when wallets voting FOR reach 60% of all wallets blessed when the vote opened. Each wallet has one vote, and wallets that don't vote count as no. There's no timelock.
- **Emergency (after the first 12 months):** 2/3 of the seasoned keepers signal during a pause, within one day. A pause that lasts 14 days also lets anyone start it.

What happens then:
1. **It stops:** new blessings, accelerations, windows, swaps and new liquidity. The open window still settles and pays. LP withdrawals always work.
2. **After 7 days (the LP withdrawal period):** the protocol's LP is taken out of both pools. All protocol SOL and USDC (reserves, pending SOL, queues, operator pools) move into two claim vaults. All protocol-owned ZIRAN is burned. Operator pay ends.
3. **Burn-to-claim:** burning X ZIRAN pays X ÷ ZIRAN supply of *each* vault, in SOL and USDC. No price feed is used. Every ZIRAN gets the same share whenever it claims, and claims never expire.

---

## Economic Scenarios

All figures in this section are **estimates**, with assumptions stated. They illustrate the formulas above; they aren't forecasts.

### Scenario 1: Genesis, first year

**Assumptions:**
- 10,000 wallets blessed in the year.
- $50,000 a day of trading, half of it buys.
- Fee 0.30%; the protocol owns all the liquidity.
- Average maturation 70%; SOL at $200.

```
Blessing gifts:        1,000 SOL ($200,000), less the deposit float (about 1 SOL at this size)
                       and up to 1% of the 40% converted to USDC (at most about 4 SOL)
ZIRAN minted:            about 52M (365 of Genesis's ~701 days)
To treasury, paired:   10% allocation ≈ 5.2M ZIRAN
                       + unmatured ≈ 90% × 30% × 52M ≈ 14M ZIRAN
Buy-side fees:         $25,000 × 0.30% = $75 a day
  Stays in pool:       $45     Operations: $30
  Treasury:            $15, all to the SOL/USDC reserves
  Keepers:             $12 a day in all     Indexers: $3 a day in all
Sell-side fees:        $75 a day, all staying in the pools (Genesis)
```

### Scenario 2: Eternal Journey

**Assumptions:**
- 100,000 blessed wallets (fixed by now).
- $500,000 a day of trading, half of it buys; fee 0.30%.
- Outside LPs hold 20%, so the protocol owns 80%.
- ZIRAN at $0.04.

```
Buy-side fees:            $250,000 × 0.30% = $750 a day (SOL/USDC)
  Protocol-owned part:    $600     → carve-out (40%): $240 a day ($87,600 a year)
  Treasury:               $120 a day to the reserves ($43,800 a year)
  Keepers:                $96 a day  ($35,040 a year, shared)
  Indexers:               $24 a day  ($8,760 a year, shared)
Sell-side fees:           $250,000 × 0.30% = $750 a day (ZIRAN)
  Protocol-owned part:    $600     → carve-out (40%): $240 a day to the burn vault
Burned at chapter ends:   $240 a day of ZIRAN ≈ 6,000 ZIRAN a day ≈ 2.19M ZIRAN a year
Everything else:          stays in the pools for LPs: 60% of the protocol's part on
                          each side ($360 + $360), and outside LPs' $150 + $150
```

### Scenario 3: Sunset

**Assumptions:**
- A wind-down passes.
- The protocol holds $5M in SOL and USDC (reserves plus its LP's SOL/USDC side).
- 60M ZIRAN is held outside the protocol after all protocol ZIRAN is burned.

```
Each ZIRAN burned claims $5M ÷ 60M ≈ $0.083, paid in SOL and USDC in kind.
```

This is what backing means: what each ZIRAN receives at sunset. It is not a price floor before then.

---

## Fixed by the Genesis Record

These are recorded once at launch, with no instruction to change them. Code upgrades are possible only through the governance process above, until a freeze.

| Constant | Value |
|----------|-------|
| Total Supply | 100M ZIRAN |
| Blessing Gift | 0.1 SOL |
| Max Blessed Wallets | 215,859 |
| Reward Rate | Flat 12,500,000/661 ≈ 18,910.74 ZIRAN per character |
| Reward Split | Treasury 10%, hash winners 54%, participation 31.5%, lottery 4.5% |
| Mining Odds | 1/16 |
| Attempt Cap | First 50 counted transactions per wallet per window |
| Maturation | Starts at 50%, 100% at 70 days |
| Acceleration | 7 × 5%, from 0.1 SOL rising 1.5x, 3 days apart |
| Timing | 3-hour windows, 12-hour meditations, 24-hour countdown |
| Burn Floor | 10M ZIRAN (chapter burns only) |
| The Text | 81 chapters, 5,288 characters, its hash recorded |

---

## Summary: Value Flows

```
┌─────────────────────────────────────────────────────────────────┐
│                     ZIRAN PROTOCOL VALUE FLOWS                     │
├─────────────────────────────────────────────────────────────────┤
│  BLESSING (0.1 SOL), ACCELERATIONS, SLASHED STAKE, LOST BONDS    │
│       └──→ pending SOL → deposit float top-up → pools 60 / 40    │
│                                                                  │
│  MINING REWARDS (Genesis only)                                   │
│       ├──→ 10% treasury → paired into the pools                  │
│       └──→ 90% community (× maturation; rest → treasury → pools) │
│            ├──→ 54% hash winners                                 │
│            ├──→ 31.5% participation                              │
│            └──→ 4.5% lottery                                     │
│                                                                  │
│  TRADING FEES (0.30%); outside LPs keep 100% of theirs           │
│       ├──→ paid in SOL/USDC (buys), protocol-owned part:         │
│       │    ├──→ 60% stays in the pools                           │
│       │    └──→ 40% carve-out, paid as SOL/USDC:                 │
│       │         ├──→ 20% treasury reserve                        │
│       │         ├──→ 16% keepers                                 │
│       │         └──→ 4% indexers                                 │
│       └──→ paid in ZIRAN (sells), protocol-owned part:           │
│            ├──→ Genesis: 100% stays in the pools                 │
│            └──→ Eternal Journey: 60% stays, 40% → burn vault,    │
│                 burned per chapter (down to the 10M floor)       │
│                                                                  │
│  SUNSET: protocol ZIRAN burned; holders burn ZIRAN to claim SOL/USDC │
└─────────────────────────────────────────────────────────────────┘
```

---

## Appendix: Numeric Constants (as in the programs)

```
# Supply
TOTAL_SUPPLY             = 100,000,000 ZIRAN (9 decimals)
BURN_FLOOR               = 10,000,000 ZIRAN (chapter burns only)

# Mining
REWARD_PER_CHARACTER     = 12,500,000 / 661 ≈ 18,910.741301 ZIRAN
REWARD_SPLIT             = 10% / 54% / 31.5% / 4.5%
MINING_ODDS              = 1/16
MAX_ATTEMPTS_PER_WINDOW  = 50 per wallet (fixed, in the genesis record)
PARTICIPATION_SCORE      = attempts ^ 0.7
REPORTING_DEADLINE       = 4,500 slots after close (about 30 minutes)
OUTCOME_ROLL             = 32 blocks after the deadline

# Timing
WINDOW                   = 3 hours
MEDITATION               = 12 hours (4 windows)
GENESIS_COUNTDOWN        = 24 hours
MIN_ACTIVE_KEEPERS       = 3

# Maturation
START                    = 50%
FULL                     = 100% at 70 days (exactly 50% / 70 days)
ACCELERATIONS            = 7 × 5%, 0.1 SOL rising 1.5x (about 3.217 SOL for all 7), 3 days apart

# Blessing
BLESSING_GIFT            = 0.1 SOL
SLOTS_PER_WINDOW         = max(1, 82 − chapter)
MAX_BLESSED_WALLETS      = 215,859

# AMM and fees
SWAP_FEE                 = 0.30% (governable 0.10% – 0.50%)
PROTOCOL_OPS_SHARE       = 40% of protocol-owned liquidity's fees on SOL/USDC-in swaps, paid as SOL/USDC
OPS_SPLIT                = treasury 50% / keepers 40% / indexers 10%
PROTOCOL_PAIRING_SPLIT   = 60% ZIRAN/SOL / 40% ZIRAN/USDC
PAIRING_PRICE_GUARD      = 5% from the ~30-minute average
USDC_CONVERSION_MINIMUM  = 99% of Pyth value (price ≤ 60 s old, confidence ≤ 1%)
EJ_BURN_CARVE_OUT        = 40% of protocol-owned liquidity's fees on ZIRAN-in swaps (Eternal Journey only)

# Deposit float
FLOAT_TARGET             = 3 × busiest window's record rent, at least 1 SOL
FLOAT_TOP_UP_LIMIT       = half of the SOL being paired

# Operators
KEEPER_STAKE             = 1.0 – 5.0 SOL, rate 0.10% (governable 0 – 0.20%)
INDEXER_STAKE            = 0.5 – 2.5 SOL, rate 0.05% (governable 0 – 0.10%)
KEEPER_UPTIME            = 90% (governable 85 – 99%), over 56 three-hour periods
INDEXER_UPTIME           = 95% (governable 90 – 99%), over 56 three-hour periods
KEEPERS_ON_DUTY          = 7 (governable 3 – 11)
DAILY_PAYOUT             = 80% of each operator pool
KEEPER_FEE_REFUND        = 5,000 lamports per counted transaction (governable 1,000 – 50,000),
                           paid first, up to all of the keepers' daily SOL
STAKE_GRACE              = 14 days
UNSTAKE_COOLDOWN         = 7 days
INDEXER_SLASH            = 3 strikes within 56 periods

# Governance
PROPOSAL_BOND            = 2 SOL
SETTINGS                 = 7-day vote, majority, 5% quorum, 2-day timelock
UPGRADES / FREEZE        = 7-day vote, 2/3 FOR, 10% quorum, ≥ 100 voters, 2-day timelock
EMERGENCY_LANE           = before Genesis and its first 12 months, while paused or winding down; 2-day vote, 1-day timelock
WIND_DOWN                = 60% of all wallets blessed when the vote opened (one wallet, one vote);
                           none before Genesis or in the first 12 months after it starts
EMERGENCY_WIND_DOWN      = 2/3 of seasoned keepers during a pause, or a pause lasting 14 days
                           (both only after the first 12 months)
LP_WITHDRAWAL_PERIOD     = 7 days, then burn-to-claim in kind

# Text
TOTAL_CHARACTERS         = 5,288
TOTAL_CHAPTERS           = 81
```

---

**Ziran Protocol — Tokenomics v2.0**  
**Last updated 2026-10-31; describes the programs as built**\
**道**
