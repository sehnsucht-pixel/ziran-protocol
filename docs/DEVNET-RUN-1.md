# Devnet, the first run: findings and the work list

*2026-11-12 · dev. The private run on devnet from Genesis (window 1 opened 2026-11-12 00:00 UTC,
Wednesday 6 pm Central), with the program at `B2ANi9Nt8DuhpM4eq5uDA7KZ3PJvFB6iGHhVwqkEGLwd`
(the production build, commit edb56ef). The decisions are recorded in `ARCHITECTURE.md` as 126;
this file keeps the evidence and the list of work, and is updated as items are done.*

---

## 1. What worked

The whole loop ran on devnet with real wallets: tickets, the draw, its roll, the mint, seats, the
window's close, its roll, and pay.

- **Tickets and draws:** 50 tickets in 2 draws, 5 NFTs won - exactly 1 in 10. Two more NFTs were
  minted later from a phone.
- **Seats:** all 5 seats full (50/50) in window 1; window 2's seats filled about 8 minutes into the
  window and were sent at 9:08 pm in the same approval that paid window 1.
- **Pay, checked by hand to the decimal** (5 NFTs at the close, 50% maturation):
  - each NFT's budget 18,910.74 ÷ 5 = 3,782.15;
  - participation 661.98 a full seat (#3, no hash wins);
  - the hash pool, 60% × 3,782.15 × 5 seats, shared by the window's 5 matching proofs: 1,134.6 each
    at 50% (#1 and #4 one match: 1,797; #2 two: 2,932);
  - the lottery, 5% × 5 seats × 3,782.15 at 50%: 472.8 (#5: 1,797 + 473 = 2,270);
  - 9,457 in all - half the window's offer; the unmatured half is never minted.
  - Hash wins ran 1 in 50 against the expected 1 in 64: luck, over 250 proofs.
- **SOL spent:** about 0.048 for 7 NFTs, 50 tickets and the seats - mostly NFT records' rent, which
  stays with the NFTs.
- **Speeds** (browser, 24-bit seats): a laptop fills a seat in about 1.5 minutes (5 in about 8), a
  phone in about 4.5. Ticket puzzles (drillx) on the laptop: 16-24 tries a second alone, about 2
  while mining shares the cores.

## 2. What went wrong, and what was found

### Wallets and ticket transactions (the biggest blocker for testers)
- **Phantom** failed to simulate every ticket batch ("failed to simulate the results of this
  request"), offering only *Confirm (unsafe)* or *Cancel*. A plain SOL transfer (the helper key's
  top-up) simulated fine.
- **Solflare** at times warned that the transaction was "for mainnet" while it was set to devnet,
  and refused to sign; at other times it signed - 25 tickets and 5 mints went through. Seat sends and
  NFT mints (400,000 compute units) went through.
- **The page showed** `Simulation failed: Blockhash not found` for batches approved slowly. Helius was
  checked from the site and found healthy (its own stamp valid, the usual ~150-block window), so the
  likely cause is approvals left open past the stamp's ~60 seconds.
- **The wallets add priority fees of their own** (Solscan): tickets cost 0.000065 SOL and proofs
  0.000025, against a 0.000005 base; the site sets none. *Hypothesis, not proven:* a wallet editing
  our heavy transactions (600,000 compute units for a ticket, the limit set by us, no price) breaks its
  own simulation. Priority fees were already on the before-mainnet list (119P).
- A wallet set to mainnet gets a "malicious site" warning: the program isn't on mainnet, so the
  transaction looks like a drainer's.

### The site
- **Tickets wait silently.** With a real wallet, solved tickets are held for one approval (at 25, 10
  minutes after the first, or 90 seconds before the draw ends). The page says nothing meanwhile and
  looks broken for ten minutes. A declined batch is dropped.
- **Unsent tickets live only in the open page;** a reload loses them (proofs are kept, 117A).
- **The Mine page says "Running", "starting..." and "0 proofs found"** when every seat is already full
  for the window - and also when the connected wallet holds no NFTs.
- **The wrong wallet, unnoticed.** The site quietly reconnects the wallet chosen last; on a reload it
  picked the one without the NFTs, and nothing on the page made that obvious.
- **Proofs need the holder at the end of each window.** Proofs not approved before the close are lost
  for that window; a machine can't be left mining while its owner is at work.

### The NFT art
The NFT's still, from the moment it's minted, is its chapter page closed: the whole English
translation shown, the Chinese hidden. A chapter-1 NFT shows the chapter's English in any wallet
before any of its characters is revealed - against the point of the reveal. The site shows its own
sealed card ("?"), which wallets never see.

### Seat difficulty
At 24 bits a laptop can fill about 110 seats a window and a phone about 40, so "mint only what you
can mine" doesn't touch ordinary devices. Speed past a full seat earns nothing (the 50-proof cap),
so the bits only set how many NFTs one device can keep filled, and what a seat costs a phone. A
graphics card fills seats almost at once at any of these levels; what holds big operators back is
winning NFTs (drillx tickets, the 1-in-10 rule, 81 tickets a slot, difficulty following demand).

| Bits | Phone a seat | Phone seats a window | Laptop a seat | Laptop seats a window |
| --- | --- | --- | --- | --- |
| 24 (run 1) | ~4.5 min | ~40 | ~1.5 min | ~110 |
| 25 (from 126P) | ~9 min | ~20 | ~3 min | ~55 |
| 26 | ~18 min | ~10 | ~6.5 min | ~28 |
| 27 | ~36 min | ~5 | ~13 min | ~14 |

### RPC (the site's Helius key, free plan, about 1M credits a month)
- Helius counts by UTC day: its **Nov 12 bar is the evening of the run** (6 pm Central on the 11th to
  6 pm on the 12th): about **23,000 credits**, from three devices ticketing, mining and helping at once,
  with many failed approvals and retries. **Nov 13, with nothing running, is near zero:** an idle site
  and an idle protocol cost nothing.
- About **1,500 credits an active device an hour.** A machine mining around the clock at that rate
  is about 35,000 a day - about 1M a month, a whole free plan per always-on miner.
- **Most of it is `getAccountInfo`** (single-account reads). The shared reader (114F) makes one
  `getAccountInfo` and one `getMultipleAccounts` a reading, so the two should be about equal; single
  reads dwarfing the batched ones means other code still reads on its own. Also: the tickets list
  rescans the program's accounts (`getProgramAccounts`, one of Helius's dearer calls) every 30 seconds
  while you hold tickets, every 2 minutes otherwise.
- Every visitor's reads go through the site's one key, so its cost grows with active miners, and the
  dev pays it all.
- The public devnet node refused the dev's home address on the first try (429): check the tower for
  leftover October devnet services (the market bot, the arbitrage daemon) still calling it.

## 3. Decided (126A-126D)

- **126A.** Seat difficulty **25 bits** (from 24), in the genesis record with the fresh deploy.
  *Built 2026-11-14 in the program (141E); it takes effect with the fresh deploy (126P).*
- **126B.** **A mining key:** the holder names a key once and it mines for them unattended. A program
  change, with the fresh deploy. Its design is 126H below.
- **126C.** **Sealed NFTs:** the NFT opens only when its holder transmutes it, burning ZIRAN (116).
  Before that, a sealed still everywhere. Its details are 126I below.
- **126D.** **RPC: trim first, then miners bring their own node** - 126J and 126K below.

## 4. The work list (126E-126P)

Each with a recommendation, for "all recommended" or exceptions. Ticked when done.

### The site (no program change)
- [x] **126E. Our own priority fee.** *Built 2026-11-12 (127A, 127B; 127C waits on a fresh
  measurement). Tested by the dev: Phantom still fails to simulate ticket batches, and its
  Confirm (unsafe) came back as "declined" - diagnostics 128A-128D followed and found the cause:
  batch size. One ticket passed in both wallets; Phantom passed 17, Solflare warned at 10 or more.
  Fixed in 129: never more than 8 transactions to an approval. A ticket measured 444,000 compute
  units; 127C dropped.* Every transaction the site builds sets a small compute-unit
  price, so wallets have nothing to add; tested by the dev against Phantom and Solflare on devnet
  straight after. If Phantom still fails, look further (batch size, simulation of drillx's compute).
  *Recommended: yes - first, as it decides whether testers can use Phantom at all.*
- [x] **126F. "Tickets waiting to send"** on Mint: how many are solved and held, and when they'll be
  asked for. *Recommended: yes.* *Built 2026-11-12 (130A).*
- [x] **126G. Unsent tickets kept in the browser,** as proofs are (117A), and a declined batch kept
  for the next ask while its draw is open. *Recommended: yes.* *Built 2026-11-12 with 126F (130A-130E).*
- [x] **126L. The Mine page says what's true:** "All N seats full for window W - mining resumes in
  h:mm" when every seat is full; "This wallet holds no NFTs" when it holds none - not "Running".
  *Recommended: yes.* *Built 2026-11-12 (132A, 132B).*
- [x] **126M. The connected wallet shown plainly:** its name and short address beside the SOL figure,
  and a line on Mine and My NFTs when another wallet in this browser was the one last used for NFTs.
  *Recommended: yes.* *Built 2026-11-12 (132C-132E).*
- [x] **126N. An alert when an approval waits:** a browser notification, a sound, the tab's title.
  Smaller once 126H is in. *Recommended: yes, small.* *Built 2026-11-12 (133A-133C).*
- [x] **126O. `devnet.sh close-old`** says when its lookup failed instead of "none". *Recommended: yes.* *Built 2026-11-12 (133D).*

### RPC
- [ ] **126J. Trim:** measure a miner's calls by method on the play chain at production timing
  (`deploy/rpc-meter.mjs`), find the single reads outside the shared reader and fold them into it,
  and rescan tickets only when something changed (a send, a draw's end). Target: a fraction of
  today's per-miner use, measured before and after. *Recommended: yes - before 126H, since the mining
  key makes all-day miners normal.* *Built 2026-11-12 (135A-135D); ticked once measured again on the tower.*
- [x] **126K. Bring your own node:** a setting where anyone can paste their own RPC address (a free
  Helius or QuickNode key, about 1M credits a month); the site's own key serves everyone else, under
  a hard daily cap set in Helius, so its cost has a ceiling. **The mining key (126H) requires your own
  node:** whoever runs a machine all day brings their own tools. *Recommended: yes.*
  *Built 2026-11-13 as 136B, revised: no site key at all - visitors look through the public node, work needs your own (136F).*

### The program (with the fresh devnet deploy before testers)
- [x] **126H. The mining key's design:** *The program's part built 2026-11-14 (140A-140G,
  141A-141D); the site's part 2026-11-14 (142A-142H) - live on devnet with 126P.*
  - (a) it may submit proofs, submit tickets and mint wins - all three, or a day away still misses
    every draw;
  - (b) it pays fees and ticket rent from SOL put on it; losing tickets' rent comes back to it;
    *Send it all back*, as the helper;
  - (c) everything earned goes to the holder: NFTs mint to the holder's wallet, pay to the holder's;
    it can't transfer, sell, burn or transmute anything;
  - (d) one approval names it on chain, one removes it; it covers whatever NFTs the wallet holds, and
    a sold NFT stops being covered by itself;
  - (e) the same key as the chores helper;
  - (f) it needs the holder's own node (126K).

  *Flagged:* it changes the rule "only the holder can mine it" - the holder still decides. *The
  risk:* a key in the browser holding SOL; if stolen, its own SOL could be spent or drained, never the
  wallet, the NFTs or the pay - so it holds little, and the site says so. *Recommended: (a)-(f).*
- [x] **126I. The sealed NFT:** *Built 2026-11-14 (143A-143G): the stills made and the upload
  ready; the dev uploads them before 126P. Not "its mint number" on the still - one still a
  chapter; the number is in the NFT's name.*
  - (a) every untransmuted NFT's still is a sealed card - its chapter, "?", its mint number - as the
    site's card; 81 stills to Arweave, the NFTs pointing at them;
  - (b) the dev's decision (126C): it opens only when transmuted, burning ZIRAN;
  - (c) transmuted, it shows the opened page (the Chinese shown), as built in 116;
  - (d) with the fresh deploy (the links are fixed in the program); the run's 7 NFTs stay as they are.

  *Reverses 116C* ("as it is now"). *Recommended: (a), (c), (d).*
- [x] **126P. The fresh devnet deploy for testers:** *Done 2026-11-14: program
  97djy6PSVgdaytXYkN32DyexEp99suB8SJ7dSBTyp3tD, Genesis 2026-11-15 21:55 UTC.* 126A, 126H and 126I together, after 126E-126K;
  then the docs. *Ready 2026-11-14 (144A-144G): a new program address (`devnet.sh key --fresh`),
  run 1's program closed for its SOL, then build, deploy and Genesis; ticked once Genesis is set.*

### Docs and the Discord
- [x] The how-to's step 1: "If your wallet warns that the site is malicious, it's still set to
  mainnet: switch it to devnet and try again." *Drafted 2026-11-14 (144E) for the dev to post.*
- [x] ~~The how-to, for Phantom (128C)~~ - not needed: the cause was batch size, fixed in 129.
- [x] The Whitepaper's Trust section says the multisig holds the upgrade key "through devnet"; 123A
  leaves it with the laptop key on devnet. Correct it.
- [x] After 126P, the Whitepaper, Tokenomics and User Guide (25 bits, the mining key, sealed NFTs, your
  own node), and fresh PDFs for the official-links channel. *PDFs made 2026-11-14 (144G).*

## 5. The order

1. **126E** (priority fee), then the dev tests both wallets on devnet.
2. **126F, 126G, 126L, 126M, 126N, 126O** - the site's polish from the run.
3. **126J** (trim), measured; then **126K** (your own node).
4. **126H, 126I, 126A** together, for **126P**, the fresh deploy.
5. The docs; then a small first group of testers.
