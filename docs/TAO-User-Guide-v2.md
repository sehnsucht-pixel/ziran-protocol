# TAO Protocol User Guide

## What is TAO?

TAO is a Solana protocol that progressively reveals the Tao Te Ching—an ancient Chinese philosophical text—through passive mining. As participants transact on Solana, the text appears character by character, distributing 100 million TAO tokens over approximately two years.

No team allocation. No VC funding. No presale. Just the text, the code, and the community.

---

## Getting Started

### What You Need

- A Solana wallet (Phantom or Solflare recommended)
- 0.1 SOL for the one-time blessing gift
- A small amount of additional SOL for transactions

### Step 1: Connect Your Wallet

Visit the TAO Protocol website and click "Connect Wallet" in the top right. Select your wallet and approve the connection.

### Step 2: Bless Your Wallet

Before you can mine, your wallet needs a one-time "blessing":

1. Go to the **Mining** page
2. Click "Bless Wallet"
3. Confirm the transaction (0.1 SOL)

This registers your wallet with the protocol permanently. The blessing gift goes 100% to AMM liquidity—not to any team.

There are a maximum of 215,859 blessing slots available across the entire protocol lifetime.

### Step 3: Mine Passively

Once blessed, **every transaction you make on Solana is a mining attempt**. There's no special "mine" button to click. Just use Solana normally:

- Send SOL or tokens
- Swap on any DEX
- Interact with any dApp
- Every transaction signature becomes your mining "guess"

Each transaction has a 1/16 (6.25%) chance of matching the expected hash for the current character.

---

## Understanding Rewards

### How Mining Works

TAO determines mining outcomes using a value that doesn't exist yet at the moment you send your transaction — so there's no way to predict or pre-compute a winning transaction in advance:

```
Your transaction + a slightly later Solana block → SHA256 → Last hex digit (0-f)
Current character → SHA256 → Expected hex digit (0-f)
Match? → You're a hash winner!
```

Results confirm about 15 seconds after your transaction lands, not instantly — that's how long it takes for the "slightly later block" used in the match to exist. Since hex values range 0-f (16 values), each transaction has exactly 1/16 probability of matching—regardless of hardware, wealth, or sophistication.

### Reward Distribution

Each character revealed distributes rewards:

| Pool | Share | Who Gets It |
|------|-------|-------------|
| Treasury | 10% | Protocol liquidity (automatic) |
| Hash Winners | 54% | All wallets that matched the hash (split equally) |
| Participation | 31.5% | Non-winning participants (weighted by activity) |
| Lottery | 4.5% | One random participant wins all |

**If no one matches the hash:** The hash winner pool (54%) gets added to the participation pool, making it 85.5% for that character.

### Wallet Maturation

New wallets start at **50% maturation**. Over 70 days of holding TAO, your maturation increases to 100%. This affects how much of your rewards you keep:

| Day | Maturation |
|-----|------------|
| 0 | 50% |
| 7 | 55% |
| 14 | 60% |
| 35 | 75% |
| 70 | 100% |

**Daily increase:** 0.714% per day

**Unmatured rewards go to the treasury**, which adds them to protocol-owned liquidity.

### Accelerating Maturation

Don't want to wait 70 days? You can accelerate:

- Up to 8 accelerations available
- Each adds +5% maturation instantly
- 3-day cooldown between accelerations
- Cost doubles each time: 0.01 → 0.02 → 0.04 → 0.08 → 0.16 → 0.32 → 0.64 → 1.28 SOL

### Reward Rate

Every character pays the same flat reward — there's no early-chapter bonus:

| Chapter | Reward per Character |
|---------|---------------------|
| 1 | 18,911 TAO |
| 10 | 18,911 TAO |
| 40 | 18,911 TAO |
| 81 | 18,911 TAO |

Scarcity comes from shrinking blessing-slot availability, not from bigger early rewards. Blessing early secures your *place* in the mining pool while slots remain — it doesn't earn you a larger *share* of rewards.

---

## The Tao Te Ching

### Chapters

The Tao Te Ching (Wang Bi edition) has 81 chapters containing 5,288 characters total. As mining progresses:

- Characters reveal one at a time
- Each character takes one 3-hour mining window
- 12-hour meditation period between chapters
- Progress is permanent and visible to everyone

