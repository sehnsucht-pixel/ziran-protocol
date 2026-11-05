# Ziran Protocol
## Technical Architecture v2

> "The Tao is like a well: used but never used up.
> It is like the eternal void: filled with infinite possibilities."

**Last updated:** 2026-10-31

---

## About this document

This document describes Ziran Protocol as it is built: the on-chain programs, the accounts they keep, how a mining window runs from opening to payout, how operators are paid, how governance and upgrades work, how the protocol ends if it is ever wound down, and the off-chain software (daemons, the site, the operator kit) that keeps it running.

Every name and number here is taken from the code. Where something is not decided yet, it says so.

> **Note (2026-10-31): one vote per wallet per window (66).** Sections 2 and 3 below describe confirming attempts one transaction at a time - a `MiningFact` per transaction, voted on, resolved and closed. That is now the older way. From a set window onward (`start_tallies`, signed by the upgrade key; older windows finish the old way), a window is confirmed one wallet at a time: indexers sign each wallet's list of attempts (`ZIRAN indexer tally v1`) and keep it 7 days; after the window closes, keepers check each list (the wallet's own list from their node, 3 of its transactions opened at random, and the first-50 rule) and vote on a `WalletTally` record - attempts, a Merkle root of the counted (signature, slot) entries, the first and last slots - which at 2/3 of the committee confirms the wallet's attempts into its payout record. After the roll, anyone proves a winning entry against the root (`prove_wins`); the window is finalized a proof time after the roll (`PROOF_GRACE_SLOTS`, longer when many wallets are blessed - 72B), and a winner nobody proved by then isn't counted. Its reporting deadline grows with the wallets blessed at close, up to 2 hours (72A). Maturation is read as of the window's close. Challenges (`challenge_tally`, one entry or the whole list) and indexer accusations (`accuse_indexer_tally`) work as for facts. The decisions are 66A-66H and 67A-72I in `ARCHITECTURE.md`; this document will be rewritten around them once the practice chain has run on it.

For more detail:

- `ARCHITECTURE.md` - every design decision, dated, with the reasoning, and what each build step delivered. If this document and `ARCHITECTURE.md` disagree, `ARCHITECTURE.md` wins and this document has a bug.
- `daemons/README.md` - the keeper, indexer, watcher and site in more depth.
- `deploy/README.md` - installing and running on a machine, the operator download, phone alerts, operators on another machine.
- `sim/README.md` - the simulator used for long practice runs.

Earlier versions of this document carried Python code from the legacy simulation. That code is not the protocol; a short note on it is at the end (Legacy Reference).

### Status

