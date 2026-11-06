# Ziran Protocol — Threat Model

*Rewritten 2026-11-04 for the one-program design (76A-98J), from the security review
([`docs/security/2026-11-review.md`](./security/2026-11-review.md), 101I). The earlier model,
for keepers, governance and the protocol's pools, is in git history.*

## What there is to protect

- **ZIRAN's supply:** at most 100M, every unit paid to a seat by the pay rule. The mint
  authority is a program address that no person holds, and it's removed after the final
  claim period.
- **The NFTs:** 215,859 at most, each minted only by a winning ticket, owned in the
  holder's wallet (Metaplex Core, no protocol plugins).
- **Fairness:** a ticket's chance in a draw, a seat's pay for its proofs, the lottery.
  Nobody should be able to tilt them except by doing more work.
- **The text and the record:** the genesis record and the almanac, written once.
- **Users' wallets:** what the site asks them to sign.

The protocol holds no SOL and no pools. Every account it owns holds only its rent, so
there is no treasury to drain.

## Who might attack

- **A farm:** many machines, many wallets, wanting more NFTs than its share of the work.
- **A clever miner:** looking for a missing check, to mint, mine or be paid for free.
- **A validator:** producing some of the blocks a roll is taken from.
- **Someone after users:** a fake site, a phishing link, a tampered package.
- **Someone after the dev's keys:** the upgrade key above all.

## Attack surfaces, most serious first

### 1. The upgrade key

- **The attack:** whoever holds the program's upgrade authority can replace the program,
  and so every rule, the supply cap included.
- **Today:** the deployer's key holds it. No program instruction can change the economics
  or the text.
- **The gap:** one key.
- **The plan (102E):**
  - a Squads multisig holds it from the first devnet deploy;
  - the year of upgrades (77G), then made final;
  - verifiable builds (the review, §Verifiable builds), so anyone can check the deployed
    code is this repo's.

### 2. Program bugs

- **The attack:** a missing check that lets someone mint, mine or be paid for free, or
  pass a fake account.
- **Today:**
  - The program's suite on a local chain: 95 tests.
  - 47 unit tests on each of three builds.
  - 14 property tests on thousands of random cases.
  - An attack test that tries 23 hostile moves in random order and checks the books after
    every one.
  - An internal review against the known Solana attack list (2026-11, no finding of theft
    or minting).
  - Burns (106B-106E): a burn counted while its NFT held a seat in an open window would let
    that window share out more than its offer, so it's refused until the window closes; a
    burn can't be counted twice, by anyone but the holder through the program, or for an NFT
    whose address still holds a live asset (`burns.ts`, `burns-site.ts`).
- **The gap:** an outside audit; Trident-style instruction fuzzing; a bug bounty.
- **The plan:** the outside audit before mainnet (budget), the bug bounty at launch (101J).

### 3. Randomness

- **The attack:** steer a draw's winners or a window's roll byte and lottery.
- **Today:** rolls come from 32 blocks produced after the close (SlotHashes, read by
  syscall, so they can't be faked), which nobody could see when tickets or proofs went in.
- **The gaps:**
  - Whoever waits out a roll's 3.4 minutes uncaptured gets a re-roll (Z-02).
  - The validators producing those blocks can nudge them by skipping slots (Z-03).
  - Both need the attacker to hold tickets or seats in that draw or window. The first also
    needs nobody else to capture in that time.
- **The plan:**
  - 102B: re-arms counted and visible, and the chores always capture.
  - 102C: the validator nudge accepted; an oracle's random function is the alternative if
    ever needed.
- **Checking it (109A-109D):** anyone can work a window out again with the program's rules
  (each character's page on the site, or `client/bin/verify.ts`). The roll itself can only
  be recomputed while the chain keeps its 32 slots' hashes, about 3.4 minutes, so browsers
  with the site open witness each roll then and compare it with what was recorded (109B).
  A window keeps only its roll's first byte, so its lottery seat can be re-checked later
  only by a witness; keeping the whole roll was considered and left for before mainnet
  (109C: a program change and about 1.1 SOL more rent).

### 4. Fairness to farms

- **The attack:** more NFTs than a fair share of the work.
- **Today:**
  - Tickets are work tied to the wallet, so they can't be copied, and they're capped at
    81 a slot.
  - One NFT for every 10 tickets.
  - A retarget that climbs with a draw's crowd.
  - The native miner narrows the gap for laptops (97D).
  - Seats are equal once held: 50 proofs.
- **The gaps:**
  - Ticket puzzles can be mined hours ahead of their draw, so a farm can fill a draw's cap
    in its first block (Z-01).
  - Phones stay slow (83K).
- **The plan:** 102A, a seed for each draw, so work for a draw starts only when it does.

### 5. The site and what users sign

- **The attack:** a fake or hacked site, or a link to the real site pointed at a fake chain,
  getting users to sign the wrong thing or showing them false results.
- **Today:**
  - On the play chain, a browser-kept practice wallet holds play money.
  - The site builds every transaction itself from the program's interface.
  - The native miner holds no key and answers only Ziran's addresses.
  - A chore helper's key (107A), if its owner makes one, is kept in the browser on every
    build. It signs only chores, which need no permission, and holds only the SOL its owner
    put on it for fees (0.01 suggested); anything that can read that browser's storage
    could spend that much, and nothing more.
- **The gap:** the practice wallet and the `?rpc=` link are always on (Z-04).
- **The plan:**
  - 102D: both only in play builds; devnet with real wallets and a fixed chain address.
  - Before devnet: two-factor on the domain, hosting and GitHub accounts; branch
    protection.

### 6. Keys and packages on the dev's machine

- **The attack:** a tampered or vulnerable package in a script that holds a valuable key.
- **Today:**
  - Arweave uploads sign with their own upload-only key, not the deployer's (Z-07).
  - The upload kits have their own packages, apart from the program's.
  - `cargo audit`: no vulnerabilities.
  - The `npm audit` findings are noted in the review (Z-12).
- **The plan:**
  - audits rechecked at devnet;
  - the upgrade key in a multisig (102E);
  - the deployer key used only to deploy.

### 7. Liveness

- **The attack:** stop the protocol from moving on: nobody opens windows, closes draws or
  captures rolls.
- **Today:**
  - Every chore is open to anyone, and is only ever late, never wrong.
  - The site and the chore runner do them.
  - A roll that ages out re-arms.
  - A window closed after its shards were reused still closes, with no lottery (85I).
  - Pay can be claimed until 90 days after Genesis.
- **The gap:** none in the program. In practice, at least one chore runner should always
  be up.

## Out of scope

Metaplex Core, SPL Token and Token Metadata themselves; Solana's own consensus; ZIRAN's
price and outside markets; users splitting into many wallets (the sim measures it).