### Reading the Text

Visit the **Chapters** page to read revealed content. You can view individual chapters and track overall progress through the text.

### The Eternal Journey

After all 81 chapters are revealed, mining enters the "Eternal Journey" phase:

- No new TAO is minted
- Mining becomes ceremonial (characters cycle from the beginning; matches are still recorded, but nothing is paid)
- Blessing and acceleration end: the blessed wallets from Genesis stay blessed, and keep their votes, forever
- Automatic burns occur per chapter transition
- Up to 90M TAO can be burned (floor at 10M)
- Protocol operates indefinitely on AMM fees

---

## Trading TAO

### Swap

The **Swap** page lets you trade:

- TAO ↔ SOL
- TAO ↔ USDC

The protocol uses its own AMM with a 0.30% fee on trades (governable between 0.10% - 0.50%).

### Fee Distribution

When you swap, the 0.30% fee is distributed:

| Recipient | Share |
|-----------|-------|
| Liquidity Providers | 60% |
| Treasury Reserves | 20% |
| Keepers | 16% |
| Indexers | 4% |

### Providing Liquidity

On the **Liquidity** page, you can:

1. Add liquidity to TAO/SOL or TAO/USDC pools
2. Earn 60% of swap fees proportional to your share
3. Remove liquidity at any time

---

## Becoming an Operator

The protocol runs autonomously but needs operators to maintain infrastructure.

### Keepers

Keepers perform protocol maintenance:

- Advance mining windows
- Process reward distributions
- Monitor protocol health
- 7 keepers selected randomly per window

**Requirements:**
- Stake: 0.5 - 2.5 SOL (scales with protocol assets)
- Uptime: 90% minimum
- Earn: 16% of protocol fees (split among eligible keepers). Keepers also get the transaction fees of their protocol work back first, out of the keepers' daily SOL (up to half of it).

### Indexers

Indexers provide data availability:

- Serve protocol state to users
- Maintain query infrastructure
- Continuous operation (not rotated)

**Requirements:**
- Stake: 1.0 - 5.0 SOL (scales with protocol assets)
- Uptime: 95% minimum (stricter than keepers)
- Earn: 4% of protocol fees (split among eligible indexers)

### Stake Calculation

Stake requirements use a hybrid model:

```
Minimum Stake = max(floor, min(cap, protocol_assets × variable_rate))
```

As the protocol grows, stake requirements increase—but caps prevent excessive requirements.

### Grace Periods

- 14-day grace period if your stake becomes underfunded due to protocol growth
- 7-day unstaking cooldown when exiting

---

## Governance

### How Voting Works

TAO uses **time-weighted governance**, not token-weighted:

- 1 blessed wallet = 1 base vote
- Your voting power increases with how long you've held your blessing: 1 vote (0-6 months), 2 (6-12 months), 3 (1-2 years), 4 (2+ years)
- +1 vote if your wallet mined in the last 30 days (5 votes at most)
- This prevents whales from buying votes
- You can vote on a proposal only if your wallet was blessed before it opened. Each wallet votes once, and the vote is final

### Proposals

Governance can adjust certain parameters within strict bounds:

- AMM swap fee (0.10% - 0.50%)
- Keeper / indexer stake rate (0-0.10% / 0-0.20% of protocol assets; the SOL floors and caps are fixed)
- Keeper / indexer uptime requirement (85-99% / 90-99%)
- Keeper rotation size (3-11 keepers per window)

How a proposal works:

- Any blessed wallet can propose one change, posting a **2 SOL bond**. A wallet can have one open proposal at a time, and each setting can have one open proposal at a time
- Voting lasts **7 days**. A proposal passes with a simple majority of weighted votes, as long as at least **5% of blessed wallets** vote (the quorum)
- A passed change takes effect after a **2-day timelock**, applied automatically
- The bond comes back if the proposal reaches quorum and at least 25% of the vote is FOR, whether it passes or not. Otherwise (nobody showed up, or more than 75% voted against) the bond goes to the protocol's liquidity

### What Governance Cannot Change

These are immutable:

- Total supply (100M TAO)
- Blessing cost (0.1 SOL)
- Reward rate (flat 18,911 TAO per character — no decay)
- Reward percentages (54/31.5/4.5 split)
- Treasury cut (10%)
- Maturation timeline (70 days)
- Burn floor (10M TAO)

