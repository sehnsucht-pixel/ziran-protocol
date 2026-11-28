# Ziran Protocol
## Vision Whitepaper v3: The Text Revealed by Work

*2026-11-05, updated 2026-11-10 (120) · dev. Quotes are from the protocol's own translation (`data/chapters.json`). For the one-program design (decisions 76-105 in [`ARCHITECTURE.md`](../ARCHITECTURE.md), which is the source of truth). Replaces v2, kept in [`archive/`](./archive/).*

> "The Way does nothing, yet leaves nothing undone."
> *— Lao Tzu, Tao Te Ching, Chapter 37*

---

## Abstract

Ziran Protocol is one program on Solana that reveals the Wang Bi edition of the Tao Te Ching, 5,288 characters across 81 chapters, one character every three hours. Each three-hour window is mined: people earn chapter NFTs by solving a puzzle for tickets in the window's draws, and every NFT then mines the window's character, up to 50 proofs a window. What a window offers is paid in ZIRAN to the NFTs that mined it. Nothing is sold. Nothing is held. When the last character is revealed, the mint closes for good and the whole text stays on the chain.

*Ziran* (自然) means "of itself so": what happens by its own nature, not by being pushed. The protocol is built to run that way. It holds no money, keeps no treasury, takes no fees and has no governance to capture. Its rules were fixed when it was deployed, and after its first year its code is frozen.

**In brief:**
- **At most 100,000,000 ZIRAN, ever,** every unit paid to an NFT for the work it did. No team allocation, no pre-mine, no sale.
- **At most 215,859 chapter NFTs,** each earned by work and a draw, never bought from the protocol.
- **Nothing to steal:** the protocol holds no SOL and no pools; every account it owns holds only its rent.
- **Rules fixed at deploy.** For a year after mainnet the dev can upgrade the code to fix bugs only, each upgrade public for 7 days before it can apply; then the code is frozen.

---

## Contents

