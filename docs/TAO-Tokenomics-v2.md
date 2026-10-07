# TAO Protocol
## Tokenomics v2.0: Complete Economic Specification

> "Know contentment, and you will not be disgraced.  
> Know when to stop, and you will not be in danger."  
> *— Lao Tzu, Tao Te Ching, Chapter 44*

---

## Executive Summary

TAO Protocol implements a deflationary token economy with mathematically-enforced fair distribution. This document details every economic parameter as implemented in the production codebase.

**Key Metrics:**
- Total Supply: 100,000,000 TAO (fixed)
- Maximum Burn: 90,000,000 TAO (90%)
- Burn Floor: 10,000,000 TAO (minimum circulating)
- Blessing Cost: 0.1 SOL (one-time, permanent)
- Max Blessed Wallets: 215,859
- Mining Probability: 1/16 (6.25%) per transaction

---

## Table of Contents

1. [Supply Mechanics](#supply-mechanics)
2. [Emission Schedule](#emission-schedule)
3. [Reward Distribution](#reward-distribution)
4. [Maturation System](#maturation-system)
5. [Burn Mechanics](#burn-mechanics)
6. [Blessing Economics](#blessing-economics)
7. [AMM Fee Structure](#amm-fee-structure)
8. [Treasury Economics](#treasury-economics)
9. [Operator Economics](#operator-economics)
10. [Economic Scenarios](#economic-scenarios)

---

## Supply Mechanics

### Fixed Supply

```
TOTAL_SUPPLY = 100,000,000 TAO
```

This is immutable. No additional TAO can ever be minted beyond the 100M allocated through the emission schedule. The supply can only decrease through burns.

### Supply States

| State | Supply Range | Condition |
|-------|-------------|-----------|
| Genesis Active | 0 → 100M | During character revelation |
| Eternal Journey | 100M → 10M | Post-revelation burn phase |
| Burn Floor | 10M | Minimum achievable supply |

### Circulating Supply Formula

```
Circulating_Supply = Total_Minted - Total_Burned

Where:
- Total_Minted increases during Genesis (capped at 100M)
- Total_Burned increases during Eternal Journey (capped at 90M)
```

---

## Emission Schedule

### Base Parameters

```python
CONFIG = {
    'reward_per_char': 18_910.741301,  # Flat TAO per character (100M / 5,288), identical every chapter
    'total_characters': 5_288,               # Wang Bi edition
    'total_chapters': 81,
}
```

### Chapter-by-Chapter Emission

Every character pays an identical, flat reward — chapter position no longer changes emission size. Scarcity comes solely from the shrinking blessing-slot cap (see Blessing Economics below), not from front-loaded rewards.

```
Reward(character) = Total_Supply / Total_Characters = 100,000,000 / 5,288 = 18,910.74 TAO
```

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

### Per-Character Allocation

Every time a character is revealed, the full character reward is distributed:

```
CHARACTER_REWARD = Chapter_Reward (varies by chapter)

Distribution:
├─ Treasury: 10% 
│   └─ Becomes protocol-owned AMM liquidity
│
└─ Community: 90%
    ├─ Hash Winner Pool: 60% of 90% = 54%
    ├─ Participation Pool: 35% of 90% = 31.5%
    └─ Lottery Pool: 5% of 90% = 4.5%
```

### Hash Winner Pool (54% of total)

Distributed equally among all wallets that matched the expected hex:

```python
# Equal split among winners
per_winner = hash_pool / len(hash_winners)

# Maturation applied individually
matured_reward = per_winner * wallet.maturation
unmatured = per_winner - matured_reward

# Matured goes to wallet, unmatured to treasury
wallet.tao_earned += matured_reward
treasury.tao_balance += unmatured
```

**If no hash winners:** The entire hash pool (54%) is added to the participation pool (31.5%), making participation pool = 85.5% for that character.

### Participation Pool (31.5% of total)

Distributed to non-winning participants weighted by transaction count:

```python
# Score = attempts^0.7 (diminishing returns on spam)
def calculate_participation_score(attempts):
    return attempts ** 0.7

# Weighted distribution
total_score = sum(score for wallet, _, score in participation_data)
for wallet, attempts, score in participation_data:
    base_reward = (score / total_score) * participation_pool
    matured_reward = base_reward * wallet.maturation
    wallet.tao_earned += matured_reward
```

### Lottery Pool (4.5% of total)

One random participant wins the entire pool:

```python
winner = random.choice(all_participants)  # Pure random selection
matured_reward = lottery_pool * winner.maturation
winner.tao_earned += matured_reward
winner.lottery_wins += 1
winner.lottery_rewards += matured_reward
```

### Example Distribution (Any Character — reward is now identical regardless of chapter)

```
Character Reward: 18,910.74 TAO

Treasury (10%): 1,891.07 TAO
Community (90%): 17,019.67 TAO

If 5 hash winners (avg 75% maturation):
├─ Hash Pool: 10,211.80 TAO
│   └─ Per winner (matured): 2,042.36 × 0.75 = 1,531.77 TAO
│   └─ Per winner (unmatured): 2,042.36 × 0.25 = 510.59 TAO → Treasury
│
├─ Participation Pool: 5,956.88 TAO
│   └─ Distributed by score to non-winners
│
└─ Lottery: 850.98 TAO
    └─ One random winner receives (× maturation)
```

---

## Maturation System

### Base Maturation Curve

```python
MATURATION_CONFIG = {
    'base_maturation': 0.50,           # 50% starting
    'maturation_daily_increase': 0.00714,  # +0.714%/day
    'days_to_full': 70,                # 70 days to 100%
}
```

**Formula:**
```
Natural_Maturation = 50% + (Days_Since_Blessing × 0.714%)
Total_Maturation = min(100%, Natural_Maturation + Acceleration_Bonus)
```

### Maturation Timeline (Natural)

| Day | Maturation | Day | Maturation |
|-----|------------|-----|------------|
| 0 | 50.0% | 40 | 78.6% |
| 7 | 55.0% | 50 | 85.7% |
| 14 | 60.0% | 60 | 92.9% |
| 21 | 65.0% | 70 | 100.0% |
| 28 | 70.0% | 70+ | 100.0% |
| 35 | 75.0% | | |

### Acceleration System

Up to 8 accelerations available per wallet, each adding +5% maturation:

```python
ACCELERATION_CONFIG = {
    'bonus_per_acceleration': 0.05,    # +5%
    'max_accelerations': 8,            # 8 × 5% = 40% max bonus
    'cooldown_windows': 24,            # 3 days (24 × 3 hours)
}

# Cost doubles each time (exponential)
def get_acceleration_cost(accelerations_used):
    return 0.01 * (2 ** accelerations_used)
```

| Acceleration | Cost (SOL) | Cumulative Cost | New Bonus |
|--------------|------------|-----------------|-----------|
| 1 | 0.01 | 0.01 | +5% |
| 2 | 0.02 | 0.03 | +10% |
| 3 | 0.04 | 0.07 | +15% |
| 4 | 0.08 | 0.15 | +20% |
| 5 | 0.16 | 0.31 | +25% |
| 6 | 0.32 | 0.63 | +30% |
| 7 | 0.64 | 1.27 | +35% |
| 8 | 1.28 | 2.55 | +40% |

**Acceleration Cooldown:**

Each acceleration requires a **24-window (3-day) cooldown** before the next can be purchased. This means:
- Minimum time to fully accelerate: **21 days** (7 cooldowns × 3 days each)
- Accelerations cannot be purchased all at once

**Example Timeline (starting Day 0):**

| Day | Acceleration # | Maturation (base + bonus) |
|-----|---------------|---------------------------|
| 0 | 1st | 50% + 5% = 55% |
| 3 | 2nd | 52.1% + 10% = 62.1% |
| 6 | 3rd | 54.3% + 15% = 69.3% |
| 9 | 4th | 56.4% + 20% = 76.4% |
| 12 | 5th | 58.6% + 25% = 83.6% |
| 15 | 6th | 60.7% + 30% = 90.7% |
| 18 | 7th | 62.9% + 35% = 97.9% |
| 21 | 8th | 65.0% + 40% = 100% (capped) |

*Base maturation increases 0.714%/day; acceleration bonus is cumulative.*

### Economic Impact of Unmatured Rewards

Unmatured portions flow to treasury, creating protocol-owned liquidity:

```
Example: 1,000,000 TAO distributed in early days

If average maturation = 55%:
├─ To Wallets: 550,000 TAO (circulating)
└─ To Treasury: 450,000 TAO (protocol-owned, becomes LP)
```

---

## Burn Mechanics

### How Burns Work

During trading, TAO fees accumulate from sell transactions (when users sell TAO for SOL/USDC). The protocol's share of these TAO fees is handled differently based on phase:

- **Genesis:** 100% of TAO fees reinvested to AMM pools (builds liquidity depth)
- **Eternal Journey:** 50% to burn vault, 50% to AMM pools

At each chapter completion during Eternal Journey, the burn vault is emptied and all accumulated TAO is permanently burned.

**Also into the burn vault (dev, 2026-09-24):** in the Eternal Journey, the TAO half of the treasury's share of collected protocol fees goes to the burn vault. With no blessing SOL left to pair it with, burning it is the Eternal Journey design. (Settled 2026-09-27, decision VVVV: 50% burns, 50% returns to the pools, as above. As built, the split applies to the TAO the protocol receives from its fee share; trading fees paid in TAO that stay in the pools belong to all LPs. See ARCHITECTURE.md §1.22.)

```
TAO Sell → Fee collected in TAO → 50% burn vault / 50% pools → Chapter end → Burn
```

**Key insight:** Burn rate depends on trading volume and the TAO side of trades. More selling = more TAO fees = more burns. But as supply decreases and price rises, there's less TAO to sell, naturally decelerating burns.

### Burn Configuration

```python
BURN_CONFIG = {
    'burn_floor': 10_000_000,          # 10M TAO minimum supply
    'burn_allocation': 0.50,           # 50% of TAO fees to burn vault (EJ only)
    'trigger': 'chapter_completion',   # Burns execute at chapter transitions
}
```

### Burn Calculation

```python
def process_chapter_burn():
    # Burn vault accumulates TAO fees during the chapter
    to_burn = state.chapter_burn_vault
    
    # Respect floor
    current_supply = get_circulating_supply()
    if current_supply - to_burn < BURN_FLOOR:
        to_burn = current_supply - BURN_FLOOR
        # Excess redirected to pools
    
    state.total_tao_burned += to_burn
    state.chapter_burn_vault = 0
```

### Burn Rate Dynamics

The burn rate is **volume-dependent**, not fixed:

| Scenario | Daily Volume | TAO Fees/Day | Burn/Chapter (~8.6 days) |
|----------|--------------|--------------|--------------------------|
| Low activity | 10 SOL | ~500 TAO | ~2,150 TAO |
| Medium | 50 SOL | ~2,500 TAO | ~10,750 TAO |
| High | 200 SOL | ~10,000 TAO | ~43,000 TAO |
| Very high | 1000 SOL | ~50,000 TAO | ~215,000 TAO |

**Note:** These are rough estimates assuming ~$0.01/TAO and typical fee rates.

### The Deflationary Feedback Loop

Burns create a self-reinforcing cycle:

```
Burns → Supply ↓ → Scarcity ↑ → Price ↑ → Less TAO sold → Fewer TAO fees → Burns slow
```

This is **intentional design**:

1. **Early burns are aggressive** - high volume, lots of selling, large burns
2. **Burns decelerate naturally** - as holders accumulate and sell less
3. **Floor approached asymptotically** - never quickly reached

### Supply Trajectory Visualization

```
Circulating Supply Over Time (Eternal Journey)

100M ┤━━━━━┓
     │     ┃
 75M ┤     ┗━━━━┓          ← Early burns (high volume/selling)
     │          ┃
 50M ┤          ┗━━━━━━┓   ← Burns slow as holders accumulate
     │                 ┃
 25M ┤                 ┗━━━━━━━━━━┓
     │                            ┃← Asymptotic approach
 10M ┤ · · · · · · · · · · · · · ·┻━━━━━━━━━━ FLOOR
     │
     └────────────────────────────────────────→ Time
       Year 1    Year 5    Year 10    Year 20+
```

### Floor Behavior

When circulating supply reaches 10M TAO:

1. **Burns stop** - TAO fees redirected 100% to AMM pools
2. **Fee revenue continues** - treasury keeps accumulating SOL/USDC
3. **Backing accelerates** - same fees backing fewer tokens
4. **TAO becomes yield-bearing** - protocol assets grow indefinitely against fixed supply

At floor, each TAO represents a claim on an ever-growing pool of protocol assets.

### Timeline Uncertainty

The time to reach burn floor is **not predictable** because:

1. **Volume dependency:** More trading = faster burns
2. **Holder behavior:** Diamond hands reduce sell pressure
3. **Market cycles:** Bull markets increase volume
4. **Adoption curves:** More users = more activity

**Conservative estimate:** 10-20+ years to approach floor
**With sustained high volume:** 5-10 years possible

The key insight: TAO's value proposition doesn't require reaching the floor. The **journey toward scarcity** compounds value at every step.

---

## Blessing Economics

### Blessing Cost

```python
BLESSING_COST = 0.1  # SOL per wallet (fixed, immutable)
```

### Slot Availability

Slots are opened **per mining window** (one window per character), and the number per window decreases as chapters progress. Unused slots in a window are gone forever; no blessings during meditation:

```python
def get_slots_available():
    if not state.blessing_enabled:
        return 0
    chapter = state.get_current_chapter_number()
    return max(1, 82 - chapter)

# Each window in Chapter 1: 81 slots available
# Each window in Chapter 10: 72 slots available
# Each window in Chapter 40: 42 slots available
# Each window in Chapter 81: 1 slot available
```

**This is now the protocol's sole scarcity/urgency mechanism.** With rewards flat across all characters, shrinking blessing-slot availability is what makes earlier participation more valuable — not a bigger payout. New wallets should understand that blessing early secures a *place* in the mining pool while slots remain plentiful, not a larger *share* of rewards.

### Total Blessed Wallet Capacity

```python
MAX_BLESSED_SLOTS = 215_859

# Calculation:
# Sum over chapters of (characters in chapter × slots per window in that chapter)
# = Σ chapter_length[c] × (82 − c), c = 1..81  = 215,859 exactly
```

### Blessing Fund Flow

```
100% of Blessing SOL → AMM Liquidity

0.1 SOL blessing:
├─ 0.06 SOL (60%) → TAO/SOL Pool
└─ 0.04 SOL (40%) → TAO/USDC Pool (converted)
```

---

## AMM Fee Structure

### Trading Fee

```python
AMM_CONFIG = {
    'fee_rate': 0.0030,  # 0.30% default (governable: 0.10% - 0.50%)
}
```

### Fee Distribution Waterfall

This waterfall applies to the fees earned by **protocol-owned liquidity**. Anyone else who adds liquidity keeps 100% of the fees their liquidity earns (see Fair Fee Model below). While the protocol owns all of the liquidity, as at launch, "Total" below means all fees.

**As built (ARCHITECTURE.md §1.14, dev 2026-09-24):** the protocol's 40% is cashed out of its own LP position proportionally, so it arrives half in SOL/USDC and half in TAO. Every part of it splits 50/40/10 in both tokens.
- **Keepers and indexers** are paid in SOL/USDC and TAO. No TAO is ever minted for them; it's TAO traders paid in as fees.
- **The treasury's share:** its SOL/USDC goes to the reserves. Its TAO is paired back into the pools during Genesis, or goes to the chapter burn vault in the Eternal Journey.

```
Trading Fee (0.30% of swap value, default):
│
├─ 60% → Liquidity Providers
│   └─ Auto-compounds in pool reserves
│   └─ No claiming required
│
└─ 40% → Protocol
    │
    ├─ 50% of Protocol (20% of Total) → Treasury Reserves
    │   └─ Builds protocol-owned backing
    │
    ├─ 40% of Protocol (16% of Total) → Keeper Pool
    │   └─ Distributed daily to eligible keepers
    │
    └─ 10% of Protocol (4% of Total) → Indexer Pool
        └─ Distributed daily to eligible indexers
```

### Fee Distribution Example

```
$10,000 swap volume (at default 0.30% fee):

Total Fee: $30.00 (0.30%)
├─ LP Share: $18.00 (60%)
└─ Protocol Share: $12.00 (40%)
    ├─ Treasury: $6.00 (50% of protocol)
    ├─ Keepers: $4.80 (40% of protocol)
    └─ Indexers: $1.20 (10% of protocol)
```

### Fair Fee Model

TAO implements a **fair fee model** that ensures external liquidity providers receive 100% of their proportional share of fees. The 60/40 LP/protocol split only applies to the protocol's own LP positions.

```python
# Fair fee calculation
protocol_ownership = treasury.get_protocol_lp_ownership_percentage(amm)
avg_ownership = protocol_ownership['average']  # Protocol's % of total LP

# Fee allocation
protocol_fee_share = total_fee * avg_ownership      # Protocol's proportional fees
external_fee_share = total_fee * (1 - avg_ownership) # External LPs' fees

# External LPs get 100% of their share (no protocol cut)
# Protocol's share is then split 60/40:
protocol_to_lp = protocol_fee_share * 0.60          # Stays in pool
protocol_to_operations = protocol_fee_share * 0.40  # Treasury/keepers/indexers
```

**Why this matters:**
- External LPs are never subsidizing protocol operations
- Protocol operations funded entirely from protocol-owned liquidity
- Creates fair incentive for external LP participation
- As protocol LP ownership decreases, more fees flow to external LPs

### Pool Structure

```python
# Two pools with unified pricing
TAO_SOL_POOL = {
    'allocation': 0.60,  # 60% of liquidity
    'base_token': 'SOL',
}

TAO_USDC_POOL = {
    'allocation': 0.40,  # 40% of liquidity
    'base_token': 'USDC',
}

# Price from combined reserves
price_in_sol = total_base_sol_equivalent / total_tao
```

---

## Treasury Economics

### Treasury Income Sources

| Source | Flow | Destination |
|--------|------|-------------|
| Blessing Gifts | 100% | AMM Liquidity |
| Reward Allocation | 10% of emissions | Treasury TAO |
| Unmatured Rewards | Variable | Treasury TAO |
| Protocol Fees | 20% of swap fees | Reserve Vaults |

### Treasury Asset Composition

```python
class TreasuryState:
    # Liquid reserves (from fee collection)
    reserve_vault_sol: float
    reserve_vault_usdc: float
    
    # Protocol-owned LP positions
    protocol_lp_sol: float      # SOL side of TAO/SOL
    protocol_lp_usdc: float     # USDC side of TAO/USDC
    protocol_lp_tao_sol: float  # TAO side of TAO/SOL
    protocol_lp_tao_usdc: float # TAO side of TAO/USDC
    
    # TAO holdings (from allocations + unmatured)
    tao_balance: float
```

### Asset Backing Formula

```python
def calculate_backing():
    # Protocol assets (USD)
    reserve_value = (reserve_vault_sol * sol_price) + reserve_vault_usdc
    lp_value = (protocol_lp_sol * sol_price) + protocol_lp_usdc
    total_assets = reserve_value + lp_value
    
    # Circulating supply
    circulating = total_tao_minted - total_tao_burned
    
    # Backing per TAO
    backing_per_tao = total_assets / circulating
    
    return backing_per_tao
```

### Treasury Spending Constraints

```python
ALLOWED_SPENDING = {
    'operator_rewards': {'source': 'collected_fees_only'},  # Automatic distribution
}

FORBIDDEN_SPENDING = [
    'marketing',
    'grants',
    'partnerships',
    'sponsorships',
    'airdrops',
    'discretionary',  # No manual spending authority
]
```

**Note:** The protocol has no discretionary spending. All fee distribution is automatic through the coded allocation percentages.

---

## Operator Economics

### Keeper Economics

```python
KEEPER_CONFIG = {
    'stake_requirement': {
        'floor': 0.5,        # SOL minimum
        'variable': 0.05,    # % of protocol assets
        'cap': 2.5,          # SOL maximum
    },
    'uptime_threshold': 90.0,     # % required (governable: 85-99%)
    'rotation_size': 7,           # keepers per window (governable: 3-11)
    'reward_share': 0.16,         # 16% of protocol-owned liquidity's fees (40% of protocol's 40%)
}
```

**Hybrid Stake Model:**
The keeper stake uses a hybrid approach that balances accessibility with skin-in-the-game:
- **Floor (0.5 SOL):** Minimum stake regardless of protocol size - keeps barrier low for early participation
- **Variable (0.05%):** Scales with protocol assets as treasury grows
- **Cap (2.5 SOL):** Maximum stake prevents excessive capital lockup

```
Effective Stake = max(floor, min(cap, protocol_assets × variable_rate))
```

**Keeper Revenue Model:**
```
Daily Keeper Revenue = (Daily_Volume × 0.003 × 0.40 × 0.40) / Eligible_Keepers

Example: $100,000 daily volume, 5 keepers
= ($100,000 × 0.30% × 40% × 40%) / 5
= $48.00 / 5
= $9.60 per keeper per day
```

Out of the SOL part of that, each keeper is first given back the transaction fees of its protocol work (5,000 lamports a counted transaction at launch, governable 1,000-50,000; never more than half of the day's SOL). The rest is shared by periods present.

### Indexer Economics

```python
INDEXER_CONFIG = {
    'stake_requirement': {
        'floor': 1.0,        # SOL minimum
        'variable': 0.10,    # % of protocol assets
        'cap': 5.0,          # SOL maximum
    },
    'uptime_threshold': 95.0,     # % required (governable: 90-99%)
    'reward_share': 0.04,         # 4% of protocol-owned liquidity's fees (10% of protocol's 40%)
}
```

**Hybrid Stake Model:**
Indexers require higher stakes reflecting their critical role in data integrity:
- **Floor (1.0 SOL):** Higher minimum than keepers
- **Variable (0.10%):** Scales with protocol assets
- **Cap (5.0 SOL):** Reasonable maximum for sustained operation

**Indexer Revenue Model:**
```
Daily Indexer Revenue = (Daily_Volume × 0.003 × 0.40 × 0.10) / Eligible_Indexers

Example: $100,000 daily volume, 3 indexers
= ($100,000 × 0.30% × 40% × 10%) / 3
= $12.00 / 3
= $4.00 per indexer per day
```

### Dynamic Stake Requirements

Stake requirements use a **hybrid model** with floor, variable, and cap:

```python
def get_minimum_stake(operator_type: str) -> float:
    """Calculate minimum stake in SOL using hybrid model"""
    total_assets = treasury.get_total_protocol_assets_usd(sol_price)
    
    if operator_type == 'keeper':
        floor = 0.5      # SOL
        variable = 0.0005  # 0.05% of assets
        cap = 2.5        # SOL
    else:  # indexer
        floor = 1.0      # SOL
        variable = 0.001   # 0.10% of assets
        cap = 5.0        # SOL
    
    # Calculate variable component (in SOL)
    variable_stake = (total_assets * variable) / sol_price
    
    # Apply floor and cap
    return max(floor, min(cap, variable_stake))

# Example: $100,000 protocol assets, SOL @ $200
# Keeper: max(0.5, min(2.5, ($100,000 × 0.05%) / $200)) 
#       = max(0.5, min(2.5, 0.25)) = 0.5 SOL (floor applies)
# Indexer: max(1.0, min(5.0, ($100,000 × 0.10%) / $200))
#        = max(1.0, min(5.0, 0.5)) = 1.0 SOL (floor applies)

# Example: $10,000,000 protocol assets, SOL @ $200
# Keeper: max(0.5, min(2.5, ($10M × 0.05%) / $200))
#       = max(0.5, min(2.5, 25)) = 2.5 SOL (cap applies)
# Indexer: max(1.0, min(5.0, ($10M × 0.10%) / $200))
#        = max(1.0, min(5.0, 50)) = 5.0 SOL (cap applies)
```

**Design Rationale:**
- **Floors** ensure meaningful stake even when protocol is small
- **Variable rates** scale stakes as protocol grows
- **Caps** prevent excessive capital requirements as protocol matures

### Operator Profitability Model

```
Net_Profit = Fee_Revenue - Operating_Costs - Stake_Opportunity_Cost

Keeper Break-Even (approx):
- Stake: ~$500 (at $100K protocol assets)
- Monthly revenue needed: ~$20-50 (to cover RPC costs)
- Required volume: ~$200,000/month per keeper

Indexer Break-Even (approx):
- Stake: ~$1,000 (at $100K protocol assets)
- Monthly revenue needed: ~$100-200 (storage + bandwidth)
- Required volume: ~$225,000/month per indexer
```

---

## Economic Scenarios

### Scenario 1: Genesis Phase (Year 1-2)

**Assumptions:**
- 10,000 blessed wallets by end of year 1
- $50,000 daily trading volume
- Average maturation: 70%

**Projected Metrics:**
```
Total Blessing SOL: 1,000 SOL ($200,000 at $200/SOL)
TAO Emitted (Year 1): ~50M TAO
Treasury TAO: ~5M TAO (10% allocation)
Treasury Unmatured: ~15M TAO (30% of emissions)
Protocol LP Value: ~$200,000
Daily Fee Revenue: $150 (0.30% × $50,000)
```

### Scenario 2: Eternal Journey (Year 3+)

**Assumptions:**
- 100,000 blessed wallets
- $500,000 daily trading volume
- Burn progress: 50M burned (50M remaining)

**Projected Metrics:**
```
Circulating Supply: 50M TAO
Asset Backing: $2M / 50M = $0.04/TAO floor
Daily Fee Revenue: $1,250
Annual Fee Revenue: $456,250
Operator Revenue: $182,500/year (40% of fees)
LP Revenue: $273,750/year (60% of fees)
```

### Scenario 3: Burn Floor Reached

**Assumptions:**
- 90M TAO burned
- 10M TAO circulating (floor)
- $5M total protocol assets

**Projected Metrics:**
```
Asset Backing: $5M / 10M = $0.50/TAO floor
Price Support: Hard floor at $0.50/TAO from backing
Scarcity Premium: Market price likely above backing
```

---

## Key Economic Invariants

These cannot be changed by governance or any other mechanism:

| Invariant | Value | Why Immutable |
|-----------|-------|---------------|
| Total Supply | 100M TAO | Foundation of scarcity |
| Blessing Cost | 0.1 SOL | Equal access guarantee |
| Reward Rate | Flat 18,910.74 TAO/character | Equal treatment across all chapters; scarcity comes from blessing-slot decay, not reward decay |
| Treasury Cut | 10% | Protocol sustainability |
| Community Cut | 90% | Fair distribution promise |
| Hash Winner | 54% | Core incentive structure |
| Participation | 31.5% | Effort reward |
| Lottery | 4.5% | Random fairness |
| Maturation Start | 50% | Anti-speculation baseline |
| Maturation Timeline | 70 days | Patience rewarded equally |
| Burn Floor | 10M TAO | Minimum liquidity guarantee |

---

## Summary: Value Flows

```
┌─────────────────────────────────────────────────────────────────┐
│                     TAO PROTOCOL VALUE FLOWS                     │
├─────────────────────────────────────────────────────────────────┤
│                                                                  │
│  BLESSING (0.1 SOL)                                             │
│       │                                                          │
│       └──→ 100% AMM LIQUIDITY                                   │
│                                                                  │
│  MINING REWARDS                                                  │
│       │                                                          │
│       ├──→ 10% Treasury (→ Protocol LP)                         │
│       │                                                          │
│       └──→ 90% Community                                         │
│            ├──→ 54% Hash Winners (× maturation)                 │
│            ├──→ 31.5% Participation (× maturation)              │
│            └──→ 4.5% Lottery (× maturation)                     │
│                                                                  │
│  UNMATURED REWARDS → Treasury → Protocol LP                     │
│                                                                  │
│  TRADING FEES (0.30%)                                           │
│       │                                                          │
│       ├──→ 60% LP Rewards (auto-compound)                       │
│       │                                                          │
│       └──→ 40% Protocol                                          │
│            ├──→ 20% Treasury Reserves                           │
│            ├──→ 16% Keeper Rewards                              │
│            └──→ 4% Indexer Rewards                              │
│                                                                  │
│  BURNS (Eternal Journey)                                         │
│       │                                                          │
│       └──→ Supply ↓ → Scarcity ↑ → Backing/TAO ↑               │
│                                                                  │
└─────────────────────────────────────────────────────────────────┘
```

---

## Appendix: All Numeric Constants

```python
# Supply
TOTAL_SUPPLY = 100_000_000
BURN_FLOOR = 10_000_000
MAX_BURN = 90_000_000

# Mining
REWARD_PER_CHAR = 18_910.741301  # Flat: 100,000,000 / 5,288 characters (no decay)
MINING_PROBABILITY = 1/16  # 6.25%

# Timing
WINDOW_DURATION_HOURS = 3
MEDITATION_WINDOWS = 4  # 12 hours
MATURATION_DAYS = 70

# Maturation
BASE_MATURATION = 0.50
DAILY_MATURATION_INCREASE = 0.00714
MAX_ACCELERATIONS = 8
ACCELERATION_BONUS = 0.05
ACCELERATION_COOLDOWN_WINDOWS = 24

# Fees
AMM_FEE_DEFAULT = 0.0030  # 0.30% (governable 0.10% - 0.50%)
LP_FEE_SHARE = 0.60
PROTOCOL_FEE_SHARE = 0.40
TREASURY_FEE_SHARE = 0.50  # of protocol
INDEXER_FEE_SHARE = 0.40   # of protocol
KEEPER_FEE_SHARE = 0.10    # of protocol

# Operators
KEEPER_STAKE_DEFAULT = 0.0005  # 0.05%
INDEXER_STAKE_DEFAULT = 0.001  # 0.10%
KEEPER_UPTIME_DEFAULT = 90.0
INDEXER_UPTIME_DEFAULT = 95.0
ROTATION_SIZE_DEFAULT = 7
GRACE_PERIOD_WINDOWS = 112  # 14 days

# Governance
WIND_DOWN_THRESHOLD = 0.60
EMERGENCY_THRESHOLD = 0.67
LP_GRACE_PERIOD_SECONDS = 604800  # 7 days

# Blessing
BLESSING_COST = 0.1  # SOL
MAX_BLESSED_SLOTS = 215_859

# Text
TOTAL_CHARACTERS = 5_288
TOTAL_CHAPTERS = 81
```

---

**TAO Protocol — Tokenomics v2.0**  
**Based on Implementation Source Code**  
**道**
