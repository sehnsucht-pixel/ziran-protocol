# Ziran Protocol — User Guide v3

*2026-11-05, updated 2026-11-10 · dev. How to take part, page by page, on the site as it is now. The rules behind each step are in the [tokenomics](./ZIRAN-Tokenomics-v3.md) and [`ARCHITECTURE.md`](../ARCHITECTURE.md). Replaces v2, kept in [`archive/`](./archive/).*

## The short version

1. **Get a wallet** with about 0.06 SOL, and a free node address ([below](#1-a-wallet)). The site's **Start here** (How it works) goes through both, step by step, with what each thing costs.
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

**On devnet and mainnet**, the site keeps no wallet keys: you connect a real wallet (Phantom, Backpack, Solflare and others) and it signs. A link can't point that site at another chain. The wallet button (top right) shows which wallet is connected - its name, short address and SOL - and the site reconnects the one you used last. If that isn't the wallet that last held NFTs in this browser, Mine and My NFTs say so. The one exception is a helper key you choose to make for chores (section 7), which holds only a little SOL for fees.

**Your own node.** The site keeps no paid chain node for its visitors. Looking around goes through the chain's public node; **making tickets, mining and helping need your own** - a free endpoint from a provider such as Helius or Alchemy, pasted into the wallet panel (top right). The site tests it before saving: that it answers, and whether it has the NFT lookup (`getAssetsByOwner`) - Helius has it; without it the site finds your NFTs by number - and whether it does program-wide searches (`getProgramAccounts`); without those it follows your tickets another way. Some providers' free plans are only a month's trial. It's kept in this browser only; **Remove - look only** takes it out. Free plans have a monthly limit: Community's Health card, **Show this page's calls**, shows what you use an hour and a month at that rate - mining all day usually needs more than a free plan. If your node is over its limit or out of reach, the site says so in those words.

**Approving with a real wallet.** The site gathers work so your wallet asks as seldom as it can: tickets together, a window's proofs together, wins together - never more than eight transactions to an approval (some wallets refuse bigger batches), so more simply means a second approval straight after. One approval is open at a time; a line at the top of every page says when one is waiting, and so does the tab's title. With the tab out of sight, a chime sounds (the **Sound** switch on Mint and Mine turns it off), and **Notify me when an approval waits** adds a browser notification. **Approve within about a minute:** a transaction is built on a recent block and stops being valid soon after, so one approved later is built again and asked once more. If you decline, the site asks nothing for a minute; something that fails waits a minute before it's asked again, then longer.

What things cost is in [the tokenomics, §7](./ZIRAN-Tokenomics-v3.md#7-what-it-costs-to-take-part): a few thousandths of a SOL per NFT, most of a ticket's rent back, tiny fees.

## 2. Home

The character being revealed, its chapter and the time left in its window (the draws' clock is on Mint), with the text running through the ring: the characters revealed so far on the left, fading toward the edge, and dots for those still to come on the right, drifting slowly toward the ring (a shorter line on a phone; still if your device asks for less motion). When a window closes, its character slides out of the ring into the line. In a meditation the line shows the chapter just completed. Then three cards for the three steps (**Earn an NFT**, **Fill your seats**, **Get paid**); and **What the site did for you** this visit. A character is revealed when its window ends; a 12-hour meditation follows each chapter, with the next chapter's start in your own time and a calendar entry to save. Without a wallet connected, **Start here** is under the clock.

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

**Tickets per draw:** how many this browser makes for each draw before it rests until the next; it starts at 20, and **No limit** makes them for the whole draw. A draw mints one NFT for every 10 tickets, so if nobody else enters, 10 are certain to win; the line under the box says the chance against others and the rent it ties up. A draw that doesn't win is followed by the same number in the next, and once you've minted, none are made until the next window. Each browser keeps its own number.

With a real wallet, solved tickets wait to go together, for one approval: when 8 are ready, a third of the draw after the first, or 90 seconds before the draw ends - whichever is first. A line under the buttons says how many are waiting and by when; **Send tickets now** sends them at once, even one. They're kept on your device until sent, so a reload or a closed tab picks them up again if you're back before the draw ends, and a batch you decline is asked for again a minute later.

- **Full speed / Gentle:** how many of the threads your device reports to use - all but one, or half (on an 8-thread laptop or phone, 7 or 4). Once warm, many laptops slow down with heat and a phone's extra cores are its slow ones, so Gentle often runs about as fast, and cooler. Watch the speed and pick what works.
- **Keep screen awake:** stops a phone or laptop sleeping while it works (needs https).
- **Your tickets:** tickets waiting for their draw's result. Your browser remembers the ones it sends; any sent from another browser are looked for too, which can take a minute or two on a node that doesn't search. If your tickets can't be read, the page says so there: wins aren't minted until they can be. A win has to be minted within about a day.

**Mint only what you can mine.** The Mint page says it under its heading: *each window's reward is shared by every NFT in existence; an NFT you can't fill earns nothing and makes everyone's share smaller, yours included.* The Mine page's **One seat** tile shows how long one seat takes on your device: a 3-hour window divided by that is about how many seats it can fill while it's online. More NFTs than that don't raise your pay; they lower everyone's. Nothing stops you, but the lesson is there to see ([the tokenomics, "The full vessel"](./ZIRAN-Tokenomics-v3.md#the-full-vessel)).

**Odds:** a draw mints at most one NFT for every 10 tickets, and never more than its NFT slots. In a quiet draw every ticket has a 1-in-10 chance. In a busy one the slots are shared among more tickets. A draw takes at most 81 tickets per slot; after that it's full until the next draw.

**One NFT a wallet a window.** Once your wallet has minted an NFT in a window, the site stops making tickets until the next window (the program would refuse them). A second win in the same draw can't be minted: the site refunds its rent and marks it "Won, but this wallet already minted in this window". Wins are minted oldest window first, since a wallet can't mint for an older window after a newer one.

### The native miner (laptops and desktops)

A small free program, `ziran-miner`, that solves ticket puzzles many times faster than a browser on the same machine. It only solves: the site still sends the tickets and your wallet still signs them. It holds no key and no SOL.

**Mint links downloads for Windows, Mac and Linux** (176), which GitHub builds from the public source. They aren't signed, so Windows and Mac warn that the publisher is unknown: get them only from Mint's links, and check the file against its checksum first. The steps for each system are in [`tools/ziran-miner/README.md`](../tools/ziran-miner/README.md#downloads-98i-175). Once you have it:

1. Run it on the same computer as the browser: double-click it on Windows, `./ziran-miner` in a terminal on Mac or Linux. It trusts Ziran's own addresses (ziranprotocol.org, www. and devnet.) as it is; for any other, such as the play site, give it the address: `ziran-miner --allow-origin http://<the site's address>:5173`. The Mint page shows the exact command.
2. Open Mint and tick **Use my native miner** (it's remembered). Mint says **Native miner connected** with its speed, and uses it. Chrome may ask once whether the site may reach other apps on this device: allow it. If the miner isn't running yet, start it and press **Look again**. If it stops, the site goes back to the browser within seconds.
3. Each answer it sends is checked in the browser before your wallet sees it. One that doesn't check out, and the site stops using it for that visit: anything could be listening on its port.

Building it yourself is in [`tools/ziran-miner/README.md`](../tools/ziran-miner/README.md). Phones can't run it; a phone mints in the browser. A second device of any kind always makes more tickets: each starts its puzzle at its own random point.

## 4. Mine: filling your seats

Each NFT you hold has a **seat** in every window: up to 50 proofs. A proof is a hash whose first 25 bits match the hash of the window's character.

**Start mining.** The miner:
- works your most-matured NFTs first (their proofs pay more);
- sends your seats: with a real wallet together, for one approval - when every seat is full, five minutes after the first is, or two minutes before the window ends; with the play chain's practice wallet, each seat when it reaches 50, and whatever it has 30 seconds before the end;
- and pays each NFT's last seat in the same send, once that window's roll is in.

An NFT whose last seat is in a window that was never closed, or never had its roll captured, can't send proofs until that window is finished: the miner finishes it (one approval) and says so, however old the window; helpers do it too.

The Miner card says what it's really doing: **Running** only while there's a seat to fill; **All seats full** with when the next window opens; **No NFTs** when the wallet holds none; or waiting for the next window.

The tiles show the window, how many of your seats are full, your speed, and how long one seat takes on this device. **Your seats this window** shows each NFT's progress. On a phone, keep the tab in front: a phone pauses a page it can't see.

**Proofs count once they're on the chain, before the window closes.** There is no grace period after the close (117D).
- **Kept on your device:** each proof is saved in the browser as it's found. A reload, a closed tab, a phone put away or the miner restarting itself picks them up again, if you're back before the window ends. The **Mining** switch is remembered too, so a reload carries on mining.
- **Send what I have now:** if you're leaving before the window ends, press it. It sends every seat's proofs found so far, full or not, in one approval; the seats that aren't full keep mining.
- **Work from a page closed for good before its window ends is lost.** Nothing in a browser can send it afterwards.

**A second device:** a proof is tied to the window, the NFT and a counter, so two devices on the same NFT find the same proofs, and the first to send them wins. A seat takes 50 whoever finds them, and more speed only fills it sooner. So a second device fills more seats only when you hold more NFTs than one device fills in a window; the site starts each device on different NFTs where it can. Two tabs on one device share its cores and add nothing: the page says so and offers to stop one.

**Selling an NFT:** the window's seat stays with whoever was mining it; the buyer starts the next window, and their maturation starts at 50%.

**Mine while I'm away** (on Mine and Mint; after the fresh devnet deploy): the helper key (section 7) becomes your wallet's **mining key**. It makes your tickets, mints your wins and sends your seats' proofs, signing by itself, so your wallet isn't asked each time.
- Your wallet approves twice in all. **Turn on** names the key on chain, opens your ZIRAN account if you don't have one, and puts SOL on the key, all in one approval. **Turn off** removes it.
- Everything it earns is yours: NFTs mint to your wallet and pay goes to your wallet. It can't move, sell, burn or transmute anything. If someone copied it from your browser, they could spend only the SOL on it.
- It pays its own way. A ticket's rent is about 0.0006 SOL, back when it loses; a win costs about 0.0033 SOL, the NFT's own rent, which stays with the NFT. 0.05 SOL is a good start. Under 0.01 SOL new tickets wait, while proofs, mints and refunds carry on.
- **It only works while a tab with the site is open.** Closing the tab, or the computer sleeping, stops it. To mine unattended, leave a tab open on a computer that stays on.
- One key per wallet: turning it on in another browser replaces this one. An NFT you sell stops being covered by itself. It needs your own node, as all work does.

## 5. My NFTs, and one NFT in full

**My NFTs** lists each NFT you hold: its chapter, its maturation, and its last seat with what it will pay once that window's roll is in. **Settle: collect pay** pays a seat yourself; the miner does it too.

**Your chapters** shows the 81 chapters, 9 by 9: lit for the ones you hold (with how many), dim for ones drawn but not yours, and locked for ones not drawn yet. Tap a lit chapter to list only its NFTs; tap it again for all. It's for collectors: holding more chapters earns nothing extra.

Open an NFT (or go to `#/nfts/<number>`) for its full page:
- **Now:** who holds it, its maturation, its last seat;
- **Lifetime:** ZIRAN earned, seats paid, hash wins, lotteries (kept on the NFT itself, so a buyer can check them);
- **Pay history:** every window it was paid for, read from the chain when you ask (**Show its payments**, then **Show more**).
- **Transmute** (its holder only): once the NFT's chapter is complete, its last character revealed, the NFT can show its chapter opened, in the chapter page's colours. It burns about 233.47 ZIRAN, which nobody receives. It asks you to confirm, since it **can't be undone**; the NFT stays yours, mines and earns exactly as before, and stays transmuted if you sell it. Until the chapter is complete it says when it can be; **My NFTs** shows **Transmute…** on each NFT that can be.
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

- **Tiles:** the ZIRAN in existence against what's been offered (with the NFTs transmuted and the ZIRAN burned for them under it), the NFTs that exist (with minted, offered and burned under them), how many wallets hold NFTs, hash wins.
- **Each window:** the last 60 windows' NFTs, seats, proofs, tickets and ticket difficulty. Tap a window's bar for its character's page.
- **Every NFT's totals and holders** (the three below): one read of every NFT there is, which grows with every mint - so it's made only when you tap **Show**, then kept while the page is open. Some nodes refuse a read that large; the page says so.
- **Who holds the NFTs:** the share held by the largest holder, the top 1% and 10% of holders, and the top 100. One person can hold many wallets, so this shows the least concentration there could be.
- **Lifetime:** seats, proofs, hash wins against the expected, lotteries, and rolls that aged out uncaptured.
- **The NFTs that have earned most,** and how much ZIRAN can still exist.
- **Health:** whether the protocol is moving on time. The window and draws under way, the last few windows (how long after its end each was closed, when its roll was due, and whether its roll came in or aged out uncaptured), the chain's pace (milliseconds a block, as the newest window measured it), seats waiting to be paid (and unpaid seats older than the last 8 windows, with each window they're in and what it waits for - closing, its roll, or only the NFT mining again), and burns not yet counted. Something late turns the status at the top of every page amber; tap it to come here. **Show this page's calls** (under it) counts every call this tab makes to the node, by kind, with a per-minute and per-hour rate and a **Reset** - handy for seeing what mining costs a node.
- **Help keep it moving:** windows and draws only open, close and get their rolls when someone sends those chores, and there are no operators. Switch this on and your browser takes its turn at them while the site is open, alongside other helpers.
  - A small **helper key** is made in your browser and signs the chores, so your wallet isn't asked about each one. It holds only the SOL you put on it: on the play chain, from your practice wallet; on devnet and mainnet, from your connected wallet with one approval (**Put it on**), or sent to its address from any wallet. 0.01 SOL lasts a long while, and nobody can make it pay for anything but chores. **Send it all back** returns what's left whenever you like.
  - Helpers take turns: each waits its own time, up to 15 seconds, and does a chore only if nobody has yet. Now and then two land together and one is refused, costing a fee.
  - If your own node stops answering (out of credits, say), your helper keeps windows and draws opening, closing and rolling through the chain's public node after about two minutes, and every page says so. Mining, tickets and paying waiting seats start again when your node is back.
  - Helpers also pay a seat its holder left waiting for more than two windows, as long as the holder already has a ZIRAN account. The pay always goes to the holder.
  - Helping is a gift: the protocol pays helpers nothing. It costs about 0.001 SOL a day if one helper did every chore, less when shared. Opening a draw at a record position never used before also costs about 0.0017 SOL of rent, once per position for the protocol's life.

## 8. Chapters

The 81 chapters, each with its interactive page once its characters are revealed. The chapter under way shows its revealed characters; tap one, or type a number into **Character**, to open its page.

### A character's page

Every revealed character has its own page (also reached from Home's chapter card and Community's windows): its window's NFTs at the close, seats, proofs and tickets; when it opened, ended and closed; its roll and lottery; the NFTs born in it; and your own seats there.

## 9. How it works

The protocol explained on the site, last in the menu: the windows, tickets and draws, seats and proofs, pay, who runs it, fairness and its limits, the supply, what it is not, the end of Genesis, these questions and a quick reference. Home links to it for newcomers, and **How this works** on Mint, Mine and the Community Health card jumps to the matching part. On the practice chain it says how much faster that chain's clock runs.

---

## Questions

**Why didn't my ticket win?** Most don't: at best 1 in 10. A busy draw shares its slots among more tickets, so each one's chance is lower.

**Why is my pay lower than the budget?** Three reasons: the seat wasn't full (participation and hash chances scale with proofs), no proof's byte matched the roll (hash wins are 1 in 64 a proof), or the NFT isn't fully matured (pay scales from 50% to 100% over 70 days). A match's worth also varies: the window's hash pool is shared by all its winning proofs, so a match is worth less in a window where many matched and more where few did. Over many windows it evens out to the budget.

**Why did my wallet ask again for the same thing?** The approval took longer than about a minute, so the transaction was built again on a fresh block. Approve the second one; the first sent nothing.

**Who pays for my ZIRAN account?** You do, about 0.0008 SOL, once: it's made the first time one of your seats is paid. If you sell an NFT before its last seat is paid, the buyer's first proofs pay that seat, and make your account if you have none; the site tells the buyer first.

**What if I stop for a while?** Nothing is lost. An NFT that doesn't mine a window simply earns nothing for it; its last seat can be paid any time until 90 days after Genesis ends.

**I closed the tab mid-window. Are my proofs gone?** Not if you come back before the window ends: the site keeps them on your device and picks them up. Proofs count only once they're on the chain before the window closes, so if you won't be back, press **Send what I have now** on Mine first.

**Does mining on my phone and laptop at once help?** For tickets, always. For seats, only when you hold more NFTs than one device fills in a window: a seat takes 50 proofs whoever finds them, and more speed only fills it sooner.

**Should I burn an NFT?** Only one you can't fill. An idle NFT earns nothing and lowers everyone's share; burning it raises everyone's, yours included. An NFT you fill is earning its share. A burn can't be undone.

**What does transmuting do?** Only changes how the NFT looks. An NFT is minted **sealed**: wallets and marketplaces show a card with its chapter, a "?" and the word SEALED, and nothing of the text - its traits are only its chapter and "Sealed". Once its chapter is complete, transmuting opens it: it shows the chapter opened, the Chinese text and the translation in the chapter page's colours. Wallets show its new picture; marketplaces that play an NFT's page show the opened page. It costs about 233.47 ZIRAN, burned. No mining or pay benefit.

**Can someone take my NFT or my pay?** No. Only the NFT's holder can mine it, and a seat's pay can only go to the wallet that mined it. The program checks both.

**Who runs this?** Nobody has to. Any step that moves the protocol along can be done by anyone and is checked by the program. Anyone can switch on **Help keep it moving** on the Community page, and always-on computers can run the chore runner; helpers take turns. So can you.