1. [The problem](#the-problem)
2. [Wu wei, and what it asks of a protocol](#wu-wei-and-what-it-asks-of-a-protocol)
3. [How it works](#how-it-works)
4. [Fairness, and its limits](#fairness-and-its-limits)
5. [The supply](#the-supply)
6. [What the protocol is not](#what-the-protocol-is-not)
7. [The end of Genesis](#the-end-of-genesis)
8. [Trust: who can change what](#trust-who-can-change-what)
9. [The philosophy in practice](#the-philosophy-in-practice)
10. [Quick reference](#quick-reference)

---

## The problem

New protocols arrive with the same promises: fair distribution, community control, lasting value. The same story often follows. A treasury fills, a team spends it on growth, the money runs out, attention moves on, and those who came late are left holding what's left.

The causes repeat:

1. **Money that someone controls.** A treasury or a pool of user funds is a target, for thieves and for its own keepers.
2. **Governance that can be bought.** Token votes let wealth decide, and a vote that can change everything is a lever worth capturing.
3. **Mining that rewards the biggest machine.** When more hardware always wins more, small participants drop out.
4. **Distribution through sale.** Selling the token first means the first buyers are the ones who profit.
5. **Keys that never go away.** "Decentralized" systems often stay changeable by a few people indefinitely.

Ziran Protocol answers each one by leaving it out.

---

## Wu wei, and what it asks of a protocol

**Wu wei (無為)** is "action without forcing": working with the grain of things, doing what the moment needs and no more. Water doesn't try to reach the sea.

For a protocol, that means:

- **Rules written once.** Every number - the supply ceiling, the pay split, the timing, the text itself - is fixed when the program is deployed and stated in its genesis record, where anyone can read it. No instruction can change one; only an upgrade could, which is why upgrades are limited and public (see Trust).
- **A clock, not a manager.** Windows open and close on a schedule that follows from the start time alone. Anyone can do the steps that move it along - opening a window, closing a draw, capturing a roll - and the program checks each step, so a step can be late but never wrong.
- **Nothing held, so nothing to guard.** With no money inside, there is nothing for a team to spend, a vote to redirect or an attacker to drain.
- **Then letting go.** After a year of bug fixes on mainnet, each announced a week before it applies, the upgrade key is removed, and the program runs as it is.

### The three treasures

Lao Tzu names three treasures (Chapter 67). The protocol tries to keep all three:

1. **Compassion (慈).** No insiders: no team share, no pre-mine, no sale. Every NFT is earned by the same draw, and every seat is paid by the same rule.
2. **Frugality (儉).** The protocol takes nothing. Its costs are the chain's own: a small fee for each transaction, and rent, most of which comes back.
3. **Humility (不敢為天下先, "not daring to be first in the world").** It doesn't claim to remake finance. It reveals a text, pays the people who do the work of revealing it, and then steps back.

---

## How it works

### The windows

Genesis is 5,288 windows of three hours, one for each character, in order. After each chapter's last character comes a twelve-hour meditation, a pause before the next chapter. All of Genesis takes about 701 days. A character is revealed when its window ends.

### Earning a chapter NFT: tickets and draws

Each window has six draws of thirty minutes. A window in chapter *c* offers `82 − c` NFTs: 81 in each of chapter 1's windows, down to 1 in chapter 81's. Over the whole text that is 215,859 NFTs, the most there can ever be.

- **A ticket is work.** When a draw opens, its puzzle exists for the first time: a drillx puzzle (the open Equi-X puzzle ORE uses on Solana, built for ordinary processors), tied to the draw's own seed and to the wallet. A solution can't be copied by another wallet or worked on before the draw opens.
- **The draw is a lottery.** When the draw ends, blocks that nobody could see when the tickets went in decide which tickets win. A draw mints at most one NFT for every ten tickets, and never more than its slots, so even a quiet draw is a lottery, and every ticket in it has the same chance.
- **The difficulty follows the crowd.** When a draw is busy the next one asks for harder tickets, and when it's quiet, easier ones. A draw takes at most 81 tickets per NFT slot, so no flood can fill it.
- **The winner mints.** A winning ticket's owner mints the NFT, paying only its cost on chain (its rent and Metaplex's fee). Losing tickets' rent comes back.

Each NFT carries the chapter it was drawn in. The collection is one Metaplex Core collection, "Ziran Protocol"; each NFT is minted **sealed**: in a wallet it shows a card with its chapter and a "?", and nothing of the text. Once its chapter is complete, a holder may transmute the NFT to open it, showing the chapter's page opened, burning about 233.47 ZIRAN that nobody receives; it changes nothing about mining or pay. The protocol adds no royalties, freezes or delegates: an NFT is its holder's, to keep or sell anywhere.

### Mining with the NFT: seats and proofs

During each window, every NFT has a **seat**: room for up to 50 proofs. A proof is a SHA-256 hash of the window's seed, the NFT and a counter whose first 25 bits match the hash of the window's own character. Searching for them is the work of revealing the character.

The cap of 50 is the heart of the design. Past 50 proofs a window, more hashing earns nothing. A faster machine fills its seat sooner; it doesn't fill more seats than the NFTs it holds.

### Pay

Each window offers 100,000,000 ÷ 5,288 ≈ 18,910.74 ZIRAN. Every NFT that exists when the window closes has an equal budget: the window's offer divided by the number of NFTs. An NFT its holder has burned no longer exists, and no longer divides it. A seat's pay comes from its own proofs:

- **60% hash wins.** After the window closes, a roll from blocks nobody could see decides a byte. A proof whose byte matches it in its first 6 bits wins, a 1-in-64 chance per proof. The window's hash share is one pool, shared equally among its winning proofs: a lucky window shares it among more, an unlucky one among fewer.
- **35% participation,** a share for every proof.
- **5% a lottery,** one seat drawn from all the seats that mined.

A full seat of a fully matured NFT *expects* its whole budget, and a window never pays more than it offers. Pay is scaled by **maturation**: an NFT starts at 50% with each new holder and rises evenly to 100% over 70 days. The part not earned - empty seats, the unmatured share - is never minted.

Anyone can settle a seat, and the ZIRAN always goes to the wallet that mined it. The first time a wallet is paid, its ZIRAN account has to be made: only that wallet, or the NFT's next holder, may make it, so nobody can be made to pay someone else's. An NFT that was sold mid-window keeps that window's seat with its seller; the buyer starts the next window, at 50% maturation.

---

## Fairness, and its limits

Fairness here means the rules are the same for everyone and can be checked by anyone. It doesn't mean every outcome is equal, and pretending otherwise would be dishonest.

**What the design does:**
- **Seats are equal.** Once held, a phone's NFT and a server farm's NFT have the same 50-proof seat and the same budget.
- **Tickets are bound to the wallet and the draw.** No copying, no working ahead, no flood past 81 a slot.
- **The randomness can't be aimed.** Draw winners and hash wins are decided by blocks produced after the tickets and proofs are in, read by the program itself.
- **Ordinary computers can compete for tickets.** drillx favours ordinary processors over GPUs, and a free native miner makes a laptop or desktop many times faster than a browser.

**What it doesn't do:**
- **More machines win more tickets.** Ticket work is work: a farm running around the clock gets more NFTs than a phone opened once a day. In the simulator's scenarios, always-on multi-machine miners keep the largest share of NFTs; the native miner takes laptops from almost nothing to 12-19% in the growth and crowd scenarios; phones stay near nothing.
- **One person can hold many wallets.** Nothing on a chain can tell them apart. A wallet mints at most one NFT a window, which keeps a single wallet from flooding a window with NFTs it won't fill; someone who scripts many wallets gets past it, and in the simulator a farm doing so came out a little ahead.
- **Randomness from blocks has a known edge:** the validators producing the last of a roll's 32 blocks could skip theirs to nudge it. Which blocks a roll is taken from is fixed when its window or draw opens, so nobody can time a close to choose them. It only pays if they also hold tickets or seats in that draw, and costs them their block rewards. It's recorded in the [threat model](./THREAT-MODEL.md) and accepted.

The Community page shows how NFTs are actually spread across wallets, so anyone can watch whether the design is holding.

---

## The supply

**100,000,000 ZIRAN is a ceiling, not a target.** Every unit is minted to a seat by the pay rule, and the mint is closed for good after Genesis. The ceiling counts everything ever minted: ZIRAN burned later never makes room for more. Each window pays at most its own offer, so what a window doesn't pay comes off the 100M for good.

How much is actually minted depends on how many seats are filled, and how matured their NFTs are. Empty seats and the unmatured part of pay are never minted. If, on average, most seats are filled by matured NFTs, the final supply comes close to 100M; if few are, it ends well below. The site shows, live, what has been minted against what has been offered, and the most that can still exist.

There is no team allocation, no treasury share, no investor share and no sale. The protocol doesn't hold ZIRAN, SOL or pools; trading happens in pools that others open, which the site can show but doesn't run.

---

## What the protocol is not

- **Not a seller.** It never sells ZIRAN or NFTs. You pay the chain's own costs: a fee per transaction, and rent, most of which comes back.
- **Not a bank.** It holds no deposits and owes no one anything.
- **Not a government.** There are no votes, no proposals and no treasury to fund.
- **Not a promise of value.** ZIRAN and the NFTs are worth what people choose to pay for them, which may be nothing. This is a work of revealing a text, with a token paid for that work, not an investment product.

---

## The end of Genesis

When the last window has ended and the final meditation is over, every character has been revealed. Pay can still be claimed for **90 days** after that. Then anyone can remove ZIRAN's mint authority, and no ZIRAN can ever be minted again.

What remains: the full text on the chain, written into the program; the almanac of every window, with its seed, its seats, its proofs and its roll; and the NFTs, each carrying its chapter and its lifetime record of what it earned.

---

## Trust: who can change what

- **The rules: fixed at deploy.** Every rule is a fixed number in the program, and the genesis record, written once at deploy, states them all where anyone can read them: the 100M ceiling and each window's offer; the 60/35/5 pay split; maturation from 50% to 100% over 70 days; how mining works (25-bit proofs, 50 a seat, 1-in-64 hash odds); 82 − chapter NFT slots a window, 215,859 at most; the draws (1 NFT per 10 tickets, at most 81 tickets a slot, the difficulty that follows demand, 1 NFT per wallet per window); the timing (3-hour windows, 6 draws, 12-hour meditations, 90 days to claim); the transmute cost; and the text. No instruction can change any of them. The site's quick reference is read from that record, not typed in.
- **The code: one holder for a year, then nobody.** This is a one-person project, and it says so plainly: there is no team and no second signer. For 12 months after mainnet the dev alone can upgrade the program, to fix a bug that stops it working as designed - never to change a rule above. Every upgrade waits **7 days in public** before it can apply: it sits in a Squads vault where anyone can see it coming, read the change and decide whether to stay. The vault needs 2 of the dev's 3 keys (a laptop, a phone wallet and a paper key kept offline), so one stolen device can't upgrade anything. After the 12 months the upgrade authority is set to none, and the code is frozen for good. On devnet, the test chain, upgrades are quicker, so testing isn't held up.
- **Not audited.** No outside firm has audited the program. It has had the project's own reviews, property and attack tests, and weeks on devnet; that is not the same thing, and it's said here so nobody has to find it out.
- **Anyone can check.** The program's source is public at mainnet, its build can be verified against what's deployed, the vault's pending upgrades are visible on Squads and on explorers, and every number on the site is read straight from the chain.

What this protects: there is no money inside to take; no rule can change; and no upgrade can land without a week's public notice. What it doesn't: during that first year, an upgrade is still a real power, held by one person. The week's notice is there so that trusting that person never has to be blind.

---

## The philosophy in practice

### The water principle

> "The highest good is like water. Water benefits all things and does not compete."
> *— Chapter 8*

Like water, the protocol:
- **Takes the shape it's given:** a clock, a text and a few fixed rules.
- **Fills what's empty:** each window's offer goes to whoever mines it.
- **Holds nothing back:** what isn't earned is never minted.
- **Doesn't compete for attention:** there is no marketing budget and nothing to sell.

### The empty cup

> "Thirty spokes share one hub. In its nothingness lies the usefulness of the cart."
> *— Chapter 11*

The protocol's usefulness comes from what isn't there:
- No treasury, so nothing to raid.
- No governance, so nothing to capture.
- No fees, so no one to profit from your activity.
- No team share, so no one who was paid before the work began.

### The full vessel

> "Fill a vessel to the brim and it will spill."
> *— Chapter 9*
>
> "He who hoards will suffer heavy loss. A contented man is never disappointed. He who knows when to stop does not find himself in trouble."
> *— Chapter 44*

Each window's offer is shared by every NFT that exists, mined or not. An NFT its holder can't fill earns nothing, and it makes every other seat's share smaller, the holder's own other NFTs' included. Minting more NFTs than you can mine is pushing harder to get less: a little more for one, a little less for everyone, and in the end less for all.

The flip side is a burn. Burning an NFT you can't fill gives every remaining seat a larger share, the burner's own included: helping yourself helps everyone else.

The protocol enforces neither. It counts what exists; the choice, and the lesson, are each holder's.

### A journey of a thousand miles

> "A journey of a thousand miles begins with a single step."
> *— Chapter 64*

The first step is a ticket. The journey is 5,288 windows, about two years, one character at a time. What's left at the end is a text revealed by the people who worked to reveal it.

---

## Quick reference

| | |
| --- | --- |
| Supply | at most 100,000,000 ZIRAN, all mined; the mint is closed after Genesis |
| Text | the Tao Te Ching (Wang Bi edition): 81 chapters, 5,288 characters |
| Windows | 3 hours each, one character; a 12-hour meditation after each chapter; about 701 days in all |
| Offered per window | about 18,910.74 ZIRAN |
| NFTs | at most 215,859: `82 − chapter` per window, from 81 (chapter 1) to 1 (chapter 81); a holder may burn one, which raises every other NFT's share |
| Draws | 6 per window; at most 1 NFT per 10 tickets; at most 81 tickets per NFT slot; at most 1 NFT per wallet per window |
| Ticket puzzle | drillx, tied to the draw's own seed and the wallet; difficulty follows demand |
| Seat | up to 50 proofs per NFT per window; SHA-256, 25 bits matching the character's hash |
| Pay split | 60% hash wins (1 in 64 per proof, a pool shared by the window's winning proofs), 35% participation, 5% lottery |
| Maturation | 50% to 100% over 70 days, again from 50% with each new holder |
| After Genesis | 90 days to claim, then the mint authority is removed for good |
| Upgrades | bug fixes only, by the dev, for 12 months after mainnet - each one waits 7 days in public before it can apply; then frozen |
| The protocol holds | nothing: no SOL, no pools, no treasury |

---

**Ziran Protocol — Vision Whitepaper v3**
**自然 · of itself so**
