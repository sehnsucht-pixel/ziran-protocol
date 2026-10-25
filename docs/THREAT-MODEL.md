# Ziran Protocol — Threat Model

October 10, 2026; updated 2026-10-25 · dev

*Last updated 2026-10-25.*

The protocol's biggest risks are a takeover of its keepers, capture of its upgrade vote, and bugs in its programs; the defenses against the first and third were built before devnet, and the stricter upgrade lane waits for the mainnet key handover (see Priorities). This document lists who might attack Ziran Protocol and how, what already defends it, what is missing, and what to build. Each proposed fix becomes a numbered decision (28A onward) for the dev.

## Purpose and scope

**In scope:** attacks on the protocol itself, meaning anyone trying to take value out of it, stop it, or change its rules without consent. **Out of scope:** users gaming the rules as written (splitting wallets, timing blessings); the simulator already measures those.

Three jobs, in order of what code can do alone:

- **Monitor:** notice an attack quickly, from somewhere the attacker doesn't control.
- **Protect:** make attacks expensive, and limit the damage of the ones that succeed.
- **Heal:** keep the protocol running through failures, and recover from an exploit with people in the loop.

The last point is a design choice, not a limit to fix: a protocol that could rewrite itself without people would be the easiest thing for an attacker to exploit.

## What already exists

The protocol already watches its own books, pauses on a 2/3 keeper vote, slashes dishonest operators, and at launch has no admin keys. On devnet the deploying wallet still holds the programs' upgrade keys; they are handed to governance at mainnet launch. Each defense has the limits listed beside it.

| Defense | What it does | Its limit |
| --- | --- | --- |
| Watcher (every keeper) | Checks 7 accounting rules: supply never above minted minus burned; minted never above 100M; only ziran-mining can mint; each window minted exactly its reward; pool vaults hold at least their books; pending SOL above its rent floor; burns never below the 10M floor. A rule broken on two checks in a row makes that keeper signal a pause. | Runs inside the keepers, so a keeper majority an attacker controls can stay silent. |
| Emergency pause | 2/3 of the seasoned keepers stop mining, blessing, swaps and protocol deposits. LP withdrawals never stop. Never resumes on its own. After the first 12 months, a pause still in force after 14 days lets anyone start the emergency wind-down; in the first 12 months (39U) it simply lasts until the keepers resume, and the emergency upgrade lane is open meanwhile. | Same 2/3 of keepers. |
| Slashing | A keeper loses its whole stake for vouching twice for one transaction, or for vouching for a fact a challenge proves false (2/3 of the jury; 36A-36I). An indexer loses its stake at its third upheld false report within 56 periods (one strike a window at most, and only for reports about the current window or the two before, 39N/39O); it is paid only for periods in which the keepers reached it. | Only as strong as the stake: 1 SOL a keeper at launch (5 at most). |
| No admin keys at launch; locked genesis record | Economic constants can't be changed by any key; at mainnet every upgrade key goes to governance, and code changes go through a public patch, a governance vote and a timelock. | The upgrade vote is itself the lever (see Attack surfaces). On devnet the dev's deploying wallet still holds all seven upgrade keys (41D) until the handover is rehearsed. |
| Pairing guard | Pairing is refused while a pool's price is more than 5% off its ~30-minute average. | Covers the protocol's own deposits only. |
| Liveness | Permissionless chores, keeper rotation, absent keepers stood down after a day (30B), stall alarm, re-sending transactions until they land (27A), the not-landing watchdog (27B). | Keeps the protocol running; does not stop theft. |
| Fact consensus | A user's transaction counts only when 2/3 of the keepers on duty vote for it, checked against indexers' signed reports. The main end-to-end check plants lies every run and none is confirmed. | Assumes honest keepers are the majority on duty. |
| Program review fixes (2026-10-12/14, 39A-39Y) | Pause, resume and wind-down signal rounds last 1 day (39K); challenges and accusations lapse after 24 hours (39L); opening a window or starting Genesis needs 3 keepers on the duty list (39M); only reports about the current window or the two before can be accused, and a strike counts in the window it is upheld, so 3 strikes take 3 windows (39N/39O); a keeper's record can't be passed twice to undo an unstake, stand-down or slash (39G); an upload is pinned only by its uploader, once, and can't be swapped between vote and install, upgrades may run side by side, a passed change that can't be applied expires after 30 days, and an emergency upgrade installs only while still paused (39Q-39T); the ZIRAN/USDC opening is priced from the 30-minute price log, and an operator's pay can't be forfeited or blocked (39A-39F); indexer marks and AMM fee rounding (39V-39X); devnet takes only the practice exchange's USDC (39Y). | Covers what the review looked at: the six production programs as of 2026-10-12. |