The programs, daemons, site and operator kit are built and tested on a local practice chain. Since 2026-10-24 the six protocol programs and the practice exchange run on Solana devnet (a `devnet` build: production timing, the practice exchange's stand-in USDC; addresses in section 2), and the public devnet site is at https://devnet.ziranprotocol.org (section 12.3). Nothing is on mainnet yet. On devnet the deploying wallet still holds the programs' upgrade keys; they are handed to governance at mainnet launch (section 8.3). Before mainnet come a real Jupiter route for the USDC conversion (not built), mainnet-copy tests of Jupiter and Pyth, and an outside security audit.

---

## Table of Contents

1. [System Overview](#1-system-overview)
2. [The Programs](#2-the-programs)
3. [Mining: What Counts and How Outcomes Are Decided](#3-mining-what-counts-and-how-outcomes-are-decided)
4. [The Window Lifecycle and Settlement](#4-the-window-lifecycle-and-settlement)
5. [Rewards and Maturation](#5-rewards-and-maturation)
6. [Treasury, Pairing and the AMM](#6-treasury-pairing-and-the-amm)
7. [Operators: Stake, Duty, Pay and Penalties](#7-operators-stake-duty-pay-and-penalties)
8. [Governance and Upgrades](#8-governance-and-upgrades)
9. [Protocol Phases and the Eternal Journey](#9-protocol-phases-and-the-eternal-journey)
10. [Safety: Watcher, Pause and Alerts](#10-safety-watcher-pause-and-alerts)
11. [Wind-Down and the Terminal State](#11-wind-down-and-the-terminal-state)
12. [Off-Chain Software](#12-off-chain-software)
13. [Running an Operator](#13-running-an-operator)
14. [Practice-Only Parts](#14-practice-only-parts)
15. [Open Questions](#15-open-questions)
16. [Key Formulas](#16-key-formulas)
17. [Legacy Reference](#17-legacy-reference)

---

## 1. System Overview

Ziran Protocol reveals the Tao Te Ching (Wang Bi edition: 81 chapters, 5,288 characters) one character per 3-hour mining window. Mining is passive: any ordinary successful Solana transaction paid for by a blessed wallet is a mining attempt. Nobody calls a "mine" instruction.

Three kinds of participant:

- **Blessed wallets.** A wallet gives a one-time blessing gift of 0.1 SOL and from then on mines just by using Solana.
- **Indexers.** Staked operators that watch blessed wallets' transactions and report them, signed.
- **Keepers.** Staked operators that check every report against the chain themselves, vote it in (2/3 of the keepers on duty), run the window clock, and crank settlement, payouts and every other chore.

Neither keepers nor indexers decide who wins. They only establish facts ("wallet W sent transaction S, which landed at slot N"). The program computes each outcome itself from block hashes that did not exist when anyone signed.

### Core constants (from the code)

| Constant | Value | Where |
|---|---|---|
| Total supply | 100,000,000 ZIRAN, 9 decimals | `ziran-mining` `constants.rs` |
| Characters / chapters | 5,288 / 81 | `constants.rs` |
| Reward per character | 12,500,000 / 661 = 18,910.741301059 ZIRAN, flat | `REWARD_NUMERATOR` / `REWARD_DENOMINATOR` |
| Blessing gift | 0.1 SOL (100,000,000 lamports), once per wallet | `BLESSING_COST_LAMPORTS` |
| Blessed wallets, lifetime cap | 215,859 | `MAX_BLESSED_WALLETS` |
| Mining odds | 1 in 16 per counted transaction | `MINING_ODDS_DENOMINATOR` |
| Attempts that count | a wallet's first 50 transactions per window (by slot order); fixed, not governable | `MAX_ATTEMPTS_PER_WINDOW` |
| Window | 3 hours | `WINDOW_DURATION_SECS` |
| Meditation between chapters | 12 hours | `MEDITATION_DURATION_SECS` |
| Genesis countdown | 8 windows (24 hours) | `GENESIS_COUNTDOWN_SECS` |
| Reporting deadline | 4,500 slots (about 30 minutes) after a window closes | `FACT_REPORTING_GRACE_SLOTS` |
| Outcome roll | 32 produced block hashes after the deadline | `OUTCOME_ROLL_SLOTS` |
| Burn floor | 10,000,000 ZIRAN | `BURN_FLOOR_UNITS` |
| AMM swap fee | 0.30% default, governable 0.10%-0.50% | `ziran-amm` `math.rs` |

These economic constants are also written once, at launch, into a permanent **genesis record** (section 8), with a SHA-256 of the full text and of the per-character hex table.

---

## 2. The Programs

The repository holds eight Anchor programs (Rust). Six make up the protocol. Two exist only for practice: `ziran-practice-exchange` (practice chains and devnet) and `ziran-outside-dex` (practice chains only), both in section 14.

**Program addresses** (devnet, the 2026-10-24 deploy; the same as each program's `declare_id!`, `Anchor.toml` and `deploy/devnet/deployment.json`):

| Program | Address | Where |
|---|---|---|
| `ziran-mining` | `Fve1ehBmJbPb3gYt14n7KwrFUPXv8q5oxwf5zr59ZZtE` | devnet |
| `ziran-keeper` | `6F5D9eJAt1vRCxEwKUoby9YmXjzWztfqAsP9CPeUZwCY` | devnet |
| `ziran-indexer` | `BjkRYNzoRsG1sp6tiS9zSjHrQJzQTHcYBWzLDjX31xLE` | devnet |
| `ziran-treasury` | `6fSWMNx5js8J21BHLycRGEtTsazUAd7VvJn6YLXiVXWK` | devnet |
| `ziran-amm` | `E1s8vvjPCaxbEUc4jfY2PsnS9cnyGvW97aRQFYqbVkHB` | devnet |
| `ziran-governance` | `6h75Ljftre2Sg7PRmvFF38g5KVoQye1HjrLScQHBGkxt` | devnet |
| `ziran-practice-exchange` | `BGBgwJ918ZVbkt9RyPoXzA3AqS3fLK81DBrBD4TEWQJD` | devnet (never mainnet) |
| `ziran-outside-dex` | `EeiWD2eM9LPEdj8yQM5odAeDhGp9fBTzPwAARdCPnKVo` | practice chains only, not on devnet |

A fresh deploy can change these. Mainnet addresses come at launch.

No program has an admin key. Every instruction is signed by the participant it concerns, or by another program's PDA (a program-derived address only that program can sign for), or is open to anyone ("permissionless"), with the program checking that the moment is right.

### 2.1 `ziran-mining` - windows, facts, outcomes, rewards, the mint

The heart of the protocol. It owns the ZIRAN mint.

| Purpose | Instructions |
|---|---|
| Setup | `initialize` (creates the ZIRAN mint and the treasury's ZIRAN waiting room), `record_genesis` (once; the permanent genesis record), `write_token_metadata` (once, anyone; ZIRAN's name, ticker and logo link, then locked for good; devnet and mainnet builds only) |
| Wallets | `bless_wallet`, `accelerate` |
| The clock | `start_genesis`, `open_window`, `draw_rotation`, `close_window` |
| Facts and outcomes | `submit_facts` (batched votes), `capture_outcome_roll`, `resolve_outcomes` (batched), `close_facts` (batched) |
| Old windows | `retire_window` (anyone): closes a window's record 56 windows after it settles and returns its deposit |
| Settlement | `finalize_window`, `draw_lottery`, `distribute_reward` |
| Keeper work counting | `open_keeper_work`, `close_keeper_work` |
| Indexer accountability | `mark_indexers`, `accuse_indexer`, `vote_accusation`, `close_accusation` |
| Safety | `signal_pause`, `signal_resume`, `slash_double_report` |
| False facts | `challenge_fact` (anyone, with a bond), `vote_challenge` (seasoned keepers that didn't vouch), `slash_false_voucher` (anyone, once upheld), `close_challenge`, `close_jury_vote` |
| Wind-down | `wind_down_by_governance`, `signal_wind_down`, `wind_down_expired_pause`, `retire_mint_authority` |
| Governed setting | `set_rotation_size` |
| Test builds only | `test_fast_forward`, `test_end_first_year` (always refused in a production build) |

Key accounts (PDA seeds):

| Account | Seeds | Holds |
|---|---|---|
| `ProtocolConfig` | `[b"config"]` | phase, counters, pause and wind-down state, rotation size |
| ZIRAN mint | `[b"ziran_mint"]` | classic SPL Token, no freeze authority; mint authority `[b"mint_authority"]` |
| `BlessingRecord` | `[b"blessing", wallet]` | blessing slot and time, accelerations, last mined |
| `MiningWindow` | `[b"window", index]` | timing, rotation, tallies, the outcome roll |
| `MiningFact` | `[b"fact", index, sha256(signature, wallet, landing slot)]` | one reported version of a transaction, its votes and outcome; another version sits at another address (39I) |
| `Participation` | `[b"participation", index, wallet]` | a wallet's attempts, win flag and maturation in one window |
| `KeeperWork` | `[b"work", keeper]` | a keeper's counted transactions, this payout day and the last (the chores it does in other programs are counted in `ziran-treasury`'s `ChoreTally`, `[b"chores", keeper]`) |
| Accusation | `[b"accusation", indexer, sha256(report)]` | an open accusation against an indexer |
| `Challenge` | `[b"challenge", fact record]` | a confirmed fact challenged as false: what it said, who vouched, the jury's count, the challenger's bond |
| `JuryVote` | `[b"jury_vote", challenge, keeper]` | one juror's vote (what stops a second) |
| Pause / wind-down signals | `[b"pause_signal", keeper]`, `[b"wind_down_signal", ...]` | one signal per keeper per round |
| Genesis record | `[b"genesis"]` | the fixed economics; written once, never changed |

`ziran-mining` signs into other programs through three PDAs: `[b"treasury_notifier"]` (notices to the treasury, deposit-float reimbursements), `[b"slasher"]` (slashing a keeper, striking an indexer) and `[b"amm_pauser"]` (passing the pause on to the AMM).

### 2.2 `ziran-keeper` and `ziran-indexer` - operator registries

Each holds a registry (active count, total staked, required stake) and one operator record per operator at `[b"operator", signing_key]`. The record holds the stake itself and is owned by the program, so no person can move it.

| Purpose | `ziran-keeper` | `ziran-indexer` |
|---|---|---|
| Setup | `initialize_registry` | `initialize_registry` |
| Joining and leaving | `register`, `add_stake`, `begin_unstake`, `withdraw`, `set_withdraw_authority` | the same |
| Seasoning | `season` (anyone), `mark_genesis_started` (`ziran-mining` only) | - |
| Absence | `stand_down`, `return_to_duty` (anyone) | - |
| Presence | `heartbeat` | `heartbeat` |
| Stake requirement | `set_required_stake` (treasury only), `check_stake` (anyone) | the same |
| Address | - | `set_endpoint` (its own web address, up to 128 characters) |
| Accountability | `slash` (`ziran-mining` only) | `mark_reached`, `strike` (`ziran-mining` only) |

`ziran-keeper` also keeps the `KeeperList` (`[b"keeper_list"]`), the **duty list**: up to 1,000 seasoned keepers, from which each window's rotation is drawn.

**Seasoning.** A keeper registered before Genesis starts is a founding keeper and is on the duty list from the first day. A keeper that registers afterwards is active but off the list. `season` puts it on once 14 days have passed since it registered and its uptime over the last 7 days is at 90%; anyone can send it, and a keeper's software sends it for itself. Until then the keeper is not drawn for duty, can't signal a pause or a wind-down, doesn't mark indexers, and isn't paid. A keeper that leaves and registers again starts its 14 days over. **Absence.** A keeper on the duty list whose last heartbeat is more than 8 periods back can be taken off it by anyone (`stand_down`), unless that would leave fewer than 3 on the list. It stays active and keeps its stake. Once its heartbeat for the period under way is on the chain, anyone can put it back (`return_to_duty`); its software does both in one transaction. Nothing fills in for seasoned keepers that are missing: if too few are running for 2/3 of those on duty to agree, the protocol waits.

The purpose of seasoning: a seat is cheap (a keeper's stake never exceeds 5 SOL), so what makes a takeover hard is that it has to be prepared in the open, two weeks ahead.

Every operator registers with two keys. The **signing key** is held by its daemon and does the daily work. The **cold key** (the "withdraw authority", the owner's wallet) is the only key that can start an unstake, withdraw the stake, receive pay or name a new cold key. A stolen signing key cannot take any money.

### 2.3 `ziran-treasury` - reserves, pairing, operator pay, the sunset

Holds everything the protocol owns that isn't in a pool. Its authority PDA `[b"authority"]` owns all of its token accounts; no instruction lets a person move them.

| Purpose | Instructions |
|---|---|
| Setup | `initialize`, `initialize_operator_pools`, `initialize_pairing_accounts`, `initialize_deposit_float`, `initialize_burn_vault` |
| Notices from `ziran-mining` | `record_settlement`, `record_eternal_journey`, `record_chapter_end`, `record_wind_down` |
| Pairing | `pair_liquidity`, `begin_usdc_conversion` + `finish_usdc_conversion`, `pair_usdc_liquidity`, `observe_price` |
| Deposit float | `reimburse_deposit`, `record_float_shortfall` (both `ziran-mining` only) |
| Operator pay | `open_payout_day`, `roll_call`, `pay_operator`, `close_payout_day` |
| Keeper chore counting | `open_chore_tally`, `count_chore`, `close_chore_tally` |
| Stake and settings | `refresh_stake_requirements`, `set_governed_param` (governance only) |
| Eternal Journey | `tell_amm_eternal` (anyone, once), `route_eternal_ziran`, `burn_chapter` |
| Sunset | `withdraw_protocol_lp`, `sweep`, `open_claims`, `burn_to_claim` |

Key accounts:

| Account | Seeds | What it is |
|---|---|---|
| `Treasury` | `[b"treasury"]` | the record of all the below, and the governed operator settings |
| Pending SOL | `[b"pending_sol"]` | blessing and acceleration gifts, slashed stake, forfeited bonds, waiting to be paired |
| ZIRAN waiting room | `[b"treasury_ziran"]` | ZIRAN minted to the protocol, waiting to be paired |
| SOL reserve / USDC reserve | `[b"sol_reserve"]` / `[b"usdc_reserve"]` | the backing; SOL is held as wrapped SOL |
| Pairing and USDC queue | `[b"pairing_sol"]`, `[b"usdc_queue_sol"]`, `[b"usdc_queue_ziran"]`, `[b"usdc_queue_usdc"]` | the 40% on its way to the ZIRAN/USDC pool |
| Keeper pool / indexer pool | `[b"keeper_pool", ...]` / `[b"indexer_pool", ...]` | operator pay, one account each for SOL, USDC and ZIRAN; fees fill only the SOL and USDC accounts |
| Deposit float and its book | `[b"deposit_float"]`, `[b"float_book"]` | fronts the rent of keepers' records (section 6.5) |
| Price log | `[b"price_log", ...]` | recent pool prices for the pairing guard |
| Burn vault | `[b"burn_vault"]` | ZIRAN carved out of the pools' fees, waiting for a chapter burn (Eternal Journey) |

### 2.4 `ziran-amm` - the two pools

Two independent constant-product pools, ZIRAN/SOL and ZIRAN/USDC, at `[b"pool", quote_mint]`. A trader picks the pool; arbitrage keeps the two prices in line. The protocol never rewrites reserves.

| Purpose | Instructions |
|---|---|
| Setup | `initialize`, `create_pool` |
| Trading and liquidity | `swap`, `add_liquidity`, `remove_liquidity` |
| Protocol liquidity | `add_protocol_liquidity`, `withdraw_protocol_liquidity` (treasury authority only) |
| Fees | `collect_protocol_fees` (anyone) |
| Settings and pause | `set_fee` (governance only), `set_paused` (`ziran-mining`'s pauser only), `set_eternal_journey` (treasury authority only, once) |
| Read-only | `quote_backing` |

Each pool owns its ZIRAN and quote vaults (`[b"ziran_vault"]`, `[b"quote_vault"]`), its LP mint (`[b"lp_mint"]`, 9 decimals) and the protocol's LP account (`[b"protocol_lp"]`). The protocol's first deposit opens a pool and sets its starting price; 1,000 LP units are locked forever at that first deposit. Every swap and withdrawal takes a minimum-out; there is no cap on trade size. Each pool keeps a running price-times-seconds total, so a time-weighted price can be read over any stretch of time.

### 2.5 `ziran-governance` - proposals, votes, upgrades

| Purpose | Instructions |
|---|---|
| Setup | `initialize` |
| Proposals | `create_proposal`, `cast_vote`, `finalize_proposal`, `execute_proposal`, `expire_proposal`, `close_vote` |

Accounts: config `[b"governance"]`, proposal `[b"proposal", ...]`, a proposer marker `[b"proposer", ...]` (one open proposal per wallet), a vote receipt `[b"vote", ...]` per wallet per proposal. Governance signs as `[b"governance_authority"]`. That is the only key each program's setters accept, and, after the launch handover, the upgrade authority of all six programs. (On devnet the deploying wallet still holds the upgrade keys; section 8.3.)

### 2.6 `ziran-practice-exchange` - practice chains and devnet only

Three instructions: `initialize`, `swap`, `buy`. It is the only mint of a stand-in USDC and sells it for SOL at Pyth's price less 0.30%. It is never used on mainnet and is not part of governance's upgrade set. See section 14.

---

## 3. Mining: What Counts and How Outcomes Are Decided

### 3.1 What counts as a mining attempt

A transaction counts for a window if all of these hold:

- it succeeded;
- the blessed wallet paid its fee (a transaction the wallet only co-signed does not count; one transaction counts for at most one wallet);
- it landed strictly after the slot the window opened in and strictly before the slot it closed in;
- the wallet was blessed in an earlier slot than the transaction;
- it is among the wallet's first 50 such transactions in the window, in slot order. After 50, keepers stop voting on that wallet's facts for the window, and `submit_facts` skips any that arrive. Only confirmed facts use up a place, so a false report can't use up someone's places. At 1 in 16, 50 transactions give about a 96% chance of a hash win.

The indexer filters by these rules, every keeper checks them again on the chain before voting, and the program checks the blessing and the window slots itself.

### 3.2 Reporting and consensus

Indexers watch each blessed wallet's own transactions (nothing else on the chain) and serve candidate facts, signed, to keepers over HTTP. Each keeper fetches every active indexer's reports, verifies each claim against the chain through its own node, and votes only for claims that pass.

A fact is confirmed when 2/3 of the keepers on duty for it have voted. Votes travel in batches: one transaction carries up to 4 first reports or 7 agreeing votes. The first keeper to report a transaction sends its details; later keepers vote "this record is right as written", after checking the record matches what they saw.

Votes are accepted until the **reporting deadline**: 4,500 slots (about 30 minutes) after the window closes. In a window counted one wallet at a time it grows with the wallets blessed when the window closes - 1 slot (about 0.4 s) per blessed wallet, at most 18,000 slots (2 hours, reached at 13,500 wallets) - and is kept in the window's record (`reporting_deadline_slot`, decisions 72A-72D); the time to prove wins after the roll grows by a quarter as much, at most 45 minutes. After it, no vote of any kind is accepted, so every fact is fixed before any block of the outcome roll exists.

### 3.3 The outcome roll (anti-grinding)

If the outcome depended only on the transaction's signature, a wallet could sign many candidate transactions offline, check which would win, and send only that one. So the outcome also depends on block hashes that do not exist at signing time:

```
roll         = SHA256(hashes of the first 32 produced slots after the reporting deadline)
outcome_hash = SHA256(tx_signature_bytes ‖ roll)
your_guess   = last hex nibble of outcome_hash        # 0-f
win          = your_guess == expected_hex(character)  # exactly 1 in 16
```

- The roll's position is fixed by `close_window` (`roll_target_slot` = close slot + 4,500 + 1), so nobody chooses the moment.
- `capture_outcome_roll` (anyone) hashes the 32 slots in order, skipping slots nobody produced, and stores the roll on the window. If nobody captures it before Solana's `SlotHashes` history forgets those slots (512 blocks, about 3.4 minutes), it re-arms at the next slot.
- `resolve_outcomes` (anyone) then computes each confirmed fact's outcome. The signature and roll are hashed as raw bytes.

**What this does and does not protect against.** Nobody can know the roll when signing, so offline grinding does not work. Mixing 32 slots (about 8 block producers) means no single earlier producer decides it. The producer of the last slots still sees the earlier hashes and could try to steer the roll by choosing what to include or skipping its slots. It cannot choose to be that producer: the position is fixed and Solana publishes its schedule about two days ahead. No on-chain design without an outside randomness service removes this completely.

**The expected hex.** Each of the 5,288 character positions has an expected nibble, from `data/chapters.json`'s `hex_mappings`, held in the program as a generated table (`character_hex_table.rs`) that a test keeps equal to `chapters.json`.

**Cost of this design.** People learn whether they won after the window's reporting deadline, not right after their transaction.

---

## 4. The Window Lifecycle and Settlement

Window *i* mines character *i*. All timings use Solana's on-chain clock.

### 4.1 Opening and closing

1. **`start_genesis`** - sent by a keeper, once. The program requires at least 3 keepers on the duty list (before Genesis, every registered keeper is a founding keeper on it) and at least 1 active indexer. Keeper software also waits until an indexer has answered it with signed reports in the last 30 seconds, so Genesis never starts with nobody able to read the chain. The 24-hour countdown then runs.
2. **`open_window`** - needs at least 3 keepers on the duty list (a keeper still seasoning doesn't count). Sent by the previous window's keepers on duty (any active keeper for window 0). It copies the previous window's keepers on duty into the new window, so somebody is always on duty, and sets the rotation draw 32 slots ahead.
3. **`draw_rotation`** (anyone) - picks up to 7 distinct keepers (the rotation size, governable 3-11) from the duty list (seasoned keepers only) using a slot hash that did not exist when the window opened. It draws only from the list as it stood when the window opened: if a keeper has joined, left or been stood down since, the draw waits about 32 more slots and uses the list as it is then (39G), so nobody can change the list after seeing the hash. With fewer seasoned keepers, all serve. Each fact is judged by the group on duty when its first vote arrived.
4. Blessings are open during the window, up to `82 − chapter` new wallets per window. Slots not used are gone.
5. **`close_window`** - by the keepers on duty, after 3 hours. It reveals the character, fixes the roll position, and if this was a chapter's last character, starts the 12-hour meditation (no mining, no blessing) before the next window may open.

If the keepers on duty fail to open or close a window, any active keeper may do it once it is **30 minutes overdue**. Below 3 keepers on the duty list no new window opens; windows already open still close, settle and pay. A keeper can always leave, even if that stops mining until another joins.

### 4.2 Settlement, in order

Settlement runs after close and never blocks the next window.

1. Votes accepted until the reporting deadline (about 30 minutes; up to 2 hours in a tally window with many wallets blessed).
2. `capture_outcome_roll` once 32 blocks after the deadline exist.
3. `resolve_outcomes` for every confirmed fact.
4. `finalize_window` (a keeper) - only after the deadline and only when every confirmed fact is resolved. It locks the reward pools and mints the treasury's 10%.
5. `draw_lottery` (anyone) from the first produced slot at least 32 slots later (re-arms if that hash ages out).
6. `distribute_reward` (anyone; keepers crank it) per wallet: the matured share to the wallet's own ZIRAN account (if the wallet has handed that account to another owner, the matured share goes to the treasury as unclaimed, 39H), the unmatured share to the treasury. Each participation record is closed and its rent refunded. The last payout sends rounding dust to the treasury, so each window mints exactly its reward.
7. `close_facts` returns each fact's rent - not before one window's length after the window's scheduled end (3 hours), so that a fact can still be challenged (section 7.5).
8. When the window has fully settled, `ziran-mining` tells the treasury (`record_settlement`), which allows one pairing (section 6).
9. `retire_window`, once 56 newer windows have opened and its payout records that never reached consensus have been closed: the window's own record is closed and its deposit (0.0076 SOL) goes back to whoever paid it, normally the deposit float. From then on the chain holds that window's transactions but not its record; the site keeps its own history of every window.

---

## 5. Rewards and Maturation

### 5.1 The split of each character's reward

```
Character reward: 18,910.741301059 ZIRAN (100%)
├─ Treasury: 10%                 → paired into the protocol's own liquidity
└─ Community: 90%
    ├─ Hash pool: 54%            → split equally among every wallet with a matching attempt
    ├─ Participation pool: 31.5% → among non-winning participants, weighted by attempts^0.7
    └─ Lottery: 4.5%             → one participant, drawn at random; one entry per wallet
```

- **No hash winner:** the hash pool joins the participation pool (85.5% in all).
- **Nobody eligible:** with no non-winning participants, the participation pool goes to the treasury; with no participants at all, the whole reward does. Every character's full reward is always minted.
- A wallet wins at most once per window, however many of its attempts match.
- `attempts^0.7` is computed in integer fixed point and never rounds up.
- The last character also gets the 8-base-unit remainder, so supply is exactly 100,000,000 ZIRAN. Minting ends for good once the 5,288th window has settled.

### 5.2 Whales and many wallets

What holds per wallet: participation pays `attempts^0.7`, so each extra transaction from the same wallet earns less than the last; each wallet has one lottery entry; the hash pool is split per winning wallet, not per matching transaction; and at most 50 transactions per window count (section 3.1).

Per-wallet counting helps someone who splits the same activity across many wallets: participation weight grows slower than attempts, so 10 wallets with 2 attempts each outweigh 1 wallet with 20, and the hash pool and the lottery count wallets, so more wallets mean more chances. The 50-attempt cap gives a very heavy user another reason to split. What stands against splitting is cost: each extra wallet costs a 0.1 SOL blessing gift, takes a scarce blessing slot, and starts at 50% maturation. Whether splitting pays overall is being measured in the simulator; no claim is made either way.

### 5.3 Maturation

Every payout is scaled by the receiving wallet's maturation; the matured part goes to the wallet, the rest to the treasury.

```
maturation = min(100%, 50% + 50% × (seconds since blessing ÷ 70 days) + 5% × accelerations)
```

- The rate is exactly 50% over 70 days (about 0.714% a day), in integer fixed point, rounding down.
- Time is measured from the blessing's on-chain timestamp, to the second.
- Maturation is read each time keepers confirm one of the wallet's attempts in a window (`submit_facts`), and the window's payout uses the last reading. Confirmations can come up to the reporting deadline, 30 minutes after the close, so a boost bought in that half hour counts for the window only if one of the wallet's attempts is confirmed after it. A boost bought after the reporting deadline never counts for that window.
- Maturation belongs to the wallet, not the tokens.

**Acceleration** (`accelerate`): up to 7 boosts of +5% each. The n-th costs `0.1 SOL × 1.5^(n-1)`, worked as `0.1 SOL × 3^(n-1) ÷ 2^(n-1)` so every step is a whole number of lamports: 0.1, 0.15, 0.225, 0.3375, 0.50625, 0.759375, 1.1390625 SOL (about 3.217 SOL for all 7). The base, the 3/2 step and the maximum are all in the genesis record. There is a 3-day cooldown between boosts, none before the first. A boost is capped at 100%, and a wallet already at 100% is refused. The SOL goes to the treasury's pending SOL, like a blessing gift. The fastest route to 100% is 21 days.

---

## 6. Treasury, Pairing and the AMM

### 6.1 Where SOL and ZIRAN go

- Blessing gifts, acceleration payments, slashed stake and forfeited proposal bonds go to the treasury's **pending SOL**.
- ZIRAN minted to the protocol (the 10% allocation, unmatured remainders, unclaimed pools, rounding dust) goes to the **ZIRAN waiting room**. Public running totals record each source.
- ZIRAN is not a reserve and does not back itself. Its only way out of the waiting room is into the protocol's pools, in both phases. The burn vault is filled from the pools' fees, not from here (section 9.1).

### 6.2 Pairing

After each settled window, `pair_liquidity` (anyone; keepers crank it):

1. Tops up the deposit float first, taking at most half of the SOL about to be paired (section 6.5).
2. Splits the remaining pending SOL 60/40: 60% to the ZIRAN/SOL pool now, 40% queued for ZIRAN/USDC. 40% of the waiting ZIRAN is queued with it.
3. Deposits into ZIRAN/SOL what matches the pool's ratio, swaps just enough of the excess side, and deposits that too (the "zap"). The protocol never holds ZIRAN back to steer the price.

The first pairing opens the pool at whatever ratio came in. A **price guard** refuses pairing while the pool's spot price is more than 5% away from its average over about the last 30 minutes (from the treasury's price log: 16 readings, one about every 5 minutes, taken by a keeper chore). This stops someone pushing the price just before the zap; a retry succeeds once the price returns.

*Known consequence:* early in Genesis there is far more ZIRAN than SOL to pair it with, so pairing pushes ZIRAN's price down hard. This is the accepted "pair everything" rule.

### 6.3 The USDC conversion and the ZIRAN/USDC pool

The queued SOL becomes USDC in one transaction:

1. `begin_usdc_conversion` lends the queued SOL to whoever runs it. It refuses unless `finish_usdc_conversion` comes later in the same transaction.
2. The caller swaps the SOL for USDC by some route.
3. `finish_usdc_conversion` requires at least **SOL × Pyth SOL/USD × 99%** in USDC to arrive in the treasury, or the whole transaction, loan included, is undone. Any surplus is the caller's pay.

Pyth checks: the sponsored SOL/USD account at `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`, owned by the Pyth receiver `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`, no older than 60 seconds, confidence within 1%. The program never calls any exchange itself; it only checks what comes back.

**The route.** On practice chains and devnet, keepers swap through `ziran-practice-exchange`. On mainnet the route is Jupiter, which **is not built yet**; until it is, a mainnet keeper leaves the conversion alone and says why.

`pair_usdc_liquidity` then deposits converted USDC with queued ZIRAN. The pool's first deposit is priced at ZIRAN/SOL's time-weighted price × Pyth's SOL/USD, so the two pools open in line. That average comes from ZIRAN/SOL's price log, from its newest reading at least 30 minutes old - never the spot price - and ZIRAN/SOL's spot must be within 5% of it; until the log has such a reading, the opening waits (39A). Later deposits follow each completed conversion, once ZIRAN/USDC's own log has a reading that old (39D). A conversion takes the whole queue or at least 0.1 SOL (39C).

### 6.4 Fees

The swap fee (0.30% by default) is paid in the token the trader puts in, and it goes into the pool's reserves. Only the protocol's carve-outs (below) ever leave, and they are paid for with the protocol's own LP units, so the value behind every other LP unit only grows.

- **Outside liquidity providers keep every fee their liquidity earns.**
- The protocol takes a carve-out only from **its own liquidity's** fees. 60% of the protocol's part of every fee always stays in the pool.
- **SOL/USDC paid in (buys), both phases:** each such swap adds `40% × fee × protocol LP ÷ all LP` to the pool's `ops_owed_quote`.
- **ZIRAN paid in (sells):** in Genesis it all stays in the pool. In the Eternal Journey each such swap adds `40% × fee × protocol LP ÷ all LP` to the pool's `burn_owed_ziran`. The pool knows the phase from its config's `eternal_journey` flag (below).
- `collect_protocol_fees` (anyone; keepers run it about every 10 minutes) takes each debt **out of the pool in its own token**: SOL/USDC for `ops_owed_quote`, ZIRAN for `burn_owed_ziran`. To pay for it, it burns just enough of the **protocol's own** LP units that no other LP unit loses value: √(ZIRAN reserve × quote reserve) per LP unit never goes down (`single_sided_settle`). Outside LPs are untouched.
- Side effect: taking SOL/USDC out nudges the ZIRAN price down a hair; taking ZIRAN out nudges it up a hair. Each is the size of a fee.
- The ZIRAN carve-out goes straight into the treasury's burn vault (section 9.1). It waits while the vault doesn't exist yet.
- The SOL/USDC carve-out splits, paid as SOL/USDC. Operators and the treasury get no ZIRAN from fees:

| Share of the SOL/USDC carve-out | Goes to | Share of the SOL/USDC fees the protocol's own liquidity earns |
|---|---|---|
| 50% | treasury's SOL/USDC reserve | 20% |
| 40% | keeper pool | 16% |
| 10% | indexer pool | 4% |

The keeper/indexer figures are `OPS_KEEPER_PCT = 40` and `OPS_INDEXER_PCT = 10` in `ziran-amm`; the site reads them from the program's interface. This is 40/10 today. The split is planned to move with the number of blessed wallets, within limits set on devnet, once an indexer's real costs can be measured.

### 6.5 The deposit float

Each window has a record of its own, each confirmed transaction creates a fact record, and each wallet a payout record per window. Solana requires a deposit (rent) to create a record, and the keeper creating it must put the deposit up. Instead of keepers carrying this, the treasury's **deposit float** pays the keeper back in the same instruction. When the record closes, its deposit returns to the float. Facts and payout records close when their window has settled; a window's own record (the largest, 0.0076 SOL) closes 56 windows later.

- The float's target is 3 times the busiest window's record deposits, at least 1 SOL; a 0.001 SOL reserve always stays.
- Pairing tops it up first, never with more than half of the SOL being paired, so every pairing still adds SOL to the pools and they open at the first one; early pairings just add less. That SOL isn't spent; it comes back as records close.
- When the float can't cover a record, the keeper pays as before and gets that record's refund. The shortfall is counted, and keepers send a "deposit float short" alert.
- Only records created in the same instruction are reimbursed, for exactly their deposit, and a reimbursed record's refund can only go back to the float, so no operator can take float SOL for itself.
- Anyone can add SOL to the float from the site's Keepers page ("Give to the float"). It is a plain SOL transfer; only `reimburse_deposit` pays out of the float.
- **Open question:** the float is not swept into the claim vaults at wind-down and is not counted as backing. It is small (a few windows' record deposits), but what happens to it at the sunset is to be decided before mainnet.

### 6.6 Backing

`quote_backing` (read-only) reports backing per ZIRAN, in micro-USDC: the SOL and USDC reserves plus the SOL/USDC side of the protocol's LP positions, divided by the ZIRAN supply. ZIRAN held anywhere is not counted. SOL is valued through the pools' prices. This is the same pot burn-to-claim pays out, in kind, if the protocol is ever wound down (section 11).

---

## 7. Operators: Stake, Duty, Pay and Penalties

### 7.1 Stake

```
required stake = max(floor, min(cap, protocol assets × rate ÷ SOL price))
```

| | Keeper | Indexer |
|---|---|---|
| Floor | 1.0 SOL | 0.5 SOL |
| Rate (governable) | 0.10% (0-0.20%) | 0.05% (0-0.10%) |
| Cap | 5.0 SOL | 2.5 SOL |
| Uptime threshold (governable) | 90% (85-99%) | 95% (90-99%) |

Stake follows responsibility: keepers decide which transactions count, so theirs is twice an indexer's (31A).

- Protocol assets are counted as for backing, with SOL valued at Pyth's averaged (EMA) price. The protocol's LP is valued at each pool's average price over about the last 30 minutes from its price log, not at spot, so a swap just before the refresh can't move the requirement (39E).
- `refresh_stake_requirements` (anyone; keepers run it once a day) recomputes the requirement and pushes it to both registries. New registrations must meet it.
- `check_stake` marks an operator that has fallen short; it then has a 14-day grace, after which it gets no pay until it tops up. It is never slashed for this.
- `begin_unstake` (cold key) takes the operator off duty at once; `withdraw` (cold key) returns stake and deposit after 7 days.

### 7.2 Presence and uptime

Time is cut into 3-hour periods. An operator sends one `heartbeat` per period. Uptime is the share of the last 56 periods (7 days) with a heartbeat, counting only periods since registration. Operators heartbeat through meditations too.

For an **indexer**, a period counts for pay only if it heartbeated **and** more than half of the keepers on duty marked that they reached it (`mark_indexers`, usually riding in the keeper's heartbeat transaction). Marks count within one duty group: when the keepers on duty change mid-period, the new group's marks start over. An indexer that is staked and heartbeating at an address nobody can reach is not paid for those periods.

### 7.3 Daily pay

A payout day is 8 periods (24 hours). Keepers crank it in steps; nobody claims anything.

1. `open_payout_day(role, day)` sets aside **80%** of that role's pool, in SOL, USDC and ZIRAN (fees put only SOL and USDC there, so operators are paid in SOL/USDC). The other 20% rolls on as a running reserve.
2. `roll_call` (during the following 24 hours) enters every operator that is active, meets its uptime threshold as of the day's last period, is not past a stake grace, and was present at least once. Its weight is the number of periods it was present (1-8).
3. `pay_operator` pays each entry its share of each token, into the **cold key's** token accounts (SOL as wrapped SOL). An operator no longer active gets nothing; its share stays in the pool.
4. `close_payout_day` returns rounding to the pool.

If nobody opens a day during its roll call, that day pays nothing and the funds roll into the next.

### 7.4 Keepers' fee refunds

Keepers pay a transaction fee for every piece of protocol work.

- **Counting.** `ziran-mining` counts a keeper's work transactions in its `KeeperWork` record, in the same transaction that does the work: voting on facts, opening, closing and finalizing a window, capturing the roll, resolving outcomes, drawing the lottery and the rotation, paying a reward, closing facts, accusing an indexer and voting on an accusation. Each period present adds one for its heartbeat. A transaction that fails counts nothing, and a transaction holding several of these counts once (39J).
- **Chores in the other programs.** `ziran-treasury` keeps a second tally per keeper, `ChoreTally` at `[b"chores", keeper]`. A keeper adds `count_chore` to a transaction that holds one of these, and the transaction counts once: pairing (both pools), the USDC conversion, a price reading, opening a payout day, the roll call, paying an operator, closing the day, the daily stake refresh, routing and burning in the Eternal Journey (`ziran-treasury`); collecting the protocol's fees (`ziran-amm`); finalizing and executing a proposal and closing a vote receipt (`ziran-governance`); seasoning, standing down and returning a keeper (`ziran-keeper`). Each of these fails when it has nothing to do, and the count fails with it: a price reading of a pool that isn't open, a conversion smaller than both the whole queue and 0.1 SOL, and routing less than one whole ZIRAN are refused (39C). A count with no chore beside it, or a second count in one transaction, is refused. The roll call adds the two tallies. Not counted: marks sent between heartbeats, and marking operators below their stake.
- **Refund.** 5,000 lamports per counted transaction, a governed setting (1,000-50,000). Refunds come first out of the keepers' SOL for the day and may take all of it; if the day can't cover them all, every keeper gets the same fraction of what it is owed. The rest of the SOL, and all USDC and ZIRAN, is shared by periods present.
- The refund is paid to the keeper's **signing key**, the key that paid the fees, as plain SOL (`pay_operator` unwraps it on the way). The share of the rest goes to the owner's wallet as wrapped SOL, with the USDC.
- At 5,000 lamports, splitting work into more transactions doesn't pay: each one costs its sender what it gets back.

The refund moves SOL toward the keepers who did the work; it adds no new money. Whether pay covers an operator's real costs, including the node provider's bill (not refunded), can only be measured on devnet.

### 7.5 Penalties

- **Keepers: double-reporting.** `slash_double_report` (anyone) takes two fact records for the same transaction signature that both carry a keeper's vote. A transaction lands once, so both can't be true. The keeper's whole stake goes to pending SOL (protocol liquidity) and it is barred for good. No reward to the reporter.
- **Keepers: false facts.** The chain can't see whether a transaction exists, so a confirmed fact that isn't true (no such transaction, another wallet's, another slot) is judged by keepers. Anyone may challenge a confirmed fact while its record stands (`challenge_fact`), with a bond of 0.05 SOL. The jury is every seasoned keeper on the duty list except the keepers who vouched and are still on it (the challenge passes each voucher's registration to show which are); a challenge is refused if that leaves fewer than 3. Each juror that finds the fact false says so (`vote_challenge`). At 2/3 of the jury the bond is returned and each keeper that vouched can be slashed (`slash_false_voucher`, anyone): whole stake to pending SOL, barred for good. A challenge not upheld within the window it was opened in and the two after, or within 24 hours of opening if that comes first (no windows open during a pause or after a wind-down), lapses, and its bond goes to pending SOL. Nothing is undone: the fact stays counted and its reward stays paid, and windows settle without waiting. Nothing is checked or voted while every fact is true.
- **Indexers: inventions.** Indexers sign every report. A keeper on duty can put a signed report on the chain as false (`accuse_indexer`) only for an invention: no such transaction, the wrong wallet, or the wrong slot. It accuses only from a node that holds that slot as final, after two looks a minute apart. The keepers on duty judge; 2/3 upholds it. Only a report about the current window or the two before can be accused. An accusation can be voted on in the window it was opened in and the two after, and for at most 24 hours; not decided by then, it lapses. At most one strike per indexer per window, counted against the window the accusation is upheld in, so three strikes take three windows; **three strikes within 56 periods** take its whole stake to pending SOL and bar it. Leaving transactions out can't be proven this way; it only costs the indexer pay when no keeper reaches it.
- Downtime is never slashed; it only costs pay.

---

## 8. Governance and Upgrades

### 8.1 Voting power

Any blessed wallet votes, with 1-4 votes by time since blessing (under 6 months: 1; 6-12 months: 2; 1-2 years: 3; 2 years or more: 4; a year is 365.25 days), plus 1 if one of its attempts reached consensus in the last 30 days. The maximum is 5. Holdings don't count.

### 8.2 Settings

| Code | Setting | Bounds | Lives in |
|---|---|---|---|
| 0 | AMM swap fee | 0.10%-0.50% | `ziran-amm` |
| 1 | Keeper stake rate | 0-0.20% | `ziran-treasury` |
| 2 | Indexer stake rate | 0-0.10% | `ziran-treasury` |
| 3 | Keeper uptime threshold | 85%-99% | `ziran-treasury` |
| 4 | Indexer uptime threshold | 90%-99% | `ziran-treasury` |
| 5 | Keeper rotation size | 3-11 | `ziran-mining` |
| 10 | Keeper fee refund per transaction | 1,000-50,000 lamports | `ziran-treasury` |

The stake floors and caps are fixed, not governable. Fixed in code with no governance path: supply, the blessing gift, the reward and its split, maturation, the 1-in-16 odds, the 50-attempt cap, the text, and the burn floor.

A setting change:
- Any blessed wallet proposes it, with a 2 SOL bond; one open proposal per wallet and per setting (upgrades excepted: several can be open side by side).
- Voting lasts 7 days. Only wallets blessed before the proposal opened may vote, once, finally.
- It passes with a simple majority of weighted votes (a tie fails) and a quorum of 5% of blessed wallets.
- After a 2-day timelock, anyone applies it with `execute_proposal`; the owning program re-checks the bounds. A passed proposal not applied within 30 days after its timelock can be closed by anyone (`expire_proposal`): its setting is free again and the bond comes back.
- The bond is refunded if quorum is reached with at least 25% FOR; otherwise it goes to pending SOL.
- Proposing, voting and applying keep working during a pause.

### 8.3 Upgrades: "deployed once", honestly

The economic constants are fixed, in the genesis record and in each program's code. **Program code can still be upgraded, but only through governance.** At launch each program's upgrade authority is handed to governance's PDA; from then on no person holds it. There are no team keys and no admin. On devnet the deploying wallet still holds the programs' upgrade keys; they are handed to governance at mainnet launch.

- **Upgrade (code 7):** anyone uploads a patched program as a buffer; its uploader proposes it, and proposing hands the buffer's write authority to governance's PDA, so its bytes can't change and no second proposal can use it. The vote is on exactly that buffer. Several upgrades can be open at once. It needs 2/3 of weighted votes FOR, a 10% quorum, and at least 100 wallets voting. Voting lasts 7 days, with a 2-day timelock. Anyone can dump the buffer and check it.
- **Emergency upgrade (code 8):** only in the first 12 months after Genesis starts, and only while keepers have the protocol paused (no wind-down is possible in those months) - when it is proposed and again when it is installed. Same 2/3 and 10% bar (no 100-voter minimum); 2-day vote, 1-day timelock.
- **Freeze (code 9):** same bar as an upgrade. It removes all six upgrade keys for good; no code change can ever be proposed again.
- A rejected or expired upgrade's buffer is closed and its SOL returned to the proposer.

The six upgradable programs are indexed 0 mining, 1 keeper, 2 indexer, 3 treasury, 4 AMM, 5 governance. The genesis record binds only code that honours it; the real protection is the public patch, the vote and the timelock, which give everyone time to read the code and leave.

---

## 9. Protocol Phases and the Eternal Journey

```
Pre-Genesis → countdown (24 h) → Genesis (5,288 windows) → Eternal Journey (forever)
```

- **Pre-Genesis:** programs initialized, no operators. Operators join from the site (section 13).
- **Countdown:** begins with `start_genesis` (section 4.1); 8 windows long.
- **Genesis:** about two years of mining. Fee income is reinvested in the pools and pays operators. **Nothing burns during Genesis.**
- **Eternal Journey:** starts automatically when window 5,288 closes.
  - Windows keep opening, cycling the text from character 1, with meditations between chapters (chapter 81 included).
  - Facts are still reported and outcomes recorded, but the reward is 0: nothing is minted or paid, and the lottery pays nothing.
  - Blessing and acceleration end; the blessed set is fixed and keeps its votes.
  - Operators keep earning from AMM fees as before, in SOL/USDC.
  - The pools learn the phase from the treasury: `tell_amm_eternal` (anyone, once; keepers run it automatically) has the treasury's authority call `ziran-amm`'s `set_eternal_journey`. From then on the ZIRAN carve-out is owed to the burn vault.

### 9.1 Chapter burns

In the Eternal Journey, the burn vault is filled by the pools' ZIRAN carve-out (section 6.4): 40% of the ZIRAN fees earned by protocol-owned liquidity, moved there by `collect_protocol_fees`.

- At each chapter's end, `burn_chapter` (anyone) burns the vault, but only down to a supply of exactly 10,000,000. Anything it can't burn goes back to the pools.
- Once supply is at the floor, the vault goes back to the pools.
- Any other ZIRAN reaching the treasury's waiting room in the Eternal Journey goes back to the pools: `route_eternal_ziran` earmarks all of it for pairing, none for the burn vault.

These are the only protocol burns. The other 60% of the protocol's ZIRAN fees, and all of outside LPs' fees, stay in the pools.

**How big are the burns? An estimate, not a forecast.** At the default 0.30% fee:

```
ZIRAN burned per day (in dollars) = sell-side volume × 0.30% × protocol LP share × 40%
ZIRAN burned per day (in ZIRAN)   = that ÷ ZIRAN price
```

*Assumptions:* $100,000 a day of volume, half of it sells; the protocol owns all the liquidity; ZIRAN at $0.01. That gives $50,000 × 0.003 × 1 × 0.4 = $60 a day = 6,000 ZIRAN a day, about 2.2M ZIRAN a year. A chapter averages about 65 windows, roughly 8.7 days with its meditation, so that is about 52,000 ZIRAN a chapter. The figures scale in a straight line with sell volume and the protocol's share; divide the ZIRAN figures by 10 at $0.10. At these rates the 10M floor is still decades away (burning 90M at this rate takes about 41 years) unless volume is very large.

---

## 10. Safety: Watcher, Pause and Alerts

### 10.1 The emergency pause

When 2/3 of the seasoned keepers (those on the duty list) send `signal_pause` (one signal per keeper per round; a round ends when the state flips or a day after its first signal, so old signals stop counting), the protocol pauses. A pause stops `open_window`, `bless_wallet`, `submit_facts` and `accelerate`. Through the AMM it also stops swaps, new liquidity (outside or protocol), pairing and USDC conversions. LP withdrawals and fee collection always work. Windows already open still close, settle and pay, so earned rewards are never frozen.

The same 2/3 resume with `signal_resume`. **Resuming is never automatic:** the people running keepers investigate first. After the first 12 months, a pause still in force after **14 days** lets anyone start the emergency wind-down (section 11), so the protocol can't sit paused forever; in the first 12 months a pause continues until the keepers resume. LP withdrawals and fee collection work throughout.

### 10.2 The auto-pause watcher

Every keeper runs a watcher. It reads the mint, the config, the treasury, pending SOL and both pools in one call (so everything comes from the same slot) and checks seven hard accounting rules:

1. ZIRAN supply is never more than minted minus the protocol's recorded burns (a holder may burn their own ZIRAN, so lower is fine).
2. Minted never exceeds 100M.
3. The mint authority is `ziran-mining`'s PDA, or nobody once retired.
4. Every settled window minted exactly its reward (0 for ceremonial windows); in a production build a missing window is itself a violation.
5. Each open pool's vaults hold at least its recorded reserves.
6. Pending SOL never drops below its rent floor.
7. Chapter burns never took the protocol's accounting below the 10M floor.

Market conditions are never violations. A keeper that sees a rule broken on two checks in a row logs `ALERT` and signals a pause with its own key; the program still needs 2/3 of the seasoned keepers. The watcher runs once per keeper round, so in production it notices within about two minutes. It never signals resume.

### 10.3 Stall alarms

A stall is not a safety breach, so it raises a phone alert, not a pause. Each keeper alerts when:
- a window is more than an hour past its closing time, or the next hasn't opened an hour after it may;
- a closed window hasn't settled one window-length after its reporting deadline;
- pairing has waited more than a window;
- the deposit float came up short.

### 10.4 Phone alerts

Daemons send alerts through ntfy to the owner's phone. The same alert goes out at most once every 10 minutes. Alerts are raised for:
- a pause signal (urgent) and a watcher violation (high);
- stalls;
- a low signing-key balance (below 0.02 SOL);
- fewer than 3 keepers on the duty list;
- down to one indexer, or none answering;
- an indexer strike or slashing;
- the node refusing requests (section 12.5);
- transactions not landing: five in a row sent and resent for about a minute each without landing (high), and once more when they land again;
- false facts: this operator challenged one (or found one and couldn't afford the bond), a challenge it raised or judged was upheld, or a challenge is of a fact that is true (all high).

On the machine running the site, every alert is also written to an alert log that the site shows. An alert about the protocol itself rather than one operator (a short deposit float, a stall, a broken rule, a pause, too few keepers, Genesis starting) is seen by every keeper; within an hour of the first report it is one line in the site's log, naming everyone who reported it. Each operator's own phone still gets its own.

*How the daemons send:* a transaction is first checked by the node (a refusal comes back at once, with its reason); then the daemon asks the node every 1.5 seconds whether it landed and sends the same signed transaction again every 3 seconds until it lands or its blockhash runs out (about a minute). The same signed transaction can land only once. No push channel (websocket) is used, so one that dies can't make a daemon think its transactions failed.

*Operators installed from the download:* an operator sets its phone channel with `sudo ziran-operator alerts <address>` (on the tower it uses the tower's own unless it has one). Each operator also sends its alerts to its site inside the signed reading it posts once a minute; the site lists each once, named by operator. A service that keeps crashing sends an urgent alert to the phone (not to the site: the daemon isn't running).

---

## 11. Wind-Down and the Terminal State

**Starting a wind-down** (any one of; none before Genesis starts or in the first 12 months after):
- **By vote:** a wind-down proposal (2 SOL bond, 7-day vote, only wallets blessed before it opened, one wallet one vote) passes when wallets voting FOR reach **60% of all eligible wallets**. No timelock.
- **By the keepers:** during a pause, 2/3 of the seasoned keepers send `signal_wind_down`. Signals count only within that pause, and only for a day after the round's first signal.
- **By an expired pause:** anyone, once a pause has lasted 14 days. In the first 12 months an expired pause just continues until the keepers resume.

**What stops:** new blessings, accelerations, window openings, swaps, new liquidity and setting proposals. The AMM's pause can no longer be lifted.

**What continues:**
- The open window still closes, settles and pays.
- LP withdrawals always work.
- Code-change proposals (upgrade, emergency upgrade, freeze) are still accepted, so a bug in the wind-down itself can be fixed.
- Operator payouts continue during the LP withdrawal period.
- Once every opened window has settled, `retire_mint_authority` removes the mint authority for good.

**The terminal state** begins 7 days after the wind-down:
1. `withdraw_protocol_lp` takes the protocol's LP out of each pool.
2. `sweep` empties every treasury account. Wrapped SOL is closed into pending SOL (the SOL claim vault) and USDC moves into the USDC reserve (the USDC claim vault). All protocol ZIRAN is burned: the waiting room, the queue, the LP's ZIRAN, the operator pools' ZIRAN and the burn vault. Operator payouts end.
3. `open_claims` requires minting to have ended and every treasury account to be empty, so the first claimer and the last get the same share.
4. `burn_to_claim(amount)` burns the caller's ZIRAN and pays `amount ÷ ZIRAN supply` of **each** vault, in kind (SOL and USDC), rounded down. No price feed is involved.

Claims never expire. The 10M floor does not apply to these exit burns. Outside LPs who miss the 7 days can withdraw later and then claim.

---

## 12. Off-Chain Software

All daemons are TypeScript on Node 22, in `daemons/src/`. Each keeps its own SQLite file, so it resumes after a crash without rescanning. Each notes which chain its records belong to (by the chain's first-block hash) and sets them aside if it finds itself on another chain. Details: `daemons/README.md`.

### 12.1 The keeper (`keeper.ts`)

One keeper per process, holding one signing key. Each round it:
- sends the period's heartbeat (on its own loop), with indexer marks riding along;
- opens, draws and closes windows, and starts Genesis when the conditions in section 4.1 are met;
- fetches signed reports from every active indexer at the address each recorded on the chain (the list is re-read every 5 minutes in production);
- checks every claim against the chain and votes in batches (fact voting has its own loop, so payouts never delay a vote);
- runs the settlement sequence for each closed window, in order;
- runs the chores in `cranks.ts`: pairing, the USDC conversion through the chain's route (`route.ts`), ZIRAN/USDC pairing, fee collection, price readings, stake refreshes, payout days, finalizing and applying proposals, closing finished vote receipts, and the Eternal Journey's routing and burns;
- judges reports and accuses or votes on accusations (`conduct.ts`);
- **false facts** (`challenges.ts`, section 7.5): after the reporting deadline of a window it was on duty for, compares the window's count of confirmed facts with the facts it checked itself; only if there are more does it read the window's facts and look up the ones it never checked, challenging any that is false on two looks (bond from its signing key). While the settings record counts an open challenge it judges each one it may by its own lookup, slashes the keepers of an upheld one that vouched, closes finished ones and takes back its vote receipts;
- vouches only for **finalized** transactions on the production and 10x builds (one not yet final is looked at again, not rejected); the 60-second test build stays at confirmed;
- runs the watcher and the stall check.

**Who does a chore.** Each chore has one lead among the keepers on duty, picked by window number. Back-ups step in one at a time after a delay (5.5 minutes in production); off-duty keepers come last, and only where the program allows. Every item is re-read just before acting, and "someone already did it" counts as done. A crank that keeps failing is retried with growing delays (up to an hour) and never holds up window work.

**Node use.** Keepers check the chain rather than holding live subscriptions. When nothing is due, a keeper looks **every 5 minutes** in production (the "quiet interval"; 30 seconds at 10x). It works out from the chain's clock when the next thing is due (a window closing, the next opening, the reporting deadline, the roll and lottery slots, a back-up's turn) and wakes for it on time. An indexer's heartbeat round runs at the same interval, and its pass over the wallets in rounds as far apart as that while each looks at no more than 25 wallets; it wakes just after each window closes, and searches for the blessed wallets again only when the protocol's count of them changes. Right after acting, or while something is overdue, it looks at the ordinary pace (10 seconds in production). Idle maintenance chores rest for five quiet intervals. Measured at 10x, this cut an idle keeper's lookups to about a sixth. A keeper reads each claimed transaction once: it waits, without reading, on a claim newer than the newest finalized block, and remembers claims it found true (for 4 windows) so it doesn't read them again (58A). Measured on devnet's first day (2026-10-27), before the 5-minute interval (64A): about 25,000 lookups a day per keeper and 31,000 for the indexer, at 5 blessed wallets - nearly all re-reading the same records on a timer. The 5-minute interval and the indexer's pacing are aimed at under 4,000 a day per keeper and 6,000 for the indexer at that size.

### 12.2 The indexer (`indexer.ts`)

- Keeps the list of blessed wallets current from their blessing records.
- Walks the list in batches, asking each wallet only for its own new transactions. A full pass takes about 20 minutes in production, so one last pass after a close fits before the 30-minute deadline.
- Wallets whose last 3 looks found nothing new are looked at every 3rd pass, spread by address. Every wallet is looked at in the pass right after a window closes, so a window's activity is still reported before its deadline (58C).
- A wallet's bookmark moves only past transactions in finalized blocks, so a transaction the node lists late is not skipped.
- Signs each report: 144 bytes covering the window, the window's opening slot (which ties it to this chain), the wallet, the signature and the slot. Each answer is also signed as a whole.
- Serves `GET /facts?window=N` and `GET /health` on port 8765 (8766 for a second indexer on the same machine), and records its own address on the chain with `set_endpoint`.
- Logs `NOT BEING READ BY KEEPERS`, with the reason, when nobody reads it, and `NOT COUNTED FOR PAY` for a period it heartbeated without being reached.
- Once a window's reporting deadline has passed, reads its confirmed facts (one read a window) and looks up any it never found itself; one that is false on two looks it challenges, with the bond from its signing key (section 7.5).

### 12.3 The site (`dashboard.ts`)

A read-only results server that serves the web app's data and holds no keys, so it can't sign anything. On a practice chain it runs on port 8780 and is reached from the home network only.

**The public devnet site.** The page is hosted on Vercel at https://devnet.ziranprotocol.org. It reads a results server on the operator's machine (port 8781), reached at devnet-api.ziranprotocol.org through a Cloudflare Tunnel, so nothing is opened on the router. Public visitors get the protocol's views, rate-limited per visitor (about 120 reads and 20 sends a minute); the owner's views (alerts, costs, the readout, the operator download) are refused to them, and the server never hands out the node's address. Visitors connect their own wallet (Phantom, Solflare, Backpack or any standard Solana wallet), which signs; the server checks the transaction and passes it on (`/api/send`). Testers get devnet SOL from QuickNode's faucet. Setup steps are in `deploy/README.md`.

| Route | What |
|---|---|
| `GET /api/state` | the protocol: windows, supply, pools, treasury, operators (including whether each indexer answers, signed, at its address), proposals |
| `GET /api/history`, `/api/alerts`, `/api/costs`, `/api/report` | charts, the alert log, operator costs and projections, the latest run readout |
| `GET /api/operator-pnl` | operators' pay against their measured costs |
| `GET /api/chapters`, `/api/app`, `/api/wallets`, `/api/wallet?address=` | the app's views; chapters show only characters already revealed |
| `GET /api/network`, `/api/operator-plan?role=`, `/api/download` | for someone setting up an operator |
| `POST /api/cost-reading` | an operator's cost counters, signed (section 12.5) |
| `POST /api/send` | pass on a transaction the visitor's wallet already signed, after checking it is one of the app's own actions (practice chain and devnet) |
| `POST /api/practice-sol` | ask the practice faucet for SOL (practice chain only) |

Blessing, swapping, voting and the rest are transactions the wallet signs, not server endpoints. On a practice chain and on devnet the site passes them on; on testnet and mainnet `/api/send` answers "not here", and wallets will send directly.

### 12.4 The simulator (`sim/`)

Simulated users are real wallets doing real transactions on a practice chain: blessing, mining, trading, accelerating and voting, in a seeded, replayable run. Checks run during every run, including that every counted user transaction became a confirmed fact. Details: `sim/README.md`.

### 12.5 Cost counters and node refusals

- Every daemon counts its node lookups and transactions, hour by hour for the last 48 hours.
- `ziran-operator status` shows `node lookups N in the last 24 hours - about M a month`.
- Once a minute each operator sends its totals to its site, signed with its operator key. The site accepts a reading only if it is properly signed, fresh (within five minutes), well formed, and from a registered operator of the role it claims. This is how the site's cost figures cover operators on other machines.
- When the node refuses requests for being over its plan's limit (HTTP 429) five times within ten minutes, the operator logs `THE NODE IS REFUSING REQUESTS` and sends an alert, at most once an hour; `status` shows it too.

---

## 13. Running an Operator

Anyone can become a keeper or indexer from the site's **Keepers** page (**Become a keeper** / **Become an indexer**). (On the public devnet site the operator download isn't offered to visitors yet; it is served on the site's home network.) The full walkthrough is in `deploy/README.md`. In short:

1. **Download and check** the operator kit (Linux x86_64, about 45 MB, with its own runtime) against the checksum the site shows, and install it with `sudo ./ziran-operator/install.sh --site http://<the site>`. The installer checks that the node answers from that machine.
2. **Join:** `sudo ziran-operator join keeper --owner <wallet address>` (or `join indexer`). It makes the signing key, locks it to the machine, starts the service and prints the signing address. No wallet key is ever typed into the machine. An indexer also needs an address keepers can reach; it is asked once, and the port must be open.
3. **Fund it from the wallet** on the Keepers page: the stake, record deposits, running money for fees, and for a keeper, working money for record deposits when the float is short. The operator registers itself, naming the wallet as its cold key, within seconds of the SOL arriving.
4. **Leave:** on the Keepers page, **Leave**, then after 7 days **Withdraw stake**. `sudo ziran-operator remove <name>` on the machine then sends what the signing key still holds to the wallet and destroys the key.

Other commands: `status`, `logs <name>`, `alerts [<address> | off]` (section 10.4), `address [<address>]`, `windows` (inside WSL: print the Windows port-forward and firewall commands again), `update` (get the newest software from the site), `version`.

**Operators on another machine.** On a practice chain, operators can run on any machine on the same home network.
- `deploy/open-chain.sh` adds firewall rules letting the home network, and nothing else, reach the node (8899-8900), the site (8780) and indexers on that machine (8765-8799).
- The practice node itself listens on every address. The tower's firewall is on (52F) and lets in only the home network and Tailscale.
- The site gives each newcomer the node's address as that machine reaches it.
- Inside WSL, the kit offers the Windows machine's address and prints the two PowerShell commands to run once as administrator.

**Where the practice chain runs,** the daemons, chain and site are systemd services under an account that can't log in. Signing keys are encrypted systemd credentials bound to the machine's TPM, and only code pushed to GitHub is installed (`deploy/install.sh`, `deploy/update.sh`, `deploy/setup-chain.sh`, `deploy/check-tower.sh`). `update.sh` and `setup-chain.sh` also bring operators installed on the same machine up to the new download; operators on other machines run `sudo ziran-operator update`.

Hardware requirements for operators are **to be measured on devnet**.

---

## 14. Practice-Only Parts

- **Timing builds.** `test-timing` (60-second windows, for the test suite) and `sim-timing` (every duration exactly 10 times faster: 18-minute windows, a 3-minute reporting deadline, 7-day maturation). Both mark the genesis record "not a production build". `test_fast_forward` works only in `test-timing`. A build with both timings is refused at compile time.
- **The `devnet` build.** Production timing; `ziran-treasury`'s `initialize` and `ziran-amm`'s `create_pool` accept only the practice exchange's stand-in USDC; the genesis record says "not a mainnet build". A build with `devnet` and either test timing is refused at compile time. The live devnet deploy uses it (41B).
- **`ziran-practice-exchange`** (practice chains and devnet):
  - It is the stand-in USDC's only mint authority and mints what it pays out, so it can't run dry.
  - Its price is Pyth's SOL/USD, read with the treasury's own Pyth reader, less 0.30%.
  - `swap` takes wrapped SOL (the middle of a conversion); `buy` takes plain SOL for an exact USDC amount (how the simulator funds its users).
  - It has no owner and no settings, and the SOL it takes in never comes back out.
  - A keeper converting through it keeps about 0.7% of the value, at its signing key.
  - The setup hands nobody stand-in USDC.
- **`ziran-outside-dex`** (practice chains only, not on devnet): plain constant-product pools anyone can open for any two tokens (`create_pool`, `add_liquidity`, `remove_liquidity`, `swap`), with a 0.25% fee that stays with the pool's providers and no admin or settings. The simulator uses it for outside liquidity and arbitrage between three pools.
- **The practice wallet and faucet.** The site's own practice wallet signs in the browser, and the site passes on only a short list of the app's own actions (`/api/send`). The faucet gives 5 practice SOL a press, and refuses a wallet already holding 25 or more. Neither exists on devnet, where visitors use their own wallets and QuickNode's faucet (section 12.3).
- **A fixed SOL price.** The practice chain's Pyth account is fixed at $150, so stake requirements and conversion values don't follow SOL's price there.

**Devnet** uses the `devnet` build above, which takes the practice exchange's stand-in USDC (41B).

---

## 15. Open Questions

These are open, not oversights:

- **The keeper/indexer split** (section 6.4): how it moves with the number of blessed wallets, and its limits, set on devnet.
- **Jupiter:** the mainnet conversion route isn't built; it is tested only on a mainnet copy (devnet uses the practice exchange: Jupiter has no usable liquidity there). A keeper's kept USDC is to be swept to its owner in the same piece.
- **The deposit float at the sunset** (section 6.5): whether it is swept and counted as backing.
- **Whether many wallets beat one** (section 5.2): being measured.
- **Costs and hardware:** an operator's real node bill and machine needs, measured on devnet.

---

## 16. Key Formulas

```
Reward per character    = 100,000,000 / 5,288 = 12,500,000 / 661 ≈ 18,910.741301 ZIRAN
Blessing slots (window) = 82 − chapter          (chapter 1: 81; chapter 81: 1; 215,859 in all)
Mining odds             = 1/16 per counted transaction
Counted attempts        = a wallet's first 50 per window (fixed)
Outcome                 = last nibble of SHA256(tx_signature ‖ window_roll)
Participation weight    = attempts^0.7          (non-winners only)
Maturation              = min(100%, 50% + 50% × t/70 days + 5% × boosts)
Acceleration cost (n)   = 0.1 SOL × 3^(n−1) ÷ 2^(n−1),  n = 1..7
Required stake          = max(floor, min(cap, assets × rate ÷ SOL price))
Ops share per swap      = 40% × fee × protocol LP ÷ all LP   (SOL/USDC-in swaps; paid as SOL/USDC)
Burn carve-out per swap = 40% × fee × protocol LP ÷ all LP   (ZIRAN-in swaps, Eternal Journey only)
Ops split               = treasury 50% / keepers 40% / indexers 10%
Payout day              = 80% of the role's pool, by periods present; keepers' fee refunds come first and may take all of the day's keeper SOL
Backing per ZIRAN         = (reserves + protocol LP's SOL/USDC side) ÷ ZIRAN supply
Claim                   = amount ÷ ZIRAN supply × each claim vault, in kind
LP at first deposit     = √(ZIRAN × quote), of which 1,000 locked; later deposits in proportion
```

---

## 17. Legacy Reference

Before the rebuild, the protocol's economics were prototyped in a Python/Flask simulation (`server.py`) with a monolithic React UI. Earlier versions of this document quoted that code. It is **reference only**, and much of it differs from what is built. For example, it had one unified price across both pools, a `random.choice` lottery, operator pay split equally, health levels and `/api/...` endpoints that don't exist, and burn-to-claim valued in dollars. `ARCHITECTURE.md` section 2 lists which parts of that logic were confirmed and which were rejected. Nothing in this document depends on it.

---

**Ziran Protocol - Technical Architecture v2**
**Last updated 2026-10-31**
**道**
