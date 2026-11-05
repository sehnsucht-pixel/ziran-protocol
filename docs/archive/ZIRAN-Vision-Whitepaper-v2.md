# Ziran Protocol
## Vision Whitepaper v2.0: The Path of Autonomous Digital Philosophy

*Last updated 2026-10-31.*

> "The Tao does nothing, yet nothing is left undone."  
> *— Lao Tzu, Tao Te Ching, Chapter 37*

---

## Abstract

Ziran Protocol is a fully autonomous passive mining system built on Solana that progressively reveals the 5,288 characters of the Wang Bi edition of the Tao Te Ching across 81 chapters. Every successful transaction a blessed wallet pays for while a mining window is open becomes a mining attempt, up to the first 50 in each window. Every attempt has the same 1/16 chance. Every chapter revealed educates the world about Taoist philosophy.

This is not another DeFi project competing for your attention and capital. This is an autonomous protocol designed to operate indefinitely. Its economic constants are fixed at launch in a permanent genesis record. Its code has no team keys and no admin: it can change only through a public governance vote, until the community votes to freeze it for good.

**Core Principles:**
- No team to pay. No marketing budget. No treasury raids.
- 100M ZIRAN total supply. In the Eternal Journey, part of the protocol's fee income burns at each chapter's end, never below 10M.
- 0.1 SOL blessing gift grants permanent mining rights
- 1 blessed wallet = 1 base governance vote (time-weighted, not token-weighted)
- No admin keys. Fixed economics. Code changes only by public vote.

---

## Table of Contents

