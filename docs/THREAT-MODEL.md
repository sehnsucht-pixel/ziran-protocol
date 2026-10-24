# Ziran Protocol — Threat Model

October 10, 2026 · dev

The protocol's biggest risks are a takeover of its keepers, capture of its upgrade vote, and bugs in its programs; three fixes should be settled before devnet. This document lists who might attack Ziran Protocol and how, what already defends it, what is missing, and what to build. Each proposed fix becomes a numbered decision (28A onward) for the dev.

## Purpose and scope

**In scope:** attacks on the protocol itself, meaning anyone trying to take value out of it, stop it, or change its rules without consent. **Out of scope:** users gaming the rules as written (splitting wallets, timing blessings); the simulator already measures those.

Three jobs, in order of what code can do alone:

- **Monitor:** notice an attack quickly, from somewhere the attacker doesn't control.
- **Protect:** make attacks expensive, and limit the damage of the ones that succeed.
- **Heal:** keep the protocol running through failures, and recover from an exploit with people in the loop.

The last point is a design choice, not a limit to fix: a protocol that could rewrite itself without people would be the easiest thing for an attacker to exploit.

## What already exists

The protocol already watches its own books, pauses on a 2/3 keeper vote, slashes dishonest operators, and has no admin keys. Each defense has the limits listed beside it.

| Defense | What it does | Its limit |
| --- | --- | --- |
| Watcher (every keeper) | Checks 7 accounting rules: supply never above minted minus burned; minted never above 100M; only ziran-mining can mint; each window minted exactly its reward; pool vaults hold at least their books; pending SOL above its rent floor; burns never below the 10M floor. A rule broken on two checks in a row makes that keeper signal a pause. | Runs inside the keepers, so a keeper majority an attacker controls can stay silent. |
| Emergency pause | 2/3 of the seasoned keepers stop mining, blessing, swaps and protocol deposits. LP withdrawals never stop. Never resumes on its own; an expired pause (14 days) lets anyone start the emergency wind-down. | Same 2/3 of keepers. |
| Slashing | A keeper's stake is slashed for signing conflicting reports; an indexer's after 3 false reports (strikes). | Only as strong as the stake: 1 SOL a keeper at launch (5 at most). |
| No admin keys; locked genesis record | Economic constants can't be changed by any key; code changes go through a public patch, a governance vote and a timelock. | The upgrade vote is itself the lever (see Attack surfaces). |
| Pairing guard | Pairing is refused while a pool's price is more than 5% off its ~30-minute average. | Covers the protocol's own deposits only. |
| Liveness | Permissionless chores, keeper rotation, absent keepers stood down after a day (30B), stall alarm, re-sending transactions until they land (27A), the not-landing watchdog (27B). | Keeps the protocol running; does not stop theft. |
| Fact consensus | A user's transaction counts only when 2/3 of the keepers on duty vote for it, checked against indexers' signed reports. The main check confirms 0 of 308 planted lies. | Assumes honest keepers are the majority on duty. |

## Attack surfaces

Seven ways in, most dangerous first. Each names what an attacker gains, what defends it today, the gap, and the proposed fix.

### 1. Keeper takeover