## Attack surfaces

Seven ways in, most dangerous first. Each names what an attacker gains, what defends it today, the gap, and the proposed fix.

### 1. Keeper takeover

- **The attack:** register enough keepers to hold 2/3 of those on duty, then confirm fake facts (minting rewards to the attacker's wallets) while the same majority stays silent instead of pausing.
- **Today:** keepers stake 1 SOL each at launch (0.5 before 31A); rotation picks who is on duty; conflicting reports are slashed.
- **The gap:** the cost of a majority is a few SOL, far below what a majority could take. The watcher shares the attacker's majority. A captured majority still gains at most one hash win per attacker wallet per window, and only a wallet's first 50 confirmed transactions a window count (49A).
- **Fix (revised the same day, decisions 28A-28E):** not a bigger stake - a seat stays cheap (1-5 SOL for a keeper since 31A, 0.5-2.5 for an indexer) so anyone can operate. A takeover is made slow, visible and punishable instead: **seasoning** (a new keeper works 14 days before it can be drawn or count toward a pause; built, 29A-29C, 29E), the **pause counted over seasoned keepers** (built, 28E), **false facts challenged and punished** (28C; programs built, 36A-36I), and independent sentinels outside the keepers (see Monitor). *An earlier line here proposed stake that scales with the value guarded and called it 13H; 13H is the pay split, and the dev decided against pay-to-play.*

### 2. Upgrade capture

- **The attack:** win a governance vote for a malicious code upgrade, which can change anything, including rules the genesis record locks (a new program can simply stop reading it).
- **Today:** a public patch whose exact bytes the proposal pins; 2/3 of weighted votes, a 10% quorum and at least 100 voters; a 2-day timelock. An upload is pinned only by its uploader and can't be changed between vote and install; upgrades can run side by side; a passed change that can't be applied expires after 30 days (39Q-39S). Devnet's programs are verifiable builds (`solana-verify`), their hashes published in `deploy/devnet/build-hashes.txt` and checked against the chain by `deploy/devnet-deploy.sh` (41E). On devnet the deploying wallet still holds the upgrade keys; they are handed to governance at mainnet launch.
- **The gap:** about 100 blessed wallets, roughly 10 SOL, can carry a vote.
- **Fix:** a separate, stricter lane for code upgrades: a much higher quorum and a long timelock (time for holders to read and exit). No numbers yet (59M): it is settled with the devnet handover rehearsal, before the mainnet key handover.

### 3. Program bugs

- **The attack:** a missing check (a wrong account passed in, a missing signer or owner check, a reused account), arithmetic that overflows, or rounding that leaks a little on every call.
- **Today:** about 290 behaviour tests and 165 program unit tests; the AMM's fairness math tested on 20,000 random pools; an independent review of every production program (2026-10-12) whose 27 findings are all fixed (39A-39Y). The two practice-only programs (`ziran-practice-exchange`, and `ziran-outside-dex`, added after the review) were not reviewed; neither goes to mainnet.
- **The gap:** tests show the programs do what they should, not that they refuse everything they shouldn't.
- **Fix:** fuzzing (random and hostile inputs to every instruction; none exists yet); invariant tests; an outside audit before mainnet; a bug bounty at launch.

### 4. The price feed

- **The attack:** feed a stale or wrong SOL/USD price into USDC conversion so the protocol trades at a bad rate.
- **Today:** Pyth's SOL/USD account is read for conversions.
- **The gap:** ~~not yet confirmed that a stale price or a low-confidence reading is refused.~~ *Checked in the program review (2026-10-12): the reading checks its pinned address and owner, the feed, full verification, 60-second freshness, a 1% confidence band and a sane exponent. The review found the pool price, not Pyth, was the weak point at the ZIRAN/USDC opening; fixed by 39A.*
- **Fix:** done - the age and confidence checks (60 seconds, 1%), and a conversion must return at least 99% of Pyth's value. Not built: a bound against the pools' own price (the pools don't price SOL/USDC; the 99% minimum is the guard). Before mainnet: measure how often mainnet's feed updates against the 60-second limit.

### 5. The website and app

- **The attack:** skip the programs and attack what users sign: a hacked site, a tampered dependency, a hijacked domain that serves a page asking users to sign a draining transaction.
- **Today:** the site is public at `devnet.ziranprotocol.org`. Its relay (practice chain and devnet, 51C) checks every transaction against the protocol's own instructions; each signature is confirmed on a sheet that shows what leaves the wallet and what arrives; the page is built from the repo on the dev's machine and sent to Vercel with no Git connection; the domain and DNS are at Cloudflare, the results server is reached through a Cloudflare Tunnel, and the server accepts only the site's own origin (`ZIRAN_SITE_ORIGINS`).
- **The gap:** dependencies aren't pinned or audited; build fingerprints aren't published; two-factor on the hosting and DNS accounts is not yet confirmed.
- **Fix:** pinned dependencies with audits; reproducible app builds whose fingerprint is published; a transaction preview that says in plain words what a signature does; locked hosting and DNS accounts with two-factor; GitHub two-factor and branch protection.

### 6. Liveness griefing

- **The attack:** spam that fills blessing slots, drains the deposit float, or floods operators' nodes, so honest users and keepers can't get through.
- **Today:** blessing slots per window; only a wallet's first 50 confirmed transactions a window count (49A), so one wallet's spam stops costing operators after 50; the deposit float with keepers as backstop - it pays record deposits, window records included (retired after 56 windows, 33A-33B), aims for 3 busiest windows' worth and at least 1 SOL, takes at most half of each pairing, and anyone can give to it from the Keepers page (52G); the stall alarm; transactions re-sent until they land; fewer node calls per operator as the protocol grows (58A-58C; streaming and fewer checkers, 58D/58E, still open).
- **The gap:** the float ran short under ordinary load on the practice chain; an attacker could push it harder on purpose.
- **Fix:** size the float and its top-up from real devnet numbers; make each spam transaction cost more than it denies (fees, deposits); operators on node plans with headroom.

### 7. Operator and owner keys

- **The attack:** steal an operator's signing key, or the dev's own keys and accounts - including the deploying wallet that holds the devnet programs' upgrade keys (one key can upgrade every program until the handover).
- **Today:** signing keys are encrypted systemd credentials, never readable files; stake and pay go to a separate cold owner key.
- **The gap:** development tokens (still to revoke, ARCHITECTURE.md §7); branch protection (not available on a free private repo; set when the repo goes public); cold keys for the devnet operators (not made yet). Done 2026-10-24 (52F): the tower's firewall (19G) and GitHub two-factor.
- **Fix:** hand the upgrade keys to governance (rehearsed at the end of devnet, 41D) and keep them on a hardware wallet or multisig until then; a hardware wallet for owner keys; revoke development tokens at the end of each session.

## Monitor

The key addition is a watcher that keepers don't run: reading the chain is free, so anyone can check the protocol's books without permission.

- **Independent sentinels:** a read-only program anyone can run (the dev, outside volunteers, a cheap separate server). It runs the same 7 watcher rules plus the new ones below and publishes what it sees. It can't pause anything, but a compromised keeper majority can't silence it.
- **A public status page:** every rule, green or red, with the time it was last checked and by how many sentinels.
- **New rules to watch:**
  - any program upgrade, or any change of an authority;
  - treasury and operator-pool outflows above their usual daily range;
  - more facts confirmed in a window than indexers reported transactions;
  - an LP unit's value (the square root of reserve x reserve per unit) going down;
  - a stale price feed;
  - keeper registrations arriving in a burst (the start of a takeover).
- **Alerts:** the same phone channel operators use today, plus the status page, so a warning reaches people who aren't running anything.

## Protect

Two principles: make an attack cost more than it can take, and cap what a successful one can take before people react.

| Protection | What it does | Defends against |
| --- | --- | --- |
| Seasoning (built) | A new keeper works 14 days before it can be drawn for duty, signal a pause or be paid; seats bought today control nothing for two weeks, in plain sight | Keeper takeover |
| False facts challenged (28C; built 2026-10-11/12, 36A-36I, 37A-37H) | Anyone can challenge a confirmed fact with a bond; the seasoned keepers who didn't vouch judge it; at 2/3 the keepers that vouched lose their stake. It deters and punishes; it doesn't undo the fact or its reward (36C, 36E) | Keeper takeover |
| Stricter upgrade lane | Higher quorum and long timelock for code changes only (numbers settled with the devnet handover rehearsal); verifiable builds are already used on devnet (41E) | Upgrade capture |
| Outflow circuit breakers | A daily cap on what can leave the treasury and operator pools; going over pauses that outflow, not the protocol | Program bugs, key theft |
| Price-feed checks (built) | Refuse stale prices and wide confidence bands; each conversion must return 99% of Pyth's value | Price feed |
| Spam priced above its effect | Fees and deposits so filling slots or draining the float costs the spammer more than it denies | Liveness griefing |
| Locked-down build and hosting | Pinned, audited dependencies; published build fingerprints; two-factor everywhere | Website and app |

## Heal

The protocol can heal its own running, but not its own integrity: liveness recovers automatically, while recovery from an exploit needs people.

**Liveness heals itself, and mostly already does:** transactions re-sent until they land, keeper rotation, permissionless chores, the stall alarm, and, after the first year, a pause that expires into the emergency wind-down instead of freezing forever.

**Integrity is restored in three steps:**

1. **Contain, automatically:** the pause and the outflow circuit breakers stop the damage within minutes.
2. **Repair, through people:** investigate, publish a patch, vote, timelock, then signal resume.
3. **Make users whole:** every blessing, fact, payout and trade is on the chain, so losses can be computed exactly. A restitution plan (who is paid back first, from which reserves, decided by whom) is written and published before launch, not improvised during a crisis.

**Rehearse on the practice chain.** The tower can run attacker scenarios against a live protocol: colluding keepers, a lying indexer, a manipulated price, a spam flood, a malicious upgrade proposal. Each drill checks that monitoring sees it, protection limits it, and the written playbook (who is told, who signals pause, how the fix ships) works when followed step by step.

## Priorities and timing

Keeper takeover, the upgrade lane and the program review came first, because each guards against losing everything at once. Devnet was deployed 2026-10-14/15 and again under the Ziran names on 2026-10-24; what was planned "before devnet" and isn't done now waits for the mainnet key handover.

1. **Before the mainnet key handover**
   - [x] Seasoning and the pause counted over seasoned keepers (built 2026-10-10); absent keepers stood down (30B) and stake following responsibility (28D, 31A, 31B), built 2026-10-11; false facts challenged and punished (28C): built 2026-10-11/12 in the lean form of 36A-36I and 37A-37H (the software notices, challenges, judges and slashes by itself).
   - [x] Verifiable builds (devnet, 41E).
   - [x] Program review of the six production programs against the Solana attack list, including the price-feed checks (2026-10-12; all 27 findings fixed, 39A-39Y).
   - [x] The tower's firewall (19G) and GitHub two-factor (2026-10-24, 52F).
   - [ ] The stricter upgrade lane: no numbers yet; settled with the devnet handover rehearsal (59M).
   - [ ] Development tokens revoked.
   - [ ] Branch protection (when the repo goes public).
   - [ ] Every upgrade key handed to governance, rehearsed at the end of devnet (41D); a hardware wallet or multisig for the deploying wallet until then.
2. **Alongside devnet**
   - Independent sentinel and public status page.
   - Outflow circuit breakers.
   - Fuzzing and invariant tests.
   - Float and spam pricing set from devnet numbers.
   - Attack drills on the practice chain and the written incident playbook.
3. **Before mainnet**
   - Outside audit; published restitution plan; locked-down hosting, DNS and build chain.
4. **At launch**
   - Bug bounty.

**Open questions for the dev:**

- [x] How much value should 2/3 of keepers have to put at risk? *Answered 2026-10-10 (28A): none beyond the capped stake; security comes from seasoning, challenge and punishment, not from the size of the stake.*
- [ ] For code upgrades: what quorum and how long a timelock? (Ordinary settings keep today's rules.) *2026-10-25 (59M): no numbers now; settled with the devnet handover rehearsal, before the mainnet key handover.*
- [ ] Should anyone besides keepers be able to signal a pause (for example, sentinels with stake), or does the pause stay with keepers only?
- [ ] Who pays for the outside audit and the bug bounty, and from which reserve?
- [ ] Restitution order after an exploit: users first, then liquidity providers, then operators?
