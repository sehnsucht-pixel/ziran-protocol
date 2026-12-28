# Ziran Protocol — Technical Architecture v3

*2026-11-05, updated 2026-11-10 (120) · dev. How the program and the software around it fit together, for the one-program design. The code is the final word; every decision, with its reasons, is in [`ARCHITECTURE.md`](../ARCHITECTURE.md). Security: the reviews ([first](./security/2026-11-review.md), [second](./security/2026-11-09-review.md)) and [the threat model](./THREAT-MODEL.md). Replaces v2, kept in [`archive/`](./archive/).*

## 1. Overview

- **One Anchor program,** `programs/ziran` (Anchor 0.32.1, Solana 2.3), about 3,000 lines. It owns the clock, the draws, the NFTs' records, the seats, the pay rule and the ZIRAN mint.
- **Outside programs, each checked by its ID:**
  - SPL Token (the ZIRAN mint: classic SPL, 9 decimals, no freeze authority);
  - Token Metadata (ZIRAN's locked name, ticker and link);
  - Metaplex Core (the NFTs and their collection);
  - System.
- **No keepers, no oracle, no server.** Every step is an instruction anyone can send; the program checks each one. Randomness comes from the SlotHashes sysvar, read by syscall.
- **Three builds of the same code** (`constants.rs`):
  - **production**, the only one ever deployed to devnet or mainnet;
  - **test-timing**: 60-second windows and easy puzzles, for the chain tests;
  - **play-timing**: 6-minute windows at production's difficulty, for the tower.
  
  The genesis record says which is live. The two timing builds compile only together with the `localnet` switch, which only `deploy/test-ziran.sh` and `deploy/play.sh` pass, so neither can be built for a real chain by mistake (120F).

## 2. Accounts

| Account | Address (seeds) | Holds | Lives |
| --- | --- | --- | --- |
| Genesis record | `["genesis"]` | Every fixed number, the start time, the text's SHA-256, the addresses below | forever, written once |
| Almanac | made by the deployer, taken over at `initialize` | One 88-byte entry per window: seed, opened/closed slots, the chain's pace at its opening (148A), NFT count at close, seats, proofs, its winning proofs (`matches`, 120J), lottery, roll byte, whether the roll aged out (115A), tickets and highest difficulty | forever (5,288 × 88 bytes, about 465 KB) |
| Ledger | `["ledger"]` | The ticket difficulty, the draw opened last with its tickets and target, the NFTs minted (the last mint number), the NFTs burned (106B), the NFTs transmuted and the ZIRAN burned for them (116F), the ZIRAN minted over the protocol's life (`minted`, the ceiling's count, 120J) | forever |
| Draw record | `["draw", position]`, position = draw number mod 48 | One draw: its seed, slots, difficulty, tickets, close slot, roll, winners, minted, whether the roll aged out | reused every 48 draws (a day) |
| Ticket | `["ticket", window, draw, wallet, nonce]` | Its owner, draw and number | until it mints or is closed (rent back) |
| Wallet record | `["wallet_record", wallet]` | The latest window the wallet minted an NFT in, and how many it has minted (147A, 147D) | forever, made at the wallet's first mint (its rent paid by whoever sends that mint) |
| NFT record | `["nft_record", number]` | Its asset, chapter, window, draw, mint time, last holder and since when, its current seat, its lifetime totals, when its burn was counted (0 while it exists), when it was transmuted (0 if never, 116F) | forever, burned or not |
| Shard | `["shard", window mod 4, part]`, 16 parts | One part of a window's running seats and proofs, and its proofs counted in 64 buckets by their win byte's first 6 bits (120J) | reused every 4 windows |
| ZIRAN mint | `["ziran_mint"]` | SPL mint; its authority is `["mint_authority"]`, which no person holds | forever; authority removed after the final claim period |
| Collection | `["collection"]` | Metaplex Core collection "Ziran Protocol"; update authority `["nft_authority"]` | forever |
| An NFT | `["nft", number]` | Metaplex Core asset, owned by its holder; name "Ziran · Chapter c · #n", link to its chapter's file | its holder's |

Every account the program owns holds exactly its rent. Its two signing addresses hold nothing.

## 3. Instructions

