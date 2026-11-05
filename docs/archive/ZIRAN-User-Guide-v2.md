# Ziran Protocol User Guide

*Last updated 2026-10-31.*

## What is ZIRAN?

ZIRAN is a Solana protocol that progressively reveals the Tao Te Ching—an ancient Chinese philosophical text—through passive mining. As participants transact on Solana, the text appears character by character, distributing 100 million ZIRAN tokens over approximately two years.

No team allocation. No VC funding. No presale. Just the text, the code, and the community.

---

## Getting Started

### What You Need

- A Solana wallet: Phantom, Solflare, Backpack, or any other standard Solana wallet
- 0.1 SOL for the one-time blessing gift
- A little more SOL for transaction fees and Solana's small deposits (about 0.004 SOL with the blessing)

### Step 1: Connect Your Wallet

Visit the Ziran Protocol website, press the wallet button in the top right, and connect your wallet.

Testing on devnet: set your wallet to devnet, then use **Get devnet SOL** in the wallet panel (it copies your address and opens QuickNode's free faucet; one claim every 12 hours). About 0.5 SOL covers a blessing, a few accelerations, swaps and votes.

### Step 2: Bless Your Wallet

Before you can mine, your wallet needs a one-time "blessing":

1. Go to the **Mining** page and open the **Blessing** tab
2. Press **Receive your blessing**
3. Confirm the transaction (0.1 SOL)

This registers your wallet with the protocol permanently. The blessing gift goes to the protocol's own liquidity—not to any team (see "What's the blessing gift used for?" below).

Blessings can only be received **while a mining window is open**, and each window has a limited number of blessing slots (82 minus the chapter number: 81 per window in chapter 1, 1 per window in chapter 81). There are 215,859 blessing slots across the whole protocol, and blessing ends for good when the last chapter is revealed.

### Step 3: Mine Passively

Once blessed, **every successful transaction your wallet pays the fee for, while a mining window is open, is a mining attempt**. There's no special "mine" button. Just use Solana normally:

- Send SOL or tokens
- Swap on any DEX
- Interact with any dApp

What doesn't count: failed transactions, transactions someone else pays the fee for (even if your wallet co-signs), and anything sent before your blessing or between windows (the Genesis countdown and the meditations between chapters).

Each attempt has a 1/16 (6.25%) chance of matching the expected hex digit for the current character.

Only your wallet's first 50 transactions in a window count; more add nothing (50 already give about a 96% chance of at least one match).

---

## Understanding Rewards

### How Mining Works

ZIRAN decides outcomes with a value that doesn't exist yet when you send your transaction, so there's no way to predict or pre-compute a winning transaction:

```
During the window:   indexers list your transactions; once it closes, keepers check your wallet's list on the chain and confirm it in one vote
After the window:    reporting closes 30 minutes after the window ends
                     (up to 2 hours once many wallets are blessed)
The roll:            32 Solana block hashes produced after that deadline, mixed into one value
Your result:         SHA-256(your transaction's signature + the roll) → last hex digit (0-f)
Expected digit:      the current character's fixed hex digit (a published table covering all 5,288 characters)
Match? → Keepers prove it on the chain against your confirmed list → You're a hash winner!
```

Every attempt in a window is decided against the same roll, so results arrive together once the window's reporting deadline has passed and the roll is taken—not right after your transaction. Since hex values range 0-f (16 values), each attempt has exactly a 1/16 chance of matching, regardless of hardware, wealth, or sophistication.

### Reward Distribution

Each character revealed distributes rewards:

| Pool | Share | Who Gets It |
|------|-------|-------------|
| Treasury | 10% | Protocol liquidity (automatic) |
| Hash Winners | 54% | All wallets that matched the hash (split equally per wallet) |
| Participation | 31.5% | Non-winning participants (weighted by attempts^0.7) |
| Lottery | 4.5% | One random participant wins all |

**If no one matches the hash:** The hash winner pool (54%) gets added to the participation pool, making it 85.5% for that character.

Rewards are paid automatically to your wallet once the window settles. Nobody has to claim them.

### Wallet Maturation

Newly blessed wallets start at **50% maturation**. Over the 70 days after your blessing, your maturation rises to 100%. This affects how much of your rewards you keep:

| Days since blessing | Maturation |
|-----|------------|
| 0 | 50% |
| 7 | 55% |
| 14 | 60% |
| 35 | 75% |
| 70 | 100% |

**Daily increase:** 0.714% per day

**Unmatured rewards go to the treasury**, which adds them to protocol-owned liquidity.

### Accelerating Maturation

Don't want to wait 70 days? You can accelerate (Mining → Blessing):

- Up to 7 accelerations available
- Each adds +5% maturation instantly
- 3-day cooldown between accelerations (none before the first)
- Each costs 1.5 times the one before: 0.1 → 0.15 → 0.225 → 0.3375 → 0.50625 → 0.759375 → 1.1390625 SOL (about 3.22 SOL for all 7)
- Not available once you are at 100%

### Reward Rate

Every character pays the same flat reward — there's no early-chapter bonus:

| Chapter | Reward per Character |
|---------|---------------------|
| 1 | 18,911 ZIRAN |
| 10 | 18,911 ZIRAN |
| 40 | 18,911 ZIRAN |
| 81 | 18,911 ZIRAN |

Scarcity comes from shrinking blessing-slot availability, not from bigger early rewards. Blessing early secures your *place* in the mining pool while slots remain — it doesn't earn you a larger *share* of rewards.

### Does Splitting Across Many Wallets Pay?

What stands against splitting is the cost: a 0.1 SOL blessing gift for each wallet, and each new wallet starts at 50% maturation. Counting by wallet helps a splitter: participation weight grows more slowly than attempts (attempts^0.7), so ten wallets making 2 attempts each weigh more than one wallet making 20, and the hash pool and the lottery count wallets, so more wallets mean more chances. The 50-transaction limit per window gives very heavy users another reason to split. Whether splitting pays overall is still being measured; no claim is made either way until it has been.

---

## The Tao Te Ching

### Chapters

The Tao Te Ching (Wang Bi edition) has 81 chapters containing 5,288 characters total. As mining progresses:

- Characters reveal one at a time
- Each character takes one 3-hour mining window
- A 12-hour meditation between chapters (no mining, no blessing)
- Progress is permanent and visible to everyone

Genesis begins with a 24-hour countdown before the first window opens.

### Reading the Text

Visit the **Chapters** page to read revealed content. You can view individual chapters and track overall progress through the text.

### The Eternal Journey

After all 81 chapters are revealed, mining enters the "Eternal Journey" phase:

- No new ZIRAN is minted
- Mining becomes ceremonial (characters cycle from the beginning; matches are still recorded, but nothing is paid)
- Blessing and acceleration end: the blessed wallets from Genesis stay blessed, and keep their votes, forever
- Chapter burns: sellers pay their trading fee in ZIRAN. Of the part earned by the protocol's own liquidity, 40% goes straight into a burn vault, burned at the end of each chapter. The other 60% stays in the pools. Burns never take the supply below 10M; at the floor, the vault goes back to the pools
- How much burns depends on selling volume against the protocol's own liquidity. An estimate: at $100,000 a day of trading, half of it sells, with the protocol owning all the liquidity and ZIRAN at $0.01, about 6,000 ZIRAN burns a day, about 2.2M a year. At rates like that the 10M floor is decades away unless volume is very large
- The protocol operates indefinitely on AMM fees

---

## Trading ZIRAN

### Swap

The **Swap** page lets you trade:

- ZIRAN ↔ SOL
- ZIRAN ↔ USDC

The protocol uses its own AMM with a 0.30% fee on trades (governable between 0.10% - 0.50%).

### Where the Fees Go

Liquidity providers keep **all** the fees their liquidity earns. The protocol is itself a liquidity provider (its pools are funded by blessing gifts and the treasury's ZIRAN), and only the fees earned by the protocol's own liquidity are shared out:

| SOL/USDC fees (paid by buyers) earned by the protocol's own liquidity | Share |
|-----------|-------|
| Stays in the pool | 60% |
| Treasury reserves | 20% |
| Keepers | 16% |
| Indexers | 4% |

That 40% is paid out as SOL or USDC. Operators and the treasury get no ZIRAN from fees.

ZIRAN fees (paid by sellers) earned by the protocol's own liquidity all stay in the pools during Genesis. In the Eternal Journey, 60% stays in the pools and 40% is burned at each chapter's end.

The protocol takes its share out of the pool by giving up just enough of its own liquidity tokens that nobody else's liquidity tokens lose value. This moves the price by a hair, about the size of a fee. The keeper/indexer split (40/10 of the operations share today) is planned to move with the number of blessed wallets, within limits still to be set.

### Providing Liquidity

On the **Liquidity** page, you can:

1. Add liquidity to ZIRAN/SOL or ZIRAN/USDC pools (at the pool's current ratio)
2. Earn all the swap fees your share of the pool earns
3. Withdraw liquidity at any time (even during a pause or a wind-down)

---

## Becoming an Operator

The protocol runs autonomously, but it needs operators: **keepers** and **indexers**, programs that run around the clock on someone's machine. Anyone can run one.

To start, open the site's **Keepers** page and press **Become a keeper** (or **Become an indexer**). It walks you through three steps: download the operator software (Linux, x86_64) and check its checksum; run one command on the machine with your wallet's address in it; and fund the operator from your wallet. Your wallet is the only key that can take the stake back out, and no wallet key is ever typed into the machine. Leaving and withdrawing are done from the same page. Full details: `deploy/README.md` in the repository.

### Keepers

Keepers run the protocol:

- Check each wallet's list of transactions against the chain and vote to confirm it, once per window; then prove each winning attempt
- Open and close mining windows, settle them and pay out rewards
- Run the treasury and pool chores, and watch the protocol's books (signaling a pause if a rule is broken)
- 7 keepers are drawn at random to be on duty for each window
- **Seasoning:** a keeper that joins after Genesis has started works for 14 days before it can be drawn for duty, count toward a pause, or be paid. It must be running in that time (90% uptime over the last 7 days). The keepers registered when Genesis starts are the founding keepers and serve from the first day. Leaving and joining again starts the 14 days over. Time can't be bought, so nobody can take seats today and control the protocol tomorrow
- **Absence:** a keeper that sends no heartbeat for a whole day (8 periods in a row) is taken off duty, so a switched-off machine isn't counted on. It loses nothing else, and is back on duty with its next heartbeat. Nobody is taken off if that would leave fewer than 3 on duty
- At least 3 keepers on the duty list are needed (every keeper registered before Genesis is on it; later ones after their seasoning): Genesis can't start, and no new window opens, with fewer. Once 3 keepers are active and an indexer answers them, the keepers start Genesis themselves

**Requirements:**
- Stake: 1.0 - 5.0 SOL (scales with protocol assets). The larger of the two stakes, because keepers decide what counts
- Uptime: 90% of the last 7 days
- Earn: 16% of the SOL/USDC fees earned by the protocol's own liquidity, paid in SOL/USDC (split among eligible keepers by time present). Keepers also get the transaction fees of their protocol work back first, out of the keepers' daily SOL (up to all of it on a thin day; what is left is shared by time present)
- A keeper that vouched for a wallet's list that other keepers find false loses its whole stake (in older windows, confirmed one transaction at a time, so did one caught vouching for the same transaction twice)

### Indexers

Indexers watch blessed wallets and sign each wallet's list of transactions for the keepers:

- Each list is signed, so a false one is evidence against the indexer that made it; each is kept 7 days and handed to anyone who asks
- Each indexer records its own web address on the chain, and keepers read its reports there. Its machine must be reachable by the keepers (on a home network that usually means opening a port on the router)
- Continuous operation (not rotated)

**Requirements:**
- Stake: 0.5 - 2.5 SOL (scales with protocol assets)
- Uptime: 95% of the last 7 days. A period counts only if the indexer sent its heartbeat **and** more than half of the keepers on duty reached it
- Earn: 4% of the SOL/USDC fees earned by the protocol's own liquidity, paid in SOL/USDC (split among eligible indexers)
- Three reports that the keepers on duty find false (an invented transaction, the wrong wallet or the wrong slot) within 7 days cost the whole stake

### Pay

Operators are paid daily and automatically, in SOL and USDC, to the owner's wallet - except a keeper's fee refund, which goes as plain SOL to the keeper's own signing key, so it can keep paying its fees. Each day 80% of each operator pool is paid out and 20% is kept as a reserve.

The Keepers page shows whether operating is paying (each role's pay a day against the costs operators report), and lets anyone give SOL to the deposit float.

### Stake Calculation

Stake requirements use a hybrid model:

```
Minimum Stake = max(floor, min(cap, protocol_assets_usd × variable_rate ÷ SOL price))
```

As the protocol grows, stake requirements increase—but caps prevent excessive requirements.

### Grace Periods

- 14-day grace period if your stake becomes underfunded due to protocol growth (after that, no pay until you top up; you are never slashed for it)
- 7-day unstaking cooldown when exiting

---

## Governance

### How Voting Works

ZIRAN uses **time-weighted governance**, not token-weighted:

- 1 blessed wallet = 1 base vote
- Your voting power increases with how long you've held your blessing: 1 vote (0-6 months), 2 (6-12 months), 3 (1-2 years), 4 (2+ years)
- +1 vote if your wallet mined in the last 30 days (5 votes at most)
- This prevents whales from buying votes
- You can vote on a proposal only if your wallet was blessed before it opened. Each wallet votes once, and the vote is final

### Proposals

Governance can adjust certain parameters within strict bounds:

- AMM swap fee (0.10% - 0.50%)
- Keeper / indexer stake rate (0-0.20% / 0-0.10% of protocol assets; the SOL floors and caps are fixed)
- Keeper / indexer uptime requirement (85-99% / 90-99%)
- Keeper rotation size (3-11 keepers per window)
- Keepers' fee refund per counted transaction (1,000-50,000 lamports; 5,000 at launch)

Program upgrades and the freeze are also proposals (see "How do I know this is safe?").

How a proposal works:

- Any blessed wallet can propose one change, posting a **2 SOL bond**. A wallet can have one open proposal at a time, and each setting can have one open proposal at a time (code upgrades can be open side by side). A passed change not applied within 30 days can be closed and its bond returned
- Voting lasts **7 days**. A proposal passes with a simple majority of weighted votes, as long as at least **5% of blessed wallets** vote (the quorum)
- A passed change takes effect after a **2-day timelock**, applied automatically
- The bond comes back if the proposal reaches quorum and at least 25% of the vote is FOR, whether it passes or not. Otherwise (nobody showed up, or more than 75% voted against) the bond goes to the protocol's liquidity

### What Governance Cannot Change

These are fixed in the protocol's genesis record:

- Total supply (100M ZIRAN)
- Blessing gift (0.1 SOL)
- Reward rate (flat 18,911 ZIRAN per character — no decay)
- Reward percentages (54/31.5/4.5 split)
- Treasury cut (10%)
- Maturation timeline (70 days)
- Attempts counted per wallet per window (50)
- Burn floor (10M ZIRAN)

### Wind-Down

The protocol can end if the community decides so, or in an emergency. No wind-down of any kind is possible in the first 12 months after Genesis starts.

**Voluntary Wind-Down:**
- Requires 60% of all blessed wallets voting FOR (one wallet, one vote; wallets that don't vote count as no), during a 7-day vote with a 2 SOL bond
- 7-day LP withdrawal grace period
- Then terminal state begins

**Emergency Wind-Down:**
- Requires 2/3 of the seasoned keepers on the duty list signaling (within one day), during an emergency pause
- For critical failures only (exploits, unrecoverable bugs)
- After the first 12 months, a pause still in force after 14 days lets anyone start it, so the protocol never sits paused forever. In the first 12 months a pause simply lasts until the keepers resume

### Terminal State

When wind-down is finalized:

1. Mining stops: no new blessings or windows (the window already open still settles and pays), no trading or new liquidity, no new proposals except code changes (upgrades, the emergency lane, a freeze); ZIRAN minting then ends for good
2. LP withdrawal period (7 days)
3. All protocol assets consolidated
4. Protocol ZIRAN burned (increases per-ZIRAN claim value)
5. Burn-to-claim enabled: burn ZIRAN to receive your share of both claim vaults, paid in kind as SOL and USDC (amount ÷ ZIRAN supply of each). Everyone gets the same share per ZIRAN whenever they claim, and there is no deadline. LP withdrawals keep working, so LPs who miss the 7 days can still withdraw and then claim

---

## FAQ

### Is there a team allocation?

No. Zero tokens go to any team, founder, or investor. All 100 million ZIRAN are distributed through mining.

### How long until all ZIRAN is mined?

Approximately 2 years (5,288 characters × 3-hour windows + meditation periods).

### Do I need to actively click something to mine?

No. Every successful transaction your blessed wallet pays for during a window is automatically a mining attempt (its first 50 in a window count). Just use Solana normally.

### What if I miss a mining window?

No penalty. Just participate in the next one. The lottery pool ensures even occasional participants have a chance at rewards.

### Why does maturation start at 50%?

To discourage pump-and-dump behavior. New wallets must demonstrate commitment before receiving full rewards.

### Can I transfer ZIRAN?

Yes, tokens transfer normally. Your maturation stays with your wallet (not the tokens). The recipient earns based on *their* wallet's maturation.

### What's the blessing gift used for?

It goes to the protocol's own liquidity, not to anyone. After each window settles, the treasury pairs the SOL it has received with the ZIRAN waiting in the treasury and adds both to the pools (60% to ZIRAN/SOL; 40% is converted to USDC for ZIRAN/USDC). Part of it may first go to a deposit float, which pays the small refundable deposits Solana charges for mining records and gets them back as the records close. What happens to the float at wind-down, and whether it counts as backing, is still to be decided.

### How do I know this is safe?

- All code is open source
- No key that can move funds: no person can move protocol funds, mint ZIRAN or change the rules
- The economic constants (supply, blessing gift, reward split, maturation, burn floor) are fixed in the genesis record at deployment; no vote or key can change them
- Program code can be upgraded only through a public patch approved by governance: 2/3 of weighted votes, a 10% quorum, at least 100 wallets voting, a 7-day vote and a 2-day timelock. For the first 12 months only, while the keepers have paused the protocol or it is winding down, an emergency fix can land in about 3 days (2-day vote, 1-day timelock) with the same 2/3 and 10% bar. From mainnet launch, governance holds every upgrade key and no person does; on devnet the deploying wallet still holds them until that handover. A freeze vote removes the upgrade keys for good
- Every keeper checks the protocol's books each cycle; a broken rule seen by 2/3 of the keepers pauses the protocol, and it never resumes on its own
- Protocol runs autonomously

---

## Quick Reference

| Parameter | Value |
|-----------|-------|
| Total Supply | 100,000,000 ZIRAN |
| Blessing Gift | 0.1 SOL |
| Max Blessed Wallets | 215,859 |
| Mining Probability | 1/16 (6.25%) |
| Attempts Counted per Wallet per Window | 50 (fixed) |
| Window Duration | 3 hours |
| Meditation Period | 12 hours |
| Chapters | 81 |
| Total Characters | 5,288 |
| Starting Maturation | 50% |
| Full Maturation | 70 days |
| AMM Fee | 0.30% (governable 0.10%-0.50%) |
| Burn Floor | 10,000,000 ZIRAN |
| Minimum Keepers on the Duty List | 3 |
| Wind-Down Threshold | 60% of blessed wallets |
| Emergency Threshold | 2/3 of seasoned keepers |

---

## Links

- **Website (devnet testing):** https://devnet.ziranprotocol.org - mainnet later at https://ziranprotocol.org
- **Discord:** https://discord.gg/WNVHTUjv8M
- **GitHub:** github.com/sehnsucht-pixel/ziran-protocol (public at mainnet)

---

## The Philosophy

> "The Tao that can be told is not the eternal Tao."
> — Chapter 1

Ziran Protocol embodies Taoist principles:

- **Wu Wei (effortless action):** Mining happens passively with normal usage
- **Simplicity:** Fair distribution through mathematics, nothing more
- **Natural flow:** The same reward for every character, from the first to the last
- **Impermanence:** Even the protocol can end gracefully through community choice

The code reveals the text. The text teaches the way. The way needs no teacher.

---

*道*
