# Ziran Protocol — Tokenomics v3

*2026-11-05, updated 2026-11-10 (120J) · dev. For the one-program design; the rules are the program's (`programs/ziran/src/constants.rs`, `rewards.rs`, `draws.rs`) and every decision is in [`ARCHITECTURE.md`](../ARCHITECTURE.md). The key numbers here are checked against the program by a test (`tests/docs-numbers.ts`, 104D). Replaces v2, kept in [`archive/`](./archive/).*

## In one paragraph

ZIRAN has a ceiling of 100,000,000, and every unit is minted to an NFT's seat for the proofs it found in a window. Each of the 5,288 windows offers the same amount; each NFT that exists at a window's close has an equal share of it; what a seat doesn't earn, and the part an NFT hasn't matured into, is never minted: a window never pays more than its offer, and what it doesn't pay comes off the 100M for good. There is no team share, no sale, no treasury and no fee. The NFTs that do the mining are earned too: by tickets in draws, at most 215,859 of them.

---

## 1. Supply

| | |
| --- | --- |
| Ceiling | 100,000,000 ZIRAN (9 decimals) |
| Minted at deploy | nothing |
| Team, investors, treasury | nothing, ever |
| Who can mint | only the program, only to a seat, only by the pay rule |
| After Genesis | 90 days to claim, then anyone can remove the mint authority for good |

The ceiling counts everything ever minted, not the supply now (`ledger.minted`, 120J): ZIRAN burned by transmuting never makes room to mint again. The program cuts any payment that would take that count past 100M (`within_ceiling`). It can't be reached in practice: no window pays more than its offer (§3), and what a window doesn't pay is never minted later.

## 2. What each window offers

Each window offers **100,000,000 ÷ 5,288 ≈ 18,910.74 ZIRAN**, the same for every window. (Exactly: 12,500,000 ÷ 661 ZIRAN.)

That offer is split among the NFTs that exist when the window closes: every NFT minted, less those burned (§6). Each one's **budget** is:

> budget = 18,910.74 ÷ NFTs at the close

An NFT that didn't mine leaves its budget unminted. That's why the supply depends on how many seats are filled (§5).

## 3. A seat's pay

A seat is up to **50 proofs** in one window. Its pay has three parts, each sized so that a full seat of a fully matured NFT *expects* its whole budget, and together never more than the window offers:

| Part | Share of the budget | How it's paid |
| --- | --- | --- |
| Hash wins | 60% | The window's **hash pool** - 60% of the budget for every 50 proofs its seats put in - is shared equally among the proofs whose byte matches the window's roll in its first 6 bits (1 in 64). None matching, none minted |
| Participation | 35% | Each proof pays 35% ÷ 50 of the budget |
| Lottery | 5% | One seat among those with proofs is drawn; it's paid 5% × (seats with proofs) × its proofs ÷ 50 of the budget |

Then the whole amount is multiplied by the NFT's **maturation** (§4), rounding down.

### A worked example

1,000 NFTs exist at a window's close, so each NFT's budget is **18.91 ZIRAN**. Take a fully matured NFT with a full seat of 50 proofs, in a window where 600 seats mined:

- **Participation:** 50 × (35% ÷ 50) × 18.91 = **6.62 ZIRAN**, always.
- **Hash wins:** the window's 600 full seats put in 30,000 proofs, so its hash pool is 0.6 × 18.91 × 600 = **6,807.87 ZIRAN**. About 30,000 ÷ 64 ≈ 469 proofs match, so each match is worth about **14.52 ZIRAN** - more when fewer match, less when more do. With 50 proofs at 1 in 64, the seat expects 0.78 of them, so **11.35 ZIRAN** on average: often nothing, sometimes one match, now and then two or more.
- **Lottery:** if it's the one seat drawn, 0.05 × 600 × 50 ÷ 50 × 18.91 = **567.32 ZIRAN**. Its chance is 1 in 600, so **0.95 ZIRAN** on average.
- **Expected in all:** 6.62 + 11.35 + 0.95 = **18.91 ZIRAN**, its whole budget.