- **The attack:** register enough keepers to hold 2/3 of those on duty, then confirm fake facts (minting rewards to the attacker's wallets) while the same majority stays silent instead of pausing.
- **Today:** keepers stake 1 SOL each at launch (0.5 before 31A); rotation picks who is on duty; conflicting reports are slashed.
- **The gap:** the cost of a majority is a few SOL, far below what a majority could take. The watcher shares the attacker's majority.
- **Fix (revised the same day, decisions 28A-28E):** not a bigger stake - a seat stays cheap (1-5 SOL for a keeper since 31A, 0.5-2.5 for an indexer) so anyone can operate. A takeover is made slow, visible and punishable instead: **seasoning** (a new keeper works 14 days before it can be drawn or count toward a pause; built, 29A-29C, 29E), the **pause counted over seasoned keepers** (built, 28E), **false facts challenged and punished** (28C; programs built, 36A-36I), and independent sentinels outside the keepers (see Monitor). *An earlier line here proposed stake that scales with the value guarded and called it 13H; 13H is the pay split, and the dev decided against pay-to-play.*

### 2. Upgrade capture

- **The attack:** win a governance vote for a malicious code upgrade, which can change anything, including rules the genesis record locks (a new program can simply stop reading it).
- **Today:** a public patch, a vote and a timelock; no admin keys.
- **The gap:** about 100 blessed wallets, roughly 10 SOL, can carry a vote. Nobody can easily confirm the deployed code is the code voted on.
- **Fix:** a separate, stricter lane for code upgrades: a much higher quorum, a long timelock (time for holders to read and exit), and verifiable builds that anyone can rebuild and compare to what is deployed.

### 3. Program bugs

- **The attack:** a missing check (a wrong account passed in, a missing signer or owner check, a reused account), arithmetic that overflows, or rounding that leaks a little on every call.
- **Today:** 196 tests of behaviour; the AMM's fairness math tested on 20,000 random pools.
- **The gap:** tests show the programs do what they should, not that they refuse everything they shouldn't.
- **Fix:** a review of each of the 7 programs against the known Solana attack list; fuzzing (random and hostile inputs to every instruction); invariant tests; an outside audit before mainnet; a bug bounty at launch.

### 4. The price feed

- **The attack:** feed a stale or wrong SOL/USD price into USDC conversion so the protocol trades at a bad rate.
- **Today:** Pyth's SOL/USD account is read for conversions.
- **The gap:** ~~not yet confirmed that a stale price or a low-confidence reading is refused.~~ *Checked in the program review (2026-10-12): the reading checks its pinned address and owner, the feed, full verification, 60-second freshness, a 1% confidence band and a sane exponent. The review found the pool price, not Pyth, was the weak point at the ZIRAN/USDC opening; fixed by 39A.*
- **Fix:** refuse prices older than a set age and readings whose confidence band is too wide; a bound on how far one conversion's price can stray from the pools' own.

### 5. The website and app

- **The attack:** skip the programs and attack what users sign: a hacked site, a tampered dependency, a hijacked domain that serves a page asking users to sign a draining transaction.
- **Today:** the practice chain's relay checks every transaction against the protocol's own instructions; the app is built from the repo.
- **The gap:** nothing yet protects the hosting, the domain or the build chain.
- **Fix:** pinned dependencies with audits; reproducible app builds whose fingerprint is published; a transaction preview that says in plain words what a signature does; locked hosting and DNS accounts with two-factor; GitHub two-factor and branch protection.

### 6. Liveness griefing

- **The attack:** spam that fills blessing slots, drains the deposit float, or floods operators' nodes, so honest users and keepers can't get through.
- **Today:** blessing slots per window; the deposit float with keepers as backstop; the stall alarm; transactions re-sent until they land.
- **The gap:** the float ran short under ordinary load on the practice chain; an attacker could push it harder on purpose.
- **Fix:** size the float and its top-up from real devnet numbers; make each spam transaction cost more than it denies (fees, deposits); operators on node plans with headroom.

### 7. Operator and owner keys

- **The attack:** steal an operator's signing key, or the dev's own keys and accounts.
- **Today:** signing keys are encrypted systemd credentials, never readable files; stake and pay go to a separate cold owner key.
- **The gap:** the GitHub token used in development; the tower's firewall (19G) is still open.
- **Fix:** close 19G before devnet; a hardware wallet for owner keys; revoke development tokens at the end of each session; a multisig for any authority that remains before the handover.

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
| Stricter upgrade lane | Higher quorum, long timelock, verifiable builds for code changes only | Upgrade capture |
| Outflow circuit breakers | A daily cap on what can leave the treasury and operator pools; going over pauses that outflow, not the protocol | Program bugs, key theft |
| Price-feed checks | Refuse stale prices and wide confidence bands; bound each conversion to the pools' own price | Price feed |
| Spam priced above its effect | Fees and deposits so filling slots or draining the float costs the spammer more than it denies | Liveness griefing |
| Locked-down build and hosting | Pinned, audited dependencies; published build fingerprints; two-factor everywhere | Website and app |

## Heal

The protocol can heal its own running, but not its own integrity: liveness recovers automatically, while recovery from an exploit needs people.

**Liveness heals itself, and mostly already does:** transactions re-sent until they land, keeper rotation, permissionless chores, the stall alarm, and a pause that expires into the emergency wind-down instead of freezing forever.

**Integrity is restored in three steps:**

1. **Contain, automatically:** the pause and the outflow circuit breakers stop the damage within minutes.
2. **Repair, through people:** investigate, publish a patch, vote, timelock, then signal resume.
3. **Make users whole:** every blessing, fact, payout and trade is on the chain, so losses can be computed exactly. A restitution plan (who is paid back first, from which reserves, decided by whom) is written and published before launch, not improvised during a crisis.

**Rehearse on the practice chain.** The tower can run attacker scenarios against a live protocol: colluding keepers, a lying indexer, a manipulated price, a spam flood, a malicious upgrade proposal. Each drill checks that monitoring sees it, protection limits it, and the written playbook (who is told, who signals pause, how the fix ships) works when followed step by step.

## Priorities and timing

Keeper stake, the upgrade lane and the program review come first, because each guards against losing everything at once.

1. **Before devnet**
   - Seasoning and the pause counted over seasoned keepers (built 2026-10-10); absent keepers stood down (30B) and stake following responsibility (28D, 31A, 31B), built 2026-10-11; false facts challenged and punished (28C): built 2026-10-11/12 in the lean form of 36A-36I and 37A-37H (the software notices, challenges, judges and slashes by itself).
   - The stricter upgrade lane and verifiable builds.
   - Program review of all 7 programs against the Solana attack list, including the price-feed checks.
   - The tower's firewall (19G); development tokens revoked; GitHub two-factor and branch protection.
2. **Alongside devnet**
   - Independent sentinel and public status page.
   - Outflow circuit breakers.
   - Fuzzing and invariant tests.
   - Float and spam pricing set from devnet numbers.
   - Attack drills on the practice chain and the written incident playbook.
3. **Before mainnet**
   - Outside audit; published restitution plan; locked-down hosting, DNS and build chain; hardware wallet and multisig for any remaining authority.
4. **At launch**
   - Bug bounty.

**Open questions for the dev:**

- [x] How much value should 2/3 of keepers have to put at risk? *Answered 2026-10-10 (28A): none beyond the capped stake; security comes from seasoning, challenge and punishment, not from the size of the stake.*
- [ ] For code upgrades: what quorum and how long a timelock? (Ordinary settings keep today's rules.)
- [ ] Should anyone besides keepers be able to signal a pause (for example, sentinels with stake), or does the pause stay with keepers only?
- [ ] Who pays for the outside audit and the bug bounty, and from which reserve?
- [ ] Restitution order after an exploit: users first, then liquidity providers, then operators?
