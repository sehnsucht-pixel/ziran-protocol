# TAO Protocol
## Technical Architecture Whitepaper v2.0

> "The Tao is like a well: used but never used up.  
> It is like the eternal void: filled with infinite possibilities."

---

## Abstract

This document details the technical architecture of TAO Protocol. All specifications are derived directly from the source code to ensure accuracy and consistency between documentation and implementation.

TAO Protocol is designed as an autonomous system that operates indefinitely without continuous intervention. Programs are deployed at launch, creating a self-governing ecosystem where mathematics enforces fairness and community adjusts only technical parameters within strict constraints.

---

## Table of Contents

1. [System Overview](#system-overview)
2. [Mining Mechanics](#mining-mechanics)
3. [Reward Distribution](#reward-distribution)
4. [AMM Architecture](#amm-architecture)
5. [Maturation System](#maturation-system)
6. [Treasury System](#treasury-system)
7. [Operator Network](#operator-network)
8. [Governance System](#governance-system)
9. [Protocol Phases](#protocol-phases)
10. [Emergency & Wind-Down](#emergency--wind-down)
11. [Health Monitoring](#health-monitoring)
12. [API Reference](#api-reference)

---

## System Overview

### Core Constants

```python
CONFIG = {
    'total_supply': 100_000_000,          # 100M TAO total
    'burn_floor': 10_000_000,             # 10M TAO minimum (90% max burn)
    'blessing_cost': 0.1,                 # SOL per wallet
    'max_blessed_slots': 215_859,         # Total available across all chapters
    'window_duration_hours': 3,           # Each window represents 3 hours
    'base_maturation': 0.5,               # 50% starting maturation
    'maturation_daily_increase': 0.00714, # 0.714% per day → 100% at day 70
    'reward_per_char': 18_910.741301,     # Flat reward per character (100M / 5,288), same every chapter
    'amm_fee_rate': 0.0030,               # 0.30% trading fee (default, governable)
    'reporting_grace_slots': 4_500,       # Facts reported until ~30 min after a window closes (dev, 2026-09-27)
    'outcome_roll_slots': 32,             # Anti-grinding: the window's roll hashes the 32 blocks after that deadline
}
```

### Text Source

```python
TOTAL_CHARACTERS = 5_288    # Wang Bi edition of Tao Te Ching
TOTAL_CHAPTERS = 81         # Complete Tao Te Ching
```

---

## Mining Mechanics

### Randomness Source: Delayed Blockhash Binding (Anti-Grinding)

An earlier version of this design determined mining outcomes from `SHA256(transaction_signature)` alone. That value is fully known to a wallet the instant it signs a transaction — before ever broadcasting it — which lets a sophisticated actor generate many candidate transactions offline, check which one would win, and broadcast only the winner for the cost of one fee. That defeats the "1/16 regardless of hardware, wealth, or sophistication" guarantee the whole mining model depends on.

**Fix:** bind the outcome to block hashes that do not exist yet at signing time, combined with the transaction's own signature so each attempt still resolves independently of every other. Since 2026-09-27 (decisions KKKKK–MMMMM) this is done **once per window**:

```
window_roll  = SHA256(hashes of the first 32 blocks after the window's reporting deadline)
outcome_hash = SHA256(tx_signature_bytes ‖ window_roll)
```

- `tx_signature_bytes` — the wallet's 64-byte ed25519 signature, fixed the moment they sign. This keeps every transaction's outcome unique, even though every attempt in the window shares one roll.
- `window_roll` — computed on-chain from Solana's `SlotHashes` sysvar once 32 blocks exist after the window's reporting deadline, and stored on the window. None of those blocks exist when any wallet signs or any keeper votes, so there is nothing to pre-compute against.

Both values are concatenated as raw bytes before hashing — not their base58 text representations, which would just add an unnecessary encoding step.

### Reporting Deadline and the Window Roll

```python
CONFIG['reporting_grace_slots'] = 4_500  # ~30 minutes after the window closes
CONFIG['outcome_roll_slots'] = 32        # blocks hashed into the window's roll
```

Keepers may report a window's transactions (only ones that landed while it was open) until the reporting deadline. After it, no vote of any kind is accepted, so every fact is locked in before any block of the roll exists: a colluding committee can't add or complete facts once it could know which would win. The roll's position is fixed by the program when the window closes, so nobody chooses its moment. Keepers can therefore scan blessed wallets on any schedule during the window. Outcomes are known after the deadline rather than about a minute after each transaction. *(Replaces a per-transaction design in which each outcome used the block 150 slots after the transaction and each fact had to be first reported before that block.)*

### Hash Matching Algorithm

```python
def get_expected_hex(self) -> str:
    """Get expected hex value for current character"""
    char = self.get_current_character()
    if char not in CHAR_TO_HEX:
        # Fallback: SHA256 hash of character
        hash_val = hashlib.sha256(char.encode()).hexdigest()
        return hash_val[-1]
    return CHAR_TO_HEX[char]
```

**Character-to-Hex Mapping:**
Each Chinese character maps to a hex value (0-f). The mapping is deterministic and derived from the character's position and frequency in the text. This side of the comparison is unaffected by the anti-grinding fix — only the *guess* side (below) changed.

### Mining Phase Process

Attempts are recorded in two stages: **record** at confirmation time (nothing about the outcome is knowable yet), and **resolve** once the window's roll exists. *(The sketch below still shows the older per-transaction delay; since 2026-09-27 every attempt in a window resolves against the one window roll described above.)*

```python
def record_mining_attempt(wallet, tx_signature: bytes, landing_slot: int):
    """Called the instant a blessed wallet's transaction confirms on-chain."""
    state.pending_attempts[state.window_number].append({
        'wallet': wallet,
        'tx_signature': tx_signature,                              # 64 raw bytes
        'resolve_slot': landing_slot + CONFIG['resolution_delay_slots'],
    })

def resolve_mining_attempt(attempt) -> str:
    """Called once attempt['resolve_slot'] has passed."""
    future_blockhash = get_slot_hash(attempt['resolve_slot'])       # from SlotHashes sysvar, 32 raw bytes
    digest = hashlib.sha256(attempt['tx_signature'] + future_blockhash).hexdigest()
    return digest[-1]  # single hex nibble, 0-f — same 1/16 odds as before

def mining_phase():
    """Execute one mining window (runs once all of the window's attempts have reached resolve_slot)"""
    expected_hex = state.get_expected_hex()

    hash_winners = []
    participation_data = []
    all_participants = []
    total_transactions = 0
    successful_transactions = 0

    for wallet, attempts in state.pending_attempts[state.window_number].grouped_by_wallet():
        if not attempts:
            continue

        all_participants.append(wallet)

        for attempt in attempts:
            total_transactions += 1
            result_hex = resolve_mining_attempt(attempt)

            if result_hex == expected_hex:
                successful_transactions += 1
                maturation = wallet.get_maturation(state.window_number)
                hash_winners.append((wallet, maturation, attempt, len(attempts)))
                break  # One win per wallet per window
            else:
                score = calculate_participation_score(len(attempts))
                participation_data.append((wallet, len(attempts), score))

    return hash_winners, participation_data, all_participants, total_transactions, successful_transactions
```

---

## Reward Distribution

### Distribution Formula

```python
def distribute_rewards(hash_winners, participation_data, all_participants):
    """Distribute TAO rewards to winners"""
    total_reward = state.get_chapter_reward()
    
    # 10% to treasury (becomes AMM liquidity)
    treasury_cut = total_reward * 0.10
    state.treasury.tao_balance += treasury_cut
    state.total_tao_minted += treasury_cut
    
    # 90% to community
    community_reward = total_reward * 0.90
    
    # Split community rewards (60/35/5)
    hash_pool = community_reward * 0.60       # 54% of total
    participation_pool = community_reward * 0.35  # 31.5% of total
    lottery_pool = community_reward * 0.05    # 4.5% of total
```

### Hash Winner Distribution

```python
if hash_winners:
    for wallet, maturation, _, _ in hash_winners:
        base_reward = hash_pool / len(hash_winners)  # Equal split
        matured_reward = base_reward * maturation
        unmatured = base_reward - matured_reward
        
        wallet.tao_earned += matured_reward
        state.circulating_tao += matured_reward
        state.total_tao_minted += matured_reward
        
        # Unmatured portion goes to treasury
        state.treasury.tao_balance += unmatured
        state.total_tao_minted += unmatured
else:
    # No hash winners → hash pool redistributed to participation
    participation_pool += hash_pool
```

### Participation Pool Distribution

```python
if participation_data:
    total_score = sum(score for _, _, score in participation_data)
    for wallet, attempts, score in participation_data:
        maturation = wallet.get_maturation(state.window_number)
        
        # Weighted by participation score
        base_reward = (score / total_score) * participation_pool
        matured_reward = base_reward * maturation
        unmatured = base_reward - matured_reward
        
        wallet.tao_earned += matured_reward
        wallet.participation_rewards += matured_reward
        state.treasury.tao_balance += unmatured
```

### Lottery Distribution

```python
if all_participants:
    winner = random.choice(all_participants)  # Pure random
    maturation = winner.get_maturation(state.window_number)
    
    matured_reward = lottery_pool * maturation
    unmatured = lottery_pool - matured_reward
    
    winner.tao_earned += matured_reward
    winner.lottery_wins += 1
    winner.lottery_rewards += matured_reward
    state.treasury.tao_balance += unmatured
```

### Character Reward Calculation

```python
def get_chapter_reward(self) -> float:
    """Calculate TAO reward for the current character (0 in eternal journey)"""
    if self.protocol_phase == "eternal_journey":
        return 0  # No new emissions after genesis
    
    return CONFIG['reward_per_char']  # Flat — identical for every character, every chapter

# Every character pays the same amount:
# 100,000,000 TAO / 5,288 characters = 18,910.74 TAO per character
# (Chapter position no longer affects reward size. Scarcity comes solely from the
#  shrinking blessing-slot cap — see Blessing Economics in the Tokenomics doc.)
```

---

## AMM Architecture

### Unified Liquidity Model

TAO uses two AMM pools with unified price discovery:

```python
class UnifiedLiquidityAMM:
    """
    Unified liquidity AMM combining TAO/SOL and TAO/USDC pools.
    Trades route through both pools proportionally.
    Price determined by total reserves across both pools.
    """
    
    def __init__(self, sol_price: float = 200.0, fee_rate: float = 0.0030):
        # TAO/SOL Pool reserves
        self.tao_sol_reserve = 0.0
        self.sol_reserve = 0.0
        
        # TAO/USDC Pool reserves  
        self.tao_usdc_reserve = 0.0
        self.usdc_reserve = 0.0
        
        self.sol_price = sol_price  # USD per SOL (external reference)
```

### Pool Bootstrapping

> **As decided (ARCHITECTURE.md §1.11, dev 2026-09-23):** the "20% of treasury TAO" below is superseded. At each window's settlement, **all** the TAO waiting in the treasury is paired with whatever blessing and acceleration SOL came in (40% of it converted to USDC). The protocol's first deposit sets each pool's starting price.

```python
def bootstrap_amm_pools():
    """Initialize AMM pools with accumulated SOL and treasury TAO"""
    
    # 100% of blessing SOL goes to AMM
    sol_for_pools = state.treasury.sol_for_amm
    
    # 20% of treasury TAO used for liquidity
    tao_for_pools = state.treasury.tao_balance * 0.20
    
    # Split 60/40 between SOL and USDC pools
    sol_pool_share = 0.60
    usdc_pool_share = 0.40
    
    sol_amount = sol_for_pools * sol_pool_share
    usdc_amount = sol_for_pools * usdc_pool_share * state.sol_price
    
    tao_for_sol_pool = tao_for_pools * sol_pool_share
    tao_for_usdc_pool = tao_for_pools * usdc_pool_share
    
    # Track protocol LP position (for asset backing)
    state.treasury.protocol_lp_sol = sol_amount
    state.treasury.protocol_lp_usdc = usdc_amount
    state.treasury.protocol_lp_tao_sol = tao_for_sol_pool
    state.treasury.protocol_lp_tao_usdc = tao_for_usdc_pool
```

### Fee Distribution

```python
# Fee split on every trade
fee_rate = 0.0030  # 0.30% default (governable via amm_swap_fee parameter)

# FAIR FEE MODEL: External LPs get 100% of their proportional fees
# Protocol operations funded ONLY from protocol's own LP share

# Step 1: Determine protocol's LP ownership percentage
protocol_ownership = treasury.get_protocol_lp_ownership_percentage(amm)
avg_ownership = protocol_ownership['average']

# Step 2: Split fees based on ownership
protocol_fee_share = total_fee * avg_ownership
external_fee_share = total_fee * (1 - avg_ownership)

# Step 3: External LPs keep 100% of their share (auto-compounds in pool)
# Step 4: Protocol's share split 60/40:
#   - 60% stays as LP (auto-compounds)
#   - 40% to operations:
#     - 50% of protocol ops (20% of protocol share) → Treasury reserves
#     - 40% of protocol ops (16% of protocol share) → Keeper pool
#     - 10% of protocol ops (4% of protocol share) → Indexer pool

def swap_sol_for_tao(self, sol_amount: float) -> tuple:
    # Apply fee
    sol_after_fee = sol_amount * (1 - self.fee_rate)
    fee_sol = sol_amount * self.fee_rate
    
    # Fair fee model
    protocol_ownership = state.treasury.get_protocol_lp_ownership_percentage(self)
    avg_ownership = protocol_ownership['average']
    
    # External LPs get 100% of their proportional share
    external_fee = fee_sol * (1 - avg_ownership)
    protocol_fee = fee_sol * avg_ownership
    
    # Protocol's share: 60% to LP, 40% to operations
    protocol_to_lp = protocol_fee * 0.60
    protocol_to_ops = protocol_fee * 0.40
    
    # Pool gets: external 100% + protocol's 60%
    lp_fee_sol = external_fee + protocol_to_lp
    
    # Constant product swap
    k = self.tao_sol_reserve * self.sol_reserve
    new_sol = self.sol_reserve + sol_after_fee
    new_tao = k / new_sol
    tao_out = self.tao_sol_reserve - new_tao
    
    # Update reserves - LP fee stays in pool
    self.sol_reserve = new_sol + lp_fee_sol
    self.tao_sol_reserve = new_tao
    
    # Track protocol fees for distribution
    self.pending_protocol_fees_sol += protocol_to_ops
```

### Price Calculation

```python
def get_price(self) -> float:
    """Current TAO price in SOL (from combined reserves)"""
    total_tao = self.tao_sol_reserve + self.tao_usdc_reserve
    if total_tao == 0:
        return 0.0
    
    # Total base value in SOL-equivalent
    usdc_in_sol = self.usdc_reserve / self.sol_price
    total_base = self.sol_reserve + usdc_in_sol
    
    return total_base / total_tao

def get_price_usd(self) -> float:
    """Current TAO price in USD"""
    return self.get_price() * self.sol_price
```

### Cross-Pool Arbitrage

> **As built (ARCHITECTURE.md §1.13, decision Y):** the pools are independent. The protocol does not rewrite reserves to an average price, as the sketch below does, because that would move value between LPs. Ordinary arbitrage trades keep the two pools' prices aligned.

```python
def sync_pool_prices(self):
    """Sync pool prices through simulated cross-pool arbitrage"""
    
    # Get TAO price in USD from each pool
    sol_pool_price_usd = (self.sol_reserve / self.tao_sol_reserve) * self.sol_price
    usdc_pool_price_usd = self.usdc_reserve / self.tao_usdc_reserve
    
    # If prices differ by more than 0.5%, rebalance
    avg_price = (sol_pool_price_usd + usdc_pool_price_usd) / 2
    
    # Rebalance pools to average price (constant product maintained)
    if sol_deviation > 0.005:
        target_tao_price_sol = avg_price / self.sol_price
        k_sol = self.tao_sol_reserve * self.sol_reserve
        self.tao_sol_reserve = math.sqrt(k_sol / target_tao_price_sol)
        self.sol_reserve = math.sqrt(k_sol * target_tao_price_sol)
```

---

## Maturation System

### Wallet Maturation State

```python
@dataclass
class Wallet:
    address: str
    blessed_at: float           # Timestamp
    blessed_window: int         # Which window they joined
    
    # Maturation tracking
    acceleration_bonus: float = 0.0    # 0.0 to 0.4 (40% max)
    accelerations_used: int = 0        # Count (0-8)
    last_acceleration_window: int = -1
    total_acceleration_cost: float = 0.0
```

### Maturation Calculation

```python
def get_maturation(self, current_window: int) -> float:
    """Calculate current maturation percentage (0.5 to 1.0)"""
    
    # Calculate simulated days since blessing
    windows_since_blessed = current_window - self.blessed_window
    hours_elapsed = windows_since_blessed * CONFIG['window_duration_hours']
    days_since_blessed = hours_elapsed / 24
    
    # Natural maturation: 50% + 0.714%/day
    natural_maturation = CONFIG['base_maturation'] + \
                         (days_since_blessed * CONFIG['maturation_daily_increase'])
    
    # Add acceleration bonuses
    acceleration_bonus = getattr(self, 'acceleration_bonus', 0.0)
    
    total_maturation = natural_maturation + acceleration_bonus
    return min(1.0, total_maturation)  # Cap at 100%
```

### Acceleration System

```python
def get_next_acceleration_cost(self) -> float:
    """Get SOL cost for next acceleration (doubles each time)"""
    if self.accelerations_used >= 8:
        return 0  # No more accelerations available
    
    # Cost schedule: 0.01, 0.02, 0.04, 0.08, 0.16, 0.32, 0.64, 1.28 SOL
    return 0.01 * (2 ** self.accelerations_used)

def can_accelerate(self, current_window: int) -> tuple:
    """Check if wallet can accelerate maturation"""
    if self.accelerations_used >= 8:
        return (False, "Maximum 8 accelerations reached")
    
    # 3-day cooldown (3 days = 24 windows at 3 hours/window)
    cooldown_windows = 24
    if self.last_acceleration_window >= 0:
        windows_since_last = current_window - self.last_acceleration_window
        if windows_since_last < cooldown_windows:
            remaining = cooldown_windows - windows_since_last
            return (False, f"Cooldown: {remaining} windows remaining")
    
    if self.get_maturation(current_window) >= 1.0:
        return (False, "Already at 100% maturation")
    
    return (True, "Ready to accelerate")

def accelerate(self, current_window: int) -> tuple:
    """Perform acceleration"""
    cost = self.get_next_acceleration_cost()
    
    self.acceleration_bonus += 0.05  # +5% maturation
    self.accelerations_used += 1
    self.last_acceleration_window = current_window
    self.total_acceleration_cost += cost
    
    return (True, cost, self.get_maturation(current_window))
```

---

## Treasury System

### Treasury State

```python
class TreasuryState:
    def __init__(self):
        # Reserve vaults
        self.reserve_vault_sol = 0.0
        self.reserve_vault_usdc = 0.0
        
        # TAO holdings
        self.tao_balance = 0.0
        self.total_tao_from_allocation = 0.0      # From 10% reward cut
        self.total_tao_from_maturation = 0.0      # From unmatured rewards
        
        # AMM funding
        self.sol_for_amm = 0.0
        self.total_sol_from_blessings = 0.0
        
        # Protocol LP position tracking
        self.protocol_lp_sol = 0.0
        self.protocol_lp_usdc = 0.0
        self.protocol_lp_tao_sol = 0.0
        self.protocol_lp_tao_usdc = 0.0
        
        # Operator pools
        self.keeper_pool_sol = 0.0
        self.keeper_pool_usdc = 0.0
        self.indexer_pool_sol = 0.0
        self.indexer_pool_usdc = 0.0
        
        # 20% runway reserves
        self.keeper_reserve_sol = 0.0
        self.indexer_reserve_sol = 0.0
```

### Asset Backing Calculation

```python
def get_total_protocol_assets_usd(self, sol_price: float) -> float:
    """Calculate total protocol-controlled assets in USD"""
    reserve_vault_usd = (self.reserve_vault_sol * sol_price) + self.reserve_vault_usdc
    protocol_lp_usd = self.get_protocol_lp_value_usd(sol_price)
    return reserve_vault_usd + protocol_lp_usd

def calculate_backing_per_tao(self, circulating_supply: float, sol_price: float) -> float:
    """Calculate asset backing per TAO token"""
    if circulating_supply <= 0:
        return 0.0
    total_assets = self.get_total_protocol_assets_usd(sol_price)
    return total_assets / circulating_supply
```

---

## Operator Network

### Operator Registration Structure

```python
# Keeper/Indexer registration structure:
# {
#   'stake': float,                    # Current staked amount
#   'registered_window': int,          # When they registered
#   'uptime': float,                   # Current uptime percentage (0-100)
#   'total_windows': int,              # Total windows since registration
#   'responded_windows': int,          # Windows with successful heartbeat
#   'last_heartbeat_window': int,      # Last window they responded
#   'total_earned_sol': float,         # Lifetime SOL earned
#   'total_earned_usdc': float,        # Lifetime USDC earned
#   'grace_period_start': int or None, # Window when underfunding detected
#   'is_slashed': bool,                # Whether they've been slashed
#   'eligible_for_rewards': bool       # Whether uptime meets threshold
# }
```

### Stake Requirements

```python
def get_minimum_stakes(self):
    """Calculate current minimum stake requirements using hybrid model"""
    total_protocol_assets = state.treasury.get_total_protocol_assets_usd(state.sol_price)
    
    # Read variable rates from governable parameters
    keeper_variable_pct = state.governable_params.get('keeper_stake', {}).get('current', 0.05) / 100
    indexer_variable_pct = state.governable_params.get('indexer_stake', {}).get('current', 0.1) / 100
    
    # Floors and caps (in SOL)
    keeper_floor, keeper_cap = 0.5, 2.5
    indexer_floor, indexer_cap = 1.0, 5.0
    
    # Calculate variable component in SOL
    keeper_variable = (total_protocol_assets * keeper_variable_pct) / state.sol_price
    indexer_variable = (total_protocol_assets * indexer_variable_pct) / state.sol_price
    
    # Apply hybrid model: max(floor, min(cap, variable))
    min_keeper_stake = max(keeper_floor, min(keeper_cap, keeper_variable))
    min_indexer_stake = max(indexer_floor, min(indexer_cap, indexer_variable))
    
    return (min_keeper_stake, min_indexer_stake)
```

**Hybrid Stake Model:**
- **Floor:** Minimum stake in SOL (keeper: 0.5, indexer: 1.0)
- **Variable:** Percentage of protocol assets (keeper: 0.05%, indexer: 0.1%)
- **Cap:** Maximum stake in SOL (keeper: 2.5, indexer: 5.0)

### Uptime Requirements

```python
# Governable uptime thresholds
def get_keeper_uptime_threshold():
    return state.governable_params.get('keeper_uptime', {}).get('current', 90.0)

def get_indexer_uptime_threshold():
    return state.governable_params.get('indexer_uptime', {}).get('current', 95.0)

# Grace period for underfunded operators (stake becomes insufficient as treasury grows)
operator_grace_period_windows = 112  # 14 days at 3 hours/window

# Unstaking cooldown for voluntary exit
operator_unstaking_cooldown_windows = 56  # 7 days at 3 hours/window
# When operator initiates unstake:
# - Operator stops receiving rewards immediately
# - Stake locked for 7 days before return
# - Prevents gaming around high-reward windows
```

**Operator keys (decision JJJJJ, 2026-09-27):** every keeper and indexer registers with two keys. The **signing key** is the one its daemon holds: heartbeats, fact votes, window duty and pause signals. The **cold key**, kept offline, is the only one that can start an unstake, withdraw the stake, receive daily payouts, or name a new cold key. A stolen signing key therefore can't take any money.

### Operator Payouts

```python
def process_operator_payouts():
    """Process daily operator payouts"""
    
    # Calculate payout from fee pools (not from reserves)
    keeper_pool_total = state.treasury.keeper_pool_sol + \
                       (state.treasury.keeper_pool_usdc / state.sol_price)
    indexer_pool_total = state.treasury.indexer_pool_sol + \
                        (state.treasury.indexer_pool_usdc / state.sol_price)
    
    # Hold 20% as runway reserve
    keeper_available = keeper_pool_total * 0.80
    indexer_available = indexer_pool_total * 0.80
    
    # Split among eligible operators (meeting uptime threshold)
    eligible_keepers = [k for k in keepers if k['eligible_for_rewards']]
    eligible_indexers = [i for i in indexers if i['eligible_for_rewards']]
    
    if eligible_keepers:
        per_keeper = keeper_available / len(eligible_keepers)
        for keeper in eligible_keepers:
            keeper['total_earned_sol'] += per_keeper
    
    if eligible_indexers:
        per_indexer = indexer_available / len(eligible_indexers)
        for indexer in eligible_indexers:
            indexer['total_earned_sol'] += per_indexer
```

---

## Governance System

### Governable Parameters

```python
self.governable_params = {
    'amm_swap_fee': {
        'current': 0.30,  # 0.30%
        'min': 0.10,
        'max': 0.50,
        'unit': '%',
        'description': 'AMM swap fee percentage'
    },
    'keeper_stake': {
        'current': 0.05,  # 0.05% variable rate
        'min': 0.5,       # SOL floor
        'max': 2.5,       # SOL cap
        'unit': 'SOL',
        'description': 'Keeper stake (hybrid: 0.5 floor, 0.05% variable, 2.5 cap)'
    },
    'indexer_stake': {
        'current': 0.1,   # 0.1% variable rate
        'min': 1.0,       # SOL floor
        'max': 5.0,       # SOL cap
        'unit': 'SOL',
        'description': 'Indexer stake (hybrid: 1.0 floor, 0.1% variable, 5.0 cap)'
    },
    'keeper_uptime': {
        'current': 90.0,  # 90%
        'min': 85.0,
        'max': 99.0,
        'unit': '%',
        'description': 'Keeper uptime requirement'
    },
    'indexer_uptime': {
        'current': 95.0,  # 95%
        'min': 90.0,
        'max': 99.0,
        'unit': '%',
        'description': 'Indexer uptime requirement'
    },
    'rotation_size': {
        'current': 7,     # 7 keepers per window
        'min': 3,
        'max': 11,
        'unit': ' keepers',
        'description': 'Keeper rotation size per window'
    }
}
```

*Note: Keeper and indexer stake uses a hybrid model with SOL floors, variable percentage rates, and SOL caps. The `current` value represents the variable rate, while `min` and `max` represent the SOL floor and cap respectively.*

*Governable bounds as built (step 4d-i, ARCHITECTURE.md §1.18): only the stake **variable rate** is governable, 0-0.10% (keepers) and 0-0.20% (indexers). The SOL floor and cap above are fixed, not governable.*

**Proposal rules as built (step 4d-i):** any blessed wallet proposes one bounded change with a 2 SOL bond (one open proposal per wallet and per parameter); 7-day voting; only wallets blessed before the proposal opened may vote, once, finally; passes with a simple majority of weighted votes and a quorum of 5% of blessed wallets; applied after a 2-day timelock by a permissionless crank signed by governance's PDA. The bond is refunded if quorum is reached with at least 25% FOR, otherwise sent to the treasury's pending SOL. The Python below is the legacy simulation's logic and is kept for reference.

### Proposal System

```python
# Governance proposal structure
proposal = {
    'id': proposal_id,
    'type': 'parameter_change',
    'param_name': 'amm_swap_fee',
    'current_value': 0.30,
    'proposed_value': 0.25,
    'proposer': wallet_address,
    'created_at': timestamp,
    'voting_ends_at': timestamp + voting_period,
    'votes_for': 0,
    'votes_against': 0,
    'voted_wallets': set(),
    'status': 'active',  # 'active', 'passed', 'rejected', 'executed'
}

# Vote recording with time-weighted power
def vote_on_proposal(proposal_id, wallet_address, vote_for: bool):
    proposal = state.governance_proposals[proposal_id]
    wallet = get_wallet(wallet_address)
    
    if wallet_address in proposal['voted_wallets']:
        return False, "Already voted"
    
    # Calculate time-weighted vote power
    wallet_age_days = wallet.days_blessed
    
    # Base vote by wallet age
    if wallet_age_days >= 730:      # 2+ years
        base_vote = 4
    elif wallet_age_days >= 365:    # 1-2 years
        base_vote = 3
    elif wallet_age_days >= 180:    # 6-12 months
        base_vote = 2
    else:                           # 0-6 months
        base_vote = 1
    
    # Activity bonus: +1 if mined in last 30 days
    activity_bonus = 1 if wallet.recently_mined else 0
    
    vote_power = base_vote + activity_bonus
    
    proposal['voted_wallets'].add(wallet_address)
    if vote_for:
        proposal['votes_for'] += vote_power
    else:
        proposal['votes_against'] += vote_power
    
    return True, f"Vote recorded with power {vote_power}"

# Proposal execution (when voting ends)
def finalize_proposal(proposal_id):
    proposal = state.governance_proposals[proposal_id]
    
    total_votes = proposal['votes_for'] + proposal['votes_against']
    if total_votes == 0:
        proposal['status'] = 'rejected'
        return
    
    approval_rate = proposal['votes_for'] / total_votes
    
    if approval_rate > 0.5:  # Simple majority of weighted votes
        # Apply the parameter change
        param_name = proposal['param_name']
        new_value = proposal['proposed_value']
        state.governable_params[param_name]['current'] = new_value
        proposal['status'] = 'executed'
    else:
        proposal['status'] = 'rejected'
```

### Time-Weighted Voting Power

Voting power is determined by wallet age and activity, not token holdings:

| Wallet Age | Base Votes |
|------------|------------|
| 0-6 months | 1 |
| 6-12 months | 2 |
| 1-2 years | 3 |
| 2+ years | 4 |

**Activity Bonus:** +1 vote if mined within last 30 days

**Maximum Vote Power:** 5 (4 base + 1 activity)

This design:
- Prevents plutocracy (no token weighting)
- Rewards long-term commitment
- Incentivizes active participation
- Keeps new wallets meaningfully enfranchised

---

## Protocol Phases

### Phase State Machine

```python
# Pre-Genesis → Genesis Countdown → Genesis → Eternal Journey

# Pre-Genesis: Waiting for operators
self.pre_genesis = True
self.genesis_countdown_started = False
self.genesis_countdown_end = None
self.min_keepers_for_genesis = 1
self.min_indexers_for_genesis = 1

# Genesis Countdown: 8 windows (~24 hours simulated)
self.genesis_countdown_windows = 8

# Genesis: Active mining
self.protocol_phase = "genesis"

# Eternal Journey: Post-revelation
self.protocol_phase = "eternal_journey"
```

### Genesis Completion Check

```python
def check_genesis_complete(self) -> bool:
    """Check if genesis mining is complete"""
    return self.current_character_index >= len(ALL_CHARACTERS)

def transition_to_eternal_journey(self):
    """Transition from Genesis to Eternal Journey"""
    self.protocol_phase = "eternal_journey"
    self.genesis_completed_at = time.time()
    self.eternal_journey_started_at = time.time()
    
    # In eternal journey:
    # - No new TAO minted
    # - Burns execute per chapter transition
    # - Mining becomes ceremonial (cycling through characters)
```

### Meditation Periods

```python
# 12 hours between chapters (4 windows at 3 hours each)
self.in_meditation = False
self.meditation_windows_remaining = 0
self.meditation_windows_per_chapter = 4

def start_meditation():
    """Begin inter-chapter meditation period"""
    state.in_meditation = True
    state.meditation_windows_remaining = state.meditation_windows_per_chapter
    # Mining paused during meditation
    # Burns execute at chapter transition
```

---

## Emergency & Wind-Down

### Wind-Down Governance

**As built (step 4d-ii-a, ARCHITECTURE.md §1.19):** a voluntary wind-down is a governance proposal (2 SOL bond, 7-day vote, only wallets blessed before it opened) that passes when wallets voting FOR reach 60% of all eligible wallets (one wallet, one vote), with no timelock. The emergency wind-down is 2/3 of active keepers signalling during a keeper pause; a pause still in force after 14 days lets anyone start it. Either way: no new blessings, accelerations, windows, pauses or proposals; the AMM stays paused (withdrawals always work); the open window still settles; then the TAO mint authority is retired for good. The Python below is the legacy simulation's logic, kept for reference.

```python
# Voluntary wind-down (community initiated)
self.wind_down_proposal_active = False
self.wind_down_votes_for = 0
self.wind_down_votes_against = 0
self.wind_down_threshold = 0.60  # 60% required
self.wind_down_voted_wallets = set()

# Keeper emergency wind-down
self.keeper_emergency_active = False
self.keeper_emergency_signals = set()
self.keeper_emergency_threshold = 0.67  # 2/3 required
self.keeper_emergency_reason = ""
```

### Terminal State Transition

**As built (step 4d-ii-b, ARCHITECTURE.md §1.20):** 7 days after the wind-down begins, permissionless cranks take the protocol's LP out of both pools, sweep every treasury account (wrapped SOL closed into the SOL claim vault, USDC into the USDC claim vault, protocol TAO burned), and open claims once minting has ended. `burn_to_claim(amount)` then pays amount ÷ TAO supply of each vault, in kind; no price feed. The Python below is the legacy logic (which valued claims in USD), kept for reference.

```python
def finalize_to_terminal_state():
    """Finalize wind-down after LP withdrawal period"""
    
    # Calculate total protocol assets
    total_assets_usd = state.treasury.get_total_protocol_assets_usd(state.sol_price)
    
    # Burn protocol-owned TAO (increases per-TAO claim value)
    protocol_tao_to_burn = state.treasury.protocol_lp_tao_sol + \
                          state.treasury.protocol_lp_tao_usdc
    state.total_tao_burned += protocol_tao_to_burn
    
    circulating_after_burn = state.total_tao_minted - state.total_tao_burned
    
    # Consolidate LP positions into claim pool
    state.treasury.reserve_vault_sol += state.treasury.protocol_lp_sol
    state.treasury.reserve_vault_usdc += state.treasury.protocol_lp_usdc
    state.treasury.protocol_lp_sol = 0
    state.treasury.protocol_lp_usdc = 0
    
    # Set terminal state
    state.is_terminal = True
    state.lp_withdrawal_period = False
    state.terminal_claim_value_per_tao = total_assets_usd / max(circulating_after_burn, 1)
```

### Burn-to-Claim

```python
def burn_to_claim(tao_amount: float):
    """Burn TAO to receive proportional protocol assets"""
    if not state.is_terminal:
        return {'error': 'Not in terminal state'}
    
    if tao_amount > wallet.tao_earned:
        return {'error': 'Insufficient TAO balance'}
    
    # Calculate claim value
    claim_value_usd = tao_amount * state.terminal_claim_value_per_tao
    
    # Determine SOL/USDC split based on reserve composition
    total_reserves_usd = (state.treasury.reserve_vault_sol * state.sol_price) + \
                        state.treasury.reserve_vault_usdc
    
    sol_ratio = (state.treasury.reserve_vault_sol * state.sol_price) / total_reserves_usd
    usdc_ratio = 1 - sol_ratio
    
    sol_claim = (claim_value_usd * sol_ratio) / state.sol_price
    usdc_claim = claim_value_usd * usdc_ratio
    
    # Execute burn and transfer
    wallet.tao_earned -= tao_amount
    state.total_tao_burned += tao_amount
    state.treasury.reserve_vault_sol -= sol_claim
    state.treasury.reserve_vault_usdc -= usdc_claim
    wallet.sol_balance += sol_claim
    wallet.usdc_balance += usdc_claim
```

---

## Health Monitoring

### Health Levels

```python
self.protocol_health = {
    'level': 'healthy',  # 'healthy', 'warning', 'critical', 'catastrophic'
    'level_changed_at': 0,
    'issues': [],
    'paused_modules': [],
    'last_known_tvl': 0,
    'last_window_volume': 0,
    'consecutive_healthy_windows': 0,
    'auto_recovery_eligible': False,
}
```

### Invariant Tracking

```python
self.invariants = {
    'supply_valid': True,        # Supply <= 100M
    'distribution_valid': True,  # Percentages unchanged
    'fee_split_valid': True,     # Fee distribution correct
    'blessing_cost_valid': True, # Blessing cost = 0.1 SOL
    'maturation_valid': True,    # Maturation formula correct
    'last_check_window': 0,
    'violations': [],
}
```

### Health Check Endpoints

```python
@app.route('/api/protocol-health', methods=['GET'])
def get_protocol_health():
    """Public endpoint for protocol health status"""
    return jsonify({
        'level': state.protocol_health['level'],
        'issues': state.protocol_health['issues'],
        'paused_modules': state.protocol_health['paused_modules'],
        'invariants': state.invariants,
        'tvl': calculate_tvl(),
        'last_updated': state.protocol_health['level_changed_at']
    })
```

---

## API Reference

### Core Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/stats` | GET | Protocol statistics |
| `/api/personal-stats` | GET | Personal wallet stats |
| `/api/community-stats` | GET | Community statistics |
| `/api/chapters` | GET | Chapter data |
| `/api/treasury` | GET | Treasury state |
| `/api/pools` | GET | AMM pool data |

### Wallet Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/bless-wallet` | POST | Bless a new wallet |
| `/api/connect-wallet` | POST | Connect existing wallet |
| `/api/accelerate` | POST | Accelerate maturation |

### Trading Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/swap` | POST | Execute swap |
| `/api/add-liquidity` | POST | Add LP position |
| `/api/withdraw-lp` | POST | Remove LP position |

### Governance Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/governance` | GET | Governance state |
| `/api/governable-params` | GET | Governable parameters |
| `/api/create-proposal` | POST | Create proposal |
| `/api/vote` | POST | Vote on proposal |

### Operator Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/operators` | GET | Operator status |
| `/api/register-keeper` | POST | Register as keeper |
| `/api/register-indexer` | POST | Register as indexer |
| `/api/operator-heartbeat` | POST | Send heartbeat |
| `/api/top-up-stake` | POST | Add to stake |

### Emergency Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/protocol-health` | GET | Health status |
| `/api/wind-down-proposal` | POST | Create wind-down |
| `/api/wind-down-vote` | POST | Vote on wind-down |
| `/api/keeper-emergency-signal` | POST | Signal emergency |
| `/api/burn-to-claim` | POST | Claim assets |

---

## Appendix: Key Formulas

### Mining Probability
```
P(win) = 1/16 = 6.25% per transaction
```

### Mining Outcome (Anti-Grinding)
```
window_roll = SHA256(the 32 block hashes after the window's reporting deadline)
outcome_hash = SHA256(tx_signature_bytes ‖ window_roll)
your_guess = outcome_hash[-1]   # single hex nibble, 0-f
```

### Character Reward (Flat)
```
Reward(character) = Total_Supply / Total_Characters = 100,000,000 / 5,288 = 18,910.74 TAO
```

### Maturation Growth
```
Maturation(day) = min(1.0, 0.50 + 0.00714 × day + acceleration_bonus)
```

### Acceleration Cost
```
Cost(n) = 0.01 × 2^n SOL (where n = accelerations_used)
```

### Asset Backing
```
Backing_per_TAO = Total_Protocol_Assets_USD / Circulating_Supply
```

### LP Share
```
LP_Tokens = √(TAO_deposited × Base_deposited)
Share = Your_LP_Tokens / Total_LP_Tokens
```

---

**TAO Protocol — Technical Architecture v2.0**  
**Based on Implementation Source Code**  
**道**