The same NFT at 60% maturation would get 60% of each amount. A seat with 20 proofs would get 20/50 of the participation, its own matches' share of the pool, and, if drawn, 20/50 of the lottery.

The pool is what holds a window to its offer (120J). Before it, each match paid a fixed amount, so a lucky window - or seats whose proofs were picked to match each other - could pay more than the window offered. Now a lucky window shares the same pool among more matches, and an unlucky one among fewer; what a seat expects is the same.

A window never mints more than its offer; one where no proof matches, or nobody mined, mints less. Over many windows the split comes out at 60/35/5: in the simulator it did in every scenario (35.0% / 60.0% / 5.0%), and no window's hash pool went unshared.

## 4. Maturation

An NFT's pay is scaled by how long its holder has held it:

- **50%** when a new holder starts mining it,
- rising evenly to **100%** over **70 days**,
- back to **50%** with each new holder.

Maturation is measured at a seat's first proof in a window. It's there so that flipping NFTs doesn't pay: a buyer starts at half pay. The unmatured part is never minted.

## 5. How much will actually be minted

The final supply is the sum, over all windows, of what seats earned:

> final supply ≈ 100M × (the average share of NFTs that mined, weighted by how full and how matured their seats were)

The simulator ran all 5,288 windows under five kinds of community (`tools/ziran-sim`, report in [`docs/sim/`](./sim/)):

| Scenario | Seats filled | ZIRAN minted by the end |
| --- | --- | --- |
| Grassroots: 50 people growing 2.3% a day | 53% | about 49M |
| Grassroots with a farm from day 30 | 54% | about 50M |
| A crowd: 30,000 people from day one | 53% | about 49M |
| A launch rush that mostly leaves | 39% | about 40M |
| A quiet protocol of about 20 regulars | 36% | about 35M |

These are a model's guesses about people, not forecasts. They show the shape: the supply is whatever the community earns, and an inactive community mints less, not the same amount to fewer people.

The simulator leaves burns (§6) out: nobody knows how many people will burn NFTs they can't fill, so it doesn't guess.

### The full vessel

> *Fill a vessel to the brim and it will spill.* (chapter 9)
> *He who hoards will suffer heavy loss. ... He who knows when to stop does not find himself in trouble.* (chapter 44)

Every NFT that exists divides each window's offer, whether or not anyone mines it. So an NFT nobody fills earns nothing, and it makes every other seat's budget smaller, its holder's other NFTs' included. Its own share is never minted.

Minting is cheap, and an NFT can be sold, so many people will mint more than their machines can fill. Each extra NFT is a small gain for one person and a small cost to everyone else. Added up, it's large: in the simulator's grassroots run, near the end of Genesis fewer than half of all NFTs held a seat in a given window (43%). Every filled seat's budget was less than half of what it would have been if the idle NFTs didn't exist. Pushing harder to get more NFTs gets everyone, together, less per NFT.

The flip side: **a burn raises everyone's share.** Burning an NFT you can't fill gives every seat a bigger budget from the next window on, the burner's own other NFTs included. For an NFT you *can* fill, a burn pays only if you hold many others: it's a remedy for idle NFTs, not a strategy.

Nothing enforces any of this. The program counts what exists, and the choice is each holder's.

## 6. The NFTs

| | |
| --- | --- |
| At most | 215,859 |
| Per window | `82 − chapter`: 81 in chapter 1, down to 1 in chapter 81 |
| Per draw | the window's slots spread over its 6 draws |
| Winners | at most 1 per 10 tickets in the draw (the leftover fraction settled by the roll), and never more than its slots |
| Per wallet | at most 1 NFT minted per window (147A): a wallet that has minted in a window enters none of its later draws, and a second win in the same draw lapses |
| Tickets a draw takes | at most 81 per NFT slot |
| Ticket difficulty | follows demand: harder after a busy draw (by how far it overshot, at most 8 bits at once), one bit easier after a quiet one, never below 8 bits |

