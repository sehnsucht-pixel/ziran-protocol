# Ziran Protocol — Threat Model

*Rewritten 2026-11-04 for the one-program design (76A-98J), from the first security review
([`docs/security/2026-11-review.md`](./security/2026-11-review.md), 101I); updated
2026-11-10 from the second ([`docs/security/2026-11-09-review.md`](./security/2026-11-09-review.md),
120). The earlier model, for keepers, governance and the protocol's pools, is in git
history.*

## What there is to protect

- **ZIRAN's supply:** at most 100M ever minted, every unit paid to a seat by the pay rule.
  A window never pays more than its offer, and what it doesn't pay is never minted. The
  mint authority is a program address that no person holds, and it's removed after the
  final claim period.
- **The NFTs:** 215,859 at most, each minted only by a winning ticket, owned in the
  holder's wallet (Metaplex Core, no protocol plugins).
- **Fairness:** a ticket's chance in a draw, a seat's pay for its proofs, the lottery.
  Nobody should be able to tilt them except by doing more work.
- **The text and the record:** the genesis record and the almanac, written once.
- **Users' wallets:** what the site asks them to sign, and how often.

The protocol holds no SOL and no pools. Every account it owns holds only its rent, so
there is no treasury to drain.

## Who might attack

- **A farm:** many machines, many wallets, wanting more NFTs than its share of the work.
- **A clever miner:** looking for a missing check, to mint, mine or be paid for free.
- **A validator:** producing some of the blocks a roll is taken from.
- **Someone after users:** a fake site, a phishing link, a tampered package, a page on
  another site reaching the native miner.
- **Someone after the dev's keys:** the upgrade key above all.

## Attack surfaces, most serious first

### 1. The upgrade key

- **The attack:** whoever holds the program's upgrade authority can replace the program,
  and so every rule, the supply cap included.
- **Today:** the deployer's key holds it on the play chain. No program instruction can
  change the economics or the text. A test or play build of the program compiles only with
  a switch that only the local scripts pass, so neither can be deployed by mistake (120F).
- **The gap:** nothing on the chain enforces the year of upgrades, and Genesis's start time
  has no upper bound (P-13): both rest on whoever holds the key.
- **The plan (119G, 119H; 146B, 146E, 146F):**
  - one person holds it, and the docs say so: no second signer;
  - deploy and initialize with the laptop key, then, in the same sitting, the upgrade
    authority to a Squads vault - 2 of the dev's 3 keys (the laptop key, a phone wallet, a
    paper key kept offline), so one stolen device can't upgrade - with a 7-day time lock, so
    every upgrade waits a week in public before it can apply;
  - the year of upgrades (77G), for bug fixes only, then made final;
  - verifiable builds (the first review, §Verifiable builds), so anyone can check the
    deployed code is this repo's.

### 2. Program bugs

- **The attack:** a missing check that lets someone mint, mine or be paid for free, or
  pass a fake account.
- **Today:**
  - The program's suite on local chains: 94 tests.
  - 52 unit tests on each of three builds.
  - 17 property tests on thousands of random cases, among them: a window never pays more
    than its offer, for any roll byte and any seats.
  - An attack test that tries 24 hostile moves in random order among honest miners and
    checks the books after every one.
  - Two internal reviews against the known Solana attack list (2026-11-04 and 2026-11-09,
    no finding of theft or minting).
  - Pay (120J): the 60% hash share is a pool for each window, shared equally among its
    matching proofs, so proofs picked to match each other only share the same pool (P-08);
    the 100M is counted on everything minted over the protocol's life, so a burn never makes
    room (P-02).
  - Accounts (120A): only a seat's holder, or the NFT's current holder, may open the
    holder's ZIRAN account, so nobody can make someone else pay that rent (O-01).
  - Settling (120I): a paid seat settled again does nothing, so settling first can't break
    someone else's bundled send (P-03).
  - Burns (106B-106E): a burn counted while its NFT held a seat in an open window would let
    that window share out more than its offer, so it's refused until the window closes; a
    burn can't be counted twice, by anyone but the holder through the program, or for an NFT
    whose address still holds a live asset (`burns.ts`, `burns-site.ts`).
  - Transmuting (116F): the program signs as the collection's update authority for one
    thing only, moving an NFT's link to its chapter's transmuted file, a link fixed when the
    program is built. Only the NFT's holder can ask, once, after its chapter is complete,
    for a live NFT, and the ZIRAN burned comes from the holder's own account. Its name,
    owner and everything else stay (`transmute.ts`).
- **Accepted:** a window's NFT count includes NFTs minted after it ended and burns not yet
  recorded; it can only underpay (P-09). Passing an NFT back to a wallet that held it keeps
  its maturation (P-12).
- **The gap:** an outside audit; Trident-style instruction fuzzing; a bug bounty.
- **The plan:** the outside audit before mainnet (budget), the bug bounty at launch (101J).

### 3. Randomness

- **The attack:** steer a draw's winners or a window's roll byte and lottery.
- **Today:** rolls come from 32 blocks produced after a slot fixed when the window or draw
  was opened - its length at the chain's pace, measured at the window's opening, plus 5% - or
  after its close if that's later (120K, 148A), read from SlotHashes by syscall so they
  can't be faked. Nobody could see those blocks when tickets or proofs went in, and the
  moment of the close no longer chooses them: a validator can't time a close to make the
  roll from its own blocks (P-01). A window's roll is in about 9 minutes after it ends, a
  draw's about 1½.
- **Found and fixed (148A, 2026-11-15):** until 148 the fixed slot was counted at 400 ms a
  slot. Solana moved to 200 ms slots on 2026-10-09 (mainnet and devnet), which put every fixed
  slot before its close - so every roll had quietly fallen back to the slot after the close,
  reopening P-01. Each window now records the pace measured since an earlier opening; its
  rolls and its draws' are counted at it, whatever speed the chain runs at.
