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

**On devnet and mainnet** (to come), the site keeps no keys: you connect a real wallet (Phantom, Backpack, Solflare and others) and it signs. A link can't point that site at another chain. The one exception is a helper key you choose to make for chores (section 7), which holds only a little SOL for fees.

What things cost is in [the tokenomics, §7](./ZIRAN-Tokenomics-v3.md#7-what-it-costs-to-take-part): a few thousandths of a SOL per NFT, most of a ticket's rent back, tiny fees.

## 2. Home

The character being revealed, its chapter and the clock, with the text running through the ring: the characters revealed so far on the left, fading toward the edge, and dots for those still to come on the right, drifting slowly toward the ring (a shorter line on a phone; still if your device asks for less motion). When a window closes, its character slides out of the ring into the line. In a meditation the line shows the chapter just completed. Then three cards for the three steps (**Earn an NFT**, **Fill your seats**, **Get paid**); and **What the site did for you** this visit. A character is revealed when its window ends; a 12-hour meditation follows each chapter.

**The last window** sits under the clock once a window has closed and its roll is in: its character (tap it for its page), how many seats and proofs revealed it, the NFTs born in it, and whether its lottery was drawn - and your part: your seats there, their hash wins, the lottery if you won it, and your pay, due or paid. In a meditation it's the chapter's last character, with **Chapter N complete**. Its ✕ hides it until the next window. Your part is read from your NFTs' seats and pay records (the first 10 NFTs you hold), so it counts only seats that were yours, not a bought NFT's earlier ones.

If you helped reveal it, **Share that you helped** makes a card: the character, "I helped reveal 和", its place in the text and how many seats revealed it. No price, no amounts, no wallet address; your NFT's number only if you tick it. **Download image**, **Copy text** (one line and a link to the character's page), on a phone **Share** (which sends the image too), and **Post on X**, **Email** and **Text message**, which open those with the words and the link filled in - not the image. Any link to the site shows the site's own preview picture. A character's own page has the same button when you helped reveal it.

## 3. Mint: earning a chapter NFT

Under the heading, chapter 9's first line - "To hold and fill a vessel to the brim is not as good as stopping in time" (Lao Tzu) - and what it means here: each window's reward is shared by every NFT, so mint only what you can mine. How the draws work sits just above **Make tickets**.

Each 3-hour window has **6 draws** of 30 minutes. The tiles show:
- the draw now (draw 4 of 6, say),
- the time left,
- the NFTs in this draw, with how many tickets are in and the most it takes,
- the ticket difficulty, and your chance per ticket right now.

**Make tickets** → **Start making tickets.** Your device works the draw's drillx puzzle and sends each solution as a ticket. When the draw ends, blocks nobody could see decide the winners. A win is minted to you automatically, and losing tickets' rent comes back.

- **Cores:** how many of your processor's cores to use. **Gentle** leaves room for other work.
- **Keep screen awake:** stops a phone or laptop sleeping while it works (needs https).
- **Your tickets:** tickets waiting for their draw's result.

**Mint only what you can mine.** The Mint page says it under its heading: *each window's reward is shared by every NFT in existence; an NFT you can't fill earns nothing and makes everyone's share smaller, yours included.* The Mine page's **One seat** tile shows how long one seat takes on your device: a 3-hour window divided by that is about how many seats it can fill while it's online. More NFTs than that don't raise your pay; they lower everyone's. Nothing stops you, but the lesson is there to see ([the tokenomics, "The full vessel"](./ZIRAN-Tokenomics-v3.md#the-full-vessel)).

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

**Your chapters** shows the 81 chapters, 9 by 9: lit for the ones you hold (with how many), dim for ones drawn but not yours, and locked for ones not drawn yet. Tap a lit chapter to list only its NFTs; tap it again for all. It's for collectors: holding more chapters earns nothing extra.

Open an NFT (or go to `#/nfts/<number>`) for its full page:
- **Now:** who holds it, its maturation, its last seat;
- **Lifetime:** ZIRAN earned, seats paid, hash wins, lotteries (kept on the NFT itself, so a buyer can check them);
- **Pay history:** every window it was paid for, read from the chain when you ask (**Show its payments**, then **Show more**).
- **Burn this NFT** (its holder only): for an NFT you can't fill. The card shows what it has earned and that its maturation goes with it, then asks you to confirm: **this can't be undone.** The NFT is destroyed and its rent comes back to you. If its last seat hasn't been paid, the same step pays it to you first. If the NFT is mining a window that's still open, it says so: the burn can count once that window closes.

After a burn, the NFT's page shows when it was burned, and its record and earnings stay. Every NFT left gets a slightly bigger share of each window from then on, your own other NFTs included.

**Burning from your wallet** works too: your wallet's own burn destroys the NFT, and the program counts it once anyone tells it to. The site's chores do that within about a minute. Until then the NFT's page says **not counted yet**, with a **Count the burn** button anyone can press.

## 6. You: your record