A slot nobody wins is gone: the 215,859 is a ceiling, like the supply. So is a slot whose winner can't take it: **a wallet mints at most one NFT a window** (147A). Once it has minted in a window it can't enter that window's later draws, and a second win in the same draw lapses - the slot isn't minted, and the ticket's rent comes back. It isn't protection against someone with many wallets, which nothing on a chain can tell apart; it's a hurdle that keeps one wallet from filling a window's slots with NFTs it won't mine. In the simulator, with nobody splitting into extra wallets, it moved 9 to 40 points of the ZIRAN earned from always-on miners to desktop miners and minted fewer NFTs, so each filled seat earned more; a farm that scripts its wallets came out a little ahead of where it was (147F, `ARCHITECTURE.md`). Each NFT keeps its chapter, its mint number and its lifetime totals: ZIRAN paid, seats, proofs, hash wins and lotteries.

**Burning.** An NFT's holder can burn it, through the program or straight from their wallet. From then on, every window closed divides its offer among one fewer NFT. The NFTs that exist are the NFTs minted less the NFTs burned. A burn doesn't reopen a slot, and mint numbers never change. A burn counts once the NFT's last seat is in a window that has closed, so a window's seats never share out more than its offer. A wallet burn is counted by anyone, once the program has checked the NFT is really gone; the site's chores do it within a minute. The NFT's record, with its lifetime totals, stays on the chain, and its last seat can still be paid to whoever mined it.

**Transmuting.** Once an NFT's chapter is complete (its last character revealed), its holder may transmute it: the NFT then shows its chapter opened, in the chapter page's colours. It costs about 233.47 ZIRAN, one 81st of a window's offer, and that ZIRAN is burned: nobody receives it, and the supply falls by it. It is optional, done once, and can't be undone; it stays with the NFT through any sale. It changes nothing about mining or pay. Burned ZIRAN is never minted again: each window's pay is worked out from its own offer, and the ceiling counts everything ever minted, so a burn never makes room. (Until 120J the ceiling was checked against the supply now, so in principle it could have; the pool and the lifetime count closed that.)

## 7. What it costs to take part

The protocol charges nothing. The costs are the chain's (transmuting an NFT, which is optional, also burns about 233.47 ZIRAN, §6):

| | About |
| --- | --- |
| A transaction's fee | 0.000005 SOL |
| A ticket's rent | 0.001 SOL, refunded when it loses or mints |
| Minting a won NFT | about 0.0033 SOL in all (measured on mainnet 2026-12-27): the NFT's account and its record (rent), and Metaplex's fee |
| A seat's proofs | one transaction's fee per submission |
| The first payment to a wallet | its ZIRAN account's rent, about 0.0008 SOL, once: paid by the wallet itself, or by the NFT's buyer when they pay the seller's last seat (120A) |

In the simulator, minting cost about 0.0053 SOL per NFT in every scenario (the chain charged more rent then). An NFT's record keeps its rent, since it lives as long as the NFT.

## 8. What isn't here

- **No treasury and no fee.** Nothing flows to the protocol, so there is nothing to spend or steal.
- **No liquidity held.** The protocol opens no pools; trading happens in pools others open.
- **No fee burns.** With no fee income, there is no fee to burn. The only ZIRAN burned is what a holder chooses to burn to transmute an NFT, and nobody receives it (§6). NFTs can be burned by their holders too (§6).
- **No staking, no accelerations, no royalties.** Paying to earn more would make pay a function of money, not work.

## Quick reference

| | |
| --- | --- |
| Ceiling | 100,000,000 ZIRAN |
| Windows | 5,288, one character each |
| Offered per window | ≈ 18,910.74 ZIRAN |
| Seat | up to 50 proofs |
| Split | 60% hash wins (a pool shared by the window's matches, 1 in 64 a proof), 35% participation, 5% lottery |
| Maturation | 50% → 100% over 70 days, again with each new holder |
| NFTs | at most 215,859; at most 1 per 10 tickets; at most 1 per wallet per window; burnable by their holders, which raises everyone else's share |
| Claim period after Genesis | 90 days |