- **The gaps:**
  - The validators producing those blocks can still nudge them by skipping slots (Z-03).
    It needs the attacker to hold tickets or seats in that draw or window, and costs them
    their block rewards.
  - Closes in the same slot - a window and its last draw - share a roll (P-11); less
    likely since 120K.
- **Closed (115A):** a roll left uncaptured for its 512 slots (about 1.7 minutes at 200 ms;
  3.4 at the old 400 ms) used to re-arm on later
  blocks, so whoever was alone then could look at it and draw again (Z-02). Now it ages out
  with no second roll: the draw has no winners (its tickets are refunded), or the window
  pays participation only (its hash and lottery pay void, never minted). Skipping the
  capture gains the one person present nothing. Pages with something riding on a roll
  capture it themselves if the chores haven't (115B), so an honest age-out is rare. A
  suggested change to when a roll counts as aged out was rejected because it would reopen
  this (P-10).
- **The plan:** 102C, the validator nudge accepted; an oracle's random function is the
  alternative if ever needed.

### 4. Fairness to farms

- **The attack:** more NFTs than a fair share of the work.
- **Today:**
  - Tickets are work tied to the wallet and the draw: each draw has its own seed, set when
    it opens (102A), so work for a draw starts only when it does, and can't be copied.
  - At most 81 tickets a slot; one NFT for every 10 tickets.
  - A retarget that climbs with a draw's crowd, and eases one bit a quiet draw down to the
    floor (fixed in 120H after a busy draw had left it too high).
  - The native miner narrows the gap for laptops (97D).
  - Seats are equal once held: 50 proofs.
  - One NFT a wallet a window (147A-147E): a wallet that has minted in a window enters none
    of its later draws, and its second win in a draw lapses.
- **Accepted:** the cap is first come, so a fast miner can fill a draw, lock others out of
  it and push the next draw 3 bits harder (P-07).
- **Accepted (147F):** the per-wallet limit binds whoever mines from one wallet; a farm that
  scripts many wallets gets past it, and in the simulator's farm scenario its share of the
  ZIRAN rose from 21.7% to 27.8% while everyone else's heavy miners were held back. A wallet
  can also enter a later draw before minting an earlier win, so both may win and one lapse:
  the slot goes unminted, which harms nobody's pay (fewer NFTs share each window).
- **The gap:** phones stay slow (83K).

### 5. The site and what users sign

- **The attack:** a fake or hacked site, a link to the real site pointed at a fake chain,
  a page on another site reaching the native miner, or a wallet asked so often its owner
  approves without reading.
- **Today:**
  - Only the play build keeps a practice wallet and follows `?rpc=` (102D). Every build
    checks itself (120F): a play build is never built for a public address and doesn't run
    at one; a build for a real chain carries that chain's committed program address and
    refuses a chain running a test build of the program.
  - The site builds every transaction itself from the program's interface. The wallet's
    chain comes from the build (O-10).
  - Asking (120B, 120C): one approval open at a time; after a failure the same work waits a
    minute, then longer; a decline quiets everything for a minute; an approval left longer
    than about a minute is built again and asked once more; one tab per wallet mints and
    refunds (O-11).
  - The native miner holds no key, is looked for only when its owner turns it on (120G),
    answers only Ziran's addresses and only requests sent to this computer's own name
    (O-08), and each answer is checked in the browser before the wallet sees it (O-09).
  - A chore helper's key (107A), if its owner makes one, is kept in the browser on every
    build. It signs only chores, which need no permission, and holds only the SOL its owner
    put on it for fees (0.01 suggested). Since 120A nobody can make it pay rent for them;
    anything that can read that browser's storage could spend that SOL, and nothing more.
- **The gap:** no priority fee yet (Z-09), which makes failed and repeated asks likelier on
  a busy chain.
- **The plan:** priority fees before mainnet; two-factor on the domain, hosting and GitHub
  accounts; branch protection once the repository is public.

### 6. Keys and packages on the dev's machine

- **The attack:** a tampered or vulnerable package in a script that holds a valuable key,
  or a valuable key left signing all the time.
- **Today:**
  - Arweave uploads sign with their own upload-only key, not the deployer's (Z-07).
  - The upload kits have their own packages, apart from the program's, at the fixed
    versions of elliptic, secp256k1 and ws (O-14).
  - web3.js and Anchor are pinned exactly; the browser's drillx rebuilds byte for byte,
    with its hashes recorded (O-14).
  - The command-line chore runner refuses the Solana command line's own key file and the
    program's upgrade key; the play chain's chores have a key of their own (O-12).
  - The play chain's site listens on the tower's Tailscale address, and the firewall keeps
    the home network off its RPC and faucet (O-12).
- **The plan:**
  - audits rechecked at devnet;
  - the upgrade key in a Squads vault, 2 of the dev's 3 keys, 7-day time lock (146E, 146F);
  - the deployer key used only to deploy.

### 7. Liveness

- **The attack:** stop the protocol from moving on: nobody opens windows, closes draws or
  captures rolls.
- **Today:**
  - Every chore is open to anyone, and is only ever late, never wrong.
  - The site and the chore runner do them.
  - A roll that ages out is final, with no second roll (115A); pages with seats or tickets
    riding on it capture it themselves first (115B).
  - A window closed after its shards were reused still closes, with no lottery (85I).
  - Pay can be claimed until 90 days after Genesis.
- **The gap:** none in the program. In practice, at least one chore runner should always
  be up.

## Out of scope

Metaplex Core, SPL Token and Token Metadata themselves; Solana's own consensus; ZIRAN's
price and outside markets; users splitting into many wallets (the sim measures it).