Everything your wallet has done, added up from its own transactions:
- **Tickets:** entered, draws entered, won, and your win rate against the most a ticket can get;
- **Mining:** proofs, seats paid, hash wins against the expected 1 in 64, lotteries, how full your seats were;
- **ZIRAN by window:** a chart, with your best window;
- **NFTs held,** with each one's maturation;
- **SOL spent:** fees, rent put down, rent come back.

Your browser keeps the record, and on each visit it only reads newer transactions. **Look up a wallet** (or `#/you/<address>`) shows anyone's, the same way: it's all public on the chain.

## 7. Community: everyone

- **Tiles:** ZIRAN minted against what's been offered, the NFTs that exist (with minted, offered and burned under them), how many wallets hold NFTs, hash wins.
- **Each window:** the last 60 windows' NFTs, seats, proofs, tickets and ticket difficulty. Tap a window's bar for its character's page.
- **Who holds the NFTs:** the share held by the largest holder, the top 1% and 10% of holders, and the top 100. One person can hold many wallets, so this shows the least concentration there could be.
- **Lifetime:** seats, proofs, hash wins against the expected, lotteries, and rolls re-armed.
- **The NFTs that have earned most,** and how much ZIRAN can still exist.
- **Health:** whether the protocol is moving on time. The window and draws under way, the last few windows (how long after its end each was closed, and whether its roll came in or had to be re-armed), seats waiting to be paid, and burns not yet counted. Something late turns the status at the top of every page amber; tap it to come here.
- **Help keep it moving:** windows and draws only open, close and get their rolls when someone sends those chores, and there are no operators. Switch this on and your browser takes its turn at them while the site is open, alongside other helpers.
  - A small **helper key** is made in your browser and signs the chores, so your wallet isn't asked about each one. It holds only the SOL you put on it: on the play chain, from your practice wallet; on devnet and mainnet, sent to its address from your own wallet. 0.01 SOL lasts a long while. **Send it all back** returns what's left whenever you like.
  - Helpers take turns: each waits its own time, up to 15 seconds, and does a chore only if nobody has yet. Now and then two land together and one is refused, costing a fee.
  - Helpers also pay a seat its holder left waiting for more than two windows, as long as the holder already has a ZIRAN account. The pay always goes to the holder.
  - Helping is a gift: the protocol pays helpers nothing. It costs about 0.001 SOL a day if one helper did every chore, less when shared. Opening a draw at a record position never used before also costs about 0.0017 SOL of rent, once per position for the protocol's life.

## 8. Chapters

The 81 chapters, each with its interactive page once its characters are revealed. The chapter under way shows its revealed characters; tap one, or type a number into **Character**, to open its page.

### A character's page

Every revealed character has its own page (also reached from Home's chapter card and Community's windows): its window's NFTs at the close, seats, proofs and tickets; when it opened, ended and closed; its roll and lottery; the NFTs born in it; and your own seats there.

**Check it yourself** works the window out again in your browser with the program's rules and compares it with what the program recorded, each check marked passed, failed or can't be checked:
- the window's own numbers (at most 50 proofs a seat, no more seats than NFTs, its lottery seat among its seats);
- its draws while their records are kept, about a day: the winners from the roll, the winning ticket numbers, and the NFTs minted;
- the seats NFTs still hold for it: each proof against the roll, and the pay to the base unit against what was paid. Older paid seats get a range check (their maturation then isn't recorded).

A roll itself can only be worked out while the chain keeps its slots' hashes, about 3.4 minutes. Whenever the site is open, your browser does that for each new roll and shows it here as **witnessed**. The same checks run from a terminal: `npx ts-node -P client/tsconfig.json client/bin/verify.ts <character number> <rpc-url>`.

## 9. How it works

The protocol explained on the site, last in the menu: the windows, tickets and draws, seats and proofs, pay, who runs it, fairness and its limits, the supply, what it is not, the end of Genesis, these questions and a quick reference. Home links to it for newcomers, and **How this works** on Mint, Mine and the Community Health card jumps to the matching part. On the practice chain it says how much faster that chain's clock runs.

---

## Questions

**Why didn't my ticket win?** Most don't: at best 1 in 10. A busy draw shares its slots among more tickets, so each one's chance is lower.

**Why is my pay lower than the budget?** Three reasons: the seat wasn't full (participation and hash chances scale with proofs), no proof's byte matched the roll (hash wins are 1 in 64 a proof), or the NFT isn't fully matured (pay scales from 50% to 100% over 70 days).

**What if I stop for a while?** Nothing is lost. An NFT that doesn't mine a window simply earns nothing for it; its last seat can be paid any time until 90 days after Genesis ends.

**Should I burn an NFT?** Only one you can't fill. An idle NFT earns nothing and lowers everyone's share; burning it raises everyone's, yours included. An NFT you fill is earning its share. A burn can't be undone.

**Can someone take my NFT or my pay?** No. Only the NFT's holder can mine it, and a seat's pay can only go to the wallet that mined it. The program checks both.

**Who runs this?** Nobody has to. Any step that moves the protocol along can be done by anyone and is checked by the program. Anyone can switch on **Help keep it moving** on the Community page, and always-on computers can run the chore runner; helpers take turns. So can you.