1. [The Problem](#the-problem-why-defi-keeps-failing)
2. [The Solution: True Wu Wei](#the-solution-true-wu-wei)
3. [How Passive Mining Works](#how-passive-mining-works)
4. [The Two-Phase Journey](#the-two-phase-journey)
5. [Economics: Fair Distribution by Design](#economics-fair-distribution-by-design)
6. [Governance: Mathematics Over Politics](#governance-mathematics-over-politics)
7. [The Treasury: Protocol Infrastructure Only](#the-treasury-protocol-infrastructure-only)
8. [Operator Network: Keepers & Indexers](#operator-network-keepers--indexers)
9. [Emergency Systems & Wind-Down](#emergency-systems--wind-down)
10. [The Philosophy in Practice](#the-philosophy-in-practice)

---

## The Problem: Why DeFi Keeps Failing

### The Pattern Repeats

Every few months, a new "revolutionary" DeFi protocol launches with grand promises: fair distribution, community governance, sustainable tokenomics, long-term value creation. And every time, the same story unfolds:

**Year 1:** Excitement, hype, treasury flush with funds  
**Year 2:** Marketing campaigns, grant programs, partnership deals  
**Year 3:** Treasury depleted, team loses interest, governance votes decline  
**Year 4:** Protocol quietly dies, liquidity evaporates, community abandoned

### Root Causes

1. **Plutocratic Governance** — Token voting means wealth controls decisions. Whales dictate protocol direction while small holders are effectively voiceless.

2. **Treasury Mismanagement** — Marketing benefits insiders, not protocol. Grants go to connected projects. Spending justified by "growth" until money runs out.

3. **Mining Centralization** — ASICs dominate proof-of-work. Massive energy waste benefits few. Small participants excluded entirely.

4. **Unsustainable Economics** — High emissions to attract liquidity. Inevitable sell pressure. Death spiral when incentives end.

5. **False Decentralization** — Multi-sig controlled by team/VCs. Upgrade keys held centrally. "Decentralized" theater.

**These aren't bugs. They're features of the current DeFi model.**

---

## The Solution: True Wu Wei

### What Is Wu Wei?

**Wu Wei (无为)** — "Effortless action" or "action through non-action"

In Taoist philosophy, wu wei means not forcing outcomes, working with natural flow, minimal intervention, and maximum effectiveness. The river doesn't try to flow. The tree doesn't try to grow. They just do what they naturally do.

### Wu Wei in Protocol Design

**Traditional DeFi:** Constant intervention
- Weekly governance proposals
- Monthly treasury allocations  
- Team-led development sprints
- Marketing campaigns and partnerships
- Hotfixes pushed by whoever holds the keys

**Ziran Protocol:** Let mathematics govern
- All mechanics deployed at launch
- Economic constants fixed in a permanent genesis record
- Rewards distributed by formulas
- Burns run by open cranks at each chapter's end in the Eternal Journey
- Governance limited to bounded settings, a wind-down, and public code fixes
- Operates indefinitely with nobody in charge

### The Three Treasures Applied

Lao Tzu taught three treasures. Ziran Protocol embodies all three:

**1. Compassion (慈)** — Fair distribution to all participants. No insider advantages or pre-mines. The same 1/16 chance on every attempt.

**2. Frugality (俭)** — No energy-intensive mining. 0.1 SOL one-time blessing gift. Infrastructure-only treasury spending.

**3. Humility (不敢为天下先)** — Not claiming to "revolutionize" anything. Learning from failures of others. Community builds on top, not from within.

---

## How Passive Mining Works

### The Elegant Simplicity

**Step 1: Bless a Wallet**
- Give 0.1 SOL one time, while a mining window is open (blessings rest during meditations)
- The gift goes into the protocol's own liquidity (see the Treasury section)
- Wallet is now "blessed" permanently
- Each window offers a limited number of new blessings; up to 215,859 in all

**Step 2: Use Blockchain Normally**
- Send transactions as you normally would
- A transaction counts as a mining attempt when it succeeds, your blessed wallet pays its fee, and it lands while a window is open
- Failed transactions, transactions your wallet only co-signs, and transactions during a meditation don't count
- Only your wallet's first 50 counted transactions in a window count; any more are ignored
- Your transaction's signature, mixed with a roll taken after the window, determines your "guess"
- Each character has an expected hex value (0-f)

**Step 3: Mining Resolution**
- Your outcome is decided after the window ends: about 30 minutes after the window closes (up to 2 hours once many wallets are blessed), a roll is taken from blocks that didn't exist when you signed (see below)
- If your guess matches the expected hex → Hash Winner
- If you participated but didn't win → Participation Pool
- Random lottery among all participating wallets → Lottery Winner
- No claim needed—rewards are paid out automatically

### The Mathematics

ZIRAN determines mining outcomes from a value that doesn't exist yet at the moment you sign your transaction — so there's nothing to pre-compute or game in advance:

```
Probability  = 1/16 per attempt
Expected Hex = the character's fixed hex value, from the published
               character table (data/chapters.json), 0-f
Your Guess   = SHA256(transaction_signature ‖ window_roll)[-1]
Match        = Your Guess == Expected Hex
```

`window_roll` comes from the 32 Solana blocks produced right after the window's reporting deadline (about 30 minutes after the window closes (in windows counted one wallet at a time, longer once many wallets are blessed: 30 minutes plus about 0.4 seconds per blessed wallet, at most 2 hours)), so none of them exist when you sign. Keepers must confirm every attempt before that deadline, so nothing can be added once the roll is known. Every attempt in the window is decided against that one roll, and you learn your result after the window, not the moment you transact. Since hex values range 0-f (16 values), each attempt has exactly 1/16 (6.25%) probability of matching—regardless of hardware, wealth, or sophistication.

One honest limit: the validator that produces the last of those 32 blocks sees the earlier ones and could try to steer the roll. Nobody can choose to be that validator, because the roll's position is fixed by the program and Solana publishes its block schedule in advance. No on-chain design without an outside randomness service removes this completely.

### More Attempts, More Wallets

More attempts raise your chance of at least one match in a window, with diminishing returns:

| Attempts in a window | Chance of ≥1 match | Average gain per added attempt |
|---------|----------------------|---------------|
| 1 | 6.25% | — |
| 2 | 12.11% | +5.86% |
| 5 | 27.58% | +5.16% |
| 10 | 47.55% | +3.99% |
| 20 | 72.49% | +2.49% |
| 50 (the cap) | 96.03% | +0.78% |

What holds for a single wallet:
- Only a wallet's first 50 transactions in a window count (in slot order). The cap is in the genesis record, and no vote can change it.
- The participation pool is shared by `attempts^0.7`, so each extra attempt earns less than the one before.
- The lottery gives one entry per wallet, however many attempts it made.
- The hash pool is split equally among winning wallets, not by how many times each matched.

What about many wallets? These rules count wallets, and that helps someone who spreads attempts across many blessed wallets. Because of `attempts^0.7`, 10 wallets with 2 attempts each outweigh 1 wallet with 20. The hash pool and the lottery count wallets, so more wallets mean more chances. The 50-attempt cap gives a very heavy user one more reason to split. What stands against splitting is cost: every wallet takes a 0.1 SOL blessing gift and one of the scarce blessing slots, and every new wallet starts at 50% maturation. Whether splitting pays overall is still being measured. No claim is made either way.

---

## The Two-Phase Journey

### Phase 1: Genesis (Approximately 2 Years)

The revelation of the complete Tao Te Ching—5,288 characters across 81 chapters.

**Structure:**
- 3-hour mining windows
- One character revealed per window
- 12-hour meditation after every chapter: no mining and no blessings
- New blessing slots per window decrease as chapters progress (82 minus the chapter number):
  - Each window of chapter 1: 81 slots (chapter 1's 59 windows offer 4,779 in all)
  - Each window of chapter 40: 42 slots
  - Each window of chapter 81: 1 slot
- Slots a window doesn't use are gone for good
- Every character pays an identical, flat reward — no decay

5,288 windows of 3 hours plus the meditations come to about 1.9 years.

**Why This Matters:** Genesis creates urgency and scarcity through shrinking blessing-slot availability, not through bigger early rewards. Early chapters offer more chances to secure a permanent place in the mining pool; later chapters become increasingly competitive as remaining slots dwindle. Reward size stays constant throughout — every character, in every chapter, pays the same.

### Phase 2: Eternal Journey (Forever)

After all 5,288 characters are revealed, the protocol enters the Eternal Journey automatically.

**What Changes:**
- No new ZIRAN minted (emissions stop for good)
- Blessing and acceleration end: the blessed set is fixed forever
- Mining becomes ceremonial: windows keep cycling through the text and outcomes are still recorded, but nothing is paid
- 40% of the ZIRAN fees earned by the protocol's own liquidity goes to a burn vault, burned at each chapter's end (see Burns below)
- Chapter burns stop at 10M ZIRAN supply
- Protocol operates indefinitely on AMM fees

**What Stays the Same:**
- Blessed wallets remain blessed and keep their votes
- AMM pools continue operating
- Governance remains active
- Keepers and indexers keep running the protocol, paid in SOL/USDC from AMM fees as before

---

## Economics: Fair Distribution by Design

### Total Supply

```
Total ZIRAN Supply:   100,000,000 (100M)
Chapter Burn Floor:  10,000,000 (10M)
Most chapter burns could ever remove: 90,000,000 (90M)
```

### Emission Schedule

**Reward per Character:** 18,910.74 ZIRAN (flat; exactly 12,500,000 ⁄ 661)  
**No Decay:** Every character pays the same amount, regardless of chapter  
**Formula:** `Reward = Total_Supply / Total_Characters = 100,000,000 / 5,288`  
The last character also carries the rounding remainder, so exactly 100,000,000 ZIRAN is ever minted.

| Chapter | Characters | Reward/Char | Chapter Total | Cumulative |
|---------|------------|-------------|---------------|------------|
| 1 | 59 | 18,911 | 1,115,734 | 1,115,734 |
| 10 | 69 | 18,911 | 1,304,841 | 10,079,425 |
| 40 | 21 | 18,911 | 397,126 | 50,321,483 |
| 81 | 57 | 18,911 | 1,077,912 | 100,000,000 |

### Reward Distribution (Per Character)

```
Total Character Reward: 100%
├─ Treasury Allocation: 10%
│   └─ Becomes protocol-owned AMM liquidity
│
└─ Community Rewards: 90%
    ├─ Hash Winner Pool: 60% of 90% = 54% of total
    │   └─ Split equally among all winning wallets
    │      (no winners: it joins the Participation Pool, 85.5% in all)
    │
    ├─ Participation Pool: 35% of 90% = 31.5% of total
    │   └─ Shared by attempts^0.7 among non-winning wallets
    │      (diminishing returns on extra transactions)
    │
    └─ Lottery Pool: 5% of 90% = 4.5% of total
        └─ One wallet, drawn at random from all participants
           (one entry per wallet, winners included), wins all
```

A pool with nobody eligible goes to the treasury, so every character's full reward is always minted.

### Maturation System

New blessed wallets don't receive 100% of earned rewards immediately—this prevents pump-and-dump behavior.

**Starting Maturation:** 50%  
**Full Maturation:** 100% (reached at Day 70)  
**Increase:** exactly 50% over 70 days (about 0.714% per day), measured to the second

**Acceleration Option:**
- Up to 7 accelerations available
- Each adds +5% maturation instantly (never past 100%)
- 3-day cooldown between accelerations (none before the first)
- Each costs 1.5 times the one before: 0.1 → 0.15 → 0.225 → ... → 1.1390625 SOL (about 3.22 SOL for all 7)
- Fastest full maturation: 21 days
- Acceleration SOL goes into the protocol's liquidity, like blessing gifts

A window's payout uses the wallet's maturation as of the moment the window closes, so a boost bought after a window closes counts from the next window on. (In older windows, confirmed one transaction at a time, it was read each time keepers confirmed one of the wallet's attempts, so a boost bought in the half hour after close could still count.)

**Unmatured Rewards:** Flow to treasury (increases protocol-owned liquidity).

### Burns

Burns happen only in the Eternal Journey. During Genesis nothing burns.

Where the burned ZIRAN comes from:
- Sellers pay their trading fee in ZIRAN. Outside liquidity providers keep all of the fees their liquidity earns.
- On the part earned by the protocol's own liquidity, in the Eternal Journey, 60% stays in the pool and 40% is carved out straight into a burn vault.
- At each chapter's end the vault burns. Chapter burns stop at 10M supply; at or below the floor, the vault goes back to the pools.
- During Genesis, all ZIRAN fees stay in the pools.

The carve-out is taken out of the pool by burning just enough of the protocol's own LP units that no other LP unit loses value. Taking ZIRAN out nudges its price up a hair, by about the size of a fee.

**Estimates, not forecasts.** Burned per day = sell-side volume × fee (0.30%) × the protocol's share of the liquidity × 40%. One chapter lasts about 8.7 days on average.

- Example: $100,000 a day of volume, half of it sells, the protocol owns all the liquidity, ZIRAN at $0.01. That is $50,000 × 0.003 × 1 × 0.4 = $60 a day = 6,000 ZIRAN a day, about 52,000 a chapter and about 2.2M a year.
- The figures scale in a straight line with sell volume and the protocol's share. Divide the ZIRAN figures by 10 if the price is $0.10.

At rates like these the 10M floor is still decades away unless volume is very large: at the example's rate, burning 90M would take about 41 years. The 90M figure is a ceiling, not a projection.

At sunset (see Wind-Down), all protocol-owned ZIRAN is burned and holders can burn theirs to claim. The 10M floor doesn't apply to those exit burns.

---

## Governance: Mathematics Over Politics

### Time-Weighted Voice Design

**Voting Power = Time Since Blessing + Activity**

Not token-weighted. Not plutocratic. Time and commitment earn influence.

**Base Vote Power (by time since the wallet was blessed):**
| Time Blessed | Base Votes |
|------------|------------|
| 0-6 months | 1 vote |
| 6-12 months | 2 votes |
| 1-2 years | 3 votes |
| 2+ years | 4 votes |

**Activity Bonus:** +1 vote if one of the wallet's attempts was confirmed in the last 30 days (5 votes at most)

This means:
- Whales can't buy voting power (no token weighting)
- Long-term participants have more voice
- Active miners get bonus influence
- New wallets still participate meaningfully

**Why Time-Weighted Over Token-Weighted:**

Token-weighted governance creates plutocracy—whoever accumulates the most tokens controls the protocol. This incentivizes speculation over participation and allows wealthy actors to buy control.

Time-weighted governance rewards commitment. A wallet that has been blessed and actively mining for 2 years demonstrates genuine investment in the protocol's success—not just capital, but attention and participation over time. This aligns voting power with skin-in-the-game measured by dedication rather than wealth.

### What Governance Can Change

Governance can change bounded settings, start a wind-down, and approve public code fixes. The settings:

| Parameter | Default | Floor | Cap | Unit |
|-----------|---------|-------|-----|------|
| AMM Swap Fee | 0.30% | 0.10% | 0.50% | % |
| Keeper Stake Rate | 0.10% | 0% | 0.20% | % of protocol assets |
| Indexer Stake Rate | 0.05% | 0% | 0.10% | % of protocol assets |
| Keeper Uptime | 90% | 85% | 99% | % |
| Indexer Uptime | 95% | 90% | 99% | % |
| Rotation Size | 7 | 3 | 11 | keepers/window |
| Keeper Fee Refund | 5,000 | 1,000 | 50,000 | lamports per counted transaction |

**Hybrid Stake Model:** Operator stakes use `max(floor, min(cap, assets × variable_rate ÷ SOL price))`, with SOL valued at Pyth's averaged SOL/USD price. This ensures accessible entry (SOL floors) while scaling with protocol growth (variable rate), with caps preventing excessive requirements at maturity. Only the variable rate is governable; the SOL floors (1.0 keeper / 0.5 indexer) and caps (5.0 / 2.5) are fixed.

### What Is Fixed

These are written into the genesis record at launch, and no setting or vote changes them:

- Total supply (100M)
- Blessing gift (0.1 SOL)
- Reward rate (flat 18,910.74 ZIRAN per character — no decay)
- Reward distribution percentages
- Maturation timeline (70 days)
- Mining probability (1/16)
- Attempts that count per wallet per window (50)
- Character sequence (Wang Bi text)
- Burn floor (10M)

### Code Changes

There are no team keys and no admin. At launch, every program's upgrade key is handed to the governance program, and no person holds one after that. On devnet the deploying wallet still holds the programs' upgrade keys; they are handed to governance at mainnet launch. Anyone may submit a fix, and the vote is on exactly that code.

- **Normal upgrade:** 2/3 of weighted votes FOR, a 10% quorum of blessed wallets, at least 100 wallets voting, a 7-day vote, then a 2-day timelock.
- **Emergency lane:** before Genesis and for the first 12 months after it starts, and only while the protocol is stopped (a keeper pause or a wind-down), both when proposed and when installed. The same 2/3 and 10% quorum but no 100-voter minimum, a 2-day vote and a 1-day timelock.
- **Freeze:** with the same bar as a normal upgrade, a freeze vote removes every upgrade key for good. After that the code can never change.

The honest caveat: the genesis record binds only code that honours it. The real protection is the public patch, the vote and the timelock, which give everyone time to read the code and leave.

### Proposal Process

1. Any blessed wallet can create a proposal, posting a 2 SOL bond (one open proposal per wallet, and per setting; code upgrades can be open side by side, and only an upload's own uploader can propose it)
2. Voting runs 7 days; only wallets blessed before the proposal opened can vote, once and finally
3. Setting changes need a simple majority of weighted votes (a tie fails), with a quorum of 5% of blessed wallets
4. The bond is returned if quorum is reached and at least 25% vote FOR; otherwise it goes to the protocol's liquidity
5. A wind-down needs 60% of all blessed wallets voting FOR, one wallet one vote - and none is possible before Genesis or in the first 12 months after it starts
6. 2/3 (67%) of the seasoned keepers on the duty list can start an emergency wind-down during a pause (not in the first 12 months after Genesis starts)
7. A passed setting change waits a 2-day timelock, then anyone can apply it (keepers do it automatically); if it isn't applied within 30 days it can be closed, bond returned. A wind-down has no timelock: its 7-day LP withdrawal period is the time to react

Proposing and voting keep working while keepers have mining paused.

---

## The Treasury: Protocol Infrastructure Only

### Income Sources

1. **Blessing Gifts:** 0.1 SOL per blessing, paired into the protocol's pools: 60% into ZIRAN/SOL, 40% converted to USDC for ZIRAN/USDC
2. **Acceleration Payments:** paired the same way
3. **AMM Trading Fees:** the treasury's part of the SOL/USDC fees earned by the protocol's own liquidity, paid as SOL/USDC to the reserve (0.30% swap fee by default, governable 0.10%-0.50%)
4. **ZIRAN from Mining:** the 10% allocation, unmatured remainders and unclaimed pools, paired into the pools during Genesis
5. **Slashed Operator Stakes and Forfeited Bonds (proposal and challenge bonds):** paired like blessing gifts

### The Deposit Float

Keepers create small on-chain records as they confirm attempts and run windows: one per confirmed transaction, one per wallet per window, and one per window. Each needs a refundable rent deposit. The protocol fronts those deposits from a deposit float, so keepers aren't out of pocket.

- Before blessing SOL is paired, the float is topped up from it. It takes at most half of each pairing's SOL.
- Anyone can also give SOL to the float from the Keepers page.
- Its target is three times the busiest window's record rent, and at least 1 SOL. Early on, this means the pools get somewhat less SOL at each pairing until the float has filled; they still open at the first pairing.
- The SOL isn't spent. It returns to the float as each record closes. A window's own record is closed once it has settled and 56 newer windows (7 days) have opened, and its deposit returns to the float.
- Its balance and its books are public on the site.

Open question: what happens to the float at wind-down, and whether it counts as backing, isn't decided yet.

### Fee Distribution

ZIRAN implements a **fair fee model** where external LPs receive 100% of their proportional share:

```
Trading Fee (0.30% of swap value, default):
│
├─ External LP Share: 100% of proportional fees
│   └─ Auto-compounds in pool reserves
│
└─ Protocol LP Share (based on protocol ownership %):
    ├─ Fees paid in SOL or USDC (buys), both phases:
    │   ├─ 60% → Stays in pool (LP auto-compound)
    │   └─ 40% → Protocol Operations, paid as SOL/USDC:
    │       ├─ 50% → Treasury reserve
    │       ├─ 40% → Keeper Pool
    │       └─ 10% → Indexer Pool
    └─ Fees paid in ZIRAN (sells):
        ├─ Genesis: 100% stays in pool
        └─ Eternal Journey: 60% stays in pool,
                            40% → burn vault (burned at each chapter's end)
```

Each carve-out is taken out of the pool in its own token, paid for by burning just enough of the protocol's own LP units that no other LP unit loses value. Operators and the treasury get no ZIRAN from fees.

**Key insight:** Protocol operations are funded entirely from the protocol's own LP position fees—external LPs are never subsidizing infrastructure costs.

### Outside Services

Converting blessing SOL to USDC is one transaction. The treasury lends the queued SOL to a keeper, the keeper swaps it (through Jupiter on mainnet; that route isn't built yet), and the treasury must get back at least 99% of its value at Pyth's SOL/USD price, or the whole transaction is undone. Whatever the swap pays above 99% is the keeper's pay for running it. Pyth's price is also used to value operator stakes. These are the protocol's only outside dependencies.

### What Backs ZIRAN

ZIRAN is backed by what burn-to-claim would pay at sunset, in kind:

1. **Reserve Vaults:** SOL and USDC from the treasury's fee share
2. **Protocol LP Positions:** the SOL/USDC side of the protocol's share of the pools

At sunset both go into two claim vaults, and every ZIRAN claims the same share of each. The pool side moves with trading. ZIRAN held anywhere doesn't count as backing.

### Allowed Spending

- Keeper/Indexer Rewards: From collected fees only (automatic)
- A conversion's margin: the treasury takes 99% of the SOL's value at the Pyth price, and whatever the swap returns above that is the converting keeper's pay

### Forbidden Spending

- ❌ Marketing campaigns
- ❌ Community grants  
- ❌ Partnership payments
- ❌ Event sponsorships
- ❌ Content creation
- ❌ Airdrops
- ❌ Any discretionary spending

---

## Operator Network: Keepers & Indexers

Anyone can run a keeper or an indexer. Each operator has a signing key on its machine and a separate withdrawal key held by its owner; only the withdrawal key can unstake, withdraw or receive pay (a keeper's fee refund goes to its signing key, which paid the fees). Unstaking takes an operator off duty at once and returns the stake after 7 days.

**Operator pay:** keepers get 40% and indexers 10% of the operations share today (16% and 4% of the SOL/USDC fees the protocol's own liquidity earns), paid in SOL/USDC only. The split is planned to move with the number of blessed wallets, within limits set on devnet.

Pay goes out daily, with no claiming. Each day pays 80% of each pool; 20% rolls on as a reserve. Operators are paid by the share of the day's 3-hour periods they were present for, and only if they meet their 7-day uptime threshold. An operator whose stake falls short of the requirement gets 14 days of grace, then no pay until it tops up.

### Keepers (Consensus Layer)

Keepers run the protocol. They open and close windows, check each wallet's list of transactions against the chain themselves and vote on it once per window, prove the winning attempts, settle windows and pay rewards, and run the treasury, pool and governance chores. Keepers establish facts - who sent which transaction, and when; the program, not the keepers, computes every outcome.

**Requirements:**
- Stake: Hybrid model (1.0 SOL floor, 0.10% variable, 5.0 SOL cap)
- Uptime: 90% minimum
- Hardware and node costs: to be measured on devnet; the site's pay-vs-costs panel shows each operator's pay against its node costs

**Operations:**
- Keepers that join before Genesis starts are the founding keepers and serve from the first day
- A keeper that joins later works for 14 days (seasoning) before it can be drawn for duty, count toward a pause, or be paid
- Random rotation per window, drawn from the keepers on the duty list (7 on duty; all of them if fewer are listed)
- 2/3 of the keepers on duty confirm each attempt
- At least 3 keepers on the duty list are needed to start Genesis or open any window
- A keeper on the duty list that misses 8 heartbeat periods in a row (a day) can be stood down by anyone, never leaving fewer than 3; it goes back on with its next heartbeat
- Grace period: 14 days for underfunded stake
- Slashing: only for provable dishonesty, never for downtime. That means vouching for two versions of the same transaction, or vouching for a transaction that a challenge shows is false. Anyone may challenge, with a 0.05 SOL bond that is returned if the challenge is upheld; 2/3 of the seasoned keepers on the duty list who didn't vouch decide. The whole stake goes to the protocol's liquidity and the keeper is barred for good.

**Rewards:** 16% of the SOL/USDC trading fees earned by protocol-owned liquidity (40% of the operations share), paid in SOL/USDC. Keepers also get the transaction fees of their protocol work back first: 5,000 lamports per counted transaction by default, paid as plain SOL to the keeper's signing key. This comes out of the keepers' daily SOL and may take all of it; if it can't cover every refund, each keeper gets the same fraction.

### Indexers (Data Layer)

Indexers watch blessed wallets' transactions and report candidate attempts to keepers. Each indexer records its web address on the chain and signs every report it serves. Keepers trust none of it without checking the chain.

**Requirements:**
- Stake: Hybrid model (0.5 SOL floor, 0.05% variable, 2.5 SOL cap)
- Uptime: 95% minimum (stricter than keepers); a period counts only if the indexer sent its heartbeat and more than half of the keepers on duty reached it
- Hardware and node costs: to be measured on devnet (an indexer's reading grows with the number of blessed wallets); the site's pay-vs-costs panel shows each operator's pay against its node costs

**Operations:**
- Continuous operation (not rotated)
- Scan blessed wallets and serve signed reports
- One indexer is enough to run; more is better

**Accountability:** a report that 2/3 of the keepers on duty vote false (no such transaction, the wrong wallet or the wrong slot) is a strike, at most one per window it is upheld in, so three strikes take three windows. Only a report about the current window or the two before can be accused. Three strikes within 7 days: the whole stake goes to the protocol's liquidity and the indexer is barred for good. Leaving transactions out can't be proven this way; it costs pay instead.

**Rewards:** 4% of the SOL/USDC trading fees earned by protocol-owned liquidity (10% of the operations share), paid in SOL/USDC.

### Pre-Genesis Requirements

Mining cannot begin until:
- At least 3 keepers are registered, staked and on the duty list (keepers registered before Genesis are the founding keepers)
- At least 1 indexer is registered and staked, and answers the keepers with signed reports
- Then any keeper starts Genesis, and a 24-hour countdown runs before the first window

This ensures the protocol has operational infrastructure before any value is created.

---

## Emergency Systems & Wind-Down

### Protocol Health Monitoring

ZIRAN monitors mechanical integrity, not price movements. Every keeper runs a watcher that checks seven accounting rules:

1. ZIRAN supply is never more than minted minus the protocol's recorded burns
2. Minted ZIRAN never exceeds 100M
3. Only the mining program can mint (or nobody, once minting ends)
4. Every settled window minted exactly its reward
5. Each pool's vaults hold at least its recorded reserves
6. The treasury's pending SOL never drops below its minimum
7. Chapter burns never go below the 10M floor

A keeper that sees a rule broken on two checks in a row signals a pause on its own. The protocol pauses only when 2/3 of the seasoned keepers on the duty list signal (only they can signal, and signals count for one day). Resuming is never automatic: people running keepers investigate, then signal to resume. Stalls (a window overdue, a window not settling, pairing waiting too long) send alerts to operators, not pauses.

### The Emergency Pause

When 2/3 of the seasoned keepers on the duty list signal, the protocol pauses at once. A pause stops new windows, blessings, mining reports, accelerations, swaps, new liquidity and USDC conversions. It never stops LP withdrawals or fee collection, and windows already closed still settle and pay. Governance keeps working. The same 2/3 can resume.

### Wind-Down Governance

**Voluntary Wind-Down (Community Initiated):**
- Requires 60% of all blessed wallets voting FOR (one wallet, one vote; wallets that don't vote count as no), during a 7-day vote with a 2 SOL bond
- Not possible before Genesis or in the first 12 months after it starts
- 7-day LP withdrawal grace period
- Then terminal state begins

**Emergency Wind-Down (Keeper Initiated):**
- Requires 2/3 (67%) of the seasoned keepers on the duty list signaling, during an emergency pause
- Not possible in the first 12 months after Genesis starts
- For critical failures only (exploits, unrecoverable bugs)
- A pause still in force after 14 days also lets anyone start it, so the protocol never sits paused forever. In the first 12 months after Genesis starts no wind-down of any kind is possible, so there a pause simply continues until the keepers resume.
- Immediate protection for users

Once a wind-down begins, new blessings, accelerations, windows, swaps and new liquidity stop for good. LP withdrawals always work. Minting ends once every opened window has settled. Code fixes can still be proposed.

### Terminal State

Seven days after the wind-down begins:

1. **LP Withdrawal Period:** 7 days for LPs to exit before the protocol's assets are pooled (LP withdrawals keep working afterwards too)
2. **Asset Consolidation:** All protocol SOL and USDC moved into two claim vaults; operator pay ends
3. **Protocol ZIRAN Burned:** Increases per-ZIRAN claim value
4. **Burn-to-Claim Enabled:** once minting has ended and everything is swept, holders burn ZIRAN to receive SOL and USDC in kind

**Claim Value Formula (as built, paid in kind):**
```
SOL per ZIRAN  = SOL claim vault  / ZIRAN supply after the protocol's ZIRAN is burned
USDC per ZIRAN = USDC claim vault / ZIRAN supply after the protocol's ZIRAN is burned
```
Each claim takes the same fraction of both vaults as of the supply, so no price feed is involved and the share per ZIRAN never changes as others claim. Claims never expire.

This ensures fair exit for all holders—no race conditions, no first-mover advantage.

---

## The Philosophy in Practice

### How ZIRAN Embodies Wu Wei

**Wu Wei ≠ Doing Nothing**

Wu wei means "effortless action"—working with natural flow rather than against it.

**In Protocol Design:**

❌ **Forcing Outcomes:**
- Aggressive marketing to pump price
- Complex governance to control behavior
- Heavy-handed anti-sybil measures
- Constant upgrades and changes

✅ **Natural Flow:**
- Good protocol attracts users organically
- Mathematics enforce fairness automatically
- A 0.1 SOL gift per wallet and scarce blessing slots temper sybils
- Fixed economics, code that changes only by public vote, and a freeze when the community is ready

### The Water Principle

> "The highest good is like water. Water benefits all things and does not compete."  
> *— Chapter 8*

Like water, ZIRAN:
- **Flows naturally:** Mining happens with normal usage
- **Fills empty spaces:** Rewards those who participate
- **Doesn't compete:** No zero-sum mining wars
- **Benefits all:** Equal opportunity for everyone
- **Seeks lowest point:** Humility in design

### The Empty Cup

> "Thirty spokes converge on one hub; it is the emptiness that makes it useful."  
> *— Chapter 11*

ZIRAN's emptiness is its power:
- No team to pay = No risk of team abandonment
- No roadmap to follow = No disappointment when plans change
- No marketing promises = No broken expectations
- No complex governance = No political gridlock

**The protocol's usefulness comes from what it doesn't do, not what it does.**

---

## Why This Matters

### For Individual Participants

**Traditional DeFi Experience:**
- Buy token, hope for pump
- Get dumped on by insiders
- Watch treasury get raided
- Governance theater frustration
- Eventually lose interest/money

**ZIRAN Experience:**
- Bless a wallet once during Genesis, then mine passively for the rest of the revelation
- Equal chance with everyone (1/16 per attempt)
- Learn about ancient wisdom
- Actually influence the protocol (a vote no token holder can buy)
- Sustainable long-term participation

### For the Crypto Ecosystem

ZIRAN proves several important concepts:

1. **Passive Mining Is Viable** — No energy waste, no centralization, no hardware arms race
2. **Time-Weighted Governance Works** — Token-weighted voting isn't necessary; time and commitment can determine influence
3. **Autonomous Protocols Are Possible** — Don't need ongoing teams, treasury raids, or constant governance
4. **Culture Can Be Crypto** — Not just financial speculation; can educate and preserve wisdom

### For the Broader World

The revelation of the Tao Te Ching:
- Introduces Eastern philosophy to crypto audience
- Preserves cultural treasure on permanent blockchain
- Creates shared experience across cultures
- Proves value beyond financial gain

---

## Conclusion

Ziran Protocol is not trying to revolutionize anything. It's not claiming to be the future of finance. It's not promising extraordinary returns.

**It's simply offering an alternative:**

An alternative to energy-hungry mining.  
An alternative to plutocratic governance.  
An alternative to treasury-draining spending.  
An alternative to unsustainable tokenomics.  
An alternative to empty speculation.

**It's offering a journey:**

A journey through 81 chapters of ancient wisdom.  
A journey of gradual revelation and understanding.  
A journey shared by a global community.  
A journey that educates as it distributes.

> "A journey of a thousand miles begins with a single step."

**The step is blessing a wallet.**  
**The journey is two years of character revelation.**  
**The destination is a fairer, more sustainable, more enlightened crypto ecosystem.**

Ziran Protocol is running on Solana devnet today. You can watch it and try it at https://devnet.ziranprotocol.org.

---

## Quick Reference

| Metric | Value |
|--------|-------|
| Total Supply | 100,000,000 ZIRAN |
| Chapter Burn Floor | 10,000,000 ZIRAN |
| Blessing Gift | 0.1 SOL |
| Blessing Slots | 82 minus the chapter, per window (81 → 1) |
| Max Blessed Wallets | 215,859 |
| Mining Probability | 1/16 (6.25%) per attempt |
| Attempt Cap | First 50 per wallet per window |
| Window Duration | 3 hours |
| Results Known | After the reporting deadline, about 30 minutes after the window closes (up to 2 hours once many wallets are blessed) |
| Chapters | 81 |
| Total Characters | 5,288 |
| Meditation Period | 12 hours |
| Full Maturation | 70 days |
| Starting Maturation | 50% |
| AMM Fee | 0.30% default (governable 0.10%-0.50%) |
| Operator Pay | Keepers 16%, indexers 4% of protocol-liquidity SOL/USDC fees, paid in SOL/USDC (planned to move with wallet count) |
| Eternal Journey Burn | 40% of protocol-liquidity ZIRAN fees, burned each chapter |
| Minimum Keepers | 3 |
| Wind-Down Threshold | 60% of blessed wallets (not in the first 12 months) |
| Emergency Threshold | 67% (2/3 of seasoned keepers on the duty list) |
| Code Upgrades | 2/3 of weighted votes, 10% quorum, 100+ voters, 7-day vote, 2-day timelock |

---

**Ziran Protocol — Vision Whitepaper v2.0**  
**Fixed Economics. No Admin Keys. Build on Top.**  
**道**