| Instruction | Who | What it does |
| --- | --- | --- |
| `initialize` | the upgrade authority, once | Writes the genesis record (start time at least 24 h ahead), takes over the almanac, creates the ledger, the ZIRAN mint and the collection |
| `write_token_metadata` | anyone, once | ZIRAN's Token Metadata, `is_mutable = false` |
| `open_window` | anyone, in the window's time | Records the window's seed: the newest block hash, mixed with the window number |
| `open_draw` | anyone, in the draw's time, after its window opens | The draw's own seed; the retarget; takes over its draw record (102A) |
| `submit_ticket` | a wallet | A drillx solution to its puzzle for the open draw; makes its ticket account. Refused for a wallet that has minted in this window (its wallet record, 147C) |
| `close_draw` | anyone, after the draw ends | Records the close slot; adds the draw's tickets and difficulty to its window's entry (103E). A window's last draw closes only after the window does |
| `capture_draw_roll` | anyone, once its 32 slots are produced (§5) | The roll and the number of winners; if it aged out, no winners (115A) |
| `mint_nft` | a winning ticket's owner | Mints the next-numbered Core NFT into the collection, makes its record, closes the ticket. One NFT a wallet a window, and only in a later window than the wallet's last mint (147A): its wallet record says which |
| `close_ticket` | anyone | A losing ticket after its roll, any ticket whose draw record has moved on, or a win that lapsed - its wallet already minted in its window or a later one (147B); rent to whoever paid it |
| `submit_proofs` | an NFT's holder, in the window | Up to 50 proofs a window for its seat |
| `close_window` | anyone, after the window ends | Records the NFTs that exist (minted less burned) and adds up the 16 shards |
| `capture_window_roll` | anyone, once its 32 slots are produced (§5) | The roll byte, the window's winning proofs (its bucket summed over the 16 shards) and the lottery seat; if it aged out, hash and lottery pay void (115A) |
| `settle` | anyone; only the seat's holder or the NFT's current holder if the holder's ZIRAN account must be made (120A) | Pays an NFT's last seat to the wallet that mined it, in ZIRAN (burned or not); a seat already paid is left as it is (120I) |
| `burn_nft` | an NFT's holder | Burns the Core NFT (its rent, less one byte's, to the holder), marks its record and counts it (106C). Refused while its last seat is in a window not yet closed |
| `record_burn` | anyone | Counts an NFT burned from its wallet, once, after checking its address holds only Core's one-byte remains (106D). Same seat rule |
| `transmute` | an NFT's holder, once its chapter is complete | Burns about 233.47 ZIRAN from the holder (`TRANSMUTE_COST_UNITS`, a window's offer ÷ 81) and moves the NFT's link to its chapter's transmuted file (the program signs as the collection's update authority); its name stays. Once per NFT; refused for a burned NFT (116A-116F) |
| `retire_mint` | anyone, after the final claim period | Removes ZIRAN's mint authority for good |

Errors are named (`errors.rs`); new ones are added at the end so the others keep their numbers.

## 4. The clock

Window `i` mines character `i`. It opens at the start time plus one window length (3 h) for every earlier window plus one meditation (12 h) for every finished chapter, and lasts one window length (`schedule.rs`). After the last character comes a final meditation; then Genesis ends, and the final claim period (90 days) begins. Nothing moves the clock along: opening and closing record what the schedule already says.

## 5. Draws and tickets

- **Times:** each window's 6 draws are equal parts of it (30 minutes in production).
- **Slots:** a window in chapter `c` has `82 − c` slots, spread over its draws with the leftover going to later draws (`slots_in_draw`).
- **Opening (102A):** `open_draw` records `seed = sha256("ziran-draw-seed", newest block hash, draw number)`, sets the difficulty, and resets its draw record, which expires whatever the record held before (83H).
- **The puzzle:** `challenge = sha256("ziran-ticket", draw seed, window, draw, wallet)`. A ticket is a drillx solution (nonce, digest) to it at the draw's difficulty or harder. Its address includes the nonce, so a solution counts once. Checking one costs about 420,000 compute units.
- **The cap:** at most 81 tickets per slot (`DrawFull`), checked before the costly work check.
- **The retarget** (at each `open_draw`, from the draw opened last):
  - twice the target or more → harder by how far it overshot, one bit per doubling, at most 8 bits;
  - half the target or less → one bit easier;
  - one more bit easier for each draw with slots between them that nobody opened;
  - never below the floor (8 bits in production); the easing is counted after any climb, so a busy draw then quiet ones comes back down as far as the rule says (120H).
  
  The target is 10 tickets per slot.
- **The roll:** `close_draw` records the slot it runs in. A roll starts at a slot fixed when its draw (or window) was opened - its length at the chain's pace, plus 5% (`roll_target`, 120K) - or the slot after the close if that's later; an unopened one starts after its close. The pace is measured, not assumed (148A): each window's opening records the slots per second since an earlier opening (`pace_at_opening`, kept in the window's entry), and its rolls and its draws' are counted at it - so the fixed slot lands just after the end whether Solana runs at 400 ms a slot, 200 ms (since 2026-10-09) or anything between 50 ms and 2 s. A window opened before 148 is read at 400 ms. So the close, which anyone may send, can't choose the roll's blocks, and no ticket or proof can follow its first block. A draw's roll comes in about 1½ minutes after it ends, a window's about 9. `capture_draw_roll` hashes the hashes of the first 32 produced slots from there, from SlotHashes. If those have aged out of SlotHashes (512 slots, about 1.7 minutes at 200 ms), there is no second roll (115A): a draw has no winners and its tickets are refunded; a window is settled with participation only, its hash and lottery pay void and never minted. A second roll would let whoever was alone at that moment look at the roll and draw again.
- **Winners:**
  - `winners = min(slots, ⌊tickets ÷ 10⌋ + (r₂ mod 10 < tickets mod 10))`, with `r₂` the roll's third 8 bytes.
  - Ticket `i` wins if `(a·i + b) mod tickets < winners`, with `a` coprime to `tickets` and `a`, `b` from the roll's first 16 bytes. That's an exact shuffle: exactly `winners` tickets win, each with the same chance, and any ticket can be checked alone (`is_winner`).
