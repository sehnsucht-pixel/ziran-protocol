# Ziran Protocol — User Guide v3

*2026-11-05 · dev. How to take part, page by page, on the site as it is now. The rules behind each step are in the [tokenomics](./ZIRAN-Tokenomics-v3.md) and [`ARCHITECTURE.md`](../ARCHITECTURE.md). Replaces v2, kept in [`archive/`](./archive/).*

## The short version

1. **Get a wallet** with a little SOL.
2. **Mint**: make tickets for the draws until one wins, and mint its chapter NFT.
3. **Mine**: let the site fill each of your NFTs' seats, 50 proofs a window.
4. **Get paid**: the site settles each seat when its window's roll is in, and the ZIRAN goes to your wallet.
5. **Watch**: your own record on **You**, everyone's on **Community**.

Everything the site does, you could do yourself: every step is an instruction to the program, and the site only builds the transactions and asks your wallet to sign them.

---

## 1. A wallet

**On the play chain** (the tower's practice chain), the site keeps a **practice wallet** in your browser:
- Open the wallet button (top right) → **Make a practice wallet**, then **Get practice SOL** (play money).
- **Back up** shows the wallet's key. Keep it to use the same wallet on another device: open the wallet button there and paste it into **Restore**.
- Clearing the browser's data removes the wallet. Back it up first.

**On devnet and mainnet** (to come), the site keeps no keys: you connect a real wallet (Phantom, Backpack, Solflare and others) and it signs. A link can't point that site at another chain.

What things cost is in [the tokenomics, §7](./ZIRAN-Tokenomics-v3.md#7-what-it-costs-to-take-part): a few thousandths of a SOL per NFT, most of a ticket's rent back, tiny fees.

## 2. Home

The character being revealed, its chapter and the clock; three cards for the three steps (**Earn an NFT**, **Fill your seats**, **Get paid**); and **What the site did for you** this visit. A character is revealed when its window ends; a 12-hour meditation follows each chapter.

## 3. Mint: earning a chapter NFT

Each 3-hour window has **6 draws** of 30 minutes. The tiles show:
- the draw now (draw 4 of 6, say),
- the time left,
- the NFTs in this draw, with how many tickets are in and the most it takes,
- the ticket difficulty, and your chance per ticket right now.

**Make tickets** → **Start making tickets.** Your device works the draw's drillx puzzle and sends each solution as a ticket. When the draw ends, blocks nobody could see decide the winners. A win is minted to you automatically, and losing tickets' rent comes back.

- **Cores:** how many of your processor's cores to use. **Gentle** leaves room for other work.
- **Keep screen awake:** stops a phone or laptop sleeping while it works (needs https).
- **Your tickets:** tickets waiting for their draw's result.

**Odds:** a draw mints at most one NFT for every 10 tickets, and never more than its NFT slots. In a quiet draw every ticket has a 1-in-10 chance. In a busy one the slots are shared among more tickets. A draw takes at most 81 tickets per slot; after that it's full until the next draw.

### The native miner (laptops and desktops)

A small free program, `ziran-miner`, that solves ticket puzzles many times faster than a browser on the same machine. It only solves: the site still sends the tickets and your wallet still signs them. It holds no key and no SOL.

1. Build it (instructions in [`tools/ziran-miner/README.md`](../tools/ziran-miner/README.md); downloads come with devnet).
2. Run it on the same computer as the browser. For the play site, give it the site's address: `ziran-miner --allow-origin http://<the site's address>:5173`. The Mint page shows the exact command.
3. Open Mint. It says **Native miner connected** with its speed, and uses it. If the miner stops, the site goes back to the browser within seconds.

Phones can't run it; a phone mints in the browser.

## 4. Mine: filling your seats

Each NFT you hold has a **seat** in every window: up to 50 proofs. A proof is a hash whose first 24 bits match the hash of the window's character.

**Start mining.** The miner:
- works your most-matured NFTs first (their proofs pay more),
- sends each seat when it reaches 50 proofs,
- sends whatever it has 30 seconds before the window ends,
- and pays your last seats as their rolls come in.

The tiles show the window, how many of your seats are full, your speed, and how long one seat takes on this device. **Your seats this window** shows each NFT's progress. On a phone, keep the tab in front.

**Selling an NFT:** the window's seat stays with whoever was mining it; the buyer starts the next window, and their maturation starts at 50%.

## 5. My NFTs, and one NFT in full

**My NFTs** lists each NFT you hold: its chapter, its maturation, and its last seat with what it will pay once that window's roll is in. **Settle: collect pay** pays a seat yourself; the miner does it too.

Open an NFT (or go to `#/nfts/<number>`) for its full page:
- **Now:** who holds it, its maturation, its last seat;
- **Lifetime:** ZIRAN earned, seats paid, hash wins, lotteries (kept on the NFT itself, so a buyer can check them);
- **Pay history:** every window it was paid for, read from the chain when you ask (**Show its payments**, then **Show more**).

## 6. You: your record

Everything your wallet has done, added up from its own transactions:
- **Tickets:** entered, draws entered, won, and your win rate against the most a ticket can get;
- **Mining:** proofs, seats paid, hash wins against the expected 1 in 64, lotteries, how full your seats were;
- **ZIRAN by window:** a chart, with your best window;
- **NFTs held,** with each one's maturation;
- **SOL spent:** fees, rent put down, rent come back.

Your browser keeps the record, and on each visit it only reads newer transactions. **Look up a wallet** (or `#/you/<address>`) shows anyone's, the same way: it's all public on the chain.

## 7. Community: everyone

- **Tiles:** ZIRAN minted against what's been offered, NFTs against what's been offered, how many wallets hold NFTs, hash wins.
- **Each window:** the last 60 windows' NFTs, seats, proofs, tickets and ticket difficulty.
- **Who holds the NFTs:** the share held by the largest holder, the top 1% and 10% of holders, and the top 100. One person can hold many wallets, so this shows the least concentration there could be.
- **Lifetime:** seats, proofs, hash wins against the expected, lotteries, and rolls re-armed.
- **The NFTs that have earned most,** and how much ZIRAN can still exist.

## 8. Chapters

The 81 chapters, each with its interactive page once its characters are revealed.

---

## Questions

**Why didn't my ticket win?** Most don't: at best 1 in 10. A busy draw shares its slots among more tickets, so each one's chance is lower.

**Why is my pay lower than the budget?** Three reasons: the seat wasn't full (participation and hash chances scale with proofs), no proof's byte matched the roll (hash wins are 1 in 64 a proof), or the NFT isn't fully matured (pay scales from 50% to 100% over 70 days).

**What if I stop for a while?** Nothing is lost. An NFT that doesn't mine a window simply earns nothing for it; its last seat can be paid any time until 90 days after Genesis ends.

**Can someone take my NFT or my pay?** No. Only the NFT's holder can mine it, and a seat's pay can only go to the wallet that mined it. The program checks both.

**Who runs this?** Nobody has to. Any step that moves the protocol along can be done by anyone and is checked by the program. The site and its chore runner do them; so can you.