### Wind-Down

If the community decides to end the protocol:

**Voluntary Wind-Down:**
- Requires 60% of all blessed wallets voting FOR (one wallet, one vote; wallets that don't vote count as no), during a 7-day vote with a 2 SOL bond
- 7-day LP withdrawal grace period
- Then terminal state begins

**Emergency Wind-Down:**
- Requires 2/3 (67%) of active keepers signaling, during an emergency pause
- For critical failures only (exploits, unrecoverable bugs)
- A pause still in force after 14 days also starts it: the protocol never sits paused forever

### Terminal State

When wind-down is finalized:

1. Mining stops: no new blessings or windows (the window already open still settles and pays), no trading or new liquidity, no new proposals; TAO minting then ends for good
2. LP withdrawal period (7 days)
3. All protocol assets consolidated
4. Protocol TAO burned (increases per-TAO claim value)
5. Burn-to-claim enabled: burn TAO to receive your share of both claim vaults, paid in kind as SOL and USDC (amount ÷ TAO supply of each). Everyone gets the same share per TAO whenever they claim, and there is no deadline. LP withdrawals keep working, so LPs who miss the 7 days can still withdraw and then claim

---

## FAQ

### Is there a team allocation?

No. Zero tokens go to any team, founder, or investor. All 100 million TAO are distributed through mining.

### How long until all TAO is mined?

Approximately 2 years (5,288 characters × 3-hour windows + meditation periods).

### Do I need to actively click something to mine?

No. Every Solana transaction from your blessed wallet is automatically a mining attempt. Just use Solana normally.

### What if I miss a mining window?

No penalty. Just participate in the next one. The lottery pool ensures even occasional participants have a chance at rewards.

### Why does maturation start at 50%?

To discourage pump-and-dump behavior. New wallets must demonstrate commitment before receiving full rewards.

### Can I transfer TAO?

Yes, tokens transfer normally. Your maturation stays with your wallet (not the tokens). The recipient earns based on *their* wallet's maturation.

### What's the blessing gift used for?

100% goes to AMM liquidity. It's not profit for anyone—it bootstraps the trading pools.

### How do I know this is safe?

- All code is open source
- No admin keys: no person can move protocol funds, mint TAO or change the rules
- The economic constants (supply, blessing cost, reward split, maturation, burn floor) are fixed at deployment; no vote or key can change them
- Program code can be upgraded only through a public patch approved by governance: 2/3 of weighted votes, a 10% quorum, a 7-day vote and a 2-day timelock. For the first 12 months, while the keepers have paused the protocol for an emergency, a fix can land in about 3 days (2-day vote, 1-day timelock) with the same bar. Governance holds every upgrade key; no person does. A freeze vote can remove the upgrade keys forever (see ARCHITECTURE.md §1.21)
- Protocol runs autonomously

---

## Quick Reference

| Parameter | Value |
|-----------|-------|
| Total Supply | 100,000,000 TAO |
| Blessing Cost | 0.1 SOL |
| Max Blessed Wallets | 215,859 |
| Mining Probability | 1/16 (6.25%) |
| Window Duration | 3 hours |
| Meditation Period | 12 hours |
| Chapters | 81 |
| Total Characters | 5,288 |
| Starting Maturation | 50% |
| Full Maturation | 70 days |
| AMM Fee | 0.30% (governable 0.10%-0.50%) |
| Burn Floor | 10,000,000 TAO |
| Wind-Down Threshold | 60% of blessed wallets |
| Emergency Threshold | 67% of keepers |

---

## Links

- **Website:** [Coming Soon]
- **Discord:** https://discord.gg/RGFrjFYA
- **GitHub:** [Coming Soon - public at mainnet]

---

## The Philosophy

> "The Tao that can be told is not the eternal Tao."
> — Chapter 1

TAO Protocol embodies Taoist principles:

- **Wu Wei (effortless action):** Mining happens passively with normal usage
- **Simplicity:** Fair distribution through mathematics, nothing more
- **Natural flow:** Rewards decrease naturally as the text progresses
- **Impermanence:** Even the protocol can end gracefully through community choice

The code reveals the text. The text teaches the way. The way needs no teacher.

---

*道*