- **Minting:** a winner mints NFT number `nft_count + 1`, in turn. A win can be minted until its draw record is reused, about a day.

## 6. Seats and proofs

- **A proof:** `h = sha256("ziran-seat", window seed, NFT address, counter)`, valid if its first 25 bits equal the first 25 bits of `sha256(character)`. Counters only go up, so a proof counts once. At most 50 a window.
- **Who may mine:** the NFT's holder, read from Core's account bytes (owner checked as Core, the asset key, owner at bytes 1-32), and the record's `has_one = asset`. A seat belongs to the wallet that started it, for that window (76Q, 84F).
- **Maturation:** measured at a seat's first proof. `0.5 + 0.5 × min(held, 70 days) ÷ 70 days`, from when the program first saw the current holder.
- **Win bytes:** each proof keeps the last byte of its hash. After the roll, a byte wins if its first 6 bits equal the roll byte's.
- **Shards:** a seat's count goes to shard `address[0] mod 16`. The 16 shards rotate over 4 windows, so a window closed after its shards were reused (more than about 9 hours late) still closes, but with no lottery (`LOTTERY_VOID`).
- **Order:** an NFT can't start a new seat until its last one is settled. The site sends both together.
- **Several sends a window:** a seat takes its proofs in as many sends as its holder likes until the window closes, each with counters above the seat's next counter; a send with one counter below it is refused whole. There is no grace period after the close (117D).

## 7. Closing a window and paying seats

- **`close_window`** records the NFTs that exist, the budget's divisor: the NFTs minted less the NFTs burned (106B). Every NFT that mined the window is in that count. A burn only counts once the NFT's last seat is in a closed window (106E), so no NFT seated in a window can drop out of it before its close, and a window's seats never share out more than its offer. A burned NFT can't mine again (`submit_proofs` refuses it), but its last seat can still be settled. It also adds up the shards' seats and proofs. It reads the 16 shard accounts, each re-derived and checked, about 50,000 compute units.
- **`capture_window_roll`** takes the roll byte from the window's 32 slots (§5), adds up the roll byte's bucket over the 16 shards - the window's winning proofs, `matches` - and draws the lottery seat uniformly among seats with proofs.
- **`settle`** pays a seat (`rewards.rs`, exact integer arithmetic, rounding down):

```
pool = 100,000,000 ZIRAN × 6,000 × P ÷ (5,288 × 10,000 × 50 × NFTs at the close)
pay  = maturation × [ 100,000,000 ZIRAN × (3,500·p + 500·L·p)
                        ÷ (5,288 × 10,000 × 50 × NFTs at the close)
                      + pool × m ÷ M ]
```

  with `p` the seat's proofs, `m` its matches, `L` the number of seats with proofs if this seat won the lottery (else 0), and `P` and `M` the window's proofs and matches, all seats (120J). The hash share is a pool for the window - 60% of the budget for every 50 proofs - shared equally among its winning proofs, so the window's pay is never more than its offer; with no match, none of it is minted. The result is cut to fit under 100M counted on everything minted over the protocol's life (`ledger.minted`, so a burn never makes room), minted to the holder's ZIRAN account, and added to the NFT's lifetime totals. The account, if it doesn't exist yet, can only be made by the seat's holder or the NFT's current holder (`HolderHasNoZiranAccount` otherwise, 120A), so nobody can make another wallet pay its rent. A seat already paid is left as it is (120I).

## 8. Off chain

- **Client library** (`client/`): addresses, readers and instruction builders, and a mirror of every rule the site needs to predict (retarget, winners, pay). Also:
  - `windowreads.ts` (113B): the NFTs born in a window, and the seats NFTs still hold there with what each matched and earns.
  - the wallet history reader (`history.ts`, 103C);
  - the community readers (`community.ts`, 103D);
  - the chore runner (`chores.ts`): it opens windows and draws, closes them, and captures rolls. A refusal only means someone did it first. Every 2 minutes it also counts wallet burns (106D): Core's collection counts the NFTs that still exist, so one read shows whether any burn is uncounted, and only then are the NFTs' own addresses looked at, up to 100 a read, for the ones a burn emptied (169B). Every 5 minutes it looks for seats left unpaid in the 8 windows before the last two closed and settles them, skipping a holder with no live ZIRAN account, checked again just before sending (107E, 120A). (In the test build, with 60-second windows, these run every 15th pass.) It opens a window or draw 2 seconds into it and closes one 2 seconds after its end, since a block's time can trail the clock (120L);
  - taking turns (`turns.ts`, 107C): every runner waits its own time before a chore, from a hash of the chore's name and its key: 15 s + 2 s × ln(u), u even in (0, 1], so 0-15 s with most near 15. It then re-reads whether the chore is still needed and sends only if so. With this spread the sends wasted by two helpers landing together stay near half a chore's worth however many helpers there are; an even spread's grow with their number;
  - the health check (`health.ts`, 107I): the window and draws near now (late once a chore is past a grace of a tenth of a draw, 20 s to 2 minutes), the last closed windows with how long after their end each closed (the close's block time), rolls that aged out uncaptured, unpaid seats and uncounted burns;
  - burns (`ziran.ts`): `burnReadiness` (can it burn now, and why not), `burn` (pays an unpaid last seat first, in the same transaction), `recordBurn`, `liveNfts`, `uncountedBurns`.
- **The site** (`app/`): React and Vite, reading the chain directly; no server.
  - Its How it works page (`app/src/pages/How.tsx`, 108) explains the protocol from the whitepaper, in the site's words; its numbers are checked against the program like the documents'.
  - Each character's page (`pages/Char.tsx`, 109E).
  - The last window on Home (`pages/Recap.tsx`), the chapter grid on My NFTs and the share card drawn in the browser (`share.tsx`), with their rules in `collect.ts` and your part in a window in `mypart.ts` (110).
  - The reveal line through Home's ring (`revealline.tsx`, 111) and the site's link preview: one image and its tags (`app/previewtags.ts`, added to the page by `vite.config.ts`); a build for a public site sets `VITE_ZIRAN_SITE_URL` so the image's address is complete, which X needs.
  - Ticket and seat work run in Web Workers. Drillx runs in WebAssembly (`tools/drillx-wasm`). The browser uses all its reported threads but one, or half on Gentle (87B, 118B).
  - Unsent seat proofs (`proofstore.ts`, 117A-117C): saved in `localStorage` as found, by program, chain start, wallet, window and NFT; picked up when mining starts again - after a reload, a closed tab or the watchdog's restart (92D) - and another window's cleared; counters below the seat's next counter on the chain are dropped before sending. Several tabs add to the store rather than replace it. The Mining switch is remembered, and **Send what I have now** sends every seat's unsent proofs at once (117F). Equally matured NFTs are worked in each page's own order, so two devices tend to start on different ones (117G).
  - Unsent tickets (`ticketstore.ts`, 126G, 130B-130E): saved in `localStorage` as solved, by program, chain start and wallet, one draw's at a time; picked up when ticket making starts again in the same draw, after one read of the chain drops any already in; a batch the wallet declines is kept and asked for again after the minute's quiet, while only the chain's own refusals drop a ticket. The Mint page says how many are held and when they go (130A); another tab making tickets for the same wallet is warned about, as for mining (130E).
  - Another tab of the browser mining the same wallet is noticed over a `BroadcastChannel` (`othertab.ts`, 117H); nothing goes to the chain.
  - The play build keeps a practice wallet and follows `?rpc=`. Any other build has one fixed chain and real wallets (102D), and the wallet's chain comes from the build (`VITE_ZIRAN_CHAIN`).
  - The build checks itself (`buildRefusal` in `app/src/build.ts`, run by `vite.config.ts`, 120F): a play build is never for a public address; any other build names its chain (`VITE_ZIRAN_RPC`) and carries the program interface committed for it in `deploy/program-addresses.json`, unless the chain is on the same computer. As it starts, a play build at a public address doesn't run, and a build for a real chain refuses a chain whose genesis record says test build.
  - Asking a real wallet (`asking.ts`, 120B, 120C): one approval open at a time, shown at the top of every page; after a failure the same work waits a minute, then two, four, up to ten; a decline quiets everything for a minute; an approval slower than its block allows is built again and asked once more (`sendBatch`); never more than eight transactions to one approval (129B: Solflare refuses ten or more), more going as approvals one after another; after a lost race for a mint number, wins are minted one at a time; one tab per wallet mints and refunds (a Web Lock, O-11).
  - Reads (120D, 120E): outside the play build the site finds a wallet's NFTs through the chain node's asset lookup or, where it has none or it fails, by reading who holds each NFT by number (170A: one read per 100 NFTs, kept 5 minutes), and never scans Core's accounts; a wallet's tickets are those the browser remembers sending, read at their own addresses, plus others found by a search or, on a node without searches, in the wallet's own transactions of the last two days (171A-171B); NFT records are read by number on such a node (171E); Community reads a 196-byte slice of each NFT record, and who holds each NFT, only when a visitor taps **Show** (152I-A; about 42 MB at full scale, which public nodes refuse - a summary the chain keeps would replace it if the panels matter); its supply comes with the shared reading, and closed windows are read again every 10 minutes (152H); another wallet's record is read on a button, the newest 2,000 transactions first.
  - The one key any build keeps in the browser is a chore helper's, if its owner makes one (107A): it signs only chores, which need no permission, and holds only the SOL put on it for fees; since 120A nobody can make it pay another wallet's account rent. The site runs the chore runner with it on any page while helping is on.
- **The native miner** (`tools/ziran-miner`): a local HTTP server on `127.0.0.1:47681` that solves ticket puzzles at native speed.
  - It answers only the site's own addresses (and any given at its start), only requests sent to `127.0.0.1`, `localhost` or `[::1]` on its port (O-08), and holds no key.
  - The site looks for it only once "Use my native miner" is on (120G), posts each puzzle to it and takes its answers, each checked in a browser worker before the wallet sees it - the browser's own digest is the one sent (O-09).
  - Its source is public with the repository; `.github/workflows/miner-release.yml` builds and tries the downloads (Windows, Mac, Linux) into a draft release, published by hand (175); Mint links the newest one (176). They are not code-signed.
- **The simulator** (`tools/ziran-sim`): all of Genesis, on the program's own functions, with five kinds of miner. Reports in `docs/sim/`.
- **The tower's play chain** (`deploy/play.sh`):
  - a local validator that keeps its history (`--limit-ledger-size 5000000`);
  - the play build, the chores (with a key of their own, not the deployer's) and the site;
  - the site and the chain's network ports on the tower's Tailscale address; the chain's RPC and faucet listen on every address whatever the validator is told, so the tower's firewall keeps the home network off them (120M);
  - it refuses a site-only rebuild after the program has changed.
- **The command-line chore runner** (`client/bin/chores.ts`) needs its chain, key and program named, and refuses the Solana command line's own key file and the program's upgrade key (120M).

## 9. Upgrades and verification

- **Upgrades (146B, 146E, 146F):** the dev alone - there is no second signer. On devnet the laptop key is the upgrade authority (123A). At mainnet, in the same sitting as the deploy, the upgrade authority went to a Squads vault (`J7nrZJSCkJFKv2utdhioVNuKpfG8oZ4Mfqoyqagh9yiq`, 2026-11-28): 2 of the dev's 3 keys, with a **7-day time lock** - an approved upgrade can't be applied until it has waited 7 days in public. For bug fixes only: no rule in the genesis record is ever changed. Twelve months after mainnet the authority is set to none, and the code is frozen (77G). Nothing on the chain enforces the year (P-13); the time lock is what makes every upgrade visible in advance.
- **The rules in the genesis record (146C):** every rule constant is written into the record by `write_rules`; a unit test fails if a `pub const` in `constants.rs` is neither written there nor listed as not a rule (the chain's measured pace, units). The site's quick reference is written from the record (`client/src/rules.ts`). `devnet.sh deploy` refuses an in-place upgrade whose genesis record has another size than the one on the chain: that needs a fresh deploy.
- **The address (121A):** the production build declares devnet's address, written by `deploy/devnet.sh key`; a build with `localnet` (test or play) declares the local-test one. So neither kind can run at the other's address.
- **The deploy** (`deploy/devnet.sh`, 121C): the key, the verifiable build of the pushed commit, the deploy, Genesis (the almanac, `initialize`, the token metadata, read back), the upgrade authority to Squads; steps in `deploy/README.md`. The site's devnet interface is committed as `deploy/devnet/ziran.json` (121B), which a build for devnet reads; Vercel builds the site from it (`vercel.json`).
- **Verification:** a verifiable build (`solana-verify`, in Docker) is checked against the deployed program at each deploy (`devnet.sh deploy` and `verify`); the build's commit and hash are in `deploy/devnet/build.txt`, and the method in [the review](./security/2026-11-review.md#verifiable-builds-101h).
- **Links:** ZIRAN's, the collection's, the chapters' and the transmuted chapters' links are fixed at build time. The chapters' link is the **sealed** files' folder (126I, 143): a still of the card with the chapter and a "?", no page, only the Chapter and State traits; transmuting moves an NFT to its opened file from `deploy/token/` and `deploy/nft/`. A production build without them refuses to initialize, and `devnet.sh build` refuses while any is empty.

## 10. Tests

- **Unit tests** in the program, on all three builds: the schedule (with when a chapter is complete, 116J), transmuting's cost, the slots, the retarget, the roll, the shuffle, pay, maturation, links, the text against `data/chapters.json`.
- **Property tests** (`programs/ziran/tests/properties.rs`): 17 rules on thousands of random cases each, among them a window never paying more than its offer.
- **Chain tests** (`tests/ziran/*.ts`, `bash deploy/test-ziran.sh`), each file on its own fresh local chain:
  - the clock;
  - tickets and draws;
  - seats;
  - settling;
  - burns: through the program and from a wallet, the seat rule, the divisor at the close, pay after a burn (`burns.ts`), and the same through the client and the chore runner (`burns-site.ts`);
  - transmuting: refused before the chapter is complete, for anyone but the holder, without the ZIRAN, twice and for a burned NFT; the cost burned to the base unit, the link moved, the name kept, and mining and pay as before (`transmute.ts`, 116N);
  - the end of Genesis;
  - a 12-window crowd with the books checked every window;
  - an attacker trying 24 hostile moves among honest miners, among them opening another's ZIRAN account, even with SOL sent to its address first;
  - two chore helpers alone keeping windows and draws moving, settling a seat left waiting, and the health check reading on time and late (`helpers-chores.ts`, 107K).
- **Chain-free tests** (`npm test`): the site's timers and English, the chapter pages against the text, the play-only parts, taking turns at the chores, the recap, grid and share card's rules (`app-collect.ts`, 110K), the Mint quote, the reveal line, the share links and the preview (`app-mint-home-share.ts`, 111I), transmuting's rules (`app-transmute.ts`, 116N), unsent proofs kept, picked up and dropped, the work order and the tab check (`app-proofs.ts`, 117), Home, the cores choice and the miner card (`app-118.ts`), asking a wallet, the stale rebuild and the Community slice (`app-120.ts`), the build guards (`app-guards.ts`) and the chore runner's key (`chores-key.ts`), the How it works page's links, and the docs' numbers (the How it works page's too) against the program's constants (104D, 108D).

## 11. Costs at a glance

| | Compute units | SOL |
| --- | --- | --- |
| A ticket | about 420,000 (drillx check) | fee + about 0.0013 rent, refunded |
| Minting an NFT | under 400,000 | about 0.0033 (2026-12-27) in rent and Metaplex's fee |
| A seat's proofs | small (SHA-256 per proof) | fee |
| Closing a window / capturing its roll | about 50,000 / 55,000 | fee |
| Settling | under 200,000 | fee (+ the holder's ZIRAN account once, made by the holder or the NFT's buyer) |
| Burning an NFT | small | fee; the NFT's rent, less one byte's, back to its holder |
