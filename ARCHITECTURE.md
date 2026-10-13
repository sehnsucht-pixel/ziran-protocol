# TAO Protocol — Architecture

**Status:** Source of truth. This document consolidates every architectural decision made in the September 2026 review session (captured in `docs/TAO-PASSOVER.md`) plus decisions made at the start of the rebuild. Anything not written here or in the four whitepaper docs should be treated as undecided, not inferred.

Do not resurrect anything from the old `sehnsucht-pixel/tao-protocol` repo except `chapters.json`, once it is added to this repo (see §5). The old repo contained no working on-chain programs, an unwired frontend, and a build-status doc documenting a design contradiction that is now resolved (see §3.2).

---

## 0. What TAO Protocol Is

A Solana protocol that reveals the Tao Te Ching (Wang Bi edition — 81 chapters, 5,288 characters) one character at a time through passive crypto mining. No team allocation, no VC funding, 100M TAO total supply, fair-launch philosophy modeled on Wu Wei (effortless action).

## 0.1 Reference docs

- `docs/TAO-User-Guide-v2.md`
- `docs/TAO-Technical-Architecture-v2.md`
- `docs/TAO-Tokenomics-v2.md`
- `docs/TAO-Vision-Whitepaper-v2.md`
- `docs/TAO-PASSOVER.md` (raw handoff this file was distilled from — kept for audit trail)
- `data/chapters.json` (see §5)

These four `-v2.md` docs are the source of truth for **economics and mechanics**. This file is the source of truth for **on-chain architecture and build sequencing**. If the two ever disagree, that's a bug — flag it, don't silently pick one.

## 0.2 Toolchain decision

- **Framework: Anchor** (not native Solana). Chosen for automatic account validation/deserialization, IDL generation (consumed directly by the UI and the simulation bot), and because less boilerplate means less surface area for the kind of subtle validation bug this project's whole premise is about closing (see §3.3).
- **Language:** Rust, 2021 edition, workspace of Anchor programs.
- **Repo:** `sehnsucht-pixel/tao-protocol` (fresh repo, not the old one).

---

## 1. Key Architectural Decisions

### 1.1 Reward emission: flat per character, not decaying

- Every character pays an identical flat reward: **18,910.741301059003 TAO/character** (exact fraction: `12,500,000⁄661`).
- Superseded design: rewards decayed 5% per chapter (front-loaded) — **do not implement this.**
- Reasoning: blessing-slot scarcity (215,859 max blessed wallets, shrinking availability) already creates urgency/scarcity. Decay was redundant and punished patient participants.
- Applies everywhere: reward tables, formulas, governance-immutables lists, on-chain `CONFIG` constants.

### 1.2 Mining model: PASSIVE ONLY — confirmed, do not deviate

This was always the intended design. A prior (pre-rebuild) session incorrectly introduced an active `mine()` instruction during an editing pass, which caused significant frustration and contributed to the project being shelved for ~10 months. **Do not reintroduce an active `mine()` call, in any form.**

Correct model:
- Blessed wallets call no special mining instruction. **Any** normal Solana transaction from a blessed wallet is automatically an implicit mining attempt, observed off-chain.
- Indexers watch chain activity and report facts (see §1.3 for exactly what).
- Keepers read indexer reports and vote on-chain; 2/3 consensus finalizes each window.
- Keepers/indexers also handle window advancement, reward distribution, and protocol maintenance. They are observers/reporters of facts — **never** deciders of mining outcomes.

### 1.3 Anti-grinding fix: delayed blockhash binding (CRITICAL — core security fix)

> **Current design (2026-09-27, decisions KKKKK–MMMMM, §1.23): one outcome roll per window.** The per-transaction delay described below (150 slots, decision O) is **superseded**; it is kept here as history.
>
> ```
> roll         = SHA256(hash of the first 32 produced slots after the window's reporting deadline)
> outcome_hash = SHA256(tx_signature_bytes ‖ roll)
> your_guess   = outcome_hash's last hex nibble          # still exactly 1/16
> ```
>
> - **Reporting deadline:** `closed_at_slot + FACT_REPORTING_GRACE_SLOTS` (4,500 slots, about 30 minutes; 15 in test builds). Only transactions that landed while the window was open count, and **no vote of any kind** is accepted after the deadline. So every fact is locked in, and no half-voted fact can be completed, before any block of the roll exists. This is decision O's principle (commit before the outcome is knowable), applied once per window.
> - **The roll** (`capture_outcome_roll`, anyone): the program takes the first 32 produced slots at or after `roll_target_slot` (the slot after the deadline, fixed by `close_window`, so nobody picks the moment), hashes their hashes in order, and stores the roll on the window. Skipped slots are passed over. If nobody captures it before SlotHashes forgets those slots (512 blocks, about 3.4 minutes), it re-arms at the next slot, as the rotation and lottery draws do.
> - **Resolving** (`resolve_outcome`, anyone) has no time limit once the roll is stored. `finalize_window` requires every consensus-confirmed fact to be resolved (`OutcomesPending`), so nobody can settle a window with winners left unresolved; a window with no confirmed facts needs no roll.
> - **Why:** keepers can scan blessed wallets on any schedule during the window (the dev's batching idea, FFFFF), instead of reporting each transaction within about a minute.
> - **Cost:** people learn win or lose after the window's deadline, not about a minute after their transaction.
> - **What the 32 slots do and don't do (Claude, honest correction 2026-09-27):** mixing 32 slots means no single *earlier* block producer decides the roll. The producer of the **last** slots still sees the earlier hashes and could try to steer the roll, by choosing which transactions to include or by skipping its slots. It can't choose to be that producer, because the roll's position is fixed by the program and Solana publishes the schedule about two days ahead. That is narrower than the old per-transaction design, where a validator could time its own transactions so their deciding slot fell on its own blocks, every time it produced blocks. No on-chain design without an outside randomness service removes this completely.

**The vulnerability this fixes:** the original mechanism computed the mining outcome as `SHA256(tx_signature)[-1]`. A wallet can sign a transaction locally without broadcasting it, so an attacker could generate many candidate transactions offline, compute the outcome for each, and broadcast only the winner — "grinding," free, offline, undetectable. Open-sourcing the repo doesn't create this vulnerability (the formula was always effectively derivable) but makes it trivial to confirm/exploit.

**The fix:**

```
outcome_hash = SHA256(tx_signature_bytes ‖ future_blockhash_bytes)
```

- `future_blockhash` = the hash of the **first produced slot at or after** `landing_slot + resolution_delay_slots` (default `resolution_delay_slots = 150` — raised from 32 on 2026-09-23, see decision O below), read from Solana's `SlotHashes` sysvar. Usually that is exactly the target slot; "first produced at or after" handles the few percent of slots whose leader skips them (no block, so no hash ever exists for that slot) — without it, those facts could never resolve. Equally unknowable at signing time, so the anti-grinding property is unchanged. (the dev's decision, 2026-09-22.) The slot actually used is recorded on the fact as `outcome_slot`.
- `SlotHashes` retains only the last 512 produced slots: a fact must be resolved while that history still reaches back to its target slot, or it expires permanently (`SlotHashExpired`).
- This value doesn't exist at signing time, so it can't be precomputed or ground offline, and no single validator controls it.
- Mining resolves ~1 minute after a transaction lands (~150 slots), not instantly.
- **Decision O (dev, 2026-09-23): commit before the outcome is knowable.** A fact's *first* keeper vote must arrive before its target slot (`landing_slot + resolution_delay_slots`); later confirming votes may come after, since the first vote already fixed the fact's content. Without this, a colluding 2/3 committee could report a backdated landing slot whose outcome hash already existed and pick winners. The delay was raised from 32 to 150 slots (~1 minute) so honest keepers have time to report. `ProtocolConfig.resolution_delay_slots` records the built value on-chain.
- Chosen over a VRF/oracle solution: no external dependency, consistent with "deploy once, immutable, no admin keys."

**Design refinement — how this interacts with passive mining + keeper consensus:**

2/3 keeper consensus alone does **not** fix grinding. Consensus only verifies keepers *agree on what indexers reported* — it says nothing about whether the underlying value being agreed on was unpredictable. If indexers computed `SHA256(signature)` themselves and just reported win/loss, colluding or careless indexers could report a pre-ground winning signature as legitimate, and keepers would happily reach consensus on a lie.

**Resolution — split what needs consensus from what needs zero trust:**

1. **Reported fact** (what indexers report, keepers vote 2/3 on): *"wallet X sent transaction with signature S, and it landed at slot N."* Legitimately something only off-chain observation can establish (an on-chain program can't see arbitrary transactions it wasn't invoked by) — so it's the correct and *only* thing that requires consensus.
2. **Computed outcome** (must NEVER be reported/voted on — computed on-chain by the program itself): once `(signature, landing_slot)` is finalized by consensus, the on-chain program computes `SHA256(S ‖ SlotHashes[N + 150])[-1]` directly, reading the sysvar itself. No indexer or keeper ever asserts win/loss — the program derives it deterministically from data it verifies independently.

**Blessing is verified on-chain, not trusted to keepers:** `submit_fact` requires the reported wallet's `BlessingRecord` PDA to exist, and requires the wallet to have been blessed strictly before the reported `landing_slot` (a transaction from before blessing is not a mining attempt). Keepers attest to what they observed; the chain decides whether it counts. (the dev's decision, 2026-09-22.)

**Implementation implication for `tao-mining`:** the keeper `submit_window_result` / finalize instruction carries `(wallet, signature, landing_slot)` tuples as the consensus payload — **not** a precomputed hash or win/loss result. The program computes the outcome itself after consensus is reached. (This deviates from the old repo's `TAO-Protocol-Extraction.md`, which described keepers submitting a `results_hash` — that design is wrong and must not be ported.)

**Exact hash-matching mechanic (confirmed by `TAO-Technical-Architecture-v2.md`, now implemented in `tao-mining`):**

```
expected_hex = CHAR_TO_HEX[current_character]         # from data/chapters.json's hex_mappings, 0-f
your_guess   = SHA256(tx_signature ‖ future_blockhash)[-1]   # last hex nibble, 0-f
match        = your_guess == expected_hex              # exactly 1/16 (6.25%) odds, uniform
```

`programs/tao-mining/src/character_hex_table.rs` is generated directly from `data/chapters.json` (`full_text` + `hex_mappings`) — a `CHARACTER_HEX: [u8; 5288]` const array, one expected nibble per character position, indexed by `characters_revealed`/`MiningWindow.target_character_index`. It is not hand-maintained; regenerate it from `chapters.json` if the source text ever changes (it shouldn't — §3 already validated it against the old repo).

**Important architectural note this surfaced:** a single mining window can have *multiple* hash-winner wallets (anyone whose fact resolves to a matching nibble), and exactly **one** character is revealed per window regardless of how many wallets matched — the 54% hash pool is then split equally among all of that window's winners (§1.6). `tao-mining`'s current `resolve_outcome` instruction only determines win/loss for a single fact; it deliberately does **not** advance `characters_revealed` or touch any reward pool. Aggregating every fact in a window, advancing the character exactly once, and running the full reward-distribution formula (§1.6) is a separate, not-yet-built instruction — tracked as `finalize_window` in the open items (§7).

### 1.4 AMM fee floor: 0.10% — RESOLVED (dev's call, revised 2026-09-24)

- **Current decision (dev, 2026-09-24): the governable AMM fee range is 0.10%–0.50%, default 0.30%.** This reverses the earlier 0.15% decision below. All four `-v2.md` docs now read 0.10%–0.50% wherever they state the AMM fee range. `tao-amm` (step 4b) must enforce a **0.10%** floor.

*History (kept for the audit trail):*

- `docs/TAO-PASSOVER.md` (the handoff that started this rebuild) claims the old repo's `config/protocol.ts` and `TAO-Protocol-Extraction.md` both specified a **0.15%** floor, and that the four whitepaper docs had been incorrectly standardized to 0.10% and needed fixing.
- The four delivered `-v2.md` docs consistently state **0.10%** instead — `TAO-Technical-Architecture-v2.md` (`AMM_CONFIG`), `TAO-Tokenomics-v2.md` (`AMM_CONFIG`, twice), `TAO-Vision-Whitepaper-v2.md` (governance bounds table), and `TAO-User-Guide-v2.md` (quick reference and governance section) all say **0.10%–0.50%**, default 0.30%.
- **Decision (dev, this session): 0.15% is correct.** The four delivered whitepaper docs carried the same uncorrected 0.10% error the passover doc described; every AMM-fee-floor mention across all four (`TAO-Technical-Architecture-v2.md`'s `amm_swap_fee.min`, `TAO-Tokenomics-v2.md`'s `AMM_CONFIG`/`AMM_FEE_DEFAULT`, `TAO-Vision-Whitepaper-v2.md`'s governance bounds table, `TAO-User-Guide-v2.md`'s three mentions) has been corrected to 0.15%–0.50%. Their *other* 0.10% mentions — the unrelated indexer-stake variable rate — were left untouched; that 0.10% is a different parameter that happens to share the same numeral and was never in question.
- *(Superseded 2026-09-24: the floor is 0.10%, see the current decision at the top of this section.)*

### 1.5 Blessing economics

- **Terminology (dev, 2026-09-24):** the 0.1 SOL is a **blessing gift**, never a "fee". People give the gift to the protocol, and the protocol blesses their wallet. The docs use "blessing gift" throughout.

- Cost: **0.1 SOL, immutable**, one-time per wallet, permanent. 100% of blessing SOL → AMM liquidity (60% to TAO/SOL pool, 40% converted into the TAO/USDC pool) — not to any team, not to treasury operations.
- **Slot availability is per window (per character) and decays by chapter**, and — now that reward is flat (§1.1) — this is the protocol's *sole* scarcity/urgency mechanism (blessing early secures a *place*, not a bigger *share*):
  ```
  slots_available(window) = max(1, 82 - chapter_of(window))   # every window in chapter 1 → 81 new slots; every window in chapter 81 → 1
  ```
- Hard cap across the protocol's lifetime: **215,859** max blessed wallets = Σ over chapters of `chapter_length × (82 − chapter)`, verified exactly against `data/chapters.json` (2026-09-22). (The Tokenomics doc's old "81 + 80 + … + 1" comment was wrong — that sums to only 3,321.)
- **Unused slots in a window are gone forever** — they do not carry over. This is what makes the scarcity exact. (dev, 2026-09-22 — "always part of the design".)
- **No blessings during meditation**, just as there is no mining (dev, 2026-09-22).
- **The wallet being blessed signs and pays for itself.** Permissionless, open-source, no KYC; the protocol never custodies anyone's funds (dev, 2026-09-22).
- **Where blessing SOL lands:** in `tao-treasury`'s pending SOL, and from there into the protocol's own pools at each window's settlement: 60% to TAO/SOL now, 40% queued for TAO/USDC (step 4c-i-a, §1.14).
- **The 40% TAO/USDC share** is the protocol making a trade (SOL → USDC) to fund itself — the dev does not consider that a violation of "no external dependencies". Mechanism to be designed with `tao-amm` (build order step 4).
- **Implemented (step 2b, 2026-09-22):** `bless_wallet` — the wallet signs and pays exactly 0.1 SOL into the `liquidity_vault` PDA (seeds `[b"liquidity_vault"]`; no instruction can withdraw from it), only while a window is open, up to that window's `82 − chapter` slots (`MiningWindow.blessing_slots` / `blessings_used`), one blessing per wallet ever, global 215,859 cap as a backstop. `BlessingRecord` records the blessing slot, timestamp (to the second, for maturation) and window. `ProtocolConfig.blessing_lamports_collected` is a public running total. The slot formula is unit-tested to sum to exactly 215,859 across all 5,288 windows.

### 1.6 Reward distribution (per character, once a window resolves)

Confirmed by `TAO-Technical-Architecture-v2.md` and `TAO-Tokenomics-v2.md`, consistent with each other:

```
Character Reward (100%)
├─ Treasury: 10%                              → becomes protocol-owned AMM liquidity
└─ Community: 90%
    ├─ Hash Winner Pool: 54% of total (60% of community)
    │   └─ split EQUALLY among every wallet whose fact matched this window
    │       (if zero hash winners, this entire 54% rolls into Participation instead,
    │       making Participation 85.5% for that character)
    ├─ Participation Pool: 31.5% of total (35% of community)
    │   └─ weighted by score = attempts^0.7 among non-winning participants (kept by the dev, BBBBB)
    │       (diminishing returns on spamming transactions)
    └─ Lottery Pool: 4.5% of total (5% of community)
        └─ ONE wallet, chosen uniformly at random from all participants, takes it all
```

Every payout (hash/participation/lottery) is then scaled by the receiving wallet's **maturation** (§1.7) — the matured portion goes to the wallet, the unmatured remainder goes to treasury.

**Decisions (dev, 2026-09-22):**
- **Payouts are automatic** — keepers crank a permissionless per-wallet payout instruction; nobody ever has to "claim". (Scales to any number of participants: running per-window tallies as facts resolve, `finalize_window` locks the rates, payouts go out in batches.)
- **Lottery: one entry per wallet** (all participants, hash winners included), drawn from the hash of a slot *after* the window closes — unpredictable, same anti-grinding principle as §1.3.
- **TAO token: classic SPL Token program** (not Token-2022), **9 decimals** (Solana standard). Mint authority is a `tao-mining` PDA only; the code enforces the 100M cap exactly (rounding dust → treasury, final character's payout adjusted so total supply is exactly 100,000,000 TAO); mint authority is destroyed permanently after character 5,288.
- **Late facts:** a short grace period after a window closes lets its last facts resolve; after that, finalization runs and further facts for that window are rejected.

**Implemented (step 2d, 2026-09-22):**
- **TAO mint** (created in `initialize`): classic SPL Token, 9 decimals, no freeze authority, mint authority = `mint_authority` PDA. Every mint goes through `token.rs::mint_tao`, which enforces the 100,000,000 TAO cap; the authority is destroyed when the 5,288th window settles. Per-character reward = 18,910.741301059 TAO; the last character also gets the 8-base-unit remainder, so the total is exactly 100M (unit-tested).
- **Treasury TAO account** `treasury_tao`: since step 4a this is the TAO waiting room, owned by `tao-treasury`'s `authority` PDA (§1.11).
- **Wallet TAO accounts** are created at blessing, paid by the wallet (~0.002 SOL rent, refundable if the wallet ever closes it). (dev, 2026-09-22.)
- **Running tallies** in each `MiningWindow` (participants, hash winners, total attempts^0.7 score), updated by `submit_fact` when an attempt reaches consensus (every consensus-confirmed attempt counts, resolved or not — dev, 2026-09-22) and by `resolve_outcome` when an attempt matches. Per-wallet `Participation` records (`[b"participation", window, wallet]`) hold attempts, win flag, lottery index and maturation.
- **Maturation for payouts** is the wallet's maturation as of its latest consensus-confirmed attempt in the window (Claude's call — the spec doesn't say when it's measured; this measures it at mining time, so a boost bought after a window can't raise that window's payout).
- **Timeline after close:** facts accepted until the reporting deadline, about 30 minutes (`FACT_REPORTING_GRACE_SLOTS`; was 10 minutes, raised by LLLLL on 2026-09-27) → `capture_outcome_roll` (anyone) once 32 blocks after the deadline exist → `resolve_outcome` (anyone) for every confirmed fact → `finalize_window` (keeper), which locks the pools and mints the treasury's 10% → `draw_lottery` (anyone) from the first produced slot ≥ 32 slots later (re-arms if nobody draws before that hash ages out) → `distribute_reward` (anyone; keepers crank it) per wallet: matured share to the wallet, unmatured to treasury, record closed with its rent refunded; the last payout sends rounding dust to the treasury so the window mints exactly its reward.
- **Pools with no eligible recipient go to the treasury** (Claude's call, 2026-09-22 — the spec doesn't cover it): no non-winning participants → participation pool; no participants at all → the whole reward. Every character's full reward is therefore always minted.
- `attempts^0.7` is integer fixed point (`rewards.rs`), within 1e-8 of the exact value, never rounding up.

### 1.7 Maturation & acceleration

```
maturation(day) = min(1.0, 0.50 + 0.00714 × days_since_blessed + acceleration_bonus)
```

- Starts at 50%, reaches 100% at day 70 (natural, no acceleration).
- Acceleration: up to **8** purchases, each **+5%** maturation instantly, **3-day (24-window) cooldown** between purchases, cost **doubles each time starting at 0.01 SOL** (0.01 → 0.02 → 0.04 → 0.08 → 0.16 → 0.32 → 0.64 → 1.28 SOL; 2.55 SOL cumulative for all 8). Fastest possible full maturation via acceleration alone: 21 days (7 cooldowns × 3 days). *(Note, 2026-10-09: on that fastest path the wallet is at exactly 100% on day 21 after 7 boosts (50% + 35% + 21 days' growth of 15%), so the 8th is refused at 100% - the fastest path costs 1.27 SOL, not 2.55. The 8th helps only a wallet that boosted later. Found in the docs review.)*
- **Decisions (dev, 2026-09-22):** rate is exactly 50%⁄70 days (the docs' rounded 0.714%/day would only reach 99.98% at day 70); all maturation/acceleration time is measured from on-chain timestamps to the second (`BlessingRecord` stores the blessing timestamp); **maturation can never exceed 100%** — a boost that would cross 100% is capped there, and a boost on an already-100% wallet is rejected; **no cooldown before the first boost**, only between boosts; acceleration SOL goes directly into AMM liquidity (same temporary vault as blessing SOL until `tao-amm` exists).
- Maturation stays with the *wallet*, not the tokens — if TAO transfers to another wallet, the recipient earns future rewards at *their own* wallet's maturation, not the sender's.
- **Implemented (step 2c, 2026-09-22):** `maturation.rs` holds the formula as integer fixed-point (1e9 = 100%, rounds down, exactly 100% at exactly 70 days), used by `accelerate` now and by payouts in step 2d. `accelerate`: the wallet signs and pays `0.01 SOL << n` into the liquidity vault; refused after 8, within 3 days of the previous one (none before the first), or at 100%. `BlessingRecord` stores `blessed_at` and `last_acceleration_at` timestamps; `ProtocolConfig.acceleration_lamports_collected` is tracked separately from blessing SOL. Unit tests pin the production values: 50%→75%→100% at days 0/35/70, +5% per boost, cap, costs summing to 2.55 SOL, the cooldown edge, and the docs' "21 days fastest" claim.

### 1.8 Protocol phases & timing

- **Genesis** (~2 years): active mining. One character per **3-hour window**. **12-hour meditation** (4 windows) between chapters — mining paused, chapter-transition burns (Eternal Journey only, see below) execute at the boundary.
- Pre-Genesis → Genesis requires ≥1 registered keeper and ≥1 registered indexer, then an 8-window (~24h) countdown. *(Superseded: 3 active keepers since 13G, and since 19B a keeper starts Genesis itself once it sees 3 active keepers and an indexer answering it with signed reports - 23J.)*
- **Eternal Journey** (forever, after all 5,288 characters revealed): no new TAO minted; mining becomes ceremonial (characters cycle); automatic burns execute per chapter transition (up to 90M TAO burned, floor 10M); protocol runs indefinitely on AMM fees alone.
- **Burn timing (dev, 2026-09-23):** burns happen **only in the Eternal Journey, at the end of each chapter**. During Genesis, fee income is reinvested into the AMM and pays the operators; nothing burns. (The share is **50% burn / 50% back to liquidity** — decision VVVV, 2026-09-27, §1.21; matches `TAO-Tokenomics-v2.md`.) This supersedes the roadmap chat's "burn at each window close".
- **Decisions (dev, 2026-09-22):**
  - **Keepers drive the clock:** the keepers on duty for a window close it; the keepers next in rotation open the next window (early on, likely the same keepers). With rotation (step 3b): the on-duty keepers open/close, handing over as in §1.9 K; 30 minutes overdue → any active keeper (§1.9 D).
  - **Time source:** Solana's on-chain clock timestamp (to the second), not slot counts.
  - **Genesis countdown:** built now, gated on the (temporary) keeper list; the "≥1 indexer" requirement is added in step 3.
- **Window lifecycle (as built):** window *i* mines character *i*. `start_genesis` → 24h countdown → `open_window` → 3h → `close_window`, which reveals the character (`characters_revealed += 1`) and, if it was the last character of its chapter, starts the 12h meditation before the next `open_window` is allowed. Reward settlement (`finalize_window`, §1.6) happens after close and does not block the next window from opening.
- **Which transactions count for a window:** `submit_fact` only accepts transactions that landed strictly after the slot the window opened in, and strictly before the slot it closed in (same-slot ordering can't be determined, so it's excluded — the same rule as blessing-before-transaction). A keeper can't report an old transaction into a new window.

### 1.9 Operator economics (keepers & indexers)

Both use the same hybrid stake formula: `stake = max(floor, min(cap, protocol_assets_usd × variable_rate / sol_price))`.

| | Keeper | Indexer |
|---|---|---|
| Stake floor | 1.0 SOL (0.5 before 31A, 2026-10-11) | 0.5 SOL (1.0 before 31A) |
| Stake variable rate | 0.10% of protocol assets (0.05% before 31A) | 0.05% of protocol assets (0.10% before 31A) |
| Stake cap | 5.0 SOL (2.5 before 31A) | 2.5 SOL (5.0 before 31A) |
| Uptime threshold | 90% (governable 85–99%; stored on `tao-treasury` since 4d-i-b) | 95% (governable 90–99%) |
| Role | Rotates, 7 per window (governable 3–11, stored in `tao-mining`'s config since 4d-i-b); votes 2/3 consensus on mining facts (§1.3) | Continuous (not rotated); serves protocol state/API |
| Fee share | 16% of the fees earned by protocol-owned liquidity (4% before 16A, 2026-10-07) | 4% of the fees earned by protocol-owned liquidity (16% before 16A) |
| Seasoning (28B, 29A-29E, 2026-10-10) | Founding keepers (registered when Genesis starts): none. Later: 14 days and 90% uptime before duty, pause signals or pay | None |
| Absence (30B, 2026-10-10) | 8 heartbeat periods missed in a row (a day): off the duty list until its next heartbeat; never below 3 on the list | Nothing (its pay already needs it reached) |
| Grace period (underfunded stake) | 14 days (112 windows) | 14 days (112 windows) |
| Unstake cooldown | 7 days (56 windows) | 7 days (56 windows) |

**Step 3 decisions (dev, 2026-09-22 — all as recommended):**
- **A. Unstaking:** 7-day cooldown before stake is returned; the operator is off duty immediately. (Resolves the conflict with §2's "immediate unstake" legacy note — that note is superseded.)
- **B. Fact consensus:** only the window's rotation keepers vote; consensus = 2/3 of the rotation (5 of 7). If fewer than 7 keepers are active, all serve.
- **C. Rotation selection:** the rotation is drawn from the hash of a slot that doesn't exist yet when the window opens (same anti-grinding principle as §1.3).
- **D. Liveness fallback:** once a window is 30 minutes overdue to open or close, any active, staked keeper may do it.
- **E. Uptime:** a keeper is present for a window if it voted or sent a heartbeat (a cheap transaction); indexers heartbeat each window. Uptime is measured over the last 56 windows (7 days), not lifetime. Below threshold → no fee rewards for the period; stake is never slashed for downtime.
- **F. Stake amounts:** the SOL floors (0.5 keeper, 1.0 indexer) are enforced now; the variable share-of-assets part needs a SOL price and arrives with `tao-amm` (step 4).
- **G. Slashing:** full stake slashed, to protocol-owned liquidity (counted as treasury assets), for provable double-reporting (vouching for two different versions of the same transaction). Other cases deferred. *(Wording made consistent with the 3c build — step 4a decision T, 2026-09-23; this line previously said "to the treasury".)*
- **H. Fee rewards (4% / 16% of AMM fees):** step 3 tracks eligibility only; payouts come with `tao-amm` (step 4).
  - **Clarified (dev, 2026-09-23):** operators are paid only from fees the protocol's own AMM collects — the protocol has no way to capture fees from anywhere else. **Confirmed (dev, 2026-09-24 — the docs' "fair fee model", 4b decision AA):** anyone who adds liquidity to the protocol's AMM keeps **all** the fees their liquidity earns. Operators, and the treasury's share, are paid only from the fees earned by **protocol-owned liquidity**: of those fees, 60% stays in the pool and 40% goes to operations (treasury 50%, indexers 40%, keepers 10% of that 40%). So "4% / 16% of fees" means 4% / 16% of the protocol-owned liquidity's fees.
- **I. Indexers on-chain:** stake, heartbeat and earn only; they feed keepers off-chain, and keepers remain the only ones who submit facts.
- **J. Emergency pause:** built in step 3 — 2/3 of active keepers signalling pauses mining and blessing. The governance wind-down is step 4.

**Step 3b decisions (dev, 2026-09-22):**
- **K. Handover (the dev's design):** the previous window's on-duty keepers stay on duty in the new window until its own rotation is drawn, then pass the mantle — no gap with nobody on duty. Each fact is judged by the group on duty when its *first* vote arrived (the carried-over keepers or the drawn rotation), so no fact's votes are ever split between two groups. Window 0 has no previous group: voting waits for its first draw (~13 s, once).
- **L. Who opens/closes:** follows from K — the closing window's on-duty keepers close it and open the next one; the 30-minute fallback (D) covers both; window 0 can be opened by any active keeper; `finalize_window` stays open to any active keeper (its result doesn't depend on who runs it).
- **M. Presence = heartbeat only** (bends E): a keeper's/indexer's software sends one tiny heartbeat transaction per 3-hour period. Votes don't count automatically — that would make `tao-keeper` and `tao-mining` depend on each other.
- **N. Uptime in 3-hour periods of on-chain time** (bends E slightly): the share of the last 56 periods with a heartbeat, counting only periods since registration. Operators heartbeat through meditations too.
- **Keeper list size: 1,000** (dev: "built for it, probably will never be needed — but I've been surprised before"); raising it is a one-constant upgrade.

**Step 3c decisions (dev, 2026-09-23 — as recommended):**
- **Un-pausing:** the same 2/3 of active keepers signal to resume. A pause still in force after 7 days is "expired" and step 4's governance wind-down takes over — the protocol must never sit paused forever. *(Limit raised to 14 days, and an expired pause lets anyone start the emergency wind-down — decision EEEE, 2026-09-26, §1.19.)*
- **No reporter bounty:** the whole slashed stake goes to protocol-owned liquidity; nobody is paid for catching a double-report (a bounty would give keepers a reason to hunt each other).

**Step 3 is built in three pieces:** **3a** registries & staking (A, F, I) — **done 2026-09-22**; **3b** rotation, consensus among the rotation, liveness fallback, heartbeats & uptime (B–E, K–N) — **done 2026-09-22**; **3c** slashing & emergency pause (G, J) — **done 2026-09-23**.

**Implemented (step 3c, 2026-09-23):**
- **Slashing** (`tao-mining::slash_double_report`, permissionless): the evidence is two different `MiningFact` records with the same transaction signature, both carrying the accused keeper's vote. A transaction lands exactly once, so two facts for one signature can't both be true. `tao-mining` verifies this from its own records, then CPIs `tao-keeper::slash`, which only accepts a signature from `tao-mining`'s `slasher` PDA: the full stake moves to `tao-mining`'s liquidity vault (the protocol-owned SOL; `tao-treasury`'s SOL side doesn't exist yet), the keeper leaves the list and is marked `Slashed` for good (can't act, unstake or withdraw). Evidence must be submitted before the facts are closed for rent (after their windows settle).
- **Emergency pause** (`signal_pause` / `signal_resume`): one signal per keeper per round (`PauseSignal` PDA); at 2/3 of active keepers the state flips and a new round starts. Paused blocks `open_window`, `bless_wallet`, `submit_fact`, `accelerate`; closing, resolving, finalizing and payouts of running windows continue, so earned rewards are never frozen. `pause_expired()` (7 days) is ready for step 4's wind-down.

**Implemented (step 3b, 2026-09-22):**
- `tao-keeper`'s **KeeperList** (PDA `[b"keeper_list"]`): the active keepers, up to 1,000, stored as raw 32-byte entries after a small header (never deserialized as a whole — 1,000 keys would exceed the program heap). `register` appends (the registering keeper pays the extra 32 bytes of rent); `begin_unstake` removes by moving the last entry into the gap (the caller passes that keeper's account; `KeeperOperator.list_index` tracks positions).
- **Rotation:** `open_window` copies the previous window's on-duty keepers into the new window (`inherited_rotation`) and sets `rotation_target_slot` 32 slots ahead; permissionless `draw_rotation` picks up to 7 distinct keepers from the list using the first produced slot hash at/after that target (`rotation.rs`, re-arms if the hash ages out). `MiningFact.committee` records which group judges it; consensus is 2/3 of that group; a vote from outside it is refused (`NotInRotation`).
- **Duty & fallback:** `open_window` requires the previous window's on-duty keepers (or window 0 / 30 minutes overdue); `close_window` requires the window's on-duty keepers (or 30 minutes past `closes_at`).
- **Heartbeats & uptime** in both registries: `heartbeat` sets the current period's bit in a 64-bit presence bitmap; `uptime_bps` / `is_fee_eligible` (90% keepers, 95% indexers) are ready for step 4's fee payouts.

**Implemented (step 3a, 2026-09-22):** `tao-keeper` and `tao-indexer` each hold a registry (`KeeperRegistry` / `IndexerRegistry`: active count, total staked) and one operator account per operator (`KeeperOperator` / `IndexerOperator`, PDA `[b"operator", authority]`) that holds the stake itself — owned by the program, so no person can move it. Instructions: `initialize_registry`, `register` (≥ floor), `add_stake`, `begin_unstake` (off duty immediately, 7-day lock), `withdraw` (after the lock: closes the account, returning stake + rent). `tao-mining` no longer has its own keeper list: every keeper-only instruction takes the signer's `KeeperOperator` (PDA-checked under `tao-keeper`'s program ID and owner-checked by Anchor) and requires it Active and at or above the floor; `start_genesis` also requires ≥1 active keeper and ≥1 active indexer *(3 keepers since 2026-10-06, decision 13G)*. (Superseded by 3b: fact consensus is now 2/3 of the fact's committee.)

### 1.10 Governance & wind-down

- **Time-weighted voting**, not token-weighted: base votes by wallet age (0–6mo: 1, 6–12mo: 2, 1–2yr: 3, 2yr+: 4) plus **+1** activity bonus if the wallet mined in the last 30 days. Max vote power: 5.
- Governable, within bounds: AMM swap fee (0.10–0.50%, default 0.30% — §1.4), keeper/indexer stake variable rate and SOL floor/cap, keeper/indexer uptime thresholds, keeper rotation size (3–11).
- Immutable, no governance path to change: total supply, blessing cost, reward rate/split percentages, maturation timeline, mining probability (1/16), the character sequence itself, burn floor (10M).
- **Voluntary wind-down:** 60% of blessed wallets voting FOR → 7-day LP withdrawal grace period → terminal state.
- **Emergency wind-down:** 2/3 (67%) of active keepers signaling → immediate, for critical failures (exploits, unrecoverable bugs) only. As built, the signals are given during a keeper pause; a pause lasting 14 days also starts it (§1.19).
- **Terminal state:** LP withdrawal (7 days) → protocol-owned LP TAO burned (raises per-TAO claim value) → `burn_to_claim`: burn TAO, receive a proportional SOL/USDC split of remaining protocol assets. *As built (§1.20): paid in kind, amount ÷ supply of each vault; no price feed.*
- Proposals, voting and applying changes are built (4d-i, §1.18); the wind-down, terminal state and burn-to-claim are built (4d-ii, §1.19–§1.20). The stake's SOL floor and cap are **not** governable — only its variable rate is (decision VVV, §1.18). Wind-down, the terminal state and burn-to-claim are step 4d-ii.

### 1.11 Treasury (`tao-treasury`, step 4a)

**Step 4 split (dev, 2026-09-23 — as proposed):** **4a** `tao-treasury` · **4b** `tao-amm` (pools, swaps, LP, fee, price) · **4c** wiring (blessing/acceleration/slashed SOL into the pools, the 40% USDC conversion, operator fee payouts, variable operator stake) · **4d** `tao-governance` (proposals, votes, bounded parameters, wind-down, terminal state, burn-to-claim, upgrade process — may split further) · **4e** Eternal Journey (ceremonial mining, chapter burns).

**Step 4a decisions (dev, 2026-09-23 — all as recommended):**
- **P. Scope:** the treasury holds the SOL and USDC **reserves** (what backs TAO) and a **TAO waiting room**, publishes them, and in 4a has **no instruction that moves anything out**. No admin key can move anything. The ways out are all coded rules, added later (restated per the dev's clarification, 2026-09-23):
  - **SOL/USDC reserves:** drained only by a sunset — governance wind-down → terminal state → burn-to-claim (4d).
  - **TAO waiting room:** TAO is *not* a reserve and doesn't back itself; it only lives in the AMM. The waiting room exists because TAO minted to the protocol (the 10% allocation, unmatured remainders, unclaimed pools, dust) can't enter a pool on its own. Its only way out is into the protocol's pools (4c); at sunset any protocol TAO is burned.
  - **Operator fee pools** (4c) are a separate bucket from the reserves, paid out to eligible keepers and indexers.
- **Waiting room stays under `tao-treasury` (dev, 2026-09-23).**
- **Pairing — decided now, built in 4c (dev, 2026-09-23):** at each window's settlement, **all** TAO waiting is paired immediately into the protocol's pools with whatever blessing/acceleration SOL came in; 40% of that SOL is swapped to USDC for the TAO/USDC pool. The protocol never holds TAO back to steer the price: early prices will be volatile and smooth out as the pools grow. (This supersedes the Technical Architecture doc's "20% of treasury TAO" bootstrap.) **Mechanics for 4c:** (1) a pool can only take both tokens at its current price ratio — whatever is left over on one side has to be swapped in, which moves the price, e.g. a window with TAO but no new SOL pushes the TAO price down; (2) the very first deposit sets the starting price; (3) the SOL→USDC swap needs USDC liquidity the protocol doesn't have at launch (the open issue from the handoff); (4) TAO is minted at `finalize_window` and as each payout goes out, not at close, so "at close" in practice means as the window settles.
- **Q. How TAO gets there:** `tao-mining` still creates the waiting-room TAO account (PDA `[b"treasury_tao"]`) at `initialize`, since it creates the mint in the same instruction — but the account's token authority is `tao-treasury`'s `authority` PDA. `tao-mining` can mint into it; only `tao-treasury` could ever move TAO out.
- **R. Reserves:** a SOL reserve and a USDC reserve are created now, empty until fee income arrives (4b/4c). The USDC mint is fixed in code to the real mainnet USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, 6 decimals); only a `test-timing` build accepts a stand-in (a local validator has no real USDC).
- **S. TAO by source:** `tao-mining` keeps public running totals of TAO minted to the waiting room — the 10% allocation, unmatured remainders, unclaimed pools (nobody eligible), rounding dust. They always sum to the treasury's TAO; the account balance stays authoritative.
- **T. Slashed SOL** stays going to protocol-owned liquidity, as built in 3c; §1.9 G reworded to match.
- **U. The blessing/acceleration SOL vault** stays in `tao-mining` until 4c. **Flag for 4c:** direct deposit into the pools can't be literal at launch — no TAO exists until window 0 settles, so the first blessings have nothing to pair with; some holding account is unavoidable, and 4c decides how it drains into the pools.
- **V. Asset backing:** 4a publishes raw holdings. The per-TAO backing figure needs a SOL price, so it arrives in 4b, computed read-only from the pools. Per the spec, TAO held by the treasury is not counted as backing.
- **W. Setup:** `initialize` runs once, by anyone, after `tao-mining`'s `initialize`; it stores no key with any power.

**Implemented (step 4a, 2026-09-23):**
- `tao-treasury` has one instruction, `initialize`. It checks that the TAO account is `tao-mining`'s `[b"treasury_tao"]` PDA and already belongs to its `authority` PDA, checks the USDC mint (6 decimals always; the exact mainnet mint in production builds), creates the USDC reserve (token account PDA `[b"usdc_reserve"]`, owned by `authority`) and opens the SOL reserve (system account PDA `[b"sol_reserve"]`). The `Treasury` record (PDA `[b"treasury"]`) lists all of these.
- **The SOL reserve's rent floor** (Claude's call): a system account can't exist with 0 SOL, so `initialize` funds the reserve with the rent-exempt minimum for an empty account (~0.00089 SOL, paid by whoever initializes). That way a deposit of any size can land in it later. The floor is recorded (`sol_reserve_rent_floor`) and isn't counted as reserves.
- `ProtocolConfig` gains `treasury_tao_allocation`, `treasury_tao_unmatured`, `treasury_tao_unclaimed`, `treasury_tao_dust` (decision S), updated by `finalize_window` and `distribute_reward`.

### 1.12 Upgrade authority (decision X)

**Decided by the dev in the roadmap chat (2026-09-23), recorded here in step 4a:** tiered.
- **Economic constants are locked in an immutable genesis config.** These are total supply, burn behaviour, window timing, and the chapter and character data. The account is created once at deploy, has no update instruction, and no vote or key can change it.
- **Program logic stays upgradable, but only through a public bug-fix process.** Anyone may submit a patch. It goes to a `tao-governance` vote plus a timelock before it deploys, and the vote can only approve or reject the patch as submitted.
- **No admin keys**, in any case.

**Caveat (Claude, 2026-09-23 — for 4d):** a locked account only binds code that chooses to read it. An upgraded program could simply ignore it. The real protection is therefore the upgrade process itself: a public patch, the vote and the timelock, which gives everyone time to read the code and exit. The other option is eventually giving up upgradability entirely. The genesis config still has value as a public, verifiable record that honest code enforces. 4d designs both parts.

`TAO-User-Guide-v2.md` previously said "Programs are deployed immutably… No admin keys or upgrade authority", which contradicts this decision. It was corrected in 4a.

### 1.13 AMM (`tao-amm`, step 4b)

**Step 4b decisions (dev, 2026-09-24 — all as recommended):**
- **Y. Two independent pools**, TAO/SOL and TAO/USDC. Each swap uses the pool the trader picks, and arbitrage keeps the two prices aligned. *Bends the spec:* the Technical Architecture doc's `sync_pool_prices` rewrites both pools' reserves to an average, which would move value between LPs, so it isn't built.
- **Z. One fee for both pools**, default 0.30%, bounded **0.10%–0.50%** in code (§1.4). Only `tao-governance` can change it (4d).
- **AA. Fair fee model:** anyone who adds liquidity keeps all of the fees their liquidity earns. Of the fees earned by protocol-owned liquidity, 60% stays in the pool and 40% goes to operations: treasury reserve 50%, indexers 40%, keepers 10% (§1.9 H). *(Flipped by 16A, 2026-10-07: keepers 40%, indexers 10% - 23J.)*
- **BB. Fees are paid in the token the trader puts in.** The operations share of SOL/USDC fees is owed to the protocol. TAO paid as fees stays in the pool during Genesis (4e decides the Eternal Journey burn).
- **CC. Standard LP tokens per pool.** Anyone can add or remove liquidity at the pool's ratio. The protocol's position is LP tokens.
- **DD. Minimum-out on every swap and withdrawal**, and no cap on trade size.
- **EE. Time-weighted price** for anything the protocol decides with a price, such as operator stake; spot price is for display only.
- **FF. The protocol's first deposit sets each pool's starting price and opens it.** Until then nobody else can add liquidity or trade.

**Implemented (step 4b, 2026-09-24):**
- **Instructions:** `initialize` (records the TAO mint and a 0.30% fee), `create_pool`, `add_protocol_liquidity`, `add_liquidity`, `remove_liquidity`, `swap`, `collect_protocol_fees`, `set_fee`, and `quote_backing` (read-only).
- **Pools** (PDA `[b"pool", quote_mint]`):
  - Each pool is the authority of its TAO and quote vaults, its LP mint (9 decimals), the protocol's LP account and two operations-fee vaults.
  - Reserves are the pool's own accounting, with fees included. Tokens sent straight to a vault are not reserves.
  - Swaps are constant product. The whole input, fee included, goes into the pool, so `k` only grows. The fee is rounded up, the output rounded down.
- **How the operations cut is taken without touching outside LPs** (decision AA; Claude's design):
  - Every SOL/USDC-in swap adds `40% × fee × protocol LP ÷ all LP` to a running debt, `ops_owed_quote`.
  - Permissionless `collect_protocol_fees` pays that debt by cashing in just enough of the **protocol's own** LP units: a proportional withdrawal, which leaves every other LP unit's share of the pool unchanged (unit- and integration-tested).
  - The payout lands in the pool's fee vaults, half in the quote token and half in TAO.
- **Protocol depositor:** only `tao-treasury`'s `authority` PDA may call `add_protocol_liquidity`; its pairing arrives in 4c. The first deposit opens the pool (`sqrt(TAO × quote)` LP). Later deposits go in at the pool's ratio, and the remainder stays with the depositor.
- **Time-weighted price:** each pool keeps `price_cumulative_q64`, a running total of price × seconds updated before every reserve change. The average over any stretch of time is the difference between two readings divided by the seconds between them.
- **`quote_backing`** (read-only, decision V): backing per TAO in micro-USDC, from the pools' spot prices.
  - Counted: the treasury's SOL reserve (minus its rent floor) and USDC reserve, plus the SOL/USDC side of the protocol's LP positions.
  - SOL is priced through TAO: USDC-per-TAO ÷ SOL-per-TAO.
  - Divided by TAO supply. TAO held anywhere is not counted as backing.
- **Claude's calls (flagged 2026-09-24):**
  - **SOL is held as wrapped SOL**, so both pools run identical code. Wallet software wraps and unwraps SOL within the same transaction, which is standard practice.
  - **1,000 LP units are locked forever at each first deposit**, so a pool can never be emptied back to zero (the standard defence against first-depositor rounding tricks).
  - **The protocol's LP tokens sit in an account the pool itself controls, not in `tao-treasury`** (bends CC slightly). Burning units to pay operations needs the owner's signature, and `tao-treasury` has no instructions. No instruction withdraws the position; it counts as a treasury asset, and 4d's sunset releases it.
  - **The fee vaults were stand-ins until 4c.** *Removed in 4c-i-a:* collection now routes straight to the treasury (§1.14).
- **Test build only** (`test-timing`, never deployed): any 9-decimal mint stands in for TAO, any 6-decimal mint for USDC, and a test key for the treasury's authority. That key was derived in `tests/tao-pools.ts` from a published phrase, so no key file was committed. *Removed in 4c-i-b (§1.15): only the real treasury authority can deposit now.* Production builds pin the real TAO mint (`tao-mining`'s `[b"tao_mint"]`), real USDC, and the treasury authority.
- **Bug found and fixed while testing:** once the fees owed got down to a fraction of one lamport, `collect_protocol_fees` still burned a few protocol LP units while settling nothing, so it could be called over and over. The settled amount now rounds up (still never more than owed), so every successful call shrinks the debt and repeated calls stop. A regression unit test covers it.

**Open for 4c (flagged 2026-09-24):**
- **The operations cut arrives half in TAO:** *resolved by PP (d), §1.14.* Operators are paid in both tokens, and the treasury's TAO half is reinvested (Genesis) or burned (Eternal Journey).
- **The emergency pause doesn't cover the AMM.** Keepers' 2/3 pause stops mining and blessing, but trading and LP withdrawals continue. Freezing withdrawals would trap users' funds; pausing swaps is a separate choice.

### 1.14 Wiring (step 4c-i-a): fee routing and pairing into the TAO/SOL pool

**Step 4c decisions (dev, 2026-09-24):**
- **GG. Pairing is a permissionless crank** that runs once a window has settled (keepers crank it like payouts).
- **HH. "Pair everything"** means: deposit what matches the pool's ratio, swap just enough of the excess side, and deposit that too.
- **II. The SOL→USDC trade goes through Jupiter** (built in 4c-i-b).
- **JJ. Operator pay:** the operations share splits treasury 50% / indexers 40% / keepers 10%. *(Turned around by decision 16A, 2026-10-07: keepers 40%, indexers 10%.)* Operator pools hold back a 20% runway reserve and pay out daily to operators above their uptime threshold, automatically, with no claiming (payouts in 4c-ii).
  - *Checked in the docs for the dev:* 60% of protocol-owned liquidity's fees stays in the pool (auto-compounds), which 4b already does. During Genesis, 100% of TAO fees stays in the pool, which is also already built.
- **KK / PP. Operators are paid in SOL/USDC *and TAO* — option (d).** The operations cut comes out of the protocol's LP position proportionally (half SOL/USDC, half TAO), which keeps outside LPs whole. Every collected cut splits 50/40/10 **in both tokens**.
  - Operators receive both tokens directly: their full documented 4% / 16%, with no TAO sold by the protocol.
  - This isn't paying with new tokens: no TAO is minted for operators. It's TAO traders already paid in as fees.
  - Downsides noted: operator income swings with TAO's price, and operators who sell their TAO spread that price pressure out.
- **QQ. The treasury's 50% goes to the SOL/USDC reserves** (the backing floor), not back into the AMM. Its TAO half goes to the waiting room.
- **RR (a). Where the treasury's TAO goes, by phase:**
  - **Genesis:** the waiting room, paired with blessing SOL.
  - **Eternal Journey:** the **chapter burn vault**, burned at each chapter's end, respecting the 10M floor. No SOL comes in after Genesis, and this is the Eternal Journey burn design: TAO collected as fees from the protocol's holdings is burned at the end of every chapter.
  - At the handover, TAO still waiting is paired with the last SOL, and the remainder goes to the burn vault. Built in 4e.
- **LL. Variable operator stake:** max(floor, min(cap, assets × rate ÷ SOL price)), using a 24-hour time-weighted price. Operators who fall short get 14 days of grace, then lose fee eligibility; they're never slashed for this (4c-ii).
- **MM. The emergency pause also stops swaps and protocol deposits**, but never LP withdrawals (4c-ii).
- **NN. The USDC conversion runs Jupiter's "flash-fill" way** (4c-i-b). In one transaction: the program releases the queued SOL, a keeper swaps it through Jupiter, and the program's closing step requires at least a minimum amount of USDC to land in the treasury, or the whole transaction fails. The program never calls Jupiter itself; Jupiter's own docs warn that calling it from inside a program often fails on Solana's transaction size limit.
- **OO. That minimum is checked against the Pyth oracle's SOL/USD price** until the protocol's own time-weighted SOL price exists (both pools open), then against the protocol's own price.
- **SS. 4c is split:**
  - **4c-i-a:** fee routing, plus pairing into the TAO/SOL pool (this piece).
  - **4c-i-b:** the Jupiter conversion, the Pyth check, and pairing into the TAO/USDC pool.
  - **4c-ii:** operator payouts, variable stake, and the pause covering the AMM.
- **TT. The blessing/acceleration/slashed SOL vault moves into `tao-treasury`** as its *pending SOL*, which settles U from 4a.
- **UU. The SOL reserve is wrapped SOL** (Claude's call), so every flow is a token transfer. It's unwrapped at sunset.
- **VV. The operator fee pools live in `tao-treasury`**: a keeper pool and an indexer pool, each with one account per token (SOL, USDC, TAO).
- **WW. Collection pays out directly** (taken as recommended; it's the mechanics of PP (d) + QQ).
- **XX. How pairing runs:**
  - It can be run once per settled window.
  - All pending SOL and all waiting TAO split 60/40: 60% into the TAO/SOL pool now, 40% queued for TAO/USDC.
  - The first pairing opens the pool at whatever ratio came in.
- **YY. The Eternal Journey switch (RR a)** is built in 4e.

**Implemented (step 4c-i-a, 2026-09-24):**
- **Pending SOL:** `bless_wallet`, `accelerate` and `tao-keeper::slash` now pay into `tao-treasury`'s **pending SOL** (a system-account PDA, `[b"pending_sol"]`, opened with its rent floor). `tao-mining`'s liquidity vault is gone.
- **Settlement notices:** when a window fully settles (its last payout, or a finalize with no participants), `tao-mining` notifies the treasury (`record_settlement`, signed by `tao-mining`'s `[b"treasury_notifier"]` PDA; nobody else can). Each notice allows one pairing.
- **`tao-treasury::pair_liquidity`** (permissionless):
  - Moves all pending SOL (above the rent floor) out: 60% into its wrapped-SOL pairing account, 40% into the USDC queue. It also moves 40% of the waiting-room TAO into the USDC queue.
  - Pairs the rest into the TAO/SOL pool through `tao-amm::add_protocol_liquidity`, signed by the treasury's authority PDA.
  - Several settlements since the last pairing are caught up in one go.
- **The zap** (`tao-amm`, decision HH): after the matching part is deposited, the excess side is swapped in using the standard closed-form amount, then deposited at the new ratio.
  - The swapped tokens never physically leave the vault. The zap's fee stays in the pool and owes no operations share.
  - Rounding dust stays with the depositor for next time. A pairing too small to mint one LP unit takes nothing, rather than failing.
- **Collection routing** (decision WW): `collect_protocol_fees` sends the cashed-out LP value straight to the treasury (SOL/USDC reserve, waiting room) and the operator pools. Every destination is pinned by PDA seeds, and the AMM's temporary fee vaults are gone.
- **Pairing price guard** (Claude's call, flagged 2026-09-24) — *superseded by LLLLLLLL (2026-10-01): the average now covers about the last 30 minutes, from the pool's price log, because "since the last pairing" locked pairing up for hours in a trending market on the tower (§1.23).* Originally: pairing is refused while the TAO/SOL pool's spot price is more than **5%** away from its time-weighted average since the last pairing. Otherwise someone could push the price just before the crank's zap swap and profit at the protocol's expense. Whoever retries later succeeds once arbitrage has pulled the price back.
- **AMM initialize** now pins the real TAO mint in test builds too, since tests pair real TAO. The only test stand-ins left are USDC and the TAO/USDC pool's depositor. (The depositor stand-in was removed in 4c-i-b, §1.15.)

**Observed in testing: early pairings move the price hard** (flagged for the dev, 2026-09-24):
- Early in Genesis the treasury receives far more TAO than there is blessing SOL to pair it with.
- **Example:** window 1 had no participants, so its whole reward went to the treasury. Zapping 60% of it (11,346 TAO) into a pool holding 3,654 TAO with no new SOL dropped the TAO price by about **76%** (0.00138 → 0.00034 SOL).
- Even in normal windows, the 10% allocation plus unmatured rewards (wallets start at 50% maturation) can be around half of each character's reward.
- This is the dev's accepted "pair everything, no holding back" rule working as designed. The magnitude is recorded here so it's a known consequence, not a surprise.

**Honest limits:** the pairing price guard's refusal path is unit-tested only. An integration test would need a third settlement after a manipulated price, which the test flow doesn't produce.

### 1.15 USDC conversion and TAO/USDC pairing (step 4c-i-b)

**Step 4c-i-b decisions (dev, 2026-09-24 — all as recommended):**
- **ZZ. A conversion is one transaction, Jupiter's "flash-fill" way.**
  - `begin_usdc_conversion` lends up to all the queued SOL to whoever runs it. It checks the transaction's instruction list and refuses unless `finish_usdc_conversion` comes later in the same transaction.
  - The caller swaps the SOL, normally through Jupiter.
  - `finish_usdc_conversion` takes the USDC due into the treasury's USDC queue. If it can't, the whole transaction, loan included, is undone.
  - Anyone may run it. The program never calls Jupiter; it only checks what comes back.
- **AAA. USDC due = SOL × Pyth's SOL/USD price × 99%**, rounded down. The program can only enforce a minimum, so any surplus is the caller's pay. The most the protocol can lose on a conversion is 1%.
- **BBB. Pyth checks.** The price must come from Pyth's sponsored SOL/USD account:
  - at the pinned address `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`, which is re-derived in a unit test as the push oracle's `[shard 0, feed id]` PDA;
  - owned by the Pyth receiver program `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`;
  - with the SOL/USD feed id `ef0d8b6f…c280b56d` (confirmed against Pyth's Hermes API);
  - fully verified, no older than 60 seconds, and with a confidence band within 1% of the price.
- **CCC. Keep Pyth as the check permanently** (bends OO). A SOL price derived through the protocol's two TAO pools would be much easier to manipulate than Pyth while those pools are thin.
- **DDD. `pair_usdc_liquidity`** (permissionless): converted USDC plus queued TAO go into the TAO/USDC pool.
  - The first pairing opens the pool, priced per FFF below. Later ones zap the excess side, behind the same 5% price guard as TAO/SOL.
  - It isn't gated on settlements, because conversions are keeper-driven; after opening, it runs once per conversion.
- **EEE. How it's tested:**
  - A converter that already holds USDC plays the Jupiter swap.
  - A fixture of the Pyth price account is loaded at the real address (`tests/fixtures/make-pyth-fixture.cjs`, and `[[test.validator.account]]` in `Anchor.toml`).
  - Parsing, freshness, confidence and the minimum math are unit-tested.
  - The AMM's TAO/USDC depositor stand-in is **removed**: only `tao-treasury`'s authority can deposit protocol liquidity, tests included.
  - Real Jupiter and real Pyth still need testing on devnet or a mainnet fork before mainnet.

**Implemented (step 4c-i-b, 2026-09-24):**
- **Reading Pyth:** `tao-treasury/src/pyth.rs` reads the `PriceUpdateV2` bytes directly (layout from Pyth's source). Pyth's SDK crate lists support only up to Anchor 0.31.
- **New accounts and fields:** the treasury gains the USDC queue account (`[b"usdc_queue_usdc"]`), a per-transaction conversion record, the TAO/USDC price observation, and public totals (SOL converted, USDC received, USDC and TAO paired).
- **Unverified from the sandbox:** it has no mainnet access, so I couldn't check which program owns the sponsored SOL/USD account on mainnet. The code requires Pyth's receiver program. If that's wrong, conversions are refused (fails safe), and a devnet test shows it.

**Observed in testing: the TAO/USDC pool's opening price** (flagged for the dev, 2026-09-24):
- As first built, the first TAO/USDC deposit was set by the queue's own ratio (USDC received ÷ TAO queued), not by TAO/SOL's price at that moment.
- The two drift apart as TAO/SOL trades in the meantime. In the test, TAO/USDC opened at about a fifth of TAO/SOL's price, and arbitrageurs would take that gap from the protocol.

**FFF. Anchor the opening to TAO/SOL (dev, 2026-09-25).** Implemented the same day:
- `pair_usdc_liquidity` opens the pool at **TAO/SOL's time-weighted price (since the treasury's last TAO/SOL pairing) × Pyth's SOL/USD**.
- It deposits the largest amount of the queue that sits exactly at that price. The other side's remainder waits.
- After opening, USDC pairing runs **once per completed conversion**, so the remainder is paired later, with the next conversion's USDC, not zapped straight away.
- The test re-derives the opening price from the pool's own price record and the transaction's time, to the unit.
- *Honest limit:* anchoring to an average means that if TAO/SOL moved sharply just before the opening, the average trails the live price, and a smaller gap remains until arbitrage closes it. The live price was rejected as the anchor because it can be pushed around within a single transaction.

### 1.16 Daily operator payouts (step 4c-ii-a)

**Step 4c-ii decisions (dev, 2026-09-25):**
- **GGG. 4c-ii is split:** **4c-ii-a** operator payouts (this piece), and **4c-ii-b** variable stake plus the pause covering the AMM.
- **HHH. Daily payouts in two cranked steps** (roll call, then payout), with no claiming.
  - **(c), the dev:** only operators who operated during that 24-hour period are paid for it, **in proportion to the heartbeat periods they were present** (1–8 of the day's 8).
  - Everyone present all day gets an equal share, and a brief outage costs only that part of the day.
- **III.** Each day pays out **80%** of the role's pool. The remaining 20% rolls on as a running reserve.
- **JJJ.** An operator must still be active when paid. A share not paid stays in the pool.
- **KKK.** Variable stake values assets with **Pyth's averaged (EMA) SOL/USD price**, not a 24-hour average from the protocol's thin pools (slightly bends LL). Built in 4c-ii-b (§1.17).
- **LLL.** A permissionless crank recomputes the stake requirement. New registrations must meet it, and an operator found short gets 14 days of grace, then no fee pay until topped up. Never slashed. Built in 4c-ii-b.
- **MMM.** The pause stops swaps, new liquidity and USDC conversions, but never LP withdrawals or fee collection. Built in 4c-ii-b.

**Implemented (step 4c-ii-a, 2026-09-25; `tao-treasury/src/payouts.rs`):**
- **A payout day** is 8 heartbeat periods: 24 hours of on-chain time, about a minute in test builds.
- **`open_payout_day(role, day)`** (permissionless, only for the day that just ended, during its roll call): sets aside 80% of the role's pool that isn't already set aside for an earlier day, in SOL, USDC and TAO. `Treasury.keeper_committed` / `indexer_committed` track what's set aside, so days never overlap.
- **`roll_call(role, day)`** (permissionless, during the 24-hour roll call; 12 seconds in test builds), per operator:
  - It must be **active**.
  - It must meet its **7-day uptime threshold** (90% keepers, 95% indexers), **measured as of the day's last period**, so a heartbeat sent after the day doesn't disturb it.
  - It must be **present** in at least one of the day's periods. Its weight is the number of periods present.
- **`pay_operator(role, day)`** (permissionless, after the roll call): pays weight ÷ total weight of each token straight to the operator's own token accounts, which are created on first payout if missing.
  - An operator no longer active (unstaking, slashed or withdrawn) gets nothing, and its share stays in the pool.
  - The entry is closed and its rent refunded to whoever ran the roll call.
- **`close_payout_day`** returns any rounding remainder to the pool's free balance and refunds the day's rent.
- **Test builds:** heartbeat periods are now **8 seconds**, down from 60, so a test "day" is about a minute. Production is unchanged at 3 hours.

**Claude's calls (flagged 2026-09-25):**
- **Operators are paid in wrapped SOL** (plus USDC and TAO), straight to their associated token accounts. Their software can unwrap it.
- **Only the day that just ended can be opened.** If nobody opens a day during its roll call, that day pays nothing, and the funds simply roll into the next day. Keepers' software is expected to crank this daily.

### 1.17 Variable operator stake and the pause covering the AMM (step 4c-ii-b)

**Step 4c-ii-b decisions (dev, 2026-09-26 — all as recommended):**
- **NNN.** A permissionless treasury crank computes the stake requirement and pushes it to `tao-keeper` / `tao-indexer`, which accept it only from the treasury's authority PDA.
- **OOO.** Protocol assets are defined as for backing: the treasury's SOL/USDC reserves plus the SOL/USDC side of the protocol's LP positions, valued with Pyth's averaged (EMA) SOL/USD price. Refreshed at most once per payout day.
- **PPP. Enforcement:**
  - Registration must meet the current requirement.
  - A permissionless crank marks an operator whose stake is short. Its 14-day grace starts then.
  - After the grace, the operator gets no roll-call pay until it tops up. Adding stake clears the mark. Never slashed.
- **QQQ.** Each time keepers flip the pause, `tao-mining` relays it to `tao-amm`. While paused, the AMM refuses swaps and new liquidity (outside or protocol), and the treasury refuses USDC conversions and pairing. LP withdrawals and fee collection keep working.

**Implemented (step 4c-ii-b, 2026-09-26):**
- **`tao-treasury::refresh_stake_requirements`:** assets = SOL/USDC reserves + LP SOL/USDC sides, SOL valued at Pyth's EMA (same freshness and confidence checks as the spot price).
  - Requirement = max(floor, min(cap, assets × rate ÷ SOL price)).
  - Keepers: 0.05%, 0.5–2.5 SOL. Indexers: 0.10%, 1–5 SOL.
  - The results are recorded on the treasury, then pushed through `set_required_stake`, which only the treasury's authority can sign.
  - The math (`stake.rs`) is unit-tested against the Tokenomics examples ($100k → floors, $10M → caps) and an in-between case.
- **Registries:** they gain `required_stake_lamports`, which starts at the floor. `register` requires it.
- **Operators:** they gain `underfunded_since`.
  - Permissionless `check_stake` marks or clears it, and `add_stake` clears it once the operator is back above the requirement.
  - The roll call refuses an operator whose grace (14 days; 10 seconds in test builds) had run out by the day's end.
  - `is_active` is unchanged: an underfunded operator can keep working through its grace; only its pay stops afterwards.
- **The pause relay:**
  - `tao-amm` gains a `paused` flag and `set_paused`, which only `tao-mining`'s `[b"amm_pauser"]` PDA can sign.
  - `signal_pause` / `signal_resume` relay the flip when 2/3 is reached.
  - `swap`, `add_liquidity` and `add_protocol_liquidity` refuse while paused, so pairing refuses too. `begin_usdc_conversion` checks it explicitly.
  - `remove_liquidity` and `collect_protocol_fees` don't check it.
- **Honest limits:**
  - The grace-expiry refusal inside the roll call is unit-tested only (the grace rule) and follows the same path as the other roll-call refusals. An integration test would need a second payout day after the grace, which adds several minutes.
  - The variable part can only exceed the floor in tests by giving the treasury large reserves. The test does exactly that: it mints $10M of test USDC into the reserve and checks the caps.

### 1.18 Governance: proposals and time-weighted votes (step 4d-i)

**Step 4d split (dev, 2026-09-26 — as proposed):** **4d-i** voting power, parameter proposals, bounded execution · **4d-ii** voluntary and emergency wind-down, terminal state, burn-to-claim · **4d-iii** the upgrade process (decision X, §1.12). 4d-i is built in two pieces: **4d-i-a** proposals, votes and bonds; **4d-i-b** applying a passed change after its timelock.

**Step 4d-i decisions (dev, 2026-09-26):**
- **RRR. Voting power (as recommended):** any blessed wallet votes, with 1–4 votes by time since blessing (0–6 months, 6–12 months, 1–2 years, 2+ years) plus 1 if it mined in the last 30 days (5 at most). "Mined" means one of its attempts reached keeper consensus, win or lose. The docs say "wallet age"; the chain can only see time since blessing, so that's what counts.
- **SSS. Proposals (as recommended):** one bounded change to one governable setting each; 7-day voting; passes with a simple majority of weighted votes (a tie fails) and a **quorum of 5% of blessed wallets** voting. The quorum is **Claude's call** — the docs set none, and without one a handful of wallets could change a setting unnoticed.
- **TTT. Execution (as recommended):** a passed change waits a 2-day timelock (from the end of voting), then anyone can crank it in, signed by governance's `governance_authority` PDA. Keeper rotation size becomes a stored setting (4d-i-b).
- **UUU. Votes (as recommended):** one per wallet per proposal, final.
- **VVV. Stake bounds (as recommended):** only the stake's **variable rate** is governable, from 0 to double today's rate (keepers 0–0.10%, indexers 0–0.20%). The SOL floor and cap stay fixed as guardrails. *Resolves a contradiction:* §1.10 listed the floor and cap as governable, while the whitepapers' table used them as the governable bounds; neither gave bounds for changing them.
- **WWW. Proposal bond (the dev recalled the legacy build's bond; details as recommended):**
  - **a.** 2 SOL per proposal, fixed in code.
  - **b.** Refunded if the proposal reaches quorum and gets **at least 25% of the weighted vote FOR** (pass or honest loss). Forfeited if it misses quorum or is rejected by more than 75%. This is the legacy `server.py` rule. The dev first recalled "refunded only if it passes"; Claude flagged that this would also punish honest proposals that lose narrowly, and the dev chose the legacy rule.
  - **c.** A forfeited bond goes to the treasury's **pending SOL** (paired into the pools like a blessing gift), not burned.
  - Any blessed wallet may propose, **one open proposal per wallet** at a time. Account rent is always refunded.
- **XXX. (as recommended):** one open proposal per setting at a time, so two passed proposals can't race on the same setting.
- **YYY. (as recommended):** only wallets blessed **before** the proposal opened may vote on it (compared by slot). *Honest limit:* this stops blessing a batch of wallets mid-vote to swing it, not buying blessings ahead of time; each costs 0.1 SOL and blessing slots per window are scarce, so a bloc is slow and visible to build.

**Governable settings and bounds (as built, `tao-governance/src/rules.rs`):** swap fee 10–50 bps; keeper stake rate 0–10 bps; indexer stake rate 0–20 bps; keeper uptime 8,500–9,900 bps; indexer uptime 9,000–9,900 bps; rotation size 3–11.

**Implemented (step 4d-i-a, 2026-09-26):**
- **`tao-mining`:** `BlessingRecord` gains `last_mined_at`, stamped by `submit_fact` when one of the wallet's facts reaches consensus.
- **`tao-governance`:**
  - `initialize` (once, by anyone; stores no key with power).
  - `create_proposal(id, param, value)`: the proposer must have a blessing record; the value must be inside its bounds; the setting and the proposer must have no open proposal. The 2 SOL bond moves into the proposal account. The number of blessed wallets at that moment is recorded as the quorum's base.
  - `cast_vote(id, support)`: a blessed wallet, blessed in an earlier slot than the proposal, while voting is open. The vote receipt (PDA per wallet per proposal) makes a second vote impossible.
  - `finalize_proposal(id)` (permissionless, after voting): passed → waits for `executable_at` = end of voting + 2 days, bond held until applied; rejected → the proposal and the proposer's marker close at once, rent (and a refunded bond) to the proposer, setting freed. A forfeited bond goes straight to the treasury's pending SOL and is added to a public running total.
  - `close_vote(id)`: the voter reclaims its receipt's rent once voting has ended.
  - Events: `ProposalCreated`, `VoteCast`, `ProposalFinalized` (a rejected proposal's account closes, so its record lives in the logs).
- **Claude's calls:**
  - A "year" for vote weights is 365.25 days and "6 months" half of that.
  - A tie fails; quorum counts wallets (not weighted votes); a proposal's creation slot decides YYY.
  - Test builds (`test-timing`) shorten voting to 40 seconds and the timelock to 10 seconds; weights, quorum and the bond rule are unit-tested at production values.

**Step 4d-i-b decisions (dev, 2026-09-26 — all as recommended):**
- **ZZZ. Applying and closing:** once the timelock is over, anyone can crank `execute_proposal`. It applies the change through the owning program's setter, signed by governance's `governance_authority` PDA, then closes the proposal and the proposer's marker (bond and rent back to the proposer) and frees the setting. Each owning program re-checks the bounds itself. A change takes effect at the next window draw, stake refresh or roll call, never partway through one.
- **AAAA. No expiry:** a passed change can be applied any time after its timelock, by the keepers' software or anyone else.
- **BBBB. Governance during a pause:** proposing, voting, finalizing and applying all keep working while keepers have mining paused.

**Implemented (step 4d-i-b, 2026-09-26):**
- **`tao-governance::execute_proposal(id)`** takes the owning program and its account (`target_program`, `target`) and refuses the wrong program (`WrongTargetProgram`). The owning program verifies the account. Refused before the timelock (`TimelockNotOver`) or for a proposal that hasn't passed.
- **Where each setting now lives, and its only setter** (each accepts only governance's signer PDA, via the id and seed tao-amm already hardcoded; none of these programs depends on tao-governance):
  - Swap fee: `tao-amm` config — `set_fee` (built in 4b).
  - Rotation size: `tao-mining` `ProtocolConfig.rotation_size` (7 at launch) — `set_rotation_size` (3–11). `draw_rotation` now reads it (it takes the config account).
  - Stake rates and uptime thresholds: `tao-treasury` `Treasury` (`keeper_stake_rate_bps` 5, `indexer_stake_rate_bps` 10, `keeper_uptime_bps` 9,000, `indexer_uptime_bps` 9,500 at launch) — `set_governed_param`. `refresh_stake_requirements` and `roll_call` read them (`roll_call` now takes the treasury account).
- **Claude's calls:**
  - The uptime thresholds live on the treasury, not the keeper/indexer registries, because the treasury's roll call is the only place they're enforced. The registries' `KEEPER_/INDEXER_UPTIME_THRESHOLD_BPS` are now the launch values only, and the unused `is_fee_eligible` helpers were removed so there's one source of truth.
  - A unit test pins governance's setting codes and bounds to the owning programs' own checks, so the two can't drift apart.
- **Tests:** governance's integration tests moved to `tests/tao-voting.ts`, which runs last (so the settings it changes don't disturb the other files) and reuses the wallets `tao-mining.ts` blessed. It applies all five kinds of change, during a keeper pause, and shows rotation size 5 taking effect at window 3's draw.
- **Honest limits:** the new stake rate and uptime thresholds are checked as stored, not by running another stake refresh or roll call with them. Those would each need another test "day" (about a minute each). The code change there is reading the stored value instead of a constant.


### 1.19 Wind-down: how it starts and what stops (step 4d-ii-a)

**4d-ii split (dev, 2026-09-26 — as proposed):** **4d-ii-a** what starts a wind-down and what stops; **4d-ii-b** the terminal state (after the 7-day LP withdrawal period) and burn-to-claim.

**Step 4d-ii-a decisions (dev, 2026-09-26 — all as recommended):**
- **CCCC. Voluntary threshold — the docs' literal reading:** one wallet, one vote, and FOR must reach **60% of all wallets blessed when the vote opened**. Wallets that don't vote (including lost keys) count as "no". *Honest flag, accepted:* at hundreds of thousands of wallets this may never be reachable; a sunset can't be undone, and the keepers' emergency path covers real disasters.
- **DDDD. Same machinery as other proposals:** 2 SOL bond, 7-day vote, only wallets blessed before it opened, one wind-down proposal at a time. **No timelock** once it passes: the 7-day LP withdrawal period is the time to react.
- **EEEE. Emergency wind-down, option (a):** 2/3 of active keepers signal, and it takes effect immediately. A pause still in force after its limit also starts it, and **the pause limit goes from 7 to 14 days**. *Contradiction resolved:* the step-3c 7-day limit was shorter than a public bug fix's path (a 7-day vote plus a 2-day timelock), so a pause meant to fix a bug would have forced a wind-down before the fix could land.
- **FFFF. What stops:** new blessings, accelerations, window openings, swaps and new liquidity. The window already open still closes, settles and pays. LP withdrawals always work. Nothing more can be proposed. *(Amended by TTTT, 2026-09-27: code changes — upgrades, emergency upgrades, the freeze — can still be proposed; §1.21.)*
- **HHHH. Minting ends for good:** once every opened window has settled, mining's TAO mint authority is removed permanently, so the supply is fixed for burn-to-claim.

**Implemented (step 4d-ii-a, 2026-09-26):**
- **`tao-mining`:** `ProtocolConfig` gains `wound_down_at` (0 = running; final once set), `wind_down_reason` (1 vote, 2 keepers, 3 expired pause) and `wind_down_signals`.
  - `wind_down_by_governance`: only governance's signer PDA.
  - `signal_wind_down`: an active keeper, **only while paused**; 2/3 of active keepers starts it.
  - `wind_down_expired_pause`: anyone, once a pause has lasted 14 days (20 seconds in test builds).
  - All three keep the AMM paused through the same relay the pause uses. From then on `bless_wallet`, `accelerate`, `open_window`, `signal_pause` and `signal_resume` refuse (`WoundDown`), so the AMM's pause can never be lifted. Closing, finalizing, the lottery and payouts of windows already opened carry on.
  - `retire_mint_authority` (anyone): once winding down, with no window open and every opened window settled, removes the mint authority for good.
- **`tao-governance`:** a wind-down is a proposal with setting code 6 and value 1. Each wallet's vote weighs 1. It passes when wallets FOR are at least 60% of the wallets eligible, and is executable as soon as voting ends. `execute_proposal` sends it to `tao-mining` with the AMM accounts as remaining accounts. If the keepers or an expired pause already began the wind-down, it just closes the proposal (bond back). `create_proposal` refuses once winding down. The bond rule is unchanged (quorum and at least 25% FOR, counted in wallets).
- **Claude's calls:**
  - **The keepers' emergency wind-down happens during a pause.** A keeper emergency is a pause first (immediate protection), then the wind-down signals, which count only within that pause and reset when it's lifted. So stale signals from long-gone keepers can never add up. The docs only say "2/3 of active keepers signaling".
  - Operator payouts keep running during the LP withdrawal period, since keepers are still needed to settle the last window. What happens to the operator pools at the terminal state is for 4d-ii-b.
  - A parameter proposal that had already passed can still be applied after the wind-down begins (harmless: the AMM is paused, and no new windows open).
- **Tests:**
  - A full voluntary wind-down vote passes at exactly 60% of eligible wallets and is applied.
  - Everything that must stop is refused afterwards.
  - The open window still closes and settles, and minting then ends for good.
  - Keeper signals count and reset across a pause, and an early expired-pause attempt is refused.
- **Honest limits:** a wind-down can only happen once per test chain, so the keepers' 2/3 path and the expired-pause path are integration-tested up to their thresholds and refusals, not all the way through. Once past their checks, both call the same `start_wind_down` code the voluntary vote runs end to end. The 60% rule is unit-tested at production scale (135,000 of 225,000).


### 1.20 Terminal state and burn-to-claim (step 4d-ii-b)

**Step 4d-ii-b decisions (dev, 2026-09-26 — all as recommended):**
- **IIII. Pooling everything:** 7 days after the wind-down begins, permissionless cranks take the protocol's LP out of both pools. They move all protocol SOL and USDC (reserves, pending SOL, queues, the LP proceeds, the operator pools) into two claim vaults, and burn all protocol-owned TAO (waiting room, queue, the LP's TAO, the operator pools' TAO). Operator payouts end then.
- **JJJJ. Claims paid in kind:** burning X TAO pays X ÷ TAO supply of *each* vault, SOL and USDC. No price is needed, and every TAO gets the same share whenever it's claimed. SOL is paid as plain SOL. *Replaces* the docs' dollar-valued split, which needed a price feed that could be pushed around at the worst moment.
- **KKKK.** The 10M burn floor doesn't apply to exit burns.
- **LLLL.** LP withdrawals work forever. Outside LPs who miss the 7 days take their TAO and SOL/USDC out later and can then claim.
- **MMMM.** Claims never expire, and nothing sweeps the vaults.

**Implemented (step 4d-ii-b, 2026-09-26):**
- **Notice:** every way into the wind-down now also calls `tao-treasury::record_wind_down` (signed by tao-mining's notifier PDA, like settlement notices). The treasury records `wound_down_at`; the terminal state begins 7 days later (30 seconds in test builds).
- **`tao-amm::withdraw_protocol_liquidity`:** only the treasury's authority, the protocol's depositor. It burns all of the protocol's LP in one pool and pays its share of both reserves to the treasury's accounts. It works while paused, like every withdrawal.
- **`tao-treasury`, permissionless, in order:**
  1. `withdraw_protocol_lp` (once per pool): the TAO goes to the waiting room, the SOL or USDC to the matching reserve.
  2. `sweep` (once per account; needs both pools' LP out): any token account the treasury's authority owns. Wrapped SOL is closed into **pending SOL**, which is the SOL claim vault (plain SOL). USDC moves into the **USDC reserve**, the USDC claim vault. TAO is burned.
  3. `open_claims`: requires TAO minting to have ended (`retire_mint_authority`) and each of the 12 treasury accounts to be empty or closed, so the first claimer and the last get the same share.
  4. `burn_to_claim(amount)`: burns the caller's TAO and pays amount × vault ÷ supply of each vault, rounded down (rounding stays for later claimers). The caller's USDC account is created if missing.
- `open_payout_day` refuses once the terminal state has begun.
- Public totals: protocol TAO burned, TAO burned by claims, SOL and USDC claimed. Events: `ClaimsOpened`, `Claimed`.
- **Claude's calls:**
  - The claim vaults are the existing pending SOL account and USDC reserve, not new accounts. Anything that still lands in pending SOL later (slashed stake, a forfeited bond) simply adds to the SOL claims.
  - `sweep` takes any token account the treasury's authority owns rather than a fixed list. That's safe because only the treasury's own accounts, or donations to it, can have that owner. `open_claims` then checks the fixed list of the treasury's 12 accounts.
  - Pending SOL's small rent floor stays behind and isn't claimable.
  - The window already open at the wind-down pays in TAO and settles first. Claims can't open until minting has ended, so that TAO is counted.
- **Tests:**
  - The whole path runs end to end after the voluntary wind-down: withdrawal refused during the LP period, then LP out of both pools, then all 12 accounts swept (supply drops by exactly the protocol TAO; SOL and USDC land in the vaults to the lamport and unit).
  - Claims are refused before opening, and opening is refused before everything is swept.
  - Two holders claim in turn, each paid exactly amount × vault ÷ supply, with the same per-TAO share.
  - The in-kind math is unit-tested over five claims of very different sizes (the same share each time, only a few units of dust left).
- **Honest limit:** the test chain's USDC reserve holds the payouts test's $10M of stand-in USDC, so the claim amounts in the test log are large. That's test data, not protocol economics.


### 1.21 The upgrade process and the genesis record (step 4d-iii)

**Step 4d-iii decisions (dev, 2026-09-26 — all as recommended):**
- **NNNN. Governance holds every upgrade key.** At launch, each program's upgrade authority is handed to governance's `governance_authority` PDA (one command per program), and after that no person holds it. Anyone can upload a patched program as a buffer. An upgrade proposal pins that exact buffer, the vote is on precisely that code, and once it passes and waits out its timelock, a crank installs it, signed by governance.
- **OOOO. A higher bar for upgrades (Claude's call; the docs set none):** 2/3 of weighted votes FOR, and a 10% quorum of blessed wallets (settings need a simple majority and 5%).
- **PPPP. Timelock stays 2 days**, so a fix (7-day vote + 2 days) lands inside the 14-day pause limit (EEEE).
- **QQQQ. The genesis record:** a permanent account written once at launch, recording the fixed economics and the exact text. With the §1.12 caveat: it binds only code that honours it; the real protection is the public patch, the vote and the timelock.
- **RRRR. A freeze proposal**, with the same high bar, removes all six upgrade keys for good. It's the community's way to reach true "deploy once, run forever" once it trusts the code.
- **SSSS. An emergency patch lane for the first 12 months.** The dev floated "dev bug fixes for a set time, then sunset that privilege". Claude advised against a dev-held key (a single target for attackers, it contradicts no-admin-keys, possible legal exposure) and against an automatic freeze (unforgiving). The dev chose Claude's reshaped fast lane:
  - It's open only while the keepers have the protocol paused (a pause is immediate and stops the damage first).
  - Voting lasts 2 days and the timelock 1 day, so a fix lands in about 3 days.
  - It has the same 2/3 and 10% bar.
  - Anyone can submit, the dev included. No person is privileged.
  - It expires on its own 12 months after Genesis starts.

**Decided (dev, 2026-09-27 — all as recommended):**
- **TTTT. Code changes stay possible during a wind-down.** Upgrade, emergency-upgrade and freeze proposals are still accepted once winding down, with the same bar; setting changes and a second wind-down are not. *Amends FFFF.* Otherwise a bug in the wind-down, the terminal state or burn-to-claim could never be fixed while funds are at stake.
  - *Claude's call:* a wind-down counts as "the protocol is stopped" for the emergency lane, so the lane works during a wind-down too (after a wind-down begins, keepers can't pause any more).
- **UUUU. A voter minimum for upgrades:** normal upgrades and the freeze also need **at least 100 wallets voting**, on top of 10%. The emergency lane is exempt, so an early bug can still be fixed while paused. Honest consequence: until 100 wallets vote, only the emergency lane can upgrade anything. (Test builds use 8 voters; the production 100 is unit-tested.)
- **VVVV. Eternal Journey burn share: 50%** of the TAO fees at each chapter's end, the other 50% back into liquidity. This matches `TAO-Tokenomics-v2.md` and the dev's own words from November 2025 ("the protocol burns 50% of the tao collected in fees. the other 50% obviously goes back into liquidity"). Built in 4e.

**Also raised to the dev (2026-09-26):**
- **Before mainnet** (dev's question on post-launch fixes): a long devnet run with production timing on the Athena tower; mainnet-fork tests for Jupiter and Pyth; an outside security audit (recommended); and keeper software that signals a pause on impossible states.

**Implemented (step 4d-iii-a, 2026-09-26): the genesis record.**
- `tao-mining::record_genesis`: anyone, once (PDA `[b"genesis"]`, `init`). It records:
  - supply, decimals, 5,288 characters and 81 chapters;
  - the flat reward (12,500,000 / 661 TAO) and the reward split (10 / 54 / 31.5 / 4.5% as basis points);
  - the blessing gift and the wallet cap;
  - the maturation and acceleration constants and the 1/16 odds;
  - the reporting grace and roll size (`reporting_grace_slots`, `outcome_roll_slots`; these replaced `resolution_delay_slots` on 2026-09-27, KKKKK) and the window, meditation and countdown timings;
  - the 10M burn floor (new constant `BURN_FLOOR_UNITS`, for 4e);
  - the SHA-256 of the full text (a constant checked against `data/chapters.json` by a unit test);
  - the SHA-256 of the per-character hex table, computed on-chain from the table the program mines against;
  - a flag that is true only for a test build.
- No instruction writes to it afterwards; the integration test checks that `record_genesis` is the only instruction that touches the account.
- Unit tests pin the recorded split to what `split_reward` actually pays, and the text hash to the file. The integration test re-derives both hashes from `data/chapters.json` off-chain and compares.

**Implemented (step 4d-iii-b, 2026-09-26): upgrades, the emergency lane, the freeze.**
- **Three new proposal kinds in `tao-governance`:** upgrade (code 7), emergency upgrade (8) and freeze (9). For an upgrade, the value is the program's index (0 mining, 1 keeper, 2 indexer, 3 treasury, 4 AMM, 5 governance).
- **Creating an upgrade** takes the buffer and the target's ProgramData account:
  - The target's upgrade key must already be governance's signer PDA.
  - **The buffer's write authority must also be governance's PDA.** From then on nobody but governance can change or close it, so the vote is on exactly those bytes.
  - *Bends NNNN's wording:* the proposal pins the buffer this way rather than by hashing it on-chain (hashing a program-sized buffer inside one transaction risks the compute limit). The guarantee is the same: the bytes can't change. Anyone can dump the buffer and check its SHA-256 off-chain.
- **Emergency upgrades** are accepted only while mining is paused and within 12 months of Genesis starting.
- **Voting, finalizing and applying:**
  - Code changes need a 10% quorum and FOR of at least 2/3 of weighted votes. Voting and timelock: 7 + 2 days normally; 2 + 1 days in the emergency lane (40 s + 10 s and 15 s + 5 s in test builds).
  - A rejected upgrade closes its buffer, and the uploader's SOL goes to the proposer.
  - `execute_proposal` calls the loader's `Upgrade`, signed by governance's PDA; the buffer's leftover SOL goes to the proposer (who paid for the upload).
  - A freeze calls `SetAuthority` with no new authority on all six ProgramData accounts. Governance then records `frozen`, and no code change can be proposed again.
- **`loader.rs`:** the upgradeable loader's layouts and the three instructions, with no SDK dependency; unit-tested, and the six program ids are checked against `Anchor.toml`.
- **Launch step (for the deploy checklist):** after deploying, run `solana program set-upgrade-authority <program> --new-upgrade-authority <governance_authority PDA>` for each of the six programs. Deploy with a generous `--max-len` so later patches fit (a bigger patch otherwise needs the program extended first).
- **Tests:**
  - They perform the launch handover.
  - A buffer that isn't pinned is refused, and so is an emergency upgrade while not paused.
  - A normal upgrade of `tao-indexer`, and an emergency upgrade, made during a pause, of **`tao-governance` itself**. Both install (the deploy slot moves forward, and the buffer is consumed).
  - Then the freeze: all six upgrade keys are gone, and new code proposals are refused.
- **Honest limits:**
  - The tests upgrade programs to their own bytes. That proves the mechanism, not a behaviour change.
  - A *rejected* upgrade's buffer-closing path is only compiled and reviewed, not integration-tested (it would need another 50-second vote cycle).
  - *Resolved by TTTT (2026-09-27, step 4d-iv):* code changes can now be proposed during a wind-down.

**Implemented (step 4d-iv, 2026-09-27): TTTT and UUUU.**
- `create_proposal` refuses only setting changes and a new wind-down once winding down (`allowed_while_winding_down`).
- The emergency lane accepts a keeper pause *or* a wind-down (`emergency_stop_in_force`).
- `quorum_for` adds the 100-voter minimum (`MIN_CODE_CHANGE_VOTERS`) for normal upgrades and the freeze.
- **Tests:** unit tests cover all three rules at production values. The integration test shows that after the wind-down, a setting change is still refused as `WoundDown`, while an upgrade or freeze proposal gets past that check and is refused only because the programs were frozen earlier in the suite.


### 1.22 The Eternal Journey (step 4e)

**4e split (Claude, 2026-09-27):** **4e-i** mining side (the switch, ceremonial windows, blessing's end, notices to the treasury); **4e-ii** treasury side (the 50/50 split, the burn vault, chapter burns, the 10M floor).

**Step 4e decisions (dev, 2026-09-27 — all as recommended):**
- **WWWW. What burns:** the TAO the protocol receives from its fee share. At each chapter's end, 50% of it burns and 50% goes back into the pools (VVVV). Trading fees paid in TAO that stay in the pools belong to every LP and aren't the protocol's to burn.
- **XXXX. Ceremonial mining:** windows keep opening and closing, cycling the text from character 1 again, with the 12-hour meditations between chapters. Facts are still reported and outcomes still resolved and recorded, but nothing is minted or paid and there's no reward (so the lottery pays nothing).
- **YYYY. Blessing ends with Genesis:** the blessed set is fixed forever. Blessed wallets keep their votes. No new blessings, and no accelerations.
- **ZZZZ. The chapter burn is a crank,** open to anyone once a chapter's last window has closed. It burns only down to the 10M floor; the rest goes back into the pools.
- **AAAAA. The switch is automatic** when window 5,288 closes. From then on the treasury's TAO goes to the burn vault instead of being paired.
- Operators keep earning from AMM fees exactly as in Genesis.

**Implemented (step 4e-i, 2026-09-27):**
- **The switch:** closing the 5,288th window sets the phase to the Eternal Journey and records `eternal_journey_at`. It also starts a meditation: every chapter end, including chapter 81's, now has one, and `next_window_earliest_at` no longer returns "Genesis over".
- **Ceremonial windows:**
  - `open_window` works in both phases. Window *i* mines character *i* mod 5,288 (`window_target`).
  - An Eternal Journey window is marked `ceremonial`, opens no blessing slots, doesn't count as a new reveal, and finalizes with a reward of 0.
- **Blessing and acceleration** refuse in the Eternal Journey (`BlessingEnded`, `AccelerationEnded`).
- **Minting ends** when every *Genesis* window has settled. A new `genesis_windows_settled` counter drives this; `windows_settled` keeps counting ceremonial windows. *A bug this would otherwise have caused:* if the first ceremonial window had settled before the last Genesis window, the old counter would have destroyed the mint authority while that Genesis window still had rewards to mint.
- **Notices to the treasury** (`close_window` now takes the treasury accounts): `record_eternal_journey` once, and `record_chapter_end` at each ceremonial chapter end. Each chapter end will allow one burn (4e-ii).
- **`test_fast_forward` (Claude's call, flagged to the dev):** reaching character 5,288 for real would take 5,288 test windows (days). This test-only instruction jumps the counter forward by writing one settled stub window carrying the previous window's keepers.
  - It **always fails in a production build** (`TestOnly`). The `test-timing` build that allows it must never be deployed, and the genesis record states publicly which kind of build is live.
  - In Genesis it stops at least one window short of the end, so the real switch is what's tested.
- **Tests** (the Eternal Journey block in `tests/tao-voting.ts`):
  - Fast-forward to the last character, which runs for real: chapter 81, one blessing slot.
  - Its close switches to the Eternal Journey with a meditation and tells the treasury.
  - Settling it mints exactly the final character's reward (the 8-unit remainder included) and then destroys the mint authority.
  - Blessing and acceleration are refused.
  - Fast-forward to character 59 of chapter 1, second time round: the window is ceremonial with no blessing slots. Its close reports chapter 1's end and starts a meditation. It settles with a reward of 0 and the supply unchanged.
  - The wind-down test now finds minting already ended (`MintAlreadyRetired`). Retiring the mint after a wind-down *during* Genesis is covered by its unit-tested condition and the same revoke helper this test exercises.
- **Honest limit:** no facts are reported in the ceremonial windows here (the fast-forwarded windows' keepers are the rotation's, not reliably ones the test holds). Fact reporting and outcome resolution run the same, unchanged code as in Genesis; only the reward differs, and that is tested.

**Implemented (step 4e-ii, 2026-09-27): the burns.**
- **`initialize_burn_vault`** (once, anyone): the chapter burn vault, a TAO account (PDA `[b"burn_vault"]`) owned by the treasury's authority.
- **`route_eternal_tao`** (anyone, Eternal Journey only, not after a wind-down):
  - It takes the TAO that has reached the waiting room since the last routing (the treasury's share of the protocol's fees).
  - Half goes to the burn vault, half is earmarked for the pools (`ej_tao_for_pools`).
  - Once supply is at the 10M floor, all of it is earmarked.
- **`pair_liquidity` in the Eternal Journey** pairs only the earmarked TAO (as in Genesis, with any pending SOL). So the burn half can never be paired by a crank that runs first.
- **`burn_chapter`** (anyone, once per reported chapter end): burns the whole vault, but only down to exactly 10M supply. Anything it can't burn goes back to the waiting room, earmarked for the pools.
- The floor constant lives in both programs and a unit test pins them equal. Burns stop after an ended wind-down begins (the terminal sweep burns all protocol TAO anyway).
- `open_claims` now also requires the burn vault to be empty, and the terminal sweep burns it.
- **Tests:**
  - Routing puts exactly half in the vault, and a second routing finds nothing new.
  - Pairing takes only the earmarked half (`pairable_tao`, unit-tested), and the vault is never touched.
  - **Honest limit:** in the suite, pairing may be refused by the 5% price guard. The pools' price moved during the pools tests, long after the treasury's last pairing, and the time-weighted average lags. The test accepts either outcome and checks the vault both ways.
  - **Observation for the dev (not a new bug; it's 4c's guard):** after a long gap with no pairing and a real price move, pairing waits until the average catches up. In production the gap is one window (3 hours), so this should be brief.
  - The chapter burn removes exactly the vault from the supply, and a second burn waits for the next chapter end.
  - Unit tests: the 50/50 split and the floor (a burn that would cross 10M stops at exactly 10M; repeated burns from 100M total exactly 90M).
- **Claude's call:** the pools' half is paired by the existing `pair_liquidity` crank (with its 5% price guard), not zapped in by the routing crank. That keeps one pairing path and one manipulation guard.
- **Claude's call — the floor in test builds is 1,000 TAO.** A local test chain mints only a few windows' rewards (about 100,000 TAO), far below 10M. With the real floor, no burn could ever happen in the integration tests; the first run showed exactly that, and the test was wrong, not the program. The production 10M floor is unit-tested, and the genesis record of a test build shows the test floor.

### 1.23 Step 5 start: daemon decisions and operator keys (2026-09-27)

**Decisions (dev, 2026-09-27):**
- **BBBBB. Participation score stays `attempts^0.7`** (as built, §1.6). The dev's reasoning: a wallet that keeps transacting almost always matches (the chance of no match in *n* attempts is (15/16)^*n*: 4% at 50, 0.16% at 100), so the curve mostly shapes shares among light and moderate wallets. The legacy `server.py` used `sqrt(attempts)`; the docs said 0.7, and an early session went with the docs without asking. This decision settles it. **For the simulation bot (dev's observation):** in a crowded window, not matching can pay more than matching. Example (before maturation): 1,000 wallets with 20 attempts each → about 725 winners share the 54% hash pool (about 14 TAO each), while about 275 non-winners share the 31.5% participation pool (about 22 TAO each). People can't choose to lose, but they can choose how many transactions to send; the simulation should look for a learnable "best" attempt count.
- **CCCCC. Daemons in TypeScript (Node 20 — corrected to Node 22 on 2026-09-29, see 5e),** reusing the Anchor client and program interfaces the tests use.
- **DDDDD. One `daemons/` folder** with shared code and three programs to run (keeper, indexer, watcher); the simulation bot in `sim/`.
- **EEEEE. A mining attempt is a transaction that succeeded, with the blessed wallet as its fee payer** (dev's version). Failed transactions and transactions the wallet only co-signed don't count. One transaction counts for at most one wallet.
- **FFFFF. Watch blessed wallets directly** (dev): the indexer asks for each blessed wallet's own transactions and reads nothing else on the chain. With the shared per-window roll (KKKKK), scanning can rotate through the wallets on any schedule during a window (about 9 lookups a second for 100,000 wallets). Mainnet still needs some RPC endpoint (Athena can't hold a copy of mainnet), but an ordinary, interchangeable one, including one an operator runs, not a specialized streaming service.
- **GGGGG. Indexers report candidate facts; every keeper checks each one against the chain itself before voting.** This keeps the roles of §1.2 and keeps 2/3 consensus meaningful (keepers that all trust one indexer would prove nothing).
- **HHHHH. Each daemon keeps its own SQLite file,** so it can resume after a crash without rescanning.
- **IIIII. First target: a local validator with test timing,** then devnet with production timing once 5a–5d are stable.
- **JJJJJ. Separate signing and cold keys for operators** (details J1–J3, all as recommended — built 2026-09-27, below).
- **KKKKK. One shared outcome roll per window,** taken after the window's reporting deadline, replacing the per-transaction roll of §1.3. Keeps both protections: nobody can know the roll when signing (no grinding), and every fact is locked in before the roll exists (decision O's principle, applied once per window). Cost: people learn win or lose after the window's deadline, not about a minute after their transaction. *(Built 2026-09-27; §1.3.)*
- **LLLLL. Reporting deadline 30 minutes after a window closes** (was 10). Mining in the next window isn't delayed; only that window's payouts come later.
- **MMMMM. The roll mixes 32 consecutive produced block hashes,** starting at the first block after the deadline, saved on the window in one transaction. Solana gives each block producer 4 slots in a row, so the roll spans about 8 producers (Claude's call, adopted by the dev). *Correction (Claude, 2026-09-27): when proposing this, Claude said all 8 producers would have to collude. That overstated it: the producer of the last slots can still try to steer the roll (§1.3). The fixed roll position is what keeps anyone from choosing to be that producer.*

**Step 5 pieces (Claude, 2026-09-27):** JJJJJ (program change) → KKKKK (program change) → **5a** shared client code and the keeper's window routine → **5b** indexer scanning and the fact pipeline → **5c** treasury, AMM and governance cranks → **5d** auto-pause watcher → **5e** setup on Athena → **5f** simulation bot, long runs and the report.

**What an operator's daemon can and can't do (reviewed 2026-09-27, for the dev's question).** Each daemon holds one key: its operator's signing key. No admin key exists anywhere, so that key can never mint, move treasury/AMM/vault funds, upgrade programs, change settings, or decide outcomes (`test_fast_forward` fails in production builds). What it can do: vote on facts, open/close/finalize windows, heartbeat, and signal a pause or (during a pause) a keeper wind-down. **Risk to plan for at launch:** anyone holding 2/3 of the active keepers' signing keys can pause and then wind down the protocol, and 2/3 of a window's committee can vote invented transactions for their own blessed wallets (they still can't pick outcomes). If one machine holds most keeper keys early on, that machine is the protocol's weak point; the fix is independent operators (5e and the launch checklist).

**Implemented (JJJJJ, 2026-09-27): cold keys for keepers and indexers.**
- `KeeperOperator` and `IndexerOperator` gain `withdraw_authority`, the operator's **cold key**. `register(stake, withdraw_authority)` sets it; it must be set and must differ from the signing key (`WithdrawAuthorityMustDiffer` — **Claude's call:** enforced, so the split can't be skipped by accident).
- **J1:** `set_withdraw_authority` — only the current cold key can name a new one.
- **J2:** `begin_unstake` is signed by the cold key, so a stolen signing key can't knock the operator off duty.
- **J3:** `withdraw` is signed by the cold key and returns the stake and rent to it. `add_stake` can be funded by anyone. `tao-treasury::pay_operator` pays the day's share only into the cold key's token accounts, read from the registration at payment time (`WrongPayee` otherwise).
- The signing key keeps everything a daemon needs: heartbeats, votes, window duty, pause signals. It's still the key the registration (PDA) and the keeper list are built on.
- **If a signing key is stolen:** the cold key starts an unstake (off duty at once, nothing more the thief can do), withdraws after 7 days, and the operator registers again with a new signing key. The thief can still get that operator slashed by double-voting before the unstake; the stake then goes to protocol liquidity, never to the thief.
- **Tests:** registration refuses a missing or reused cold key; anyone can add stake; the signing key and a stranger can't unstake, withdraw or change the cold key; the cold key can hand over to a new one, after which the old one is powerless; withdrawal pays the cold key exactly stake + rent and the signing key nothing; daily pay goes to the cold key and is refused for the signing key or anyone else. The test suite derives each operator's cold key from its signing key (`tests/cold-keys.ts`); real operators use an unrelated key kept offline.

**Implemented (KKKKK–MMMMM, 2026-09-27): one outcome roll per window.**
- New constants: `FACT_REPORTING_GRACE_SLOTS` (4,500; 15 under test-timing) and `OUTCOME_ROLL_SLOTS` (32). `RESOLUTION_DELAY_SLOTS`, `FACT_SUBMISSION_GRACE_SECS` and `FINALIZE_DELAY_SECS` are gone. The config and genesis record carry `reporting_grace_slots` and `outcome_roll_slots` instead of `resolution_delay_slots`.
- `MiningWindow` gains `facts_confirmed`, `facts_resolved`, `roll_target_slot`, `roll_first_slot`, `roll`, `roll_captured`.
- `close_window` fixes `roll_target_slot` = close slot + grace + 1.
- `submit_fact`: while the window is open, as before; after close, every vote must come by the deadline slot (`FactSubmissionClosed`). The per-fact "first vote within 150 slots" rule (decision O's check) is removed. Reaching consensus counts `facts_confirmed`.
- New `capture_outcome_roll` (anyone): the 32-slot roll, with skipped slots passed over and a re-arm if it aged out.
- `resolve_outcome`: SHA-256(signature ‖ roll); needs the roll (`OutcomeRollNotYetDue`); counts `facts_resolved`. The fact's `outcome_slot` now records the roll's first slot.
- `finalize_window`: after the deadline slot (`FinalizeNotYetDue`), and only when every confirmed fact is resolved (`OutcomesPending`).
- **Tests:** Rust unit tests for the roll (the 32 slots in order, skipped slots passed over, waiting for all 32, expiry). Integration: no outcome and no roll while the window is open; the roll's target is fixed at close; after the deadline even a vote completing an earlier fact is refused; finalizing waits for the roll and every resolution; the test re-derives the roll off-chain from SlotHashes and each of window 0's three outcomes from it; a fact reported 60 slots after landing (past the old limit) is accepted.
- **Honest limit:** a local validator skips no slots, so the skipped-slot path is covered by unit tests only.

**Step 5a decisions (dev, 2026-09-27 — all as recommended):**
- **NNNNN. One local setup script** brings a fresh local chain to the start of Genesis: all programs initialized, 7 keepers and 1 indexer registered (each with its own cold key), Genesis started.
- **OOOOO. One keeper per process,** one signing key each, the way real operators will run them; a launcher starts the 7 locally.
- **PPPPP. Chores go to the window's on-duty keepers:** one lead per chore (picked by window number, so the work spreads), the others step in only when it's overdue. *Claude's calls on the details:* back-ups step in one at a time, in rotation order after the lead, each after one more delay (10 seconds locally, 2 minutes in production); off-duty keepers come last, and only where the program allows them (after its 30-minute liveness fallback for opening/closing; any time for the permissionless chores).
- **QQQQQ. Daemons check the chain every few seconds** (2 locally, 10 in production) rather than holding live subscriptions.
- **RRRRR. Key files live outside the repo** (`$TAO_HOME`, default `~/.tao/localnet`); each signing key pays its own small fees, and the daemon warns when its balance runs low. Key protection on Athena is 5e.
- **SSSSS. "5a works" means** an unattended local run: 7 keeper daemons carry windows 0–4 to settlement, with a stand-in reporter giving them facts to settle, then checks (every window settled, TAO supply exact).
- **TTTTT. Copies of the program interface files in `daemons/idl/`,** with a test that fails if they drift from the build.

**Implemented (step 5a, 2026-09-27): the keeper daemon.** Details in `daemons/README.md`.
- `daemons/src/keeper.ts`: every tick it sends the period's heartbeat; opens the next window, draws its rotation and closes it; and settles each closed window in order: capture the outcome roll (once 32 blocks exist after the deadline), resolve every confirmed fact, finalize, draw the lottery, pay every participant, close the facts for their rent. It re-reads each item just before acting, and treats "someone else already did it" as done.
- Each daemon keeps its own SQLite file (HHHHH): when it first saw each chore due (for the step-in delays), what it did, and the oldest window it hasn't finished with, so a restart resumes where it stopped.
- Scripts: `start-localnet.sh` / `stop-localnet.sh`, `localnet-setup.ts`, `launch-keepers.ts`, `sync-idl.sh`, and `e2e-5a.sh` (the whole check in one command). New dev dependencies: `better-sqlite3`, `ts-node`.
- **The end-to-end check** (`e2e-5a.sh`, about 7 minutes): setup; 7 daemons; six blessed wallets transacting at random, with a **stand-in reporter** voting their transactions in as facts using the on-duty keepers' keys (the real indexer → keeper pipeline is 5b). **keeper-1 is stopped in window 2 and restarted in window 4**, so the others must cover its chores and it must resume from its database. It passes when windows 0–4 are all settled with every confirmed fact resolved, each minted exactly one character's reward, the TAO supply equals exactly what the windows minted, no fact or participation records are left for them, every keeper sent heartbeats, and every daemon is running at the end. It writes `$TAO_HOME/e2e-5a-report.json`.
- **Results in the sandbox:** passed 3 times. Typical run: 16–22 confirmed facts per window, 0–2 hash winners per window, about 50–100 chores per keeper.
- **Found while building (fixed before delivery):** in the first run every keeper piled onto the same resolve chores once the step-in delay passed (harmless — the extra attempts were refused in simulation, so no fees were paid — but noisy). Fix: back-ups step in one at a time, and every item is re-read just before acting. Refused attempts fell from hundreds to about one per run.
- **Honest limits:** the stand-in reporter trusts itself, so the fact pipeline isn't tested until 5b. Treasury pairing, operator payout days, and the other cranks aren't run yet (5c), so pending SOL simply accumulates in these runs. Only test timing has been run; production timing waits for the devnet run.
*(Since 5b, `e2e-5a.sh` is replaced by `e2e.sh`, which runs the real indexer instead of the stand-in reporter; see below.)*

**Step 5b decisions (dev, 2026-09-27 — all as recommended):**
- **UUUUU. How the indexer scans:** it keeps the blessed-wallet list up to date from the chain, walks it in batches asking each wallet only for transactions since it last looked, and completes a full pass every 20 minutes in production (so one last pass after a window closes fits inside the 30-minute deadline). It keeps only transactions that succeeded with the blessed wallet as fee payer (EEEEE).
- **VVVVV. The indexer serves candidate facts over HTTP** (a read-only list per window); keepers poll it.
- **WWWWW. Keepers check every candidate on the chain themselves before voting:** the transaction exists and succeeded, the wallet paid the fee, it landed at the reported slot while the window was open, and the wallet was blessed before it landed.
- **XXXXX. Keepers read every indexer on their list and merge the results;** every claim gets the same check.
- **YYYYY. Fact rent as built:** the first keeper to vote pays each fact's small deposit (~0.004 SOL) and gets it back when the fact is closed after settlement.

**Implemented (step 5b, 2026-09-27): the fact pipeline.**
- `daemons/src/indexer.ts`: refreshes the blessed wallets from their blessing records; each tick scans a batch (a full pass every 4 seconds locally, 20 minutes in production), paging through everything since the wallet's last-seen transaction, oldest first. It keeps a transaction only if it succeeded, the wallet paid the fee, it came after the blessing, and it landed while a window was open. A transaction newer than the indexer's latest view of the windows waits for the next pass, and one not yet retrievable is retried, so nothing is skipped by a timing accident. Serves `GET /facts?window=N` and `GET /health` on port 8765 (not 8900: that's the local validator's websocket port). Sends its own heartbeats.
- Keepers (`keeper.ts`): read `$TAO_HOME/indexers.json` (or `TAO_INDEXERS`) *(since 2026-10-06 every active indexer's own address, from the chain - 13A)*, fetch each open or still-reportable window's candidates from every indexer, and vote only while they're on the fact's committee and only for claims that pass the chain check above. Each decision is stored in the keeper's database, so a claim is checked once.
- **Found while building (fixed before delivery; Claude):** merging candidates by signature alone would let a lying indexer, listed first, report a real transaction with a wrong slot; keepers would reject that version and never look at the honest one. Claims are now merged and remembered by the whole claim (signature, wallet, slot), and the test lists the lying indexer first on purpose.
- **The end-to-end check** (`daemons/scripts/e2e.sh`, about 7 minutes) now runs the real indexer, plus a **lying indexer listed first** that reports signatures that don't exist, failed transactions, transactions the wallet didn't pay for, and real transactions with the wrong slot or the wrong wallet. The run also sends real failed and not-paid-for transactions to the blessed wallets. It passes only if every good transaction (succeeded, paid by the blessed wallet, landed while a window was open) became a confirmed fact in the right window with the right wallet and slot, **nothing else was confirmed**, the keepers rejected lies, and all of 5a's checks hold (settlement, exact supply, nothing left behind, heartbeats including the indexer's, keeper-1 stopped and restarted).
- **Results in the sandbox:** passed 3 times. A typical run: 164 good transactions → 164 confirmed facts (5 votes each); 108 bad transactions and about 490 lies → none confirmed.
- **Honest limits:** keepers check claims against their own RPC connection, so each keeper should use an RPC it trusts (on mainnet: its own provider, not the indexer's). Votes race: once 5 of 7 have voted, the other two are refused in simulation (no fee), which shows up as "refused" in the report. Scanning timing has only been tested at test speed with 6 wallets; scale is 5f's job.

**Step 5c decisions (dev, 2026-09-27 — all as recommended):**
- **ZZZZZ. Keepers run the treasury, AMM and governance chores,** with the same lead-and-back-up rule as the window chores.
- **AAAAAA. All the permissionless chores:** pairing after settlements, the USDC conversion and TAO/USDC pairing, fee collection, the daily payout days, stake refreshes, executing passed proposals, and the Eternal Journey's routing and chapter burns.
- **BBBBBB. The USDC conversion is built now and tested locally with stand-ins** (the keeper already holds stand-in USDC); the real Jupiter route is tested in the pre-mainnet fork run.
- **CCCCCC. A crank that keeps failing is retried with growing delays** (10 s, 20 s, … up to an hour) and never holds up window work.

**5c split (Claude, 2026-09-28):** **5c-i** treasury and AMM chores; **5c-ii** governance (finalizing and executing proposals) and the Eternal Journey's routing and burns.

**Implemented (step 5c-i, 2026-09-28): treasury and AMM chores** (`daemons/src/cranks.ts`, run by every keeper after its window work each tick):
- **pair:** `pair_liquidity` whenever the treasury has recorded a settlement it hasn't paired yet.
- **fees:** `collect_protocol_fees` on each open pool, every 30 s locally / 10 minutes in production (fees build slowly; an empty collection is refused for free).
- **convert:** when SOL is queued for USDC, one transaction borrows it and pays back at least 99% of its Pyth value in USDC (the keeper keeps the SOL). Locally each keeper is given stand-in USDC at setup; on mainnet the keeper would put a Jupiter swap between the two steps (BBBBBB, not built yet).
- **pair-usdc:** `pair_usdc_liquidity` after each conversion.
- **stake:** once a day `refresh_stake_requirements`, then `check_stake` for every keeper and indexer.
- **payouts:** for keepers and indexers, during each day's roll call: open the day, put every active operator on the roll (the program refuses those below the uptime threshold or not present), then after the roll call pay every entry to the operator's cold key and close the day.
- **End-to-end check additions:** a trader swaps on TAO/SOL once it opens. After windows 0–4 settle, the check waits up to 5 minutes and requires: every settlement paired, a conversion done, TAO/USDC open, the stake refresh run, at least 2 operators' cold keys paid, and no stale payout days.
- **Found while building (fixed before delivery; Claude):** heartbeats were sent at the start of each tick. When a tick was busy (many facts to vote on, payouts to make), it could run longer than a heartbeat period, which is 8 seconds in test builds. Healthy keepers then missed periods and dropped below the 90% uptime threshold, so the roll call refused them their pay. Keepers and the indexer now send heartbeats on their own loop, and the end-to-end check requires every daemon that ran the whole time to keep the uptime that earns pay. Uptime rose to 98–100%. In production, with 3-hour periods, the old way would rarely have bitten, but it was a real flaw.
- **Results in the sandbox:** passed 3 times (after the heartbeat fix). Each run: 127–154 good transactions, all confirmed and nothing else; every settlement paired; 1 conversion; TAO/USDC opened; a stake refresh every test day; payout days opened, paid and closed for both roles; 7 of 8 operators paid. The one left out is keeper-1, which was stopped for part of the run on purpose, so its uptime fell to about 70% and the roll call refused it. That's the intended behavior. Uptime for every other daemon was 98–100%. In the first test day or two, a healthy daemon's roll call can also be refused: one period missed while it starts up weighs heavily when only a few periods have passed since registration.
- **Honest limits:**
  - Only the TAO/SOL pool sees trades in the check, so TAO/USDC fee collection isn't exercised.
  - Only one conversion happens per run, because all the blessing SOL arrives in window 0.
  - A transaction can pass simulation and then fail when it actually runs, because another keeper got there first. That costs the losing keeper a fee of about 0.000005 SOL. The logs now label it "lost a race". A few dozen per keeper per run, mostly fact votes.

**Step 5c-ii decisions (dev, 2026-09-28 — all as recommended):**
- **DDDDDD. Every proposal kind:** after a vote ends, keepers finalize it; after the timelock, they execute it if it passed — setting changes, rotation size, wind-down, code upgrades (normal and emergency) and the freeze. A kind the keeper doesn't know is logged loudly and never guessed at.
- **EEEEEE. Close vote records after finalizing.** ⚠️ *Conflicted with the program as built (flagged to the dev):* `close_vote` had to be signed by the voter, so keepers couldn't close anyone's record. Resolved by LLLLLL below.
- **LLLLLL (dev, 2026-09-28): anyone may close a vote receipt once its vote has ended, and the rent always goes back to the voter.** Many voters would never come back for about 0.0012 SOL each, so without this their deposits would stay locked for good. Keepers now close every finished receipt. *Implemented 2026-09-28:* `close_vote` takes the voter as a plain account checked against the receipt's own `voter` (it needn't sign); the refund can't go anywhere else (`ConstraintAddress`). Test updated: the provider closes a voter's receipt, the voter gets exactly its rent back, and naming a different refund address is refused. The keeper crank closes every receipt whose vote has ended, and the main end-to-end check requires none left.
- **FFFFFF. A second end-to-end scenario for the Eternal Journey,** using the test-only fast-forward (refused by production builds) to jump near the end.
- **GGGGGG. The main end-to-end check proposes and votes through a small setting change** with its own blessed wallets, then lets the keepers finalize and execute it on their own.

**Implemented (step 5c-ii, 2026-09-28):**
- **governance** (in `cranks.ts`): lists every proposal; finalizes those whose vote has ended (passing a rejected upgrade's buffer so it's closed and its SOL returned to the proposer); executes passed ones after their timelock, building the accounts each kind needs (tao-governance's `execute_proposal`): the AMM config for the fee; the treasury for stake rates and uptime thresholds; tao-mining's config for rotation size; the six wind-down accounts; the program, pinned buffer and sysvars for upgrades; the six ProgramData accounts for the freeze.
- **eternal:** once the treasury has been told the Eternal Journey began: creates the burn vault once, routes newly received TAO (half to the burn vault, half to the pools), and burns the vault at each chapter end.
- `localnet-setup.ts` now also initializes tao-governance.
- **Main check (`e2e.sh`):** once window 1 is open, a blessed wallet proposes moving the AMM fee from 0.30% to 0.35% (2 SOL bond) and all six wallets vote for it. With test timing (40-second vote, 10-second timelock), the keepers must finalize and execute it on their own. Checked: the fee is 0.35%, the proposal is closed, and the proposer got the bond back.
- **Eternal Journey check (`e2e-eternal.sh`, about 6 minutes):** the test pauses the protocol with 5 of the 7 keeper keys, waits for every window to settle, fast-forwards, and resumes — twice: to the last Genesis character, then to the last character of chapter 1 second time round. Everything else is the keepers': the last Genesis window, the switch into the Eternal Journey, the last reward minted and minting retired, the burn vault, the routing and the chapter burn. Checked: the Eternal Journey began, minting ended, chapter 1 was burned, supply = minted − burned and above the floor, and the burn vault is empty.
- **Honest limits:** only the fee change is executed in the checks. Wind-down, upgrades and the freeze have their accounts built exactly as the program tests pass them, but no daemon run has executed one. Those need their own scenarios, because each one ends the run: a wind-down stops the protocol, and a freeze removes the upgrade keys. The Eternal Journey check jumps with a test-only instruction, so production-timing behaviour near the end of Genesis waits for the long devnet run.

**Step 5d decisions (dev, 2026-09-28 — all as recommended):**
- **HHHHHH. Only hard accounting facts count as "impossible states",** never market conditions.
- **IIIIII. Every keeper runs the watcher in its own daemon** and signals a pause on its own after seeing a violation on two checks in a row; the program still needs 2/3 of keepers.
- **JJJJJJ. Resuming is never automatic;** people running keepers investigate, then signal resume.
- **KKKKKK. Alerts:** a loud log line and a status file now; phone/email notifications with 5e.

**Implemented (step 5d, 2026-09-28): the auto-pause watcher** (`daemons/src/watcher.ts`, run by every keeper each tick):
- Each check reads the TAO mint, tao-mining's config, the treasury, pending SOL, and both pools with their vaults in **one call**, so everything comes from the same slot. It then checks seven rules:
  1. supply is never *more* than minted minus the protocol's recorded burns;
  2. minted never exceeds 100M;
  3. the mint's authority is tao-mining's PDA, or nobody once retired;
  4. every settled window minted exactly its reward (0 for ceremonial windows); in a production build a missing window is itself a violation;
  5. each open pool's vaults hold at least its recorded reserves;
  6. pending SOL never drops below its rent floor;
  7. chapter burns never took the protocol's own accounting below the burn floor.
- **Two places where Claude narrowed the rules as proposed (flagged to the dev):**
  - "Supply differs from minted minus burned" became "supply is *more than*…". Any holder may burn their own TAO, so a lower supply is legitimate; a higher one is impossible.
  - The floor rule checks the protocol's accounting (minted − chapter burns) rather than raw supply, for the same reason: holders' own burns can legitimately take raw supply below 10M after the chapter burns stop.
- A settled window that's wrong stays reported on every later check (settled windows never change), so it can meet "two in a row". **Claude's call:** each keeper re-checks every settled window when its daemon starts (at most about 53 batched reads for 5,288 windows), so a restart between the first and second sighting can't make it forget a wrong window. Test builds skip the fast-forward's stub windows and the windows it jumps over; production builds can't have either.
- On a rule broken on two checks in a row, the keeper logs `ALERT` and signals a pause with its own key, once per pause round. It never signals resume. Every check writes `$TAO_HOME/status/<keeper>.json` (ok, problems, slot, supply, minted, burns, windows checked).
- **Tests:**
  - Unit (`tests/daemons-watcher.ts`, in the anchor suite): each rule fires on a broken snapshot and stays quiet on healthy ones, including the legitimate oddities (a holder burning TAO, fees piling up in a vault, retired minting, ceremonial windows, burns stopping exactly at the floor). The reward table sums to exactly 100M.
  - The main and Eternal Journey end-to-end checks now fail on any watcher alarm, and the main check also requires every keeper's watcher to have checked every settled window.
  - New `e2e-watcher.sh` (about 4 minutes): a **test-only daemon setting**, `TAO_TEST_INJECT_VIOLATION_AT`, makes chosen keepers report a fake violation from a given time. Nothing on-chain is faked: each keeper must still see it twice and sign its own pause signal. With 4 of 7 keepers seeing it, the protocol must *not* pause (4 signals, below 2/3). Once a 5th keeper sees it, the protocol must pause, and it must still be paused a minute later. The keepers that saw nothing must report all clear.
- **Found while testing (fixed before delivery; Claude):** the first chain run of `e2e-watcher.sh` failed. No keeper signalled, and none wrote a status file. The watcher named the accounts it decodes the way the program spells them (`ProtocolConfig`), but the client library expects `protocolConfig`, so every check failed before looking at anything. The unit tests couldn't catch this because they never read the chain. It was the daemon's fault, not the program's or the test's. Fixed, and the field names the watcher reads were checked against the interface files.
- **Results in the sandbox (after the fix):** anchor suite 51 passing. `e2e-watcher.sh` passed 3 times: 4 of 7 keepers signalled and the protocol stayed running; the 5th paused it about 4 seconds later; it was still paused a minute after that; the 2 keepers that saw nothing reported all clear. `e2e-eternal.sh` passed 2 times and `e2e.sh` passed 2 times, with no watcher alarm in any of them, including through the fast-forward, retired minting, chapter burns, and keeper-1's stop and restart.
- **Honest limits:** no real violation can be produced on a working chain, so the rules themselves are proven by unit tests and the signal path by the injected fake. Phone/email alerts wait for 5e. A keeper that sees a violation mid-window keeps doing its other chores; the program's pause is what stops new windows and blessings.

**The watcher's two narrowings (Claude, flagged 2026-09-28): accepted by the dev on 2026-09-29.** The supply rule flags only *more* TAO than minted minus recorded burns, and the floor rule checks the protocol's own accounting, because holders may burn their own TAO.

**The order from here (VVVVVV, dev 2026-09-29, as recommended):** 5d pushed → the chapter pages (WWWWWW–ZZZZZZ, below) → **5e**, the daemons as services on the tower, against a local chain there → **6a**, read-only results views (windows, facts, winners, supply, pools, keeper uptime, watcher status, alerts) — the first slice of the UI, needed to watch long runs → **5f**, the simulation suite → long runs on the tower with production timing → devnet deploy and a smaller network run → **6b**, the wallet side of the UI, tested on devnet. *Why (Claude's reasoning, adopted):* long runs need a results view, not the whole UI; timing bugs that take days to show up are what long runs find, so they should start early. Big multi-user runs happen on a local chain on the tower (unlimited free SOL), because every simulated blessing costs 0.1 SOL and the devnet faucet gives only small amounts. (The network for app testing is Solana's **devnet**; "testnet" is mainly for validator testing.)

**Step 5e decisions (dev, 2026-09-29 — all as recommended; not built yet):**
- **MMMMMM. 5e runs the daemons as services on the tower against a local chain on the tower;** the devnet deployment with production timing comes later (see the order above).
- **NNNNNN. The dev's call: the daemons live on the tower in their own folder, under their own unprivileged user, as systemd services — separate from Athena, sharing nothing with Athena's containers.** One service per keeper, one for the indexer.
- **OOOOOO. All 7 keepers and the indexer run on the tower — for testing only, never for mainnet** (the launch risk above: one machine holding most keeper keys is the protocol's weak point).
- **PPPPPP. Signing keys are encrypted systemd credentials,** each decrypted only for its own service when it starts. The tower's disk isn't encrypted (dev), so the credentials are bound to the tower's TPM (the Ryzen's firmware TPM) where available: a stolen disk or a copied file is then useless. Without a TPM, the fallback (a host key on the same disk) only stops casual copying — acceptable for test networks, not for mainnet. Needs a small daemon change so each daemon reads its key from where systemd puts it.
- **QQQQQQ. Cold keys are created on the dev's laptop (or a hardware wallet later);** only their public addresses ever reach the tower.
- **RRRRRR. Phone alerts through ntfy,** with a long random channel name for now (self-hostable later): a watcher ALERT, a pause signal, a daemon restarting repeatedly, and a low signing-key balance.
- **SSSSSS. Logs go to the system log, capped in size; a crashed daemon restarts after 10 seconds;** one that keeps crashing stops restarting and sends an alert.
- **TTTTTT. RPC endpoints (for devnet):** free-tier provider accounts, keepers and the indexer on separate ones. *Moved to the devnet step.*
- **UUUUUU. The tower runs only code pushed to GitHub;** one script pulls, installs and restarts. Nothing is edited on the tower.

**The chapter pages (dev, 2026-09-29 — all as recommended):**
- **WWWWWW. Every page's Chinese must match `data/chapters.json`,** the text the chain mines.
- **XXXXXX. Chapters 31 and 39 completed, chapter 76's English corrected;** the new English lines are Claude's, in each page's verse style, based on the translation in `chapters.json`, for the dev's review.
- **YYYYYY. The pages live in `app/public/chapters/`,** and a test keeps them matching `chapters.json`.
- **ZZZZZZ. The token design's square PNGs (black and transparent, 32–2048 px) live in `app/public/brand/`.** The 1024×575 original is left out: it carries the image generator's sparkle watermark in its lower right corner.

**Implemented (2026-09-29): the 81 chapter pages and the token design.**
- **Checked character by character against `chapters.json`:** 71 of the 81 pages the dev supplied matched exactly. 10 didn't:
  - chapter 8: 淊 for 淵;
  - chapter 20: 稽 for 獨, six times (the "I alone" of the chapter; the English already said "I alone");
  - chapter 30: 芒 for 荊;
  - chapter 49: 常無心 for 無常心;
  - chapter 53: 徒, 朝 for 徑, 服;
  - chapter 55: 禽, 搏, 摶 for 獸, 據, 搏;
  - chapter 60: 莅 for 蒞 (the same character, another written form);
  - chapter 76: another edition's wording (萬物草木, 不勝, 兵 for 草木, 滅, 折);
  - chapters 31 and 39: their last 40 and 46 characters were missing, in the Chinese and the English — probably left over from the older 5,205-character package.
- All 10 were fixed to match, keeping each page's line layout. The Chinese of 31 and 39 was completed from `chapters.json`, and the missing English was added (Claude's lines). Chapter 76's English now follows the corrected text ("an army that is too strong will be destroyed / a tree that is too strong will break"). Nowhere else did the English need changing: it already followed the correct text.
- None of the pages loads anything from outside itself or uses the network or storage. Chapters 31, 39 and 76 were rendered in a browser after the fix, with the full reveal.
- **Test:** `tests/chapter-pages.ts` (in the anchor suite, **52 passing** now) reads every page's characters and requires exactly its chapter's text (5,288 characters in all), its own chapter number in its metadata, and nothing loaded from outside. Shown to fail when one wrong character is put back.
- **The look:** each chapter page has its own palette (chapter 1 gold on black, 39 violet, 76 green…), while the token design is a glowing cyan 道 in a double ring on black. How the site and the pages fit together is for step 6's design work.

**The tower (dev, 2026-09-29):** the daemons run on the tower, which is also Athena's machine. The dev is stopping Athena's services for now (nothing deleted; they can be switched back on), so the tower runs TAO in its own space. The tower has a TPM chip and systemd 255; its disk isn't encrypted.

**Step 5e build decisions (dev, 2026-09-29 — all as recommended):**
- **AAAAAAA. 5e in two pieces:** **5e-i** the service files, install/update scripts, key loading and phone alerts, built and tested in the sandbox; **5e-ii** the dev installs on the tower and runs a check script.
- **BBBBBBB. The layout on the tower:** code and tools in `/opt/tao`, daemon data in `/var/lib/tao`, settings in `/etc/tao`, encrypted keys in systemd's key store; everything runs as a `tao` system account that can't log in.
- **CCCCCCC. The toolchain:** the install script puts the pinned versions inside `/opt/tao` and builds the programs on the tower from the GitHub commit — no files copied from the laptop.
- **DDDDDDD. The practice chain runs as a service too:** test timing for 5e-ii's check; production timing (or the 10x timing proposed for 5f) is one setting.
- **EEEEEEE. Phone alerts through ntfy:** daemons send directly, the same alert at most once every 10 minutes; a service systemd gives up on triggers its own alert; the install generates the private channel name.
- **FFFFFFF. A tower check script:** every service running, every daemon heartbeating, every watcher all clear, a killed keeper back within 30 s, a test alert on the phone.

**For 5f (proposed 2026-09-29; accepted by the dev the same day, as recommended):**
- **GGGGGGG:** a third timing build at 10x speed for the long simulation runs (18-minute windows, 7-day maturation), plus a shorter run at true speed before devnet.
- **HHHHHHH:** two clearly labeled kinds of simulation run, never mixed: **grassroots** (the default: few users at first, growing slowly, mostly empty windows — the dev's point: launch will look like this) and **stress** (short, deliberately full, to find breaking points; its report says "stress test, not a forecast").

**Implemented (step 5e-i, 2026-09-29): running the daemons as services** (`deploy/`; walkthrough in `deploy/README.md`):
- **Daemon changes:**
  - `signingKey()` (`daemons/src/chain.ts`): under systemd a daemon reads its key from `$CREDENTIALS_DIRECTORY`, where systemd decrypts it at start, never from a file on disk; otherwise from `$TAO_HOME/keys` as before. As a service, a missing credential is an error, never a silent fall back to a file.
  - `daemons/src/alerts.ts`: phone alerts. Urgent when a keeper signals a pause; high when a watcher sees an impossible state; normal for a low signing-key balance (keepers, and now the indexer too). Without `TAO_ALERT_URL`, alerts are off.
  - `TAO_LOG_FILES=0`: daemons stop writing their own log files — the system log keeps every line, capped at 4 GB / 60 days (`SSSSSS`); an untrimmed second copy would grow without limit on long runs.
- **Services** (`deploy/systemd/`): `tao.target` groups everything; `tao-localnet` (the practice chain, resumed on restart, its log at warning level into the capped system log); `tao-keeper@<name>` and `tao-indexer@<name>`; `tao-alert@` for crash alerts. A crashed daemon restarts after 10 s; 5 crashes in 10 minutes and systemd stops and alerts. Services run with no new privileges, a private /tmp, read-only system and no access to home folders; they can write only `/var/lib/tao`.
- **Scripts** (`deploy/`): `install.sh` (repeatable), `setup-chain.sh` (a fresh practice chain: set up, keys locked, daemons started), `update.sh` (GitHub `main` only; rebuild; restart; says when the programs changed), `check-tower.sh` (FFFFFFF), `alert.sh`, `localnet-run.sh`.
- **Claude's calls (flagged to the dev):**
  - **Keys locked to the TPM chip only, not to its boot measurements** (`--tpm2-pcrs=` empty). Binding to boot measurements would make every key unreadable after a BIOS or firmware update. Chip-only still makes a copied file or stolen disk useless. Firmware updates go before the keys are made. Without a TPM, `setup-chain.sh` falls back to a host key and says so.
  - **A deploy key:** the repo is private, so the tower gets a read-only SSH key for this one repo (GitHub → Settings → Deploy keys). `install.sh` makes it and shows it; GitHub's host key is pinned in the script.
  - **Node 22, not 20** (a correction to CCCCC): Node 20 reached end of life in April 2026; the daemons and tests have run on Node 22.22.2 all along. Pinned: Node 22.22.2, Solana 2.3.0, Anchor 0.32.1, platform tools v1.56, Rust 1.95.0.
  - **On the practice chain, the setup makes the cold keys on the tower** (worthless test keys). QQQQQQ (cold keys never on the tower) applies from devnet on.
  - **A program change needs a fresh practice chain:** the practice chain loads the programs when it's created. `update.sh` says so when the programs changed.
  - Each keeper that sees a problem sends its own alert, so one real problem can mean several phone messages (up to 7). Kept that way: the count itself tells you how many keepers agree.
- **Tests:**
  - Unit (`tests/daemons-alerts.ts`, in the anchor suite): title, priority and message reach a stand-in receiver; the same alert is held back for 10 minutes while a different one still goes out; alerts are off without a channel; a failed send is only logged. The key comes from the credential under systemd and from the key file otherwise; a missing credential is an error.
  - `e2e-watcher.sh` now runs a stand-in alert receiver: each of the 5 signalling keepers must send exactly one urgent pause alert, and the 2 that saw nothing must send nothing.
  - **Rehearsal in the sandbox** (same systemd version as the tower, 255): `systemd-analyze verify` passes on every service file (and catches a deliberately broken one). The real `install.sh` ran end to end as the `tao` account — deploy-key stop, tools, a fresh clone, packages, the build, services installed — with two stand-ins: a local copy of the repo instead of GitHub over SSH, and Rust copied in (the sandbox can't reach Node's or Rust's download sites). The real `setup-chain.sh` then set up the chain, encrypted all 8 keys (host key: no TPM here), checked each decrypts, deleted the readable files, and started the daemons through a stand-in for systemd that decrypts each key into a private folder, as systemd does. All 8 daemons ran from their encrypted keys with the right addresses, heartbeating, settling windows, watchers all clear. `check-tower.sh` passed everything but the kill-and-restart check, which needs real systemd. `update.sh` pulled a new commit, rebuilt and restarted.
- **Found while building (fixed before delivery; Claude):**
  - A daemon that couldn't *read* its credential reported it as *missing*; it now says which (the rehearsal hit this through its own stand-in).
  - `check-tower.sh` couldn't show the code version: git refuses to read a folder owned by another account when run as root. It now asks as the `tao` account.
  - In the practice-chain service, the crash limit and crash alert were at first in the wrong section of the file (systemd would have ignored them); caught on rereading the file, before the first check.
- **Honest limits:** first real run on the tower: the downloads from nodejs.org and rustup.rs, the TPM-bound keys, systemd actually decrypting them, restarting a killed keeper, and the alert reaching a phone. Those are exactly what `check-tower.sh` checks there.

**5e-ii on the tower (dev, 2026-09-29): passed.** Athena's services stopped (nothing deleted), the system and firmware updated and the tower rebooted, then the walkthrough in `deploy/README.md`: the first `install.sh` run stopped for the deploy key as designed; after the dev added it on GitHub, the second run downloaded Node (checksum OK) and Rust, cloned `9b3e431`, and built. `setup-chain.sh --yes` set up the chain; `check-tower.sh`: **ALL CHECKS PASSED** — the chain producing blocks, all 8 daemons running from their encrypted keys, no readable key files, heartbeats, every watcher all clear, keeper-3 killed and back by itself in 10 s, and the test alert arrived on the dev's phone. **TPM confirmed:** `systemd-creds has-tpm2` exits 0 (the path `setup-chain.sh` takes) and no host-key file exists (the fallback would have created one), so all 8 keys are locked to the tower's TPM. **Step 5e complete.**
- *Found on the tower (fixed in 6a):* `setup-chain.sh` asked for `YES` in capitals, and the dev typed `yes` ("nothing changed"), then `YES` at the shell prompt. It now accepts `yes` in any case; the walkthrough mentions `--yes`.

**Step 6a decisions (dev, 2026-09-29 — all as recommended; home network only):**
- **IIIIIII. The results view is a small read-only service on the tower,** opened from a browser on the home network (`http://<tower-address>:8780`). Tailscale, already on the tower, would reach it from away without changes, if the dev sets it up later. Never the open internet.
- **JJJJJJJ. What it shows first:** the current window (phase, chapter, countdown, the character once revealed), settled windows (participants, facts, hash winners, TAO minted), supply and burns, both pools, the treasury, each keeper and indexer (uptime, heartbeat, fee balance, watcher), governance proposals, alert history, and charts of supply, price and participants per window.
- **KKKKKKK. History:** the view keeps its own small SQLite record (each settled window once, plus a snapshot every sixth of a window), so the charts cover the whole run.
- **LLLLLLL. React with TypeScript, in `app/`** — the first slice of the real UI (6b's wallet tools are built for React). First cut of the look from the token design.
- **MMMMMMM. Live:** the page refreshes every 3 seconds.

**Implemented (step 6a, 2026-09-29): the results view.**
- **Server** (`daemons/src/dashboard.ts`, `tao-dashboard.service`, port 8780): reads the chain, the keepers' watcher status files and the alert log. Serves the page (`app/dist`) and three read-only views: `/api/state`, `/api/history`, `/api/alerts`. It holds no keys (its wallet is a throwaway that never signs); it refuses anything but GET/HEAD; it only serves files from `app/dist`. One chain read per second is shared by every open page.
- **Alert history:** every alert that isn't held back by the 10-minute rule is also written to `$TAO_HOME/alerts.jsonl` — by the daemons (`alerts.ts`) and by the crash alert (`alert.sh`) — even with phone alerts off. The phone test alert isn't recorded.
- **The page** (`app/`, React 18 + TypeScript + Vite): a protocol strip (phase, running/paused, watchers, alerts in the last 24 h), the current window with a countdown, stat tiles, three charts, keepers and indexers, pools and treasury, settled windows, governance, alerts. Works on a phone (checked at 390 px wide).
- **The deploy scripts:** `update.sh` now also builds the page and refreshes the service files every time (so an update that adds a service needs nothing extra); `setup-chain.sh` starts the view with everything else; `check-tower.sh` checks that it's answering, prints its address, and, if the tower's firewall is on, prints the one command that opens port 8780 to the home network only.
- **Claude's calls (flagged to the dev):**
  - **The open window's character shows as "?"** until the window closes and reveals it, as the protocol's ceremony does, although the text is public anyway.
  - **Chart colors:** the token's bright cyan is for the logo, the big character and headings; chart marks use a deeper cyan (`#1b9ccb`) that passes the data-viz checks on the dark surface (the bright one is too light for a chart mark there). Status colors always come with an icon and a word. Every chart has a "numbers" view, so nothing depends on hovering.
  - **Keeper uptime is computed the program's way** (the same arithmetic as `tao-keeper`'s `uptime_bps`), so the page and the payout roll call agree.
  - **The practice chain's history starts over with each fresh chain** (`setup-chain.sh` wipes it with the rest).
- **Tests:**
  - Unit (`tests/daemons-alerts.ts`): the alert history records each alert that goes out, even with phone alerts off, and nothing that's held back.
  - **The main end-to-end check now runs the results server and compares it with the chain:** TAO supply and minted, blessed wallets, all 7 keepers by name with watchers clear, the indexer, the TAO/SOL pool open, windows 0–4 row by row (TAO minted equal to the chain and to the expected reward; participants and hash winners), at least 2 history snapshots, no alerts, and a write attempt refused (HTTP 405).
  - In a browser (headless Chromium), against a live chain with the keepers and 10 blessed wallets transacting: no page errors; the layout fits a laptop (1400 px) and a phone (390 px) with no sideways scrolling; hovering a chart shows its value; each chart's "numbers" view shows the rows; an alert shows in the strip and the list. Tries to read files outside the page get the page itself.
  - **Rehearsal of the tower's upgrade path** (the same stand-ins as 5e): from `9b3e431`, the *old* `update.sh` pulls the new code; running `update.sh` again (now the new one) builds the page, installs and enables the results-view service; then `setup-chain.sh` and `check-tower.sh` pass everything but the two checks that need real systemd and a phone receiver.
  - **Results in the sandbox:** anchor suite **56 passing**; main end-to-end check passed 2 of 2 with the results-view comparison (124–138 good transactions, all confirmed; nothing else); watcher and Eternal Journey checks passed.
- **Found while building (fixed before delivery; Claude):**
  - The SOL reserve showed 0.002 SOL on an empty treasury: it's wrapped SOL in a token account, so its token balance is what counts, not its lamports.
  - The charts started at a fixed width and never shrank, so the page scrolled sideways on a laptop; the grids now let everything shrink (checked down to phone width).
  - An open window past its closing time showed "closes in 0s"; it now says "closing…" until the keepers close it.
  - The first end-to-end run with the new comparison failed on the test's own mistake (it treated the blessed-wallet count, a plain number, as a big number); fixed, then passed twice.
- **Honest limits:** on the tower's practice chain nobody transacts yet, so windows settle with no participants, the minted TAO waits in the treasury, and the pools stay closed; the view shows that quiet state until the simulation (5f) brings users. The page is a first cut of the look; step 6b will refine it along with the wallet side.

**Step 5f decisions (dev, 2026-09-29 — all as recommended):**
- **NNNNNNN. Three pieces:** **5f-i** the 10x timing build; **5f-ii** the simulator (users, user types, grassroots and stress runs, on the tower); **5f-iii** the simulation panel and reports, then the first long grassroots run and a stress run. The simulator is developed on test timing; long runs use 10x.
- **OOOOOOO. Simulated users are real wallets doing real transactions** on the practice chain (blessings, transfers, swaps, accelerations, votes), funded by the practice chain's airdrops. Nothing is faked: the indexer and keepers see them as they'd see people.
- **PPPPPPP. User types:** casual, regular, heavy, "hoping to lose" (the dev's BBBBB idea: deliberately varied attempt counts, to measure whether some count pays best), accelerator, trader (swaps only, never blessed), whale (large swaps, liquidity), voter/proposer, late joiners and quitters. Each type's share is adjustable.
- **QQQQQQQ. Grassroots run:** about 5 users on day one, roughly doubling each month of protocol time, occasional "word got out" jumps, some drift away. Settings in one small file.
- **RRRRRRR. Stress run:** hundreds of wallets from the start, every blessing slot filled, heavy traffic, a few hours; checks the indexer keeps up and measures costs and slowdowns. Labeled "stress test, not a forecast".
- **SSSSSSS. Every run records its random seed,** so a surprising run can be replayed exactly.
- **TTTTTTT. User-level checks during every run** (on top of the watcher's rules): each user's TAO matches what the chain paid, nobody paid twice, blessing slots never exceeded, every blessing gift arrived; a break alerts.
- **UUUUUUU. The results view gains a Simulation section** (which run, clearly labeled; users by type; SOL spent and TAO earned by type; the BBBBB study: TAO per transaction by attempt-count group) and a written report at the end of each run.
- **VVVVVVV. `sim-start.sh grassroots|stress`** does everything in one command (builds at the right speed, a fresh chain at window 0, then the users); `sim-stop.sh` stops the users.
- *Noted with the design:* at 10x, a month of protocol life takes about three days; all of Genesis (about 2 years real time) about 10 weeks. Long runs will usually cover the first months. The dev (2026-09-29): long runs soak on the tower while the UI (6b) is built and bugs they find are fixed.

**Step 5f-i decisions (dev, 2026-09-29 — all as recommended):**
- **XXXXXXX. The `sim-timing` build runs every duration exactly 10x faster (production / 10):** windows 18 minutes, meditation 72 minutes, Genesis countdown 2.4 hours, maturation 7 days, acceleration cooldown 7.2 hours, heartbeat periods 18 minutes (a payout day 2.4 hours), payout roll call 2.4 hours, reporting deadline 3 minutes (450 slots), unstake cooldown 16.8 hours, pause limit and stake grace 1.4 days, governance voting 16.8 hours and timelock 4.8 hours, emergency lane 36.5 days, vote-weight ages (6 months, a year, the 30-day activity window) 10x shorter, LP withdrawal 16.8 hours, liveness fallback 3 minutes. Unchanged, because they aren't time: blessing slots, rotation size, stake amounts, the 100-voter minimum for code changes, the 10M burn floor, the 32-block roll, the 56-period uptime measure.
- **YYYYYYY. It can't pass for production:** its genesis record says "not a production build" (the existing `test_timing_build` field, now true for either non-production build — Claude's call, so no account layout change) and records its 18-minute windows; it gets the practice-chain allowances (stand-in USDC, the price stand-in) but not the test-only fast-forward. Building with both timings is refused at compile time.
- **ZZZZZZZ. Tested** by keeping the production and test builds exactly as they were, adding checks that pin every 10x value, and a real 10x chain run.
- *Flagged limit (accepted):* on practice chains the SOL price stays at $150 (the stand-in account can't change), so stake requirements and USDC conversion values don't see SOL price swings; TAO's price moves freely with trading. A practice-only price program could come later.

**Implemented (step 5f-i, 2026-09-29): the 10x build.**
- **Programs:** a `sim-timing` cargo feature in all six (the treasury forwards it to the keeper and indexer code it includes, as it does test-timing). Each time value has a production, test and 10x definition; the practice-chain allowances (stand-in USDC in the treasury and the AMM) cover both non-production builds; the genesis record's "not production" flag is set by either. `compile_error!` if both timings are chosen.
- **Daemons:** `timing.ts` knows the 10x pace (production / 10: 18-minute heartbeat periods, 3-minute liveness fallback, 12-second step-in delay, a 2-minute indexer pass that fits inside the 3-minute reporting deadline, 5-second polling). The watcher treats only the test build (60-second windows) as able to skip windows; a 10x chain keeps the production rule that a missing window is a violation. The results view reads the heartbeat period for the build and shows "10x sim speed · 18-minute windows".
- **Deploy:** `TAO_BUILD_FEATURES=sim-timing` in `/etc/tao/tao.env` builds the 10x version (`sim-start.sh`, 5f-ii, will switch it for you).
- **Found while building (fixed; Claude):** two existing Rust checks failed under `cargo test --features test-timing` — the Eternal Journey burn test and the genesis record's value check both pin the production 10M burn floor, while test builds use 1,000 TAO. They'd been failing unnoticed since 4e-ii (the anchor suite builds with the feature but doesn't run the Rust checks with it). Both now run only where the 10M floor applies (production and 10x).

**Step 5f-ii decisions (dev, 2026-09-29 — all as recommended):**
- **AAAAAAAA. Two pieces:** **5f-ii-a** the simulator with users, the grassroots scenario, and running it as a tower service; **5f-ii-b** the stress run.
- **BBBBBBBB. How each type behaves** (settings in `sim/scenarios/*.json`): casual — active in ~40% of windows, 1–2 transactions, ~25% of days off; regular — ~80% of windows, 1–4; heavy — every window, 10–30; "hoping to lose" — every window, a fixed count per user out of 1, 2, 3, 5, 8, 13, 20 (the BBBBB study); accelerator — like regular, accelerates whenever allowed (up to 8); trader — never blesses, swaps a few times a day; whale — blesses, adds liquidity once, occasional large swaps; voter — like regular, votes on every proposal, now and then proposes.
- **CCCCCCCC. The grassroots mix and curve:** casual 35%, regular 25%, hoping-to-lose 10%, heavy 8%, accelerator 7%, trader 7%, voter 5%, whale 3%; 5 users on day one, +2.3% a day (about doubling a month), a 3% daily chance of a "word got out" jump of 20–50%, about 20% drift away within 30 days; capped at 300.
- **DDDDDDDD. Users are funded from the practice chain's own wallet** (airdropped SOL), topped up when they run low; their keys sit in the simulator's database (practice chains only).
- **EEEEEEEE. What a run keeps:** the seed, every user, every transaction a user paid for (with its landing slot), each window's transactions per user counted by the protocol's rule, every reward received, every action, every failed check — in `$TAO_HOME/sim/sim.sqlite`, plus a live `status.json` summary for the results view (5f-iii). A restart resumes the same run.

**Implemented (step 5f-ii-a, 2026-09-30): the simulator.**
- **`sim/`:** `rng.ts` (seeded, replayable random numbers), `scenario.ts` and `plan.ts` (who arrives when, their type, when they drift away, how many transactions each window — decided from the seed alone), `sim.ts` (the running simulator), `scenarios/grassroots.json` and `scenarios/quick.json` (a busy short check for the end-to-end test; not a forecast).
- **Each window:** when it opens, the simulator plans every present user's actions at random times inside it, keeping clear of its edges; it sends them from the users' own wallets, counts each user's transactions by landing slot once the window has closed, and matches the payouts to users once the window has paid out.
- **The four user-level checks (TTTTTTT)** run all the time; a break is logged, kept, and sent to the phone (high).
- **Tower:** `tao-sim@<scenario>.service`; `deploy/sim-start.sh <scenario> [--speed 10x|test] [--seed N]` switches the build speed, updates, starts a fresh chain at window 0, then the users, and prints the seed; `deploy/sim-stop.sh` stops the users. `setup-chain.sh` stops any running simulation first; `update.sh` restarts it; `check-tower.sh` reports it and fails on any failed user-level check.
- **Tests:** `tests/sim-plan.ts` (5 checks of the plan: same seed same run, the arrival curve and cap, the mix and drift-away shares, each type's activity bounds, nobody acts before arriving or after leaving). `daemons/scripts/e2e-sim.sh`: a fresh chain on test timing, the keepers and indexer, 30 users of all 8 types, 8 settled windows; then window by window the users the simulator saw paid, the users who transacted, and the chain's participants must be the same number, and the chain's confirmed facts must equal the users' transactions in the window exactly.
- **Claude's calls:**
  - Every user pays their own transaction fees (as a real wallet would). Only then is a transaction a mining attempt (EEEEE); the first version let the simulator's wallet pay and the indexer rightly ignored them.
  - Proposals are only small AMM fee changes (±5 basis points, kept within 0.10–0.50%): harmless if one passes on a practice chain.
  - Voters vote when a proposal appears (voting is 40 seconds on test timing, shorter than a window).
  - Accelerators accelerate right after blessing (on test timing a blessing matures within minutes, and a mature one can't be accelerated).
  - The end-to-end check uses seed 2026, which brings all 8 types in the first 30 users.
- **Found while building (fixed; Claude):**
  - A window's payouts happen while it is "distributing"; it only counts as settled after the last one. Rewards were first matched to the wrong window.
  - The whale's swaps are successful transactions too, so they count as attempts; the reward check now counts transactions by the protocol's rule rather than "mining attempts sent".
  - The whale ran out of SOL; buys are now capped at what it can spend and top-ups come sooner.
  - **Keepers missed the voting deadline under load (keeper fix; Claude's call, flagged):** in two runs, 1 and then 5 users' transactions near a window's end went unconfirmed. A keeper did its jobs one after another, and the fact votes waited behind paying out an older window (about 30 seconds with 20 participants). On test timing the keepers have only 15 slots (~6 s) after a close to vote, so three of the seven got there too late and those transactions got 4 of the 5 votes they needed. By the rules they simply didn't count (the protocol worked as designed), but the users lost rewards they had earned. **Fix:** fact voting now runs on its own loop in the keeper (as heartbeats already did since 5a), so paying out never delays a vote. Also, the simulator keeps clear of a window's last 10 seconds. At 10x the grace is 3 minutes, in production 30, so this showed on test timing first; with enough users it could have happened at any speed.
- **Flagged for the stress run (5f-ii-b):** keepers vote on facts one at a time (about half a second each). With hundreds of busy users a window could hold thousands of facts, so whether the keepers can vote on all of them in time is the key thing the stress run should measure.
- **Results in the sandbox:** anchor suite **61 passing** (the 5 new plan checks included). The simulator's end-to-end check passed 3 runs, the last 2 with the keeper fix: 36 users of all 8 types; about 420–435 mining attempts, all landed; 34 blessings, 5 accelerations, 27–29 swaps, the whale's liquidity, a proposal and a vote; in all 8 windows, the participants on-chain, the users the simulator saw paid, and the users who transacted were the same, and the confirmed facts equaled the users' transactions exactly. With the keeper fix: the main end-to-end check (147 of 147 facts confirmed; 90 bad transactions and 429 lies, none confirmed), the watcher check and the Eternal Journey check passed.
- **Honest limits:** `sim-start.sh`, `sim-stop.sh` and the `tao-sim@` service were checked for syntax and with `systemd-analyze verify`, but first run for real on the tower (this sandbox has no systemd). The simulator's users only act while their window is open and clear of its edges, so last-second transactions aren't simulated. Proposals are only AMM fee changes. The simulation panel and the per-type results (TAO earned, the BBBBB study) come in 5f-iii; until then `status.json`, the log and `check-tower.sh` show a run.

**The first grassroots run on the tower (started 2026-09-29 23:54, 10x speed, seed 242501692).** After 15 windows: 5 users (2 regular, 2 casual, 1 hoping-to-lose), all blessed in window 0; 102 of 102 mining attempts landed; every window settled and minted its reward; all keepers at 100% uptime; no watcher alarm, no alert, none of the simulator's four checks failed. Two problems found by looking at it:
- **Three users' transactions were never reported by the indexer** (one each in windows 9, 11 and 13, out of about 98), so they weren't counted and those users lost credit for them. The keepers did their part (no late votes). The practice chain keeps only about 30 minutes of transaction history (the test validator's default), so by the time we looked, the evidence of why was gone. Leading suspect: the indexer's per-wallet bookmark moved past a transaction the chain listed late. None of the four checks compares what users did with what got counted, so the run didn't flag it.
- **The keepers' and indexer's heartbeat check fails every few seconds once they've sent 54 heartbeats in a row** (below).
- *Noted for the economics (not bugs):* each window's TAO goes into a very thin TAO/SOL pool with no new SOL, so TAO's price slides steadily; and with no traders among the first 5 users, the TAO/SOL and TAO/USDC pools drifted about 9x apart in price. Real arbitrage would close that gap by taking value from the protocol's liquidity. For the dev to weigh later.

**Hotfix decisions (dev, 2026-09-30 — all as recommended):**
- **H1. The daemons read the 64-bit heartbeat record without converting it to a plain number.** They checked "did I already send this period's heartbeat?" by converting the on-chain presence record to a JavaScript number, which holds only 53 bits exactly, so after 54 heartbeats in a row that conversion throws. It only runs once this period's heartbeat is already sent, so heartbeats never actually stopped (Claude first told the dev they would, around 4 pm on the tower, and corrected it when a test with the old check put back still passed). What it did do: log "heartbeat check failed" every few seconds, forever. The old practice chain's indexer logged it about 11,600 times on 2026-09-29, burying real errors and using up the capped log. Now one shared check (`heartbeatDone` in `daemons/src/timing.ts`) is used by both. A sweep of every other conversion in the daemons, simulator and results view found only slots, times, window numbers, days and small settings, all far below the limit.
- **H2. Checks that catch it:** a unit check with 54 to 64 heartbeats in a row (`tests/heartbeat-check.ts`). The end-to-end checks now fail if any keeper or the indexer logged a failed check of its own (heartbeat, fact voting, watcher, a whole cycle); the simulator's check also runs past 54 heartbeat periods and requires every keeper and the indexer to have sent one in the latest period. Shown failing with the old check put back and passing with the fix.
- **H3. Delivered on its own, ahead of the indexer fix;** on the tower `update.sh` installs it (daemons restart; the chain and the users carry on).
- **Results in the sandbox:** anchor suite **63 passing** (the 2 new heartbeat checks included). The simulator's end-to-end check with the old check put back: FAIL, every keeper logged 68 failed heartbeat checks; with the fix: PASS after 78 heartbeat periods, every keeper and the indexer current, no failed checks logged. The main end-to-end check passed with its new checks.

**Next piece decisions (dev, 2026-09-30 — all as recommended), to be built after the hotfix:**
- **A. The indexer re-reads recent history:** its per-wallet bookmark only moves past transactions in finalized blocks; newer ones are re-read every pass (known ones skipped cheaply).
- **B. A fifth simulator check:** every user transaction that counts by the protocol's rule becomes a confirmed fact; a miss records its full details at once (while the chain still has them) and sends a high alert.
- **C. The practice chain keeps about 2 days of transaction history** instead of about 30 minutes; it takes a chain restart that resumes without wiping. *Revised by measurement (Claude flagged it, dev confirmed 2026-09-30):* a slot holds about 100 shreds and about 290 KB on disk, not the handful Claude first assumed, so 2 days at 10x is about 45 million shreds and up to about 125 GB, not 1–2 GB. The dev kept 2 days (the tower has a few TB). This is a practice-chain cost only: live operators don't run their own validator; they read the chain through an RPC provider, and the indexer only needs the current window and its reporting grace.
- **D. The grassroots run keeps going** through the update; the report marks when the fix went in.
- **E. A test that forces the race:** a stand-in for the chain lookup holds a transaction back for a pass; the indexer must still report it.

**Implemented (5f-ii-a follow-up, 2026-09-30): the indexer re-reads recent history; the simulator's fifth check.**
- **Indexer (A):** the scan rule moved into `daemons/src/scan.ts`. A wallet's bookmark only moves past transactions in finalized blocks, and never past one it couldn't fetch yet; newer transactions are re-read every pass, and ones already handled are skipped without fetching (a small in-memory list, pruned once well behind the finalized slot). The indexer reads the finalized slot once per tick. Everything else is unchanged: the same rule for what counts (EEEEE), the same HTTP list, the same pace.
- **Test (E):** `tests/indexer-scan.ts` runs the scan against a stand-in chain: a transaction listed only on the second pass is still reported (the old rule set the bookmark past it on the first pass); already-handled transactions aren't fetched again; the bookmark waits for finality and for anything not fetchable yet; and the protocol's rule is kept (failed, before the blessing, between windows and paid-by-someone-else transactions are all left out). *Honest limit:* the tower's evidence was gone, so the cause of the 3 misses isn't proven. The new rule closes the gap for any transaction the chain lists late, and check 5 will catch and explain any miss it doesn't close.
- **Check 5 (B):** once a window's voting has closed, the simulator compares its users' counted transactions with the chain's confirmed facts; they must match exactly (only simulated users bless on a simulation chain). On a miss it records each uncovered transaction in `missed_facts`: whether the indexer reported it, how many keeper votes it got, and whether the chain can still show it (succeeded, who paid). Then a high alert. On the tower, the first update makes it look back over every earlier window, so windows 9, 11 and 13 will raise their alerts then (their votes and chain records are gone by now, and the check says so). Proved with a test-only switch (`TAO_TEST_INDEXER_SKIP_EVERY`) that makes the indexer drop a transaction: the check fired within minutes with "indexer never reported, no votes, on chain succeeded, fee payer the user".
- **History (C):** `deploy/localnet-run.sh` starts the practice chain with `--limit-ledger-size 45000000` (about 2 days at 10x); `update.sh` restarts the chain once when its start script changed (it resumes; nothing is wiped).
- **Code versions (D):** each simulator start is recorded (`starts`: time, window, code version), and `status.json` shows the running code, so a long run's report can show when a fix went in. The violation count now survives a restart.
- **Results in the sandbox:** anchor suite **66 passing** (the 3 new scan tests included). The simulator's end-to-end check passed 3 times with the new indexer and check 5 (every window exact; check 5 covered every settled window with nothing missed). The main end-to-end check (with its lying indexer), the watcher check and the heartbeat checks passed. The practice chain was started with the new history setting.

**After the follow-up went onto the tower (2026-09-30):** the chain was restarted by hand onto the 2-day history (the running `update.sh` was the old copy, loaded before it pulled the change, so it didn't restart the chain; fixed in 5f-ii-b, F). Check 5 looked back over every window and found exactly the 3 known misses (windows 9, 11, 13) and nothing else through window 45. Then one more: **window 44**, one transaction the indexer never reported, which the chain could no longer produce 15 minutes later. It landed before the chain restart, on the validator's default history. **Very likely root cause of all 4 misses:** that default holds only about 100 slots (under a minute) between cleanups, far less than Claude first estimated. At 10x the indexer gets back to each wallet about every half minute, slower when busy or restarting, so a cleanup could delete a transaction before the indexer read it. That fits: rare, never in the sandbox (the indexer rechecks every 4 seconds there), and the transactions were already unreadable when looked for. A practice-chain setting, not the protocol: live operators read through RPC providers that keep full history. The indexer's re-read rule (A) guards against a different suspected cause and stays. It's confirmed if no misses appear with the 2-day history, and check 5 will tell either way.

**Step 5f-ii-b decisions (dev, 2026-09-30 — all as recommended):**
- **A. Where:** on the tower, in place of the grassroots run: stop it, run the stress test on a fresh chain, then start a new grassroots run fresh with every fix (its record so far mixes old and fixed code, and it was only on day 5).
- **B. Speed: 10x** (18-minute windows, a 3-minute voting grace, the same balance as production), about 5–6 hours.
- **C. A rising load:** new users fill the blessing slots every window, and each window's transactions per user step up, so the run finds the ceiling rather than passing or failing one size.
- **D. Measured per window:** the users' transactions against those confirmed; how long the indexer takes to report one; how close the keepers' last confirmation comes to the deadline; the SOL the keepers spend; the machine's load and memory. A summary at the end.
- **E. It stops itself** once more than 1% of transactions go unconfirmed in 2 windows in a row (the ceiling is found), or after 18 mining windows.
- **F. Small fixes bundled:** the chain notes the settings it started with, so `update.sh` restarts it on the very update that changes them; check 5 says plainly when it can't tell which transaction was missed (a window settled long ago); the simulator asks the indexer again if it doesn't answer at first.
- **G. More realistic users** (miners who sell part of their rewards, a buy-and-hold type, traders from day one): a separate small piece after the stress run, before the new grassroots run starts.

**Implemented (step 5f-ii-b, 2026-09-30): the stress run.**
- **Scenarios:** `sim/scenarios/stress.json` — 90 new users every window (about 12% are traders, who don't bless, so the rest fill the 81 blessing slots) up to 720; the mix leans to regular and heavy miners, with no "hoping to lose" users (their fixed counts don't scale); nobody drifts away; each window's transactions per user are 1.25x the previous window's; up to 48 user transactions in flight at once. `stress-quick.json` is a small version for the end-to-end check on test timing (not a measure of capacity).
- **Rules** (`sim/src/plan.ts`, unit-tested in `tests/sim-stress.ts`): arrivals by the window, the load factor, and the stop rule (and "the busiest window with nothing missed", the ceiling).
- **Measurements** (`window_stats` in the simulator's database, one row per window once its voting closes, for every run, not only stress): users, planned, sent, too late, counted, confirmed; the indexer's lag (median, 95th percentile, most; the indexer now notes when it found each transaction); the margin to the reporting deadline (from the slot the confirmed facts last grew, about 0.4 s a slot); the keepers' fee spend since the previous row; the machine's highest load and memory. `status.json` shows the latest row and, in a stress run, the ceiling so far.
- **Stopping:** once the rule fires, the simulator stops the users, writes `$TAO_HOME/sim/stress-summary.json` and a table in its log, and sends an alert; it stays stopped across restarts. The chain and keepers carry on (they settle the last windows).
- **Keeping each run's records (found while building; Claude's call):** `sim-start.sh` wipes the chain and, before this, the previous simulation's records with it (the stress summary would have been lost the moment the new grassroots run started). It now copies them first to `/var/lib/tao-runs/<date>-<scenario>/`. `check-tower.sh` treats missed transactions in a stress run as the measurement, not a failure (any other failed check still fails), and says when the summary is ready. Any failed check a daemon logs still fails the end-to-end checks.
- **Claude's calls (the numbers):** 90 new users a window (traders take no blessing slot), a cap of 720, +25% load a window, 48 transactions in flight, and the whole mix. They're chosen so the load passes the expected keeper limit within about 6 windows and the simulator itself isn't the bottleneck; all are in `stress.json` and easy to change. The keepers' "spend" includes the deposit the first voter pays to open each fact account, which comes back when the window settles, so it overstates the lasting cost.
- **End-to-end check:** `daemons/scripts/e2e-stress.sh` runs `stress-quick` until it stops itself, then checks the stop and summary, arrivals of 20 a window, the load stepping up, every row against the chain, that the measurements are there, that the users stay stopped, and that nothing else broke.
- **Results in the sandbox:** anchor suite **71 passing** (the 5 stress-rule tests included). The stress check passed twice: it stopped itself after windows 1 and 2 (on test timing the keepers confirmed 97 of 100, then 151 of 270), wrote its summary and stayed stopped; every row matched the chain. The simulator's check (every window exact), the main end-to-end check, and the watcher check passed. A first reading, to be measured properly at 10x: each keeper votes on facts one at a time, about 2 a second, so a window can take roughly 2 facts for every second of its open time plus grace. At 10x that suggests a ceiling of a couple of thousand transactions a window.


**After the stress run started (dev, 2026-09-30): the UI look, operator costs, and a trading report.**
- **The UI look (dev, 2026-09-30):** the app keeps the old `tao-ui.jsx`'s 12 pages and their sections, in a sleeker, cleaner look taken from the token design ("simple, sleek"). The reference is in `design/ui/` (sample data; `preview/index.html` opens in a browser; README there). The dev asked for the mining and the unveiling of the Tao to be the heart of it: Home is now the unveiling (the text runs through the token ring, whose outer arc is the window's timer), and Mining opens on "This window". *Claude's calls, flagged:* the character being mined shows as "?" until its window closes (as in the results view); no "success rate" anywhere (it's always about 1 in 16 by design) — TAO per SOL spent, the chance of a hash win, maturation and TAO per participant instead (dev: "feel free to make those edits"); old-UI features the protocol doesn't have were left out (price ranges, single-sided deposits) and old numbers corrected (wind-down 60% of all blessed wallets; governance quorum, wait and vote weight as built). Community Stats stays (dev: it shows the overall picture of everyone involved). Achievements are open: the protocol doesn't have them.
- **The order:** UI work goes on while long runs soak on the tower (dev, 2026-09-29/30). The look comes first; the decisions Claude first offered for the UI (FFFFFFFF–NNNNNNNN, 2026-09-30: the simulation panel first, then 6b) were put on hold by the dev and their letters reused below. 5f-iii (the simulation panel, UUUUUUU) and 6b keep their places in the plan; the wallet side will be built from `design/ui/`.
- **Operator costs: keepers vote on many facts in one transaction (dev, 2026-09-30, option (a)).** One vote per fact makes the keepers' transaction fees and their RPC send limit (a free provider plan allows about 1 transaction a second, about 1,800 votes in the 30-minute reporting window) grow with every user transaction, and it's the likely capacity ceiling the stress run measures. Batching cuts both by the batch size and sells nothing. *Correction recorded:* the dev recalled batching as the original design; the original docs and every build so far vote one fact per transaction (`submit_fact`) — the dev's earlier batching idea was the indexer's scanning schedule (FFFFF). The design comes as lettered decisions after the stress results, which give the before-and-after. Also offered for later, not decided: a small operator share of each character's TAO during Genesis, tapering as fee income grows (to be tested in simulation).
- **The bot game (noted, dev 2026-09-30):** the dev sees heavy scripted attempts as part of the strategy, since every hash winner splits the same pool and losing attempts earn participation ("hoping to lose"). The chance of at least one hash win is 1 − (15/16)^attempts: 6% at 1, 32% at 6, 51% at 11, 96% at 50. The BBBBB study will show where the balance lies.

**Trading report decisions (dev, 2026-09-30 — all as recommended):**
- **FFFFFFFF. A "Trading" card on the results view:** per pool, the price, volume per window and in total (buys and sells), and fees (with the protocol's operations share); the price chart moves to dollars with both pools on one chart, so drift between them shows.
- **GGGGGGGG. Volume from the pools' own fee totals** (`quote_fees_total` / `tao_fees_total` ÷ the fee rate), read at each history snapshot: exact, from the chain, no program change, and it works for real traders later. *Limit:* the number of swaps isn't on chain; across a governance fee change one window reads slightly off.
- **HHHHHHHH. Simulated traders by type:** the simulator records swaps per user type (count, SOL in, TAO in), and the results view shows a small table while a run is going (the full simulation panel stays 5f-iii). The tower isn't updated until the stress run finishes (an update restarts the simulator).
- **IIIIIIII. An arbitrage trader joins decision G (more realistic users):** buys in the cheaper pool and sells in the dearer one. *Why:* simulated traders only ever trade TAO/SOL, and at first only buy (they start with no TAO), so the pools drift apart — 9x in the first grassroots run, about 44x on the stress run's window 2 (TAO/SOL 0.054 SOL ≈ $8.11 at the practice $150 SOL, TAO/USDC $0.185). Real markets wouldn't allow that; with arbitrage the runs measure what it takes from the protocol's liquidity.



**Found on the tower's stress run (2026-09-30, by window 4; the dev spotted all three):**
- **Keepers ran out of SOL** ("low balance" alerts). Not TAO, and not fees mostly: the first keeper to vote on a user's transaction pays the rent for its fact record (about 0.0043 SOL), refunded only when the window has settled and the fact is closed. Window 4 had 2,331 confirmed facts — about 10 SOL tied up at once, against about 14 SOL across all 7 keepers. Once they can't pay, transactions go unconfirmed, so **this run's ceiling measures keeper funding, not keeper speed.** For mainnet it's a real requirement: keepers carry a float that grows with traffic. Batch voting cuts fees and the send limit; it cuts this deposit only if a batch also stores many facts in one smaller record — a decision for the batching design, with the float worked out.
- **Pairing locked up: 1 of 4 settlements paired, about 31,000 TAO and 30 SOL waiting.** The cause is the pairing price guard (Claude's call, 4c-i-a, §1.14): pairing is refused while the pool's price is more than 5% off its average *since the last pairing*. The simulated traders only buy, so the price climbed steadily (0.02 → 0.127 SOL); in a steady climb the price is always more than 5% above that lengthening average, so every attempt is refused (1,626 `PriceDeviates` refusals in the keepers' logs in 3 hours). *Correction:* the 4c-i-a note said whoever retries later succeeds "once arbitrage has pulled the price back" — in a one-way market nothing pulls it back, and the longer pairing waits the further the average lags. The USDC side stalls too (pairing is what queues SOL for conversion). A fix is a decision for the dev.
- **252 SOL in TAO/SOL** with blessings totalling only 40 SOL: the stress mix's whales (20 SOL of liquidity each, about 3 a window) and traders (who start with no TAO, so only buy). TAO reached about $19 on TAO/SOL against $0.19 on TAO/USDC. Realistic users (decision G, with IIIIIIII) come before the next run.

**Implemented (2026-09-30): the trading report.**
- **Results server** (`daemons/src/dashboard.ts`): each pool now reports TAO's dollar price (TAO/SOL through SOL's price, read for display from the Pyth account the treasury uses) and the protocol's operations share of its fees (paid out + still owed). Every snapshot also keeps both pools' fee totals, the fee rate and SOL's dollar price, and the server takes an extra snapshot as each window closes or opens, so volume splits cleanly by window. `/api/history` gains `trading`: total volume per pool (buys = SOL/USDC in, sells = TAO in, exact base units) and each settled window's volume in tokens and dollars (`tradingFrom`). Snapshots kept from before this change have no fee totals; volume counts from the first one that does. During a simulation `/api/state` carries the simulator's trades by user type (`sim`).
- **How exact (GGGGGGGG):** between two snapshots, volume = fee growth ÷ the fee rate at the later snapshot. The AMM rounds each fee up, which adds under 334 base units per swap at 0.30%; the one snapshot step in which governance changes the fee reads slightly off (at most 5/35 of that step's trades for a 0.30% → 0.35% change). Protocol pairings' zap swaps don't add to the fee totals, so they never count as trading.
- **Simulator** (HHHHHHHH): every swap goes into a new `trades` table (user, window, buy or sell, SOL and TAO moved, signature), measured from the swap transaction's own token balance changes — not before/after balances, which a reward payout landing at the same moment would blur (found while building; Claude's call). `status.json` sums them by user type. The whale's liquidity buy counts as a trade.
- **The page:** a Trading card (both pools: dollar price, bought with, TAO sold, fees paid, operations share; a "prices agree / N× apart" line; volume per window in dollars with a numbers view; simulated traders by type during a run), and the price chart is now TAO's dollar price in both pools on one chart (legend, end labels, both values in the hover). The second series color (`#d95926`) was checked with the data-viz validator against the page's dark surface alongside the existing deep cyan: lightness band, chroma, colorblind separation (ΔE 22) and contrast all pass.
- **Tests:**
  - Unit (`tests/dashboard-trading.ts`, 5): volume recovered to within the rounding at a steady fee; each step's own fee rate across a governance change; the split by window; older snapshots skipped; no dollar figure without a SOL price. *Shown to fail:* with every step divided by the newest fee rate, the fee-change test fails (put back before delivery).
  - **Main end-to-end check:** the trader's every swap is added up, and the results view's TAO/SOL volume must match it (bought with SOL, and TAO sold) within the rounding (plus the fee-change step's bound, if trading falls in it). Also: no TAO/USDC volume where nobody traded, the windows' volume within the total, a window with volume, and dollar prices present. *Corrected while testing (Claude):* this check's governance vote moves the fee to 0.35% before TAO/SOL opens, so every trade is at 0.35% and the check covers the **steady-fee** path end to end; the fee-change arithmetic is covered by the unit test. (A deliberately broken server that divided everything by the newest rate passed this check, which is how it showed up.) *Shown to fail:* a server that assumes the default 0.30% fee read 7.7 SOL bought against the 6.6 SOL traded, and the check failed.
  - **Simulator check:** every swap that landed is recorded as a trade with its amounts; the by-type summary adds up; and while the fee is unchanged, the fees the recorded trades imply equal the pool's on-chain fee totals to the base unit. *Shown to fail:* with the whale's liquidity buy left unrecorded, it reported "30 swaps landed but 29 were recorded" and fees short of the pool's total by exactly that buy.
- **Found while building (fixed before delivery; Claude):**
  - The new `trades` table's definition dropped the semicolon ending the line before it, so the simulator stopped at start-up. Caught by the simulator check's first run.
  - The stress check then flagged three whales as receiving about 4,000 TAO "for window -1 without a transaction" — TAO they had bought. Most likely cause (the run's log was wiped before it could be read): the first version of the swap measurement gave up after 5 seconds of a busy chain and threw after the swap had landed, which skipped the line that re-reads the user's own TAO. Now measuring waits up to about 30 seconds and never throws (a trade it can't read is kept without amounts, and the simulator check fails on any such trade), and every swap or liquidity action re-reads the user's TAO when it ends, even if it failed partway — which also covers a swap that lands although sending it reported an error.
- **Results in the sandbox:** anchor suite **76 passing** (71 + the 5 new unit tests). Main check passed 2 of 2 (the trader's buys matched to the lamport, sells within 0.0000067 TAO). Simulator check passed 3 of 3 (29–30 swaps by traders and whales, fees matching the pool on-chain exactly). Stress check passed 2 of 2 on the final code. The page, against a live check chain in a headless browser: no page errors, no sideways scrolling at 1,400 and 390 px, the Trading card and the two-pool price chart with live data.


**After the stress run stalled (dev, 2026-10-01).** The keepers ran out of SOL at window 5; no window closed for about nine hours; the watchers said "all clear"; and the stress run never judged another window, so it never stopped or wrote its summary. The dev refilled the keepers from the practice chain's faucet and the chain recovered by itself (window 5 closed, window 6 opened). Two things the run had already lost: in window 4, 425 users' transactions were reported and got 3–4 of the 5 votes they needed before the keepers ran dry, so those attempts never counted; and the simulator's "paid a second time for window 3" alert was its own bookkeeping (a whale's own TAO purchase taken for a reward, the gap closed in the trading report) - the program can't pay twice: a payout closes the wallet's payout record.
- **The protocol fronts the record deposits (dev, 2026-10-01): instead of topping keepers up automatically,** "operators should be getting paid to operate, not vice versa." Keepers front two kinds of record today (one per confirmed transaction, one per wallet per window for its payout), about 13 SOL in window 4 alone. The design - where the treasury's float comes from (blessing SOL waiting to be paired is the obvious source, but pairing empties it every window), how big it must be, and how it fits batch voting (which can shrink each record) - comes as lettered decisions for its own piece.
- **The order from here (dev, 2026-10-01, as proposed):** (1) the stall alarm, the stress run stopping on a stall, and the pairing fix; (2) the protocol fronts record deposits; (3) realistic users (decision G with IIIIIIII); (4) batch voting; (5) a fresh grassroots run. The tower's current run is stopped meanwhile (its numbers are polluted by the stall).

**Piece 1 decisions (dev, 2026-10-01 — all as recommended):**
- **JJJJJJJJ. A stall alarm.** Each keeper's watcher sends a high-priority phone alert when a window is more than an hour past its closing time (6 minutes at 10x), or the next window hasn't opened that long after it may; when a closed window hasn't settled one window-length after its reporting deadline; and when pairing has waited more than a window. An alert, not a pause: a stall isn't a safety breach.
- **KKKKKKKK. A stress run stops when the chain stops moving** - no window closed for 3 window-lengths - and writes its summary with the reason and what it measured until then.
- **LLLLLLLL. The pairing guard compares the price with a short recent average** (the last 30 minutes in production, 3 at 10x) instead of everything since the last pairing: a steady trend passes, a sudden push just before a pairing is still refused. The treasury keeps each pool's recent price readings (a keeper chore takes one every few minutes), plus an alert when pairing waits a whole window (in JJJJJJJJ). *Not chosen:* dropping the guard (leaves the protocol's deposits open to manipulation), or depositing only the part that matches the pool's ratio when refused (a manipulated ratio still costs the protocol).


**Implemented (piece 1, 2026-10-01): the stall alarm, the stress run's stall stop, and the pairing guard.**
- **Treasury program** (`programs/tao-treasury/src/prices.rs`): a `PriceLog` per pool (PDA `[b"price_log", pool]`, the last 16 readings of the pool's running price sum), filled by the permissionless `observe_price` at most once per reading interval (5 minutes in production, 30 s at 10x, 3 s in test builds; refused sooner with `TooSoon`). `pair_liquidity` and `pair_usdc_liquidity` take the pool's log (pinned by seeds; it may not exist yet) and refuse while spot is more than 5% off the average since the newest reading at least the lookback old (30 minutes; 3 at 10x; 12 s in tests) - never a fresh reading, so one planted right after a price push can't vouch for it, and the rate limit means a burst of readings can't push the older ones out. With no usable reading (a pool just opened, or no readings taken) the pairing goes ahead. The treasury account's layout is unchanged (the log is its own account); the opening price of TAO/USDC still uses the average since the last TAO/SOL pairing (FFF). New errors `TooSoon`, `NotProtocolPool` (added at the end, so existing error numbers don't move). The inventory test of every treasury instruction now lists `observe_price` (it moves nothing; the caller pays the log's rent once).
- **Keepers:** a price-reading chore for each open pool; the logs passed to both pairings; the stall alarm (`daemons/src/stall.ts`) checked every tick after the watcher, sending a high "protocol stalled" alert and never a pause signal. New timing values per build (`stallCloseSecs`, `settleAfterSecs`, `pairingWaitSecs`, `priceObsSecs`). *Claude's call, found in testing:* the test build (60-second windows) uses 4 minutes for settling and pairing - the main end-to-end check settled window 1 in 91 seconds under load and the first limit (90 s) raised a false alarm.
- **Simulator:** a stress run stops when no window has closed for 3 window-lengths (`stalledFor` in `sim/src/plan.ts`), writing its summary with the reason.
- **Tests:**
  - Rust (`prices.rs`, 4): a steady climb (about 6x over 8 hours, as on the tower) passes where the old "since the last pairing" average refuses; a sudden 10% push just before pairing is refused, and a reading planted after the push doesn't help; readings are rate-limited, so they can't be flooded out; the reference is never a fresh reading. The 10x values are pinned with the others.
  - Unit (`tests/daemons-stall.ts`, 7): quiet while the clock runs; each kind of stall alerts, including "window 5 is 540 minutes past its closing time"; each build's limits; the stress stall stop at 3 window-lengths.
  - **New end-to-end check `daemons/scripts/e2e-stall.sh`** (about 5 minutes), replaying the tower: two windows run normally with no stall alert; every keeper's signing key is drained to nothing; every one of the 7 keepers sends a high "protocol stalled" alert naming the stuck window, nobody signals a pause; the keepers are refilled and two more windows settle. *Fixed while testing (Claude):* the first version's drain missed a keeper that was spending at that moment (2.49 SOL left), so it proved less than claimed; it now retries until every keeper is empty and fails otherwise.
  - **Simulator check:** pairing keeps up - every settlement but the latest paired, with several price readings kept - while the simulated traders and whales move the price.
  - *Shown to fail:* with the old "since the last pairing" guard put back in the program, the simulator check failed with "pairing fell behind: 4 of 8 settlements paired" (the tower's lock-up in miniature; the new guard paired 8 of 8 and 7 of 8 on the same scenario). With the stall alarm switched off, the drained-keepers check failed: "only 0 of 7 keepers sent a stall alert".
- **Results in the sandbox:** anchor suite **83 passing** (76 + the 7 stall tests); treasury Rust unit tests 29 passing (production), 28 (test build), 30 (10x). Drained-keepers check 2 of 2 (the second with every keeper at 0 SOL: every keeper alerted about 73 s after draining, no pause, recovery about 73 s after the refill). Simulator check 4 of 4 (8, 7, 8 and 8 of 8 settlements paired; the latest may still be waiting at the end - the last run on the rebuilt program after the deliberate breaks were undone). Main check 2 of 2 after the test-build limits were widened (no false alarm). Stress, Eternal Journey and watcher checks passed.
- **On the tower:** the treasury program changed and the new keepers pass an extra account to pairing, which the old programs would misread - so after this update the practice chain must be **started fresh** (`sim-start.sh`), as `update.sh` reminds. The current run's chain is stopped anyway.

**Piece 2 decisions (dev, 2026-10-01 — all as recommended, "with the condition that an operator couldn't scalp the float off into their own wallet permanently"):**
- **MMMMMMMM. The protocol fronts the rent of the records keepers create** - the fact (one per confirmed transaction) and the wallet's payout record (one per wallet per window) - from a treasury-owned **deposit float**. The keeper still puts the rent up inside its own transaction (the runtime needs a signer to create an account) and is paid back in the same instruction, so it ends the transaction down only the transaction fee. Each record is marked as paid by the float, so its refund returns to the float when it closes.
- **NNNNNNNN. Pairing tops the float up first,** from the blessing SOL it is about to pair, before the 60/40 split; the rest is paired as before.
- **OOOOOOOO. The float's target is twice the busiest window's record rent, at least 1 SOL.** It learns from every record created - those it paid for and those it couldn't - so a float that starts too small grows to the real need.
- **PPPPPPPP. When the float can't cover a record, the keeper pays as before** and that record's refund goes to the keeper (no window work ever waits on the float), and the shortfall is counted.
- **QQQQQQQQ. The float is in the open:** its balance, what went in, what was paid out and the shortfall count are on the results page, and each keeper's watcher sends a high-priority "deposit float short" alert when the count rises.

**The dev's condition - why no operator can take float SOL for good:**
1. *Calling the reimbursement directly:* only tao-mining's notifier PDA can sign `reimburse_deposit` (seeds pinned to tao-mining's program id), and tao-mining calls it only from `submit_fact`.
2. *Being paid for a record that already existed* (a second vote on the same transaction, or a wallet's second transaction in a window): tao-mining reimburses only records created in that same instruction, for exactly their rent.
3. *Being paid, then collecting the refund too:* a reimbursed record's `rent_payer` is the float, and `close_fact` / the payout record's close send the refund only to the recorded payer (address-checked).
4. *Pre-funding a record's address, to inflate its refund:* the float pays only the rent minimum; anything extra on the record also refunds to the float, which can only leave it ahead.
5. *The books:* float balance + the lamports of the open records it paid for = everything ever topped up, exactly; every check below verifies it.
What a keeper can still do is what it could already do: vote on real transactions, which is its job. Its records' rent comes back to the float, not to it.

**Implemented (piece 2, 2026-10-01): the deposit float.**
- **Treasury program** (`programs/tao-treasury/src/float.rs`): the float (PDA `[b"deposit_float"]`, a plain SOL account; a 0.001 SOL reserve always stays, above the empty-account rent minimum) and its book `FloatBook` (PDA `[b"float_book"]`: this window's and the busiest window's record rent, topped up, reimbursed, shortfalls). New instructions: `initialize_deposit_float` (one-time, permissionless), `reimburse_deposit` and `record_float_shortfall` (both only tao-mining's notifier PDA). `pair_liquidity` takes the float and its book and tops up first. New error `FloatShort` (at the end).
- **Mining program** (`submit_fact`): takes the notifier, the float, its book and the treasury program; works out which records this vote created and their rent; if the float can cover it, marks them as paid by the float and has the treasury pay the payer back; otherwise records the shortfall. A chain without the float set up (an old deployment) behaves as before.
- **Keepers:** pass the new accounts to voting and pairing; the "deposit float short" alert (high) in the stall check; local setup creates the book; the results page shows a "Deposit float" row.
- **Found while building (Claude's calls, fixed before delivery):**
  - The first version of the target counted only what the float paid, so a float that started too small could never grow to the need. It now counts every record's rent, paid for or not.
  - Shortfalls are counted only once the float has had its first top-up, so a fresh chain's first window (before any pairing) doesn't raise the alarm.
  - The test build's minimum is 0.5 SOL (not 0.05): the checks create 25-30 records a window.
  - **An older bug this exposed, in `pair_usdc_liquidity`'s opening deposit:** only the part of the queues matching the opening price goes in, but "used" was worked out as that matched part minus what was left in the queue, which underflowed (the program stopped) whenever more was left over than went in. With the float taking the first 0.5 SOL, the main check's queues were small and lopsided enough to hit it, and TAO/USDC never opened. "Used" is now each queue's balance before minus after. *Shown:* the main check failed with "the TAO/USDC pool never opened" before the fix (the simulated transaction showed the overflow) and passed after it.
  - The float fills before anything is paired, so on a small chain it takes the first blessing SOL: the main check's 0.6 SOL first pairing left about 0.1 SOL to pair. In production, at 0.1 SOL a blessing and a 1 SOL minimum, a launch with a handful of users would see roughly its first ten blessings go to the float before TAO/SOL opens. That SOL isn't spent - it comes back to the float as records close - but the pool opens later.
- **Tests:**
  - Rust (`float.rs`, 3): the target (twice the busiest window, at least the minimum, a late record counted towards the busiest); top-ups fill to the target and restore the reserve, never more than is pending; paying out never touches the reserve.
  - Anchor suite (inside existing tests): the first pairing fills the float before pairing the rest; the first vote on a lonely transaction has the float pay exactly the fact's and the payout record's rent, both marked as paid by the float, and the payer pays exactly the transaction fee; each scalp path above refused (direct reimbursement `ConstraintSeeds`, a second record from the same wallet costs the float only the new fact's rent, a repeat vote `DuplicateVote`, closing to a thief `ConstraintAddress`); the fact's refund returns to the float; the books balance.
  - End to end: the main and simulator checks confirm the float is funded, paid for the keepers' records, and its books balance exactly. *Fixed while testing (Claude):* the books were first read one record at a time while keepers kept closing records, and the simulator check once stopped on a record that closed mid-read. They're now read together, again until a read sees no record vanish; a real imbalance doesn't go away, so it's still reported.
  - *Shown to fail (the dev's condition):* with tao-mining reimbursing a fact's rent on every vote instead of only the vote that created it, the main check failed: the float's books were 0.46 SOL short (paid to keepers), and the float ran dry ("deposit float short" alerts, TAO/SOL never opened). With the float paying but the keeper left as the record's payer - the scalp: paid back now, refund later - the main check failed with the books short by exactly what the float had paid out (0.21 SOL, in the keepers' wallets; run again with the final, retrying books read: 0.20 SOL short, still failed). Both put back before delivery.
- **Results in the sandbox:** anchor suite **83 passing** (the new checks sit inside existing tests); treasury Rust unit tests 32 passing (production), 31 (test build), 33 (10x). Main check passed 2 of 2 on the final code (the float paid about 0.24 SOL for records, every one refunded back by the end, no shortfalls, books exact). Simulator check 3 of 3 (books exact with 140-150 records open; see below). Drained-keepers, stress, Eternal Journey and watcher checks passed.
- **What the simulator check showed:** its users confirm about 50 transactions a window, and records stay open for more than a window (until the window settles and they're closed), so the 0.5 SOL test minimum ran short early: 55-60 of about 480 records fell back on keepers (PPPPPPPP), who got those refunds. "Twice the busiest window" may be tight when records stay open that long; batch voting (piece 4) changes both numbers, so the sizing is revisited there.
- **Open items:** float SOL isn't swept to the pools at wind-down or the terminal state, and isn't counted in backing; it's small (about twice a window's record rent), but should be decided before mainnet. The float's size gets revisited with batch voting (piece 4), which shrinks each record.

**Piece 3 decisions: realistic users (dev, 2026-10-01 — all as recommended).** What the runs showed: miners never sold; traders and whales traded only TAO/SOL, mostly buying, in fixed SOL amounts far bigger than the pool; and nobody traded between the two pools (86% apart on the tower's grassroots run; 44x on the stress run).
- **RRRRRRRR. An arbitrage trader** (completing IIIIIIII): a user type that compares the two pools' dollar prices and, when they differ by more than both swap fees plus a small margin, buys TAO in the cheaper pool and sells it in the dearer one. One from day one; a second once 100 users have arrived. The runs then measure what arbitrage takes out of the pools.
- **SSSSSSSS. Miners who sell:** each mining user gets one habit on arrival - 40% hold everything, 40% sell half of each reward, 20% sell all of it - and sells in whichever pool pays more.
- **TTTTTTTT. Trade sizes in proportion to the pool:** traders 0.5-3% of the pool a swap, whales 5-15%, instead of fixed SOL amounts; a whale's liquidity deposit is capped by the pool's size too.
- **UUUUUUUU. Traders buy and sell, in both pools,** leaning to buy after a dip and to sell after a rise.
- **VVVVVVVV. A buy-and-hold type** ("holder"): never mines, buys a little TAO once or twice soon after arriving, then holds. 5% of the mix, taken from casual.
- **WWWWWWWW. The simulator check proves it:** with the arbitrage trader the pools' prices stay within a few percent; buys and sells are recorded in both pools; miners' sales show in the trades report by type; and with the arbitrage trader switched off the price check must fail.

**Implemented (piece 3, 2026-10-01): realistic users.** Simulator only - no program changed.
- **The arbitrage trader** (`planArb` in `sim/src/plan.ts`): sized for the most dollar profit after both fees, which leaves the two prices about two fees (0.6%) apart; never more than it holds of the cheaper pool's quote token. It trades when the gap is above 1% (both fees plus a 0.4% margin; a setting). Both swaps go in **one transaction**, with a floor on the sale so the whole thing fails unless it gets back at least the dollars it paid - so a round trip never loses, and a pool that moved in between just makes that attempt fail (it tries again at its next look: 6 looks per window-length on the tower, 10 in the quick check, around the clock - not only while a window is open). It is funded with SOL and stand-in USDC and topped up like any user; its profit (dollars out minus dollars in) is kept per round trip (`arbs` table) and summed in `status.json` and on the results page.
- **Stand-in USDC for users:** the practice chain's wallet created the stand-in USDC mint at setup, so the simulator (which runs as that wallet) mints it to traders and the arbitrageur - the outside world, as far as the protocol can tell. On a chain whose USDC it can't mint it says so and runs without USDC trading or arbitrage.
- **Miners' sales:** when a reward arrives, the user's share of it is set aside (kept across restarts) and sold some time in the next window, in the pool that pays more dollars for that amount (TAO/SOL if SOL's price can't be read). A sale is a transaction the blessed wallet pays for, so it counts as a mining transaction in the window it lands in - as it would for a real miner. *Claude's calls:* "hoping to lose" users always hold (their study depends on a fixed number of transactions a window), and so do whales; a sale that would land in a window's last seconds waits for the next window, like a late mining attempt.
- **Sizes:** `swapPoolShare` replaces the fixed `swapSol` in every scenario: a buy is that share of the pool's quote side, a sell that share of its TAO side (never more than the user has). *Claude's call, differing from the suggestion put to the dev:* a whale's liquidity deposit is capped so that its buy leg is at most the whale's largest swap (15% of the pool's SOL), which makes the whole deposit at most about 30% of the pool. The suggested cap ("at most equal to what's in the pool") would have needed a single buy of half the pool's SOL, more than doubling the price.
- **Traders:** start with SOL and USDC, pick an open pool at random each swap, and buy with probability 50% when the price is at its average over about the last window, less after a rise and more after a dip (10% above the average: 30%; never surer than 90/10). A SOL buy now spends the SOL from the user's earlier sales first (it stays wrapped), where it used to wrap fresh SOL every time while the proceeds piled up unused - which had made top-ups a one-way inflow.
- **Holders** buy with SOL in TAO/SOL, one purchase a window until they've made theirs.
- **Stress runs** keep their definition (load = mining transactions): miners hold and there are no holders there; they do get the proportionate sizes and the arbitrageur.
- **Also fixed (Claude, found while building):** after a blessed user's own swap the simulator re-read its TAO balance, so a reward that landed during the swap was taken for part of the swap and never recorded - rare with only whales swapping, likely with every selling miner doing it. A swap now moves the user's known balance by exactly what its own transaction moved, so the reward still shows up as a rise.
- **Recorded:** `trades` gains the pool; a round trip is one transaction and two trades; `gaps` samples how far apart the pools' dollar prices are; `status.json` gains `market` (both prices, the gap now, typical over the run and lately, round trips and what they took). The results page's simulated-traders table gains USDC columns and a line for arbitrage and the gap.
- **Tests:**
  - Unit (`tests/sim-plan.ts`, 7 new): the 40/40/20 habits and who never sells; holders and arbitrageurs (outside the mix, never drifting away, nobody else's plan changed); the swap arithmetic equals the AMM's; on the tower's screen (TAO/SOL $0.0059, TAO/USDC $0.0032) the plan buys in TAO/USDC, profits, leaves the prices 0.5-0.7% apart, and is the most profitable size (20% more or less earns less); no trade inside fees plus margin, with nothing to buy with, or against an empty pool; the traders' lean; a seller's choice of pool, including a sale big enough that the cheaper, deeper pool pays more.
  - **Simulator check** (`e2e-sim.sh`): all 10 types arrive; every swap and round trip is recorded and, **in both pools**, the fees the recorded trades imply equal the pool's on-chain fee totals to the base unit; buys and sells in both pools; miners with a selling habit sold and none who hold did; a holder bought and never sold; the arbitrageur traded, never at a loss; and the pools' prices were typically (the middle reading over the run) within 3%. It now stops the simulator before reading its results (a summary read mid-run was two trades behind the database once the arbitrageur traded every few seconds).
  - *Shown to fail:* with the arbitrageur switched off, the simulator check failed: "the pools' prices were typically 26.8% apart over the run (limit 3%)", 69.6% apart when it ended - against 0.6% with it on the same scenario.
- **Found while testing (Claude, fixed before delivery):**
  - The arbitrageur first looked only while a window was open, and a 12% gap sat untouched for 40 seconds between two windows (pairing and sales don't wait for windows). Its looks now run on the clock.
  - The check first judged the gap over the last minute of the run, which on test timing is noise: a single miner's sale moves a pool holding about 1 SOL by 10% or more until the arbitrageur's next look. It now judges the middle reading of the whole run.
  - **A flaky check delivered in piece 2:** the anchor suite's "the payer paid only the fee" check read the transaction's record straight after it confirmed, and once got nothing back (the record can take a moment), which failed that test and the 27 after it. It now waits for the record. Nothing in the programs.
- **Results in the sandbox:** anchor suite **90 passing** (83 + the 7 new unit tests), 2 of 2 after the flaky check was fixed. Simulator check passed 2 of 2 on the final code (34 round trips each, prices typically 0.6% apart; fees matching both pools' on-chain totals exactly; 7 of 8 settlements paired, the latest still waiting at the end). Main, stress, drained-keepers, Eternal Journey and watcher checks passed.
- **On the tower:** nothing in the programs changed in this piece, but piece 2 did change them, so the next run starts fresh anyway (`sim-start.sh grassroots`) - planned for after batch voting (piece 4).
- **What the quick check's numbers say (test timing, not a forecast):** about 35-40 round trips took $24-36 out of pools holding a few hundred dollars over 8 one-minute windows - large, because every window's rewards are sold into tiny pools there. The fresh grassroots run measures it at realistic sizes. Miners' sales add transactions, so the deposit float fell short more often (about 170-190 records fell back on keepers, against 55-60 before): more weight on revisiting its size with batch voting (piece 4).

**Piece 4 decisions: batch voting (dev, 2026-10-01 — all as recommended).** Where it stood: every confirmed transaction cost the keepers 7 transactions of their own (5 votes, one per keeper; 1 to work out win or lose; 1 to close the record), and each keeper sent one vote per user transaction - which is what meets a free RPC plan's limit of about one send a second.
- **XXXXXXXX. A batch is many votes in one transaction; records unchanged** (the option the dev chose on 2026-09-30): one record per confirmed transaction as before, and the consensus rules, the anti-grinding split (§1.3) and the slashing proof exactly as they were. *Not chosen:* pages (one keeper writes many transactions into a single record and the others vote once on the whole page) - roughly 4 times fewer transactions again and less rent per transaction, but a rewrite of consensus, counting, outcomes and the slashing proof; the rent it saves is no longer a cost since the float fronts it. It can follow if the runs show the need.
- **YYYYYYYY. What a vote carries:** the first keeper to report a transaction sends its details (signature, landing slot); later keepers vote "this record is right as written". Each still checks the record against the chain before signing; a record can't change once written; a keeper vouching for a false record is slashable as before.
- **ZZZZZZZZ. Outcomes and closings go in batches too.**
- **AAAAAAAAA. Harmless cases are skipped, not failed:** a fact already confirmed, or one this keeper already voted on, is passed over and the rest of the batch goes through. Anything actually wrong fails the whole transaction.
- **BBBBBBBBB. The one-at-a-time instructions are removed;** a batch of one does the same job.
- **CCCCCCCCC. The float's target is three times the busiest window's record rent** (was twice), minimum 1 SOL as before: records stay open for more than one window.
- **DDDDDDDDD. The float takes at most half of each pairing's SOL;** the rest is always paired. Until the float has caught up, keepers front the difference and get it back (PPPPPPPP).

**Implemented (piece 4, 2026-10-01/02): batch voting.**
- **Mining program:** `submit_facts(window, reports)`, `resolve_outcomes(window)` and `close_facts(window)` replace `submit_fact`, `resolve_outcome` and `close_fact`. Each takes its facts as extra accounts: three per fact to vote (the fact record, the wallet's payout record for the window, the wallet's blessing record), two to resolve (fact, payout record) or close (fact, its recorded rent payer).
  - *Votes:* the first `reports.len()` facts carry details; the rest are agreeing votes. The wallet comes from the blessing record passed with the fact (only `bless_wallet` creates those, each at its wallet's own address), so a report is 72 bytes. A new fact's address is derived on-chain from the window and the signature's hash - the one canonical address, so a transaction still has exactly one record per window. Every check the single vote made is kept: active keeper, not paused, the reporting deadline (every vote), the landing slot inside the window (every vote, from the record), blessed before the transaction landed, the fact's committee, no double vote, 2/3 of the committee.
  - *Records are written back one fact at a time,* because two facts in a batch can share a wallet's payout and blessing records.
  - *The float* settles once per batch: the rent of every record the batch creates is added up first (what the payer actually pays - if someone sent SOL to a record's address beforehand, only the shortfall), the float pays all of it or none, and the records are marked accordingly. A shortfall is counted per record, as before.
  - *Nothing to do:* if every fact in a batch is skipped, the transaction fails with the last skipped fact's reason (`DuplicateVote`, `FactAlreadyFinalized`, `OutcomeAlreadyResolved`, `NothingToClose`) - so it is refused before it costs a fee, and a batch of one behaves as the old instructions did. New errors `BadBatch`, `FactNotReported` (an agreeing vote for a record that doesn't exist), `NothingToClose`.
- **Treasury program:** the float's target multiplier (`FLOAT_TARGET_WINDOWS = 3`); `top_up_amount` capped at half of the SOL about to be paired; `record_float_shortfall` takes the number of records.
- **Keepers** (`daemons/src/batch.ts`): candidates are verified against the chain as before, then packed into transactions by building each batch and measuring it against the 1,232-byte limit (first reports ahead of agreeing votes). An agreeing vote is only cast after checking the on-chain record gives the same wallet and slot the keeper saw itself. If a batch fails, its facts are sent one by one, so one bad fact can't hold the others back. Outcomes and closings are packed the same way. No waiting to fill a batch: the indexer already reports in passes (every 20 minutes in production), so each pass's transactions arrive together.
- **Measured:** a vote transaction fits 4 first reports or 7 agreeing votes; 4 first reports use about 85,000 compute units and 4 agreeing votes about 36,000 (a transaction's default allowance is 200,000, so none is requested).
- **Tests:**
  - Rust (`float.rs`): the target is three times the busiest window; a top-up never takes more than half of what is about to be paired (the stress run's window 4: a 30 SOL target against 8 SOL of blessings still leaves 4 SOL to pair).
  - Unit (`tests/daemons-batch.ts`, 3, no chain): what fits in one transaction, measured on the real instructions - 4 first reports, 7 agreeing votes, 15 outcomes, 28 closings refunding the float (15 when every refund goes to a different keeper); the keeper's packing fills each transaction, keeps every fact once and in order with first reports ahead (15 votes go out as 3 transactions); a batch that can't be built counts as too big.
  - Anchor suite, new test: one keeper reports four facts in one transaction (four records, and a payout record created by the wallet's first fact and shared by its second), the float paying exactly their rent once; a second keeper agrees with all four with no details sent; a vote whose details differ from the record, or that passes another wallet's records, is refused (`WindowMismatch`); an agreeing vote for a missing record is refused (`FactNotReported`); a fact the keeper already voted on is skipped while a new fact in the same batch goes through, and a batch with nothing left fails with `DuplicateVote`; accounts not in whole groups are refused (`BadBatch`); outcomes in a batch are refused for unconfirmed facts. Every earlier voting, outcome and closing test now runs through the batch instructions as batches of one, with the same refusals as before. The refund-steering attempt (piece 2's scalp path 3) is now made after the window has settled, when it would matter.
  - **Simulator check:** the keepers' transactions per confirmed fact (counted from their logs) must be at most 3, and some vote must carry more than one fact; and in every window not yet paid out, the wallets' confirmed attempts add up to the window's confirmed facts - several of a wallet's facts confirmed in one transaction each counted.
  - *Shown to fail:* with the keepers sending one fact per transaction, the simulator check failed (4,065 vote transactions, 698 outcomes and 599 closings, against 1,304, 61 and 37 in batches on the same scenario). With the wallet check on an existing record removed from the program, the suite failed on exactly that: "expected WindowMismatch, but the transaction succeeded". With the double-vote skip disabled, the suite failed: "expected DuplicateVote, but the transaction succeeded". All put back before delivery.
- **Found while testing (Claude, fixed before delivery):**
  - A full vote batch can pass a transaction's default computing allowance: 8 votes sharing wallets failed their simulation, the keeper fell back to one at a time, and six transactions at the very end of a window got 4 of their 5 votes before the deadline (6 seconds on test timing). Vote batches now ask for a larger allowance (free; about 40 bytes), and the fallback to one at a time is used only for a real failure, not when other keepers simply got there first.
  - Outcomes first checked the window's roll before the fact's consensus, which changed which refusal an unconfirmed fact gets; put back in the old order.
  - The first batch test confirmed facts in a window that later tests settle as empty; it now stops one vote short, and the confirming path is checked end to end by the simulator check's attempts count.
- **What's left on the table:** all 7 keepers vote and 5 are needed, so about a quarter of vote transactions lose the race and do nothing (they did before batching too - now one lost transaction per batch instead of per fact). Staggering the last two keepers would save most of that; not done here.
- **Results in the sandbox:** anchor suite **94 passing** (90 + the batch voting test + the 3 unit tests); treasury Rust unit tests 32 / 31 / 33 (production / test / 10x), mining 37. Simulator check passed 2 of 2 on the final code: **1.8 and 2.1 keeper transactions per confirmed fact, where one at a time took 7**; the biggest vote carried 7 facts; and with the float's new target and fill rate **no record fell back on a keeper** (170-190 did before this piece). Main check passed 2 of 2 (the float there now starts at 0.3 SOL - half of the first pairing's 0.6 - and covered every record). Stress, drained-keepers, Eternal Journey and watcher checks passed.
- **On the tower:** the mining and treasury programs changed, so the practice chain must be **started fresh** (`sim-start.sh grassroots`) - the restart planned for after this piece. The grassroots load is small (20-40 confirmed transactions a window), so there the gain shows as lower keeper fees per window; the capacity gain itself needs a stress run to show.


**Step 6b-i decisions: the app's pages on live numbers, read-only (2026-10-02 — Claude's choices, taken as "all recommended" while the dev was away; **confirmed by the dev 2026-10-03**: asked "confirmed, or anything to change?", the dev answered "all recommended").** The dev's request: with the tower down, connect the UI's points so that when it's back there is the results page plus the UI to watch the testing through. The reading taken: build the twelve pages of `design/ui/` for real in `app/`, each reading live from the results server; nothing signs a transaction yet.
- **EEEEEEEEE. Read-only first; signing second.** 6b is split: **6b-i** (this piece) is every page on live numbers; **6b-ii** is the wallet side (blessing, accelerating, swapping, liquidity, voting, staking). 6b-ii needs decisions that are the dev's (a practice wallet whose key sits in the browser; how a browser reaches the practice chain, which listens only on the tower itself), so it was not started. Every button that needs a signing wallet is shown switched off, with a lock and a line saying so. *Flagged:* VVVVVV put 6b after devnet; the dev moved UI work forward on 2026-09-29/30, and this follows that.
- **FFFFFFFFF. The results view is a page of the same app** ("Results", last in the menu, `#/results`), with the same content as before. The app's Home is now what opens at the tower's address.
- **GGGGGGGGG. "Watch a wallet" stands in for a connected wallet.** Any address can be pasted, or picked from a list: a simulation's users by type while one is running (addresses only; the simulator's database also holds their keys, which the results server never reads), otherwise the blessed wallets. The "your wallet" parts of Home, Mining, Personal Stats, Liquidity and Governance show that wallet. Watching only reads.
- **HHHHHHHHH. The results server keeps each wallet's history.** The chain closes a wallet's record for a window, and each transaction's fact, once the window is paid out. So the server copies them into its own database while they exist, works out each reward with the program's own arithmetic when the window settles, and checks the window's books (below). A window that doesn't check out is marked incomplete and shown with a "?"; nothing is guessed.
- **IIIIIIIII. Nothing is invented.** What the old UI and the sample pages showed but the chain can't supply is left out rather than faked: achievements, holder archetypes (who sells how often), activity streaks, peak and off-peak hours, "wallets returning within 24 h", fees earned per liquidity position, TAO a wallet has sold. Each can come back when there is a real source for it.
- **JJJJJJJJJ. The app serves its own fonts** (Geist, Geist Mono, Noto Serif TC as three npm font packages) instead of loading them from Google: the page works with no outside service, in keeping with deploy-once-run-forever. Cost: the built page is about 17 MB, almost all of it Chinese font pieces a browser fetches only as needed.
- **KKKKKKKKK. "24 hours", "7 days" and "30 days" run at the build's pace:** real days in production and on the 60-second test build, a tenth of that on the 10x build (a "day" there is 2.4 hours), as the programs' own periods do. The pages say so when the pace isn't 1.
- **LLLLLLLLL. Chapters:** the server sends only the characters already revealed (never one still to be mined), with the English meaning unfolding in step, cut at a word. Titles come from the 81 chapter pages' own descriptions (chapter 12 is "Simplicity Over Stimulation"; the sample pages' "The Five Colors" was Claude's invention and is gone). A fully revealed chapter's tile opens its page.
- **MMMMMMMMM. Pages are addressed as `#/mining`, `#/swap` and so on,** so they can be bookmarked and need nothing new from the server.

**Implemented (step 6b-i, 2026-10-02): the app, read-only.**
- **The pages** (`app/src/pages/`, one file each; `App.tsx` is the menu, header and wallet picker; `look.css` is the agreed look): Home (the unveiling: the ring, the revealed line, the countdown, the chapter with its meaning unfolding, the watched wallet's window, recent unveilings), Swap (live quote from the pool's reserves with the program's own arithmetic, price impact, minimum received; price and volume charts), Liquidity (both pools, what adding or withdrawing gives at the ratio now, the watched wallet's positions), Mining (This window, Blessing, Statistics, Monitor), Personal Stats, Community Stats, Chapters, Treasury, Asset Backing (with backing over time), Keepers (the roles, and who is running now), Governance (settings now and their ranges, proposals from the chain), How To (figures from the genesis record), Results.
- **Results server** (`daemons/src/appviews.ts`, served by `dashboard.ts`): four more read-only views.
  - `/api/chapters`: the 81 chapters as revealed so far.
  - `/api/app`: the protocol's fixed values from the genesis record; the community's figures (periods, how hard wallets mine, blessing slots, how TAO is held among blessed wallets, Gini coefficient); chapter pace.
  - `/api/wallet?address=`: balances, liquidity positions, blessing, maturation and the next acceleration, vote weight, this window's attempts with their keeper votes, totals, the latest 30 windows with the TAO received, and the latest settled window's transactions each with its guess (the last hex digit of sha256(signature, roll)) beside the character's target.
  - `/api/wallets`: wallets to pick from.
  - `/api/state` gains the protocol's own share of each pool, backing per TAO (the treasury's reserves plus the SOL and USDC side of the protocol's pool share, over supply - the same sum as tao-amm's `quote_backing`), and the settings governance can change. Each history snapshot keeps the backing figure.
- **The books (HHHHHHHHH):** on every tick (5 seconds; 2 on the 60-second test build) the server copies every wallet's window record and every fact. When a window settles, each counted wallet's reward is worked out as `distribute_reward` does - an equal share of the hash pool, or the participation pool by `attempts^0.7` (the program's fixed-point arithmetic, repeated exactly), plus the lottery pool for the wallet drawn, scaled by maturation. Then: the wallets recorded must equal the window's participants, their hash wins its hash winners, their attempts its confirmed facts, and the rewards its three pools less rounding (under one base unit a wallet).
- **Claude's calls, flagged:**
  - *Backing's SOL price:* the two pools' own price, as the program's figure uses; until TAO/USDC opens, the Pyth price the treasury uses. The page says which.
  - *"TAO per SOL given"* counts the blessing gift and accelerations, not transaction fees (the server doesn't read every transaction a wallet ever made). The pages say so.
  - *"TAO each, on average"* on Home is a window's reward less the treasury's 10%, over its participants - before maturation.
  - *Governance's emergency text* now says what the programs do: 2/3 of keepers pause; during a pause, 2/3 can begin the wind-down. The sample page said the wind-down "starts at once".
  - *Mining's "Activity distribution" card* (peak hours) became "How hard wallets mine", which the server can actually measure.
  - *Fixed on the way:* the results view's Trading card was wider than a phone screen (its table pushed the card out); one line of CSS.
- **Tests:**
  - Unit (`tests/appviews.ts`, 8, no chain): the participation score against `n^0.7` and rising; a reward by each path; maturation at the program's own test values; an attempt's guess; chapters never showing an unrevealed character; blessing slots left (215,859 at the start, 0 at the end); vote weight and governance's periods per build; backing per TAO.
  - **Main end-to-end check** (`daemons/scripts/e2e.ts`), new: the chapters show exactly the revealed characters; no settled window's books are incomplete; and **each of the six wallets' rewards, worked out window by window by the server, equals its TAO balance on the chain to the base unit** (those wallets only ever receive TAO as rewards); each attempt's guess matches the target exactly when the chain says it won; a bad address is refused; backing per TAO is present.
  - The pages, in a headless browser against a live practice chain with 30 simulated users: every page at 1440 px and at 390 px, no page errors, no sideways scrolling; the menu, the wallet picker and the tabs worked.
  - *Shown to fail:* with the server ignoring maturation when it works out a reward (everything else unchanged), the main check failed: "wallet CBiVQs shown as having received 7952637134033, its balance is 7668703028862". Put back before delivery.
- **Results in the sandbox:** anchor suite **102 passing** (94 + the 8 new unit tests). Main end-to-end check PASS: 6 wallets' rewards equal their balances to the base unit, 29 guesses agree with the chain, every settled window's books complete. Simulator check PASS (unchanged code path; run to confirm the results server's extra reads disturb nothing). The app builds with no type errors.
- **Honest limits:**
  - A wallet's history starts when the results server starts recording. On the tower that is the next fresh run; windows settled before this update have no wallet records (their Results rows are unaffected).
  - On the 60-second test build a wallet's record can be finished and closed inside two seconds; if the server misses the final state the window is marked incomplete rather than shown wrong. The 10x and production builds leave far more time.
  - Community figures and the wallet list read every blessing record on each refresh (cached 10 seconds). Fine for thousands of wallets on a local chain; a production page serving the public would want this kept in the server's database instead.
  - Not seen in a browser here: a paused or wound-down protocol, the Eternal Journey, a proposal in each state (the code paths are there; the run looked at had no proposal yet).
- **On the tower:** no program changed. `sudo /opt/tao/tao-protocol/deploy/update.sh` installs the three font packages, rebuilds the page and restarts the results server; nothing needs a fresh chain for this piece (the fresh start still owed from batch voting stands).

**NNNNNNNNN. A faster speed for long runs (asked 2026-10-02, answered 2026-10-03).** The dev asked whether windows could run at 5 minutes to see more of a run sooner. A speed is a whole set of durations that shrink together (65 places across 11 program files, the keepers' timing table, the tower scripts), so the options were: (a) build a 36x speed with its own tests, (b) use the 60-second test speed, which isn't proportionate, (c) stay at 10x. **The dev, 2026-10-03: keep the speed where it is for the moment** - (c). Not built; can be reopened.

**Step 6b-ii decisions: the wallet side (dev: OOOOOOOOO-QQQQQQQQQ on 2026-10-02, RRRRRRRRR-UUUUUUUUU on 2026-10-03, all as recommended).**
- **OOOOOOOOO. The practice wallet's key lives in the browser.** Practice chain only, clearly labeled.
- **PPPPPPPPP. The results server passes signed transactions on to the chain** through one narrow route, so the practice chain stays closed to the network (it listens only on the tower itself). The server holds no keys. **It stops being read-only.** The alternative, opening the chain's port to the home network, was not taken.
- **QQQQQQQQQ. Order:** blessing and swapping first, then liquidity, acceleration, voting, staking.
- **RRRRRRRRR. How narrow the route is:** it passes on only the actions built so far (blessing now), each signed by one wallet, for that wallet. Anything else is refused. The list grows as each action is built. Not taken: passing on anything properly signed.
- **SSSSSSSSS. Practice SOL comes from the practice chain's own faucet,** through a "Get practice SOL" button: 1 SOL a press, refused while the wallet holds 5 or more. *Flagged to the dev and accepted:* this is a second route beside PPPPPPPPP's one. The server still holds no keys; the faucet belongs to the practice chain. Not taken: the dev sending SOL from the tower's terminal each time.
- **TTTTTTTTT. One practice wallet per browser, with Back up, Restore and Remove.** Clearing the browser's data removes the wallet; a backup (the key as a file, in the form of a Solana key file) brings it back, and lets a phone and a laptop share one wallet.
- **UUUUUUUUU. A confirmation step before anything is signed:** every action first shows what leaves the wallet, what arrives and the cost, as a real wallet's approval window will.
- **Claude's calls, told to the dev before building:**
  - *Split:* **6b-ii-a** is the wallet, the route, practice SOL and blessing; **6b-ii-b** is swapping. One patch each.
  - *"Practice chain only":* the server reads the chain's first-block hash once. If it is mainnet's, devnet's or testnet's - or can't be read - the two routes answer "not here" and the app ignores any practice key left in the browser.
  - *The browser builds each transaction itself* (`app/src/tx.ts`), so the same page code later hands it to a real wallet instead of the practice key. The server never builds or changes a transaction.
  - *Watch a wallet stays.* While another wallet is watched, the action buttons say to switch back to the practice wallet.

**Implemented (step 6b-ii-a, 2026-10-03): the practice wallet, the route, practice SOL, blessing.**
- **The practice wallet** (`app/src/wallet.ts`): a key made in the browser and kept in its storage, used only when the server says the chain is a practice chain. The wallet sheet (top right) creates it, shows its address and balance, gets practice SOL, backs it up as a file, restores from a pasted or chosen backup, and removes it (asked twice). Everywhere it appears it carries a "Practice" label.
- **What the pages show:** the practice wallet fills the "your wallet" parts unless another wallet is being watched.
- **Blessing** (Mining, Blessing tab): the button walks through what's missing - create a practice wallet; switch back from a watched wallet; get practice SOL; wait for an open window with a slot - then opens the confirmation step: the 0.1 SOL blessing gift, Solana's deposits for the blessing record and the TAO account (0.003501 SOL), the network fee (0.000005 SOL), and what arrives (the slot taken, maturation's start). "Sign and send" signs in the browser and sends through the server.
- **The results server** (`daemons/src/relay.ts` has the rules, `dashboard.ts` serves them):
  - `GET /api/practice`: whether this is a practice chain, the actions passed on so far, the programs' addresses, a recent blockhash.
  - `POST /api/send`: passes on one transaction if it is whole, no larger than the chain accepts, in the ordinary format, signed by exactly one wallet with a signature that checks out, and holds exactly one listed action for that same wallet (fee and computing-allowance settings may come along). The chain tries it first, so a program's refusal costs the wallet nothing and comes back in plain words. Then the server waits for it to land.
  - `POST /api/practice-sol`: 1 SOL from the practice chain's faucet for a wallet holding less than 5.
  - Both POST routes: only on a practice chain; only from the app's own page (a request a browser sends from another website is refused); JSON only, 4 KB at most; a wallet may send 20 transactions a minute, one a second, and press for SOL once every 5 seconds. Every other path still refuses anything but a read.
- **Claude's calls, flagged:**
  - *The limits* (20 a minute and one a second per wallet for sends; 300 a minute overall; SOL once per 5 seconds per wallet, 60 a minute overall) are Claude's numbers, generous for a person and tight for a script. *(6b-ii-d: the one-a-second hold was removed; see there.)*
  - *A request with no "came from" header* (a script on the home network, not a web page) is let through to the other checks. It still needs a wallet's own signature, and the faucet's cap still applies.
  - *Checks run the browser's own code:* `daemons/src/appcode.ts` loads `app/src/tx.ts` and `wallet.ts` for the tests and the end-to-end check, so what is checked is what the browser runs, not a copy.
  - *Fixed on the way:* the wallet sheet from 6b-i sat inside the header, whose blur confined it to the header's own box; once the sheet grew it was cut off. It now sits outside the header. On a phone the header button shows the "Practice" label without the address, which made the page scroll sideways.
- **Tests:**
  - Unit (`tests/relay.ts`, 7, no chain): the app's blessing transaction equals the one the program's interface file produces (same accounts, same flags, same data); a signed blessing is passed on; refused are nothing, junk, an unsigned transaction, one changed after signing, one carrying another wallet's signature, two signers, bytes riding along, an oversized one, a plain transfer, a blessing with a transfer riding along, another instruction of the same program, the same instruction sent to another program, two actions at once, a transaction that does nothing, an action for a wallet that didn't sign, and the newer transaction format; the three public chains and an unread chain are not practice chains; requests from another website are refused; the faucet's cap and both limits; the practice wallet made, backed up, removed and restored, signing only its own transactions, and five things that aren't backups refused.
  - **Main end-to-end check** (`daemons/scripts/e2e.ts`), new: a brand-new wallet gets 1 SOL through the server (exactly 1), then blesses itself with the transaction the app builds; the chain's blessing record names that wallet and window; **the cost is exactly what the confirmation step states** (gift + deposits + fee, to the lamport); the app shows it blessed. Refused over HTTP: SOL asked for by another website, for a bad address, and twice in a row; a GET, a non-JSON body, an oversized body, a signed plain transfer (and the wallet's balance unchanged by it), a send from another website, an unsigned blessing, a blessing changed after signing, and a second blessing of the same wallet.
  - In a headless browser against a live practice chain, at 1440 px and 390 px: create the wallet, get SOL, back up (the downloaded file is 64 numbers), remove, a bad backup refused, restore to the same address, the confirmation step, sign and send, the page showing "Blessing active"; then watching another wallet locks the button and one press switches back. No page errors, no sideways scrolling, the sheet fully shown.
  - *Shown to fail:* with the server passing on anything signed (the action list ignored), the unit tests failed on the transfer, and the end-to-end check failed: "a signed transfer: HTTP 200 ... (expected 400)" and "a refused transaction changed the wallet's balance". With the signature check removed, the unit tests failed on the changed and forged transactions. With the page's stated deposit made wrong, the end-to-end check failed: "the blessing cost 103505880 lamports, the page states 102615000". All put back before delivery.
- **Results in the sandbox:** anchor suite **109 passing** (102 + the 7 new unit tests). Main end-to-end check PASS, 2 of 2 on the final code: the practice wallet got exactly 1 SOL, was blessed through the results server at a cost of 103,505,880 lamports (0.1 SOL gift + 0.00350088 deposits + 0.000005 fee, as the confirmation step states), and 11 kinds of request were refused; every earlier check in that run still passed. The browser run passed at both widths. The app builds with no type errors. *Not rerun for this piece:* the simulator, stress, watcher and Eternal Journey checks (their code is untouched; the results server's reads are unchanged).
- **Honest limits:**
  - **The practice wallet is a real participant in whatever run is on the tower.** Its blessing takes a slot and adds 0.1 SOL to the protocol's liquidity; a simulation's report counts only its own users, so the two will differ by the practice wallet's part.
  - **Until swapping (6b-ii-b) lands, a blessed practice wallet has nothing to transact with from the app,** so it makes no mining attempts.
  - The key sits unprotected in the browser's storage. That is the decision (practice chain only); it must never be offered on a chain with real value, which is what the first-block check is for.
  - The server waits up to 40 seconds for a transaction to land; past that the page says to check the wallet before trying again.
  - Not seen in a browser here: a paused or wound-down protocol's wording on the button, and the Eternal Journey's ("Blessing ended with Genesis").
- **On the tower:** no program changed, so no fresh chain. `sudo /opt/tao/tao-protocol/deploy/update.sh` installs the app's new library, rebuilds the page and restarts the results server.

**Step 6b-ii-b decisions: swapping with the practice wallet (dev, 2026-10-03, all as recommended).**
- **VVVVVVVVV. Buying with SOL: the swap wraps and unwraps by itself,** so the wallet only ever sees SOL. The pools trade "wrapped SOL"; a swap against SOL wraps exactly what it spends and unwraps whatever it holds, inside the same transaction. *Flagged to the dev and accepted:* the route (RRRRRRRRR) then also passes on a fixed set of helper steps, only alongside a swap and only for the signing wallet's own accounts. Not taken: showing wrapped SOL as its own balance.
- **WWWWWWWWW. Slippage is chosen: 0.5%, 1% or 3%, with 0.5% the default.** The swap is refused if the price moves further than that before it lands. Not taken: fixed at 0.5% (the practice pools are thin and simulated users trade at the same time, so it would often refuse).
- **XXXXXXXXX. Practice USDC comes only from selling TAO for it.** Not taken: a "Get practice USDC" button, which would have put the stand-in USDC's minting key on the server - and the server holds no keys.
- **YYYYYYYYY. A swap that moves the price a lot is warned about, not blocked:** the confirmation step shows the price impact, in red with a warning from 5% up, and still lets it be sent. The program has its own limits.

**Implemented (step 6b-ii-b, 2026-10-03): swapping.**
- **The Swap page** now acts for the practice wallet: buy or sell TAO against SOL or USDC, a slippage choice, and a button that walks through what's missing (a practice wallet; a watched wallet to switch back from; practice SOL; an amount; enough of the token being paid). The confirmation step shows what is paid (the swap fee is inside it), the network fee, a refundable deposit if the swap opens the wallet's first account for the token it receives, the amount at the price right now, the least it can be, the price impact and - from 5% - the warning.
- **One transaction per swap** (`app/src/tx.ts` `swapTransaction`), which happens whole or not at all:
  - buying with SOL: open the wallet's wrapped-SOL and TAO accounts if missing, move the SOL in and wrap it, swap, close the wrapped-SOL account (whatever is in it returns as SOL);
  - selling for SOL: open the wrapped-SOL account, swap, close it (the proceeds arrive as SOL);
  - with USDC: open the account the swap pays into if missing, swap.
- **The route's helper steps** (`daemons/src/relay.ts` `helperProblem`): with a swap, and only with a swap, exactly four kinds of step may come along, each checked against the signing wallet's own addresses - opening the wallet's own account for a token (paid by it, owned by it); moving SOL from the wallet into its own wrapped-SOL account; marking that account as having received SOL; closing that account with everything returning to the wallet. Anything else in the transaction is refused, as is any of these four on someone else's account, alone, or beside a blessing.
- **The server's wallet view** now says whether the wallet already has a TAO account and a USDC account, so the page states a deposit only when one is really paid.
- **Right after an action lands** the page reads the chain and the wallet again at once (the server drops what it remembered about that wallet), instead of waiting for the next timed read.
- **Mining:** a blessed practice wallet's swaps are ordinary transactions it paid for, so each is a mining attempt. Nothing was built for that; the page says so under the swap button.
- **Claude's calls, flagged:**
  - *The amounts in the confirmation step keep following the pool* while the sheet is open; what is signed is the quote at the moment "Sign and send" is pressed, with the chosen slippage under it.
  - *The 5% warning line* is YYYYYYYYY's; the wording is Claude's ("This swap moves the price by N%: you get that much less than the price shown before it").
  - *No "Max" button* yet, and the SOL the wallet must keep for fees and deposits is worked out by the page, not left to fail on the chain.
- **Found while testing (Claude, fixed before delivery), both from 6b-ii-a:**
  - The blessing's confirmation sheet was part of the "Receive your blessing" face of the tab. When the page learned the wallet was blessed (within 3 seconds; at once after this piece) that face was replaced and the sheet vanished with it, so "Your wallet is blessed" could disappear before it was read. The sheet now sits above both faces and stays until closed.
  - The blessing's stated deposits assumed the wallet had no TAO account. A wallet that buys TAO before blessing already has one and pays 0.002039 SOL less; the page would have overstated the cost. It now states the deposit that is really paid. (The chain was always right; only the page's figure was off.)
- **Tests:**
  - Unit (`tests/relay.ts`, now 9): the app's swap instruction equals the one the program's interface file produces, for both pools and both directions; the least-received arithmetic; all four kinds of swap are passed on; refused are SOL moved somewhere other than the wallet's own wrapped-SOL account, a transfer to a stranger riding along with a real swap, an unwrap that pays someone else, closing any other account, opening a token account for somebody else, a token transfer, a spending approval, other system-program steps, a swap for a wallet that didn't sign, two swaps at once, the helper steps with no swap, and the helper steps beside a blessing.
  - **Main end-to-end check**, new: the blessed practice wallet, through the results server, buys TAO with 0.2 SOL (it receives at least the stated minimum; the SOL spent is exactly the amount plus the fee); sells half for SOL (exactly that much TAO leaves; it receives at least the minimum); sells a quarter for USDC (its USDC account is opened: the SOL cost is exactly the stated deposit plus the fee); buys TAO back with all of that USDC (none left). After every SOL swap no wrapped-SOL account is left behind. A swap whose minimum can't be met is refused by the chain in plain words, and a swap with a transfer riding along is refused by the server, neither changing a balance. The app's view of the wallet matches the chain.
  - In a headless browser against a live practice chain with the indexer and keepers running, at 1440 px and 390 px: create, fund and bless a wallet; buy with SOL at 1% slippage; a large buy shows the warning (and is cancelled); sell half; an amount larger than the wallet holds shows "Not enough TAO"; no wrapped SOL after either swap; **the wallet's swaps were then counted as mining attempts** (2 at each width). The 6b-ii-a browser run was repeated on the final code and passed.
  - *Shown to fail:* with the route letting a swap's SOL go anywhere, the unit tests failed ("expected 'PASSED ON' to equal 'it sends SOL somewhere other than…'") and the end-to-end check failed: "a swap with a transfer riding along: HTTP 200 … (expected 400)". With any account allowed to be closed, and with helper steps allowed beside any action, the unit tests failed the same way. With the app's SOL buy not unwrapping, the end-to-end check failed: "the SOL buy cost 202044280 lamports, the page states 200005000" and "a wrapped-SOL account was left behind after the buy". All put back before delivery.
- **Results in the sandbox:** anchor suite **111 passing** (109 + the 2 new unit tests). Main end-to-end check PASS, 2 of 2 on the final code: in each, about 5,100-5,400 TAO bought for 0.2 SOL, half sold for about 0.119 SOL, a quarter sold for about 11.2-11.4 USDC and bought back; every cost as stated; 13 kinds of request refused in all; every earlier check in the run still passed. Both browser runs passed at both widths on the final code. The app builds with no type errors. *Not rerun for this piece:* the simulator, stress, watcher and Eternal Journey checks (their code is untouched).
- **Honest limits:**
  - **A new practice chain's pools are tiny.** In the browser run the TAO/SOL pool held about 0.03 SOL, so a 0.05 SOL buy moved the price by more than half and the warning showed on every swap. That is the grassroots launch as designed (liquidity comes only from blessing gifts), seen from a trader's side; on a long run with many blessed wallets the pools are deeper.
  - The practice wallet's swaps move the run's prices and volume, like its blessing takes a slot (6b-ii-a's note).
  - If the wallet already held wrapped SOL from somewhere else, a swap's unwrap would return that too. The app never leaves any, so this only matters for a wallet restored from a key used elsewhere.
  - Not seen in a browser here: swapping in the TAO/USDC pool (the end-to-end check does it through the same route), and a paused protocol's refusal.
- **On the tower:** no program changed, so no fresh chain. `sudo /opt/tao/tao-protocol/deploy/update.sh` rebuilds the page and restarts the results server.

**Step 6b-ii-c decisions: liquidity with the practice wallet (dev, 2026-10-03, all as recommended).**
- **ZZZZZZZZZ. Adding against SOL wraps and unwraps inside the transaction,** as swaps do (VVVVVVVVV): the wallet only ever holds SOL. Not taken: wrapped SOL as its own balance.
- **AAAAAAAAAA. Type either amount; the page fills in the other** from the pool's ratio. Not taken: typing TAO only.
- **BBBBBBBBBB. The same 0.5% / 1% / 3% slippage choice as swaps:** an add is refused if it would cost more than the stated amounts plus that much, a withdrawal if it would give less than the stated amounts minus that much. Not taken: a fixed 1%.
- **CCCCCCCCCC. A withdrawal is entered as a share of the position:** 25%, 50%, 75% or all. Not taken: typing pool shares.

**Implemented (step 6b-ii-c, 2026-10-03): adding and withdrawing liquidity.**
- **The Liquidity page** now acts for the practice wallet, in both pools. Adding: type TAO or the other token, choose the slippage, and the button walks through what's missing (a practice wallet; practice SOL; enough TAO or USDC). Withdrawing: 25%, 50%, 75% or everything. The confirmation step shows, for an add, both amounts with their "at most", a refundable deposit if it opens the wallet's first pool-share account, the fee, the pool shares received and the wallet's part of the pool afterwards; for a withdrawal, the shares given up and both amounts with their "at the very least".
- **How an add is sized** (`app/src/math.ts`, the program's own rounding): the typed amount buys a whole number of pool shares, rounded down; both sides are then what those shares cost, each rounded up, as the program charges. The program is asked for exactly those shares with "at most" limits on both sides.
- **One transaction each** (`app/src/tx.ts`): TAO/SOL add - open the wrapped-SOL and pool-share accounts, move in the most SOL the add may take and wrap it, add, unwrap what wasn't needed; TAO/SOL withdrawal - open the accounts, withdraw, unwrap; TAO/USDC - open the accounts, then add or withdraw.
- **The route** passes on `add_liquidity` and `remove_liquidity` like a swap: one action, for the signing wallet, with the same four helper steps on its own accounts and nothing else.
- **The server's wallet view** says whether the wallet has a pool-share account for each pool, so the deposit is stated only when it is paid.
- **Claude's calls, flagged:**
  - *The sheet's figures are fixed when it opens* (unlike a swap's, which follow the pool): a full withdrawal removes the very position the figures come from, so they can't be recomputed after it lands. The slippage limits cover any movement in between.
  - *"Pool shares"* is the page's plain name for LP units; both words are shown.
  - *An emptied pool-share account is left open* (its 0.002 SOL deposit stays with the wallet's account, refundable): closing it would need a fifth helper step, and the next add reuses it.
- **Tests:**
  - Unit (`tests/relay.ts`, now 11): the app's add and withdraw instructions equal the ones the program's interface file produces, in both pools; the sizing arithmetic against worked figures (shares down, an add's sides up, a withdrawal's sides down, the "at most" up); all four transactions are passed on; refused are an add whose SOL goes to a stranger, a withdrawal whose unwrap pays a stranger, an add and a withdrawal together, and an add for a wallet that didn't sign.
  - **Main end-to-end check**, new: through the results server the practice wallet adds to TAO/SOL (it receives exactly the pool shares asked for; TAO and SOL taken are within the stated limits; the SOL cost is the SOL side plus one deposit plus the fee; no wrapped SOL left); the app shows the position; it withdraws half, then the rest (each side at least its minimum; no pool shares left); then sells TAO for USDC, adds to TAO/USDC and withdraws all of it. An add whose limit can't be met is refused by the chain in plain words.
  - In a headless browser against a live practice chain, at 1440 px and 390 px: add by typing the SOL side (the TAO side fills in), the position is listed, typing the TAO side fills in SOL, withdraw 50% (exactly half the shares remain), withdraw everything (none remain, no wrapped SOL, the empty state shows, the withdraw button locks). **After every action the "done" sheet was still there 4 seconds later** - the check added after last piece's vanishing sheet.
  - *Shown to fail:* with an add's sides rounded down instead of up, the unit test on the sizing arithmetic failed. With withdrawals taken off the route's list, the unit tests failed and the end-to-end check failed: "withdrawing from TAO/SOL: HTTP 400 … (expected 200)". With the app's add not unwrapping, the end-to-end check failed on the add's SOL cost being over its stated limit and "a wrapped-SOL account was left behind after the add". All put back before delivery.
- **Results in the sandbox:** anchor suite **113 passing** (111 + the 2 new unit tests). Main end-to-end check PASS, 2 of 2 on the final code: about 3.9-4.0 billion LP base units added to TAO/SOL (some 680-750 TAO with 0.024 SOL), half withdrawn and then the rest, an add to TAO/USDC and its full withdrawal; all within the stated limits; 14 kinds of request refused in all; every earlier check in the run still passed. The browser run passed at both widths. The app builds with no type errors. *Not rerun for this piece:* the two earlier browser runs (blessing, swapping; their pages' code is untouched), and the simulator, stress, watcher and Eternal Journey checks.
- **Honest limits:**
  - On a new practice chain the pools are tiny (6b-ii-b's note), so a small add is a large part of the pool: 0.02 SOL was 13-20% of TAO/SOL in the browser run.
  - The page doesn't show what a position has earned in fees (IIIIIIIII: the chain doesn't keep it per position); "You get back" includes them.
  - Not seen in a browser here: the TAO/USDC pool's add and withdrawal (the end-to-end check does both through the same route), and withdrawing while the protocol is paused (the program allows it; adding is refused then).
- **On the tower:** no program changed, so no fresh chain. `sudo /opt/tao/tao-protocol/deploy/update.sh` rebuilds the page and restarts the results server.

**Step 6b-ii-d decisions: acceleration and voting with the practice wallet (dev, 2026-10-03, all as recommended).**
- **DDDDDDDDDD. Acceleration and voting on existing proposals go together in this piece.** Creating a proposal and staking follow as their own pieces. Not taken: acceleration alone.
- **EEEEEEEEEE. The acceleration's confirmation shows this one's cost, the maturation it adds, and what the next one will cost** after the doubling. Not taken: this one's cost only.
- **FFFFFFFFFF. Changing a vote: follow the program.** The program's rule, read before building and told to the dev: a blessed wallet votes once per proposal and the vote is final (UUU), and only wallets blessed before the proposal opened may vote (YYY). The docs agree. So the page shows how the wallet voted and offers no change, and says why when a wallet can't vote.

**Implemented (step 6b-ii-d, 2026-10-03): acceleration and voting.**
- **Acceleration** (Mining, Blessing tab): the button names the cost ("Accelerate for 0.01 SOL"), or says why not (on cooldown, all used, fully matured, paused, ended with Genesis). The confirmation step shows which acceleration it is of the 8, its cost, the maturation before and after, and the next one's cost and cooldown - or that there is none.
- **Voting** (Governance, Proposals): under each proposal still being voted on, a blessed practice wallet gets "Vote for" and "Vote against" with its vote's weight (1 for a wind-down proposal, one wallet one vote; otherwise its time-weighted weight). The confirmation step shows the proposal, the side, the weight, and the 0.00135 SOL deposit for the vote receipt, which returns when the keepers close the receipt after voting ends (LLLLLL). After voting the row reads "You voted for/against, with a weight of N. A vote is final." A wallet that isn't blessed, or was blessed after the proposal opened, is told so instead of being offered buttons.
- **The server's views:** each proposal carries the moment it opened; a wallet's view carries when it was blessed and how it voted on every proposal still open (read from its vote receipts).
- **The route** passes on `accelerate` and `cast_vote`: one action, for the signing wallet, with no helper steps.
- **A limit changed (Claude's call, flagged):** 6b-ii-a held a wallet to one transaction a second, counted from when the last one was *sent*. The browser run pressed "Accelerate" right after a blessing landed and was refused ("Too many at once"). A person acting promptly would hit the same. The hold is removed; 20 a minute per wallet and 300 a minute overall remain.
- **Tests:**
  - Unit (`tests/relay.ts`, now 12): the app's acceleration and vote instructions equal the ones the programs' interface files produce (a vote for and a vote against); the receipt's deposit; both are passed on; refused are a vote or an acceleration with any other step riding along, two votes at once, and a vote in another wallet's name.
  - **Main end-to-end check**, new: straight after its blessing the practice wallet accelerates through the results server (cost exactly 0.01 SOL plus the fee; the chain shows one acceleration); a second one inside the cooldown is refused in plain words; after the cooldown the app shows the next cost as exactly double and the second acceleration costs exactly that. Later another blessed wallet makes a proposal, and the practice wallet votes against it through the server: the proposal's "against" total equals the weight the page stated, with one voter; the vote receipt records the same; the SOL cost is the stated deposit plus the fee; the app shows the vote. A second vote is refused, and so is the vote of a wallet blessed after the proposal opened.
  - In a headless browser against a live practice chain, at 1440 px and 390 px: bless, accelerate at once (the page shows 1 / 8), vote for a proposal made afterwards (the row shows "You voted for"), and a second wallet is told first that only blessed wallets vote and, once blessed, that it was blessed after the proposal opened. The "done" sheets stayed up.
  - *Shown to fail:* with helper steps allowed beside a vote, and with the vote receipt's address built wrongly, the unit tests failed. With the app sending the opposite vote and stating the wrong deposit, the end-to-end check failed: "after the vote the proposal has 2 for, 0 against", "the vote cost 1355240 lamports, the page states 464360", and the app's own view showed the flipped vote. All put back before delivery.
- **Results in the sandbox:** anchor suite **114 passing** (113 + the new unit test). Main end-to-end check: PASS 2 of 2 on the final code (accelerations of 0.01 then 0.02 SOL; a vote against with weight 2; 17 kinds of request refused in all; every earlier check still passed). **One earlier run failed, on a check that isn't this piece's:** "results view: supply …, chain …", differing by exactly one window's reward. That check read the results server and then the chain a moment apart, and a window settled in between. It is an old race in the check itself (6a), not a wrong number: the check now reads both again when a window settles between its readings, and fails only if they still differ. The browser run passed at both widths. The app builds with no type errors. *Not rerun for this piece:* the three earlier browser runs, and the simulator, stress, watcher and Eternal Journey checks.
- **Honest limits:**
  - **On the tower's 10x chain the cooldown between accelerations is 7.2 hours** and full maturation takes 7 days, so a second acceleration can't be tried right away there. (On the 60-second test build they are 4 seconds and 30 seconds, which is why the checks accelerate straight after blessing.)
  - **To try voting on the tower there must be a proposal made after the practice wallet's blessing.** A simulation's voters make some; creating one from the app is the next piece.
  - A vote's deposit comes back only when a keeper closes the receipt after voting ends; the page says so but doesn't show it arriving.
  - Not seen in a browser here: a wind-down proposal's one-wallet-one-vote weight, and the acceleration button's "all used" and "fully matured" faces (6b-i showed them read-only).
- **On the tower:** no program changed, so no fresh chain. `sudo /opt/tao/tao-protocol/deploy/update.sh` rebuilds the page and restarts the results server.

**Step 6b-ii-e decisions: making a proposal with the practice wallet (dev, 2026-10-03, all as recommended).**
- **GGGGGGGGGG. The app makes proposals for the six settings** (swap fee, the two stake rates, the two uptime thresholds, keepers on duty) **and for a wind-down.** Code upgrades, the emergency fix and the freeze stay out of the app: they need program code uploaded first. Not taken: the six settings only.
- **HHHHHHHHHH. The new value is entered in a field held to the allowed range,** with the current value and the range shown; a value outside the range can't be sent. Not taken: free entry, refused by the chain.
- **IIIIIIIIII. A wind-down proposal's confirmation carries a plain warning that it ends the protocol if it passes, and needs a second press.** Every proposal's confirmation shows the 2 SOL bond and when it comes back. Not taken: the same confirmation as any other.

**Implemented (step 6b-ii-e, 2026-10-03): making a proposal.**
- **The form** (Governance: "Create a proposal" on the Proposals tab, "Create a wind-down proposal" on the Overview): pick the setting, see its value now and its allowed range, type the new value the way the page shows it (0.35 for 0.35%). "Continue" stays off, with the reason shown, for anything that isn't a number on the setting's own step, is outside the range, equals the value now, or is for a setting that already has an open proposal. A wind-down shows its warning in place of the value.
- **The button says why not** when it can't be used: only blessed wallets make proposals; the wallet already has an open proposal (its number); not enough SOL for the bond (with the amount); the protocol has been wound down.
- **The confirmation step:** the 2 SOL bond; 0.003257 SOL of Solana deposits for the proposal's two records, returned when it closes; the fee; the change proposed (from → to); how long voting stays open; what happens if it passes; and when the bond comes back (quorum reached and at least 25% for) or doesn't (it goes to the protocol's liquidity). A wind-down adds the warning, and "Sign and send" must be pressed, then "Press again to propose ending the protocol".
- **The server's views:** the next proposal's number and which settings have an open proposal (`/api/state`); the wallet's own open proposal (`/api/wallet`); the next number again with each fresh blockhash (`/api/practice`), so the transaction is built with the number current at signing.
- **The route** passes on `create_proposal` alone, for the signing wallet, **for settings 0 to 6 only**.
- **Claude's calls, flagged:**
  - *The route itself refuses the three code-change kinds of proposal* (upgrade, emergency fix, freeze), not just the page: RRRRRRRRR's "only what's built" applied inside one instruction. The chain would refuse an upgrade without its code anyway; a freeze it would accept, and a freeze is permanent.
  - *A value equal to the one now can't be proposed from the form.* The program would accept it; it would only cost the proposer a bond.
  - *The proposal's number isn't shown before it lands:* someone else may propose in between, in which case the chain refuses and the page says to try again.
- **Found while testing (Claude, fixed before delivery):**
  - **The stated deposit was wrong by 2 bytes' worth.** Claude counted the proposal record as 161 bytes; it is 163, so the page understated the refundable deposit by 0.00001392 SOL. The end-to-end check compares the SOL actually spent with what the page states and failed on it ("the proposal cost 2003262280 lamports, the page states 2003248360"). Corrected.
  - **A check from 6b-ii-c was fragile, and failed once here.** It sold TAO for USDC and then added most of that USDC back as liquidity. In a small TAO/USDC pool the sale makes USDC scarce, so that USDC can call for more TAO than the wallet has left ("insufficient funds", correctly refused by the chain). The check now sizes the add by whichever the wallet has less of. The app was right; the check asked for more than the wallet had.
- **Tests:**
  - Unit (`tests/relay.ts`, now 13): the app's instruction equals the one the program's interface file produces (a setting, another setting, a wind-down); both deposits; settings 0-6 are passed on; refused are the code-change kinds (7, 8, 9) and an unknown one, a proposal with another step riding along, a proposal with a vote, and one in another wallet's name.
  - **Main end-to-end check**, new: the practice wallet tops up from the faucet and, through the results server, is refused a proposal for a setting that already has one, one outside the range, a code upgrade (by the server), and one with the wrong number - each in plain words; then makes a proposal (keepers on duty: 5). The chain's record names the wallet, the setting, the value; **the SOL spent is exactly the bond plus the stated deposits plus the fee**; the app shows the setting taken, the next number moved on, and the wallet's open proposal. A second proposal by the same wallet is refused. The wallet then votes for its own proposal.
  - In a headless browser against a live practice chain, at 1440 px and 390 px: an unblessed wallet is told it can't propose; the form refuses 0.6% (outside the range), 0.3% (the value now), 0.355% (too many decimals) and "abc", each with its reason and "Continue" off; 0.35% goes through and is listed; the button then names the wallet's open proposal; a second wallet sees the swap fee as taken with "Continue" off, then proposes a wind-down, which doesn't go out on the first press and does on the second; the first wallet votes for its own proposal.
  - *Shown to fail:* with the route passing on any kind of proposal, the unit test failed, and the end-to-end check failed: the code-upgrade proposal reached the chain ("The chain refused it: MissingAccounts") where the server should have refused it. With the app writing the value over the setting, the unit test failed. And the stated-cost check failed for real on Claude's 2-byte miscount (above). All put back or corrected before delivery.
- **Results in the sandbox:** anchor suite **115 passing** (114 + the new unit test). Main end-to-end check: PASS 2 of 2 on the final code (proposal 3, keepers on duty: 5, made and voted for; cost 2,003,262,280 lamports as stated; 22 kinds of request refused in all; every earlier check still passed). **The first run of this piece failed**, on the two things under "Found while testing": the miscounted deposit, and the fragile 6b-ii-c check. The browser run passed at both widths. The app builds with no type errors. *Not rerun for this piece:* the four earlier browser runs, and the simulator, stress, watcher and Eternal Journey checks.
- **Honest limits:**
  - **The practice wallet can make a wind-down proposal on the tower's practice chain.** It only passes if 60% of all blessed wallets vote for it, which a simulation's users won't do by accident; but it is a real proposal there, with a real (practice) bond.
  - The bond takes three presses of "Get 1 practice SOL" (5 seconds apart): the faucet gives 1 SOL a press and the proposal needs just over 2.
  - On the tower's 10x chain voting lasts 16.8 hours and the waiting period 4.8 hours; on the 60-second test build they are 40 and 10 seconds, which is what the checks ran on.
  - The page doesn't yet show a finished proposal's bond coming back or being kept.
- **On the tower:** no program changed, so no fresh chain. `sudo /opt/tao/tao-protocol/deploy/update.sh` rebuilds the page and restarts the results server.

**Decision labels from here on (dev, 2026-10-03): a count and a letter.** The repeated-letter labels had grown to ten letters and were hard to follow. From now on a label is the number of letters followed by the letter: what would have been JJJJJJJJJJ is **10J**. Earlier entries stay as written; read them the same way (VVVVVVVVV is 9V, GGGGGGGGGG is 10G). *Claude's call:* the letters I and O are skipped in new labels, because 10I and 10O read as 101 and 100.

**Decisions of 2026-10-03, after 6b-ii-e (dev):**
- **10J, 10K, 10L (staking from the app; the faucet's cap): deferred by the dev.** Claude had recommended that the app show an operator's stake and status and let it unstake, with registering left to a setup tool, because a keeper is a running daemon with its own signing key and a browser wallet that registers has none behind it. The operator kit (10Q) is where this is taken up.
- **10M. During a meditation the ring shows 息 (rest, breath), and the whole ring breathes slowly.** 息 never appears in the Tao Te Ching, so it can't be taken for a revealed character. (Offered: 息; 靜, "stillness", which the text uses 10 times and will be mined; or an empty breathing ring. The dev took 息 and the breathing together.) The dev's reason for the piece: at the first meditation on the tower's run, Home showed chapter 1's last character in the ring and only "Next window in", with nothing saying the protocol was meditating.
- **10N. During a meditation the chapter card shows the chapter just completed, whole, with its meaning,** not the next chapter's empty grid; **and the chapter's interactive page is offered there** (dev: "this is also when the interactive chapter html should be open for viewing").
- **10P. A proposal during the simulation: phone alerts, not a pause.** The dev asked for the system to pause until the dev has voted, for this simulation only. A true pause isn't possible: the voting deadline runs on the chain's clock. Voting stays open 16.8 hours at 10x, which the dev accepted as long enough. So: an alert when a proposal opens and a reminder before it closes, and the simulated voters hold their votes until the dev's wallet has voted or the last tenth of the voting period. *Not built yet.* The dev will also set Tailscale up on the tower again (its drive was replaced), to vote and see the app from a phone away from home.
- **10Q. An operator kit before devnet** (dev: "let's try your method", for keepers and indexers both). The dev's aim: an ordinary person, not only a technical one, should be able to become an operator, with the minimum hardware and SOL shown up front. The dev's first idea was a button that downloads a program which walks them through it. Claude's pushback, accepted for now: "download this and give it a key with staked SOL" is the pattern scams use; unsigned programs draw operating-system warnings and signing needs a legal identity; an operator needs a machine that never sleeps and its own access to a Solana node provider. So, stage 1: one command that sets up one operator on an existing chain, built from `deploy/install.sh`, plus a "Become an operator" page with live requirements; tested by adding an eighth keeper on the tower. Stage 2, after devnet: a packaged desktop installer. *Not built yet.*
- **10R. The kit targets Linux first,** which covers Windows through WSL.
- **10S. The keeper/indexer fee split - settled for now by 16A (2026-10-07): keepers 16%, indexers 4%; a split that moves with cost (13H) is still to be set on devnet.** The dev's view: with this build's changes the keepers carry most of the work and the cost. As built, keepers share 4% of the fees earned by protocol-owned liquidity and indexers 16% (§1.9), a split from the old design. Keepers open and close windows, check every reported transaction against the chain, vote, settle, pay rewards, run the treasury and governance chores, and can be slashed; an indexer reads blessed wallets' transactions and reports them, sends only heartbeats on the chain, and can't be slashed. Per head it is more lopsided still (seven keepers split the 4%). The catch: an indexer's reading grows with the number of blessed wallets, not with activity, and at 215,859 wallets could be the largest bill. Options put to the dev: (a) measure cost per role on the run and project it, then set the split - recommended; (b) flip to 16% / 4%; (c) 10% each. The split isn't governable, so it must be settled before mainnet.

**Implemented (step 6b-iii, 2026-10-03): the meditation shown as a meditation.**
- **What the page works out** (`app/src/rest.ts`): the protocol is meditating when the latest window is closed, its character was the last of its chapter, and the next window may not open yet. It gives the chapter just completed, when the meditation began and ends, and what follows (the next chapter; after chapter 81, the Eternal Journey; in the Eternal Journey, the text again).
- **Home:** a "Meditation · chapter N is complete" line; the ring rests on 息, soft and unlit, breathing over 9 seconds (still, for people who ask their device for less motion), its arc filling as the meditation passes; the chapter's name "is complete", "Last revealed" with the chapter's last character, and "Chapter N+1 begins in" with the countdown; the main button becomes "Open chapter N's page". The chapter card shows the completed chapter whole, its full meaning, and "Read it on its own page".
- **Mining:** the same ring, "Meditation: chapter N is complete", that mining rests and transactions made now aren't attempts, and "Chapter N+1 begins in". The blessing button says "Blessings rest during the meditation".
- **The header** carries a "Meditation" label on every page (desktop widths).
- **Found on the way (Claude, fixed):** the page read the chapters only every 10 seconds, so for up to 10 seconds after a character was revealed the chapter card lagged the ring by one character. It now reads them again the moment the count of revealed characters moves.
- **Tests:**
  - Unit (`tests/rest.ts`, 4, no chain, on the real text's chapter lengths): 息 is not in the text; a meditation begins when a chapter's last window closes and ends when the next may open, settled or not; an ordinary gap between two windows of a chapter is not one; every one of the 81 chapters' last characters starts one, the 81st included, and in the Eternal Journey's second walk through the text.
  - In a headless browser against a live practice chain moved (with the test build's fast-forward) to just before chapter 1's end, at 1440 px and 390 px, Home and Mining: while the chapter's last window was open, nothing said "Meditation"; after it closed, the ring showed 息 and rested, every line above was there, the card showed all 59 characters with none hidden, and the chapter's page link pointed at chapter 1's page, which the server served; when chapter 2's first window opened, "Meditation" was gone and the ring was back to "?".
  - *Shown to fail:* with any gap counted as a meditation, and with the glyph changed to 靜, the unit tests failed. Put back.
- **Results in the sandbox:** anchor suite **119 passing** (115 + the 4 new unit tests). The browser run passed at both widths on the final code. The app builds with no type errors. *Not rerun for this piece:* the end-to-end checks and the earlier browser runs - no program, daemon or results-server code changed; only the app's pages did.
- **Honest limits:**
  - **Not seen live:** the meditation after chapter 81 and one in the Eternal Journey (the unit tests cover the logic; the wording for them hasn't been on a screen).
  - On a phone the header has no room for the "Meditation" label; Home's and Mining's own lines carry it there.
  - The other pages (Swap, Liquidity and the rest) say nothing about the meditation beyond the header label; trading goes on during it.
- **On the tower:** no program and no daemon changed. `sudo /opt/tao/tao-protocol/deploy/update.sh` rebuilds the page. The next meditation there comes after chapter 2's 88 characters, about 26 hours at 10x.

**Decisions of 2026-10-03, after 6b-iii (dev, all as recommended):**
- **10S. The keeper/indexer fee split: measure first.** Cost-per-role figures are added to the run (transactions sent, SOL in fees, chain lookups) and projected to 100, 10,000 and 215,859 wallets; the split is set from those. Not flipped and not evened now. *Taken from the dev's "all recommended"; not yet measured.*
- **10T. The results server sends the proposal alert:** one alert for a proposal, not one from each of the seven keepers.
- **10U. The tower's settings name the dev's practice wallet** (`TAO_MY_WALLET` in `/etc/tao/tao.env`). The reminder then goes out only if that wallet hasn't voted, and the simulated voters wait for it. Not taken: always reminding, with the simulated voters waiting a fixed time.

**Implemented (step 6c, 2026-10-03): phone alerts for proposals; the simulated voters wait for the operator's vote.**
- **The rules** (`daemons/src/proposalwatch.ts`, no chain in it):
  - When a proposal is open for voting: one alert, "a proposal needs your vote", saying what it proposes in the app's words ("Swap fee to 0.35%") and how long voting lasts. If the named wallet can't vote on it (not blessed, or blessed after it opened) the alert says so; if it has already voted, it says that.
  - In the last tenth of the voting period: one reminder, "a vote is about to close" - unless the named wallet has voted or can't. With no wallet named, the reminder always goes out.
  - Each alert goes out once, ever: the results server keeps the ones it has sent in its own database, so a restart doesn't repeat them.
- **The results server** (`dashboard.ts`) checks on every reading of the chain (5 seconds; 2 on the test build) and sends through the same phone channel the daemons use (`TAO_ALERT_URL`, ntfy). The alerts also appear in the Results page's alert history.
- **The simulator** (`sim/src/sim.ts`): a simulated voter coming to vote holds its vote while the named wallet could still vote on that proposal and hasn't, and votes regardless once the last tenth begins. With no wallet named, or on a proposal that wallet can't vote on, nothing changes. This lives in the simulator, so it is gone on devnet.
- **Claude's calls, flagged:**
  - *"The last tenth"* is both the reminder's moment and the end of the simulated voters' wait: 1.7 hours of the 16.8 at 10x.
  - *The results server now sends something on its own* (a phone alert). It still holds no keys.
  - *A proposal already open when this is installed* gets its "opened" alert then, late.
- **Tests:**
  - Unit (`tests/proposal-watch.ts`, 6, no chain): the opening alert's words and that it goes out once; what it says when the wallet can't vote or has voted; the reminder exactly at the last tenth, once, and not after a vote; the simulated voters' wait and its end; where a wallet stands (voted, not yet, can't, none), including blessed in the proposal's own slot; the settings' names and lengths of time.
  - **Main end-to-end check**, changed: it used to require that a healthy run sends no alerts at all. It now requires none but proposal ones, and exactly one saying that the run's own proposal opened ("Swap fee to 0.35%", from the results server).
  - **On a live practice chain with a stand-in phone receiver** (a scratch check, not in the repo), the results server and a simulation of voters both given a named wallet: two proposals that wallet did not vote on each produced the opening alert and, in the last tenth, the reminder saying it hadn't voted; no simulated vote landed on either before the last tenth, and the simulator's log said it was holding; a third proposal, which the wallet voted on at once, produced the opening alert saying so, no reminder, and no holding.
  - *Shown to fail:* with the reminder sent even after a vote, and with the simulated voters waiting for ever, the unit tests failed. With the results server not watching proposals, the end-to-end check failed: "expected one alert that proposal 1 opened, got []". All put back before delivery.
- **Results in the sandbox:** anchor suite **125 passing** (119 + the 6 new unit tests). Main end-to-end check PASS, 2 of 2 on the final code, with its one proposal alert. Simulator check PASS (the simulator's code changed; with no wallet named it behaves as before). The live scratch check passed: 6 alerts for 3 proposals as described above. *Not rerun for this piece:* the browser runs (only one field was added to what the app reads), and the stress, watcher and Eternal Journey checks.
- **Honest limits:**
  - **The simulated voters' wait was exercised on the 60-second test build,** where the last tenth is 4 seconds; that they then vote inside it wasn't seen there (a voter rarely comes round in 4 seconds). At 10x it is 1.7 hours, about five windows. The rule that they stop waiting is covered by the unit test.
  - The named wallet must be blessed before a proposal opens, or the alert will say it can't vote on that one.
  - One named wallet. A second person watching would need the reminder made unconditional (unset the setting).
  - A proposal that opens and closes entirely while the results server is down gets no alert.
- **On the tower:** no program changed. Name the wallet once, then update (which restarts the results server and the simulation; the simulation resumes where it was):
  ```bash
  echo "TAO_MY_WALLET=<your practice wallet's address>" | sudo tee -a /etc/tao/tao.env
  sudo /opt/tao/tao-protocol/deploy/update.sh
  ```

**Decisions of 2026-10-03/04, the operator kit (dev, all as recommended, with one correction):**
- **10V. Order:** first the cost-per-role figures on the running chain (which 10S needs), then the one-command "join as an operator", then a "Become an operator" page.
- **10W. The tower test adds an eighth keeper and a second indexer through the kit.**
- **10X. The kit makes the withdrawal key, shows it once to be saved off the machine, and doesn't keep it.**
- **10Y. The app's practice wallet gains a "Send SOL" action,** so the dev funds the new operator himself; the results server's route will pass a plain SOL transfer from the signing wallet.
- **The dev's correction (2026-10-04): the tower test is a full dress rehearsal, not a pre-funded daemon.** It goes as it would on devnet and mainnet: install, the node's address, keys, read the stake required, the dev sends the SOL himself, register, start the service, first heartbeat and first duty, and later unstake and withdraw.

**Implemented (operator kit, piece 1, 2026-10-04): what a keeper and an indexer cost to run, measured and projected.**
- **Each daemon counts its own work** (`daemons/src/meter.ts`): every request it makes to the Solana node, by kind, and every transaction it hands over. The totals are written to `$TAO_HOME/costs/<name>.json` every 15 seconds and carry on across restarts.
- **The results server reads the counters** about once a minute (every 10 seconds on the test build), and counts from the chain the transactions that landed from each operator's signing key (each cost that key 5,000 lamports, whether it succeeded or lost a race). It keeps three days of readings in its own database.
- **`GET /api/costs`** and a new section on the Results page, "What an operator costs to run": per operator, per production day - lookups and fees for a keeper and for an indexer, at this run's size and projected to 100, 10,000 and 215,859 blessed wallets.
- **The projection is a model** (`daemons/src/costs.ts`; its assumptions are written at the top of that file and under the table):
  - lookups are sorted by what drives them: *steady* watching (doesn't grow), listing each *wallet's* transactions (grows with wallets, 72 passes a day in production), reading each mining *attempt*, and those around *sending*;
  - each wallet mines as often per window as in the measured run;
  - a keeper's transactions are its chores per window as measured, plus the attempts' share - about 1.22 transactions per attempt between the seven on duty at volume;
  - an indexer's transactions are its 8 heartbeats a day.
  - It gives lookups a day, not dollars: what a node provider charges isn't known to it.
- **First reading** (test build, 30 simulated users, 22 blessed, a six-minute stretch - a first look, not a settled figure), per operator per production day:

  | Blessed wallets | Keeper: lookups | Keeper: fees | Indexer: lookups | Indexer: fees |
  |---|---|---|---|---|
  | 22 (the run) | 430 thousand | 0.003 SOL | 87 thousand | 0.00004 SOL |
  | 10,000 | 935 thousand | 0.28 SOL | 1.1 million | 0.00004 SOL |
  | 215,859 | 11 million | 5.9 SOL | 22 million | 0.00004 SOL |

  The main end-to-end check's own run (different traffic) gave 16 million lookups and 3.2 SOL for a keeper and 18 million lookups for an indexer at 215,859: the figures move with how busy wallets are.
- **What it says for 10S, so far:** the dev's view holds on fees - a keeper pays real SOL that grows with activity, an indexer pays next to nothing on chain. On lookups they are the same order of size: a keeper's are mostly steady watching until the thousands of wallets, an indexer's overtake at around 10,000 wallets because it lists every blessed wallet whether busy or not. And seven keepers share 4% while indexers share 16%. **10S stays open** until the tower's 10x run has given a day or more of figures.
- **Claude's calls, flagged:**
  - *Fees are counted from the chain, not from the daemon's own count:* a transaction refused before it lands costs nothing, one that lands and loses a race costs the same as one that wins.
  - *An operator that joined during the measured day* moves the start of the measured stretch to when it joined.
  - *A keeper's steady watching is heavy as built:* about 49 lookups every poll. That is an efficiency job for later (it could be cut several-fold), noted, not done here.
- **Tests:**
  - Unit (`tests/costs.ts`, 5, no chain): the counter counts single and batched requests and sending apart from looking up; the sorting; what was done between two readings; the projection on figures worked by hand; a fast build read back at production's pace.
  - **Main end-to-end check**, added: all seven keepers and the indexer are measured; each one's landed count is the chain's own count for its signing key; the projection grows with wallets; an indexer's transactions are its 8 heartbeats.
  - **In a headless browser** against a live practice chain with a simulation, at 1440 px and 390 px: the section shows, with no page errors and no sideways overflow.
  - *Shown to fail:* with the indexer's passes doubled, and with wallet listing no longer sorted as wallet-driven, the unit tests failed. With landed transactions miscounted, the end-to-end check failed. All put back.
- **Results in the sandbox:** anchor suite **130 passing** (125 + the 5 new unit tests). Main end-to-end check PASS, 2 of 2 on the final code. Simulator check PASS. The browser run passed at both widths. *Not rerun for this piece:* the stress, stall, watcher and Eternal Journey checks, and the earlier browser runs.
- **Honest limits:**
  - **Short runs on the test build.** The model reads them back at production's pace, but a six-minute stretch is thin; the tower's run will give the first day-long figures.
  - **Daemons on other machines aren't measured:** the results server reads the counter files beside it.
  - Simulated users are busier than most real wallets would be, which raises the attempt-driven figures.
  - No dollar figure, and no figure for the machine itself (that comes with the "Become an operator" page).
- **On the tower:** no program changed. `sudo /opt/tao/tao-protocol/deploy/update.sh` restarts the daemons with their counters; the table fills in after about a minute and steadies over a day.

**Decisions of 2026-10-04, before the join kit (dev, all as recommended):**
- **10Z. Two patches:** "Send SOL" in the app first, then the join kit.
- **11A. "Send SOL" goes to any address, any amount the wallet holds,** with the usual confirmation showing the address in full. Not limited to operators' addresses: the rehearsal funds a key that isn't registered yet, and it is what a real wallet does.
- **11B. The join command asks three questions** (keeper or indexer, a name, the node's address), makes the keys, shows the withdrawal key once, shows the signing address and the exact SOL to send, waits for it, registers and starts the service. The same given as options on one line is also accepted.
- **11C. Leaving is in the same kit:** `leave` and `withdraw`, rehearsed on the tower.

**Implemented (operator kit, piece 2, 2026-10-04): the practice wallet sends SOL.**
- **In the wallet sheet,** "Send SOL": an address, an amount (or "Everything"), then a review step that shows the address in full, the amount and the fee, and "Sign and send". The page refuses, before asking: something that isn't an address, the wallet's own address, less than 0.001 SOL, more than the wallet holds, and an amount that would leave the wallet less than Solana lets an address keep (0.00089088 SOL) without emptying it.
- **The route** (`daemons/src/relay.ts`) passes on one more thing, "send SOL": a single plain transfer of the signing wallet's own SOL, alone in its transaction (the fee setting may come with it), to another address, of at least 0.001 SOL. It is the only action that isn't one of the TAO programs' own. Everything else about the route stands: one signer, a signature that checks out, practice chain only, the same limits.
- **Claude's calls, flagged:**
  - *A least of 0.001 SOL.* Solana refuses to leave an address holding less than its deposit (about 0.00089 SOL), so a smaller send to an empty address would fail with a confusing message. The route and the page both refuse it up front.
  - *Sending to the wallet's own address is refused* (it would only pay a fee).
  - *The route now moves SOL between wallets.* It is still only the signer's own SOL, by the signer's own signature; the server still holds no keys. On devnet and mainnet the route doesn't exist and a real wallet does this itself.
  - *Only SOL.* Sending TAO isn't built (not needed for an operator).
- **Tests:**
  - Unit (`tests/relay.ts`, 1 new, 14 in the file): what the app builds is passed on as the signer's own send; refused are under the least, to itself, two transfers, a transfer with a blessing, the system program's other instructions (assign, transfer with seed), another wallet's SOL; the page's own checks, to the lamport, around "Everything" and the deposit; what counts as an address. An older check changed: a lone plain transfer used to be refused as "not on the list".
  - **Main end-to-end check**, added: a second practice wallet sends 0.3 SOL to an empty address and then everything it has, through the results server; each arrives whole, the sender pays exactly the amount and the fee and ends at zero; a send to itself and a send of 1,000 lamports are refused.
  - **In a headless browser** against a live practice chain, at 1440 px and 390 px: the five refusals show on the page with the review button off; 0.4 SOL is sent and arrives; the sheet shows the new balance; "Everything" fills the balance less the fee; no page errors, nothing scrolls sideways.
  - *Shown to fail:* with the own-address rule removed, and with a transfer allowed to ride along with other steps, the unit tests failed. With the own-address rule removed, the end-to-end check failed. All put back.
- **Results in the sandbox:** anchor suite **131 passing** (130 + the 1 new unit test). Main end-to-end check PASS, 2 of 2 on the final code. The browser run passed at both widths. *Not rerun for this piece:* the simulator, stress, stall, watcher and Eternal Journey checks (no program, keeper, indexer or simulator code changed).
- **Honest limits:**
  - **A send can't be undone,** and the page can't know whether the address is the one intended. It shows it in full and says so.
  - The faucet's cap (5 SOL held) still applies, so funding an operator may take several presses and sends; the join kit's piece decides whether that needs changing (10L was deferred to it).
- **On the tower:** no program changed. `sudo /opt/tao/tao-protocol/deploy/update.sh` rebuilds the page and restarts the results server.

**Decisions of 2026-10-04, the join kit (dev, all as recommended):**
- **11D. Leaving and withdrawing ask for the withdrawal key to be pasted in;** it is used for that one transaction and never written to disk. (For mainnet: signing elsewhere and handing over the signed transaction - noted, not built.)
- **11E. The withdrawal key pays its own fees:** the operator sends its address 0.01 SOL when leaving, the way he funded the signing key.
- **11F. The faucet's cap stays** (1 SOL a press, none while holding 5): the kit says the exact amount and the operator presses and sends. This settles the deferred 10L.
- **11G. Running money: about 30 days of fees at the measured rate, never under 0.05 SOL,** shown as its own line.
- **11H. One script, `deploy/operator.sh`: `join`, `status`, `leave`, `withdraw`.** On a machine that already has the code it skips the install; on a fresh machine it installs first (written, not rehearsed).
- **11J. The signing key is locked to the machine** the way the tower's other keys are, and the readable file destroyed.

**Implemented (operator kit, piece 3, 2026-10-04): joining and leaving as an operator.**
- **`deploy/operator.sh join`** asks the node, keeper or indexer, and a name (or takes them as options), then:
  1. makes the signing key (kept on the machine) and the withdrawal key, which is shown once as 64 numbers, to be saved elsewhere, and is not kept - only its address is;
  2. reads from the chain the stake required today and prints what to send to the signing address: stake, the deposits for the new records, running money, and for a keeper working money (below);
  3. waits until that SOL has arrived (in parts is fine; Ctrl-C and running it again carries on);
  4. registers; locks the signing key to the machine; starts the service; watches for the first heartbeat and the first duty.
- **`leave <name>`**: "type leave", paste the withdrawal key (not shown, not stored), wait for 0.01 SOL of fee money at the withdrawal address if it has none; the operator comes off the active list and its service stops.
- **`withdraw <name>`**, once the protocol's wait is over (7 days; 16.8 hours at 10x): the stake and the record's deposit go to the withdrawal address; it offers to send everything on to another address. The signing key is emptied and removed from the machine only when nothing more is on its way back to it (below).
- **`status [name]`**: stake, required stake, heartbeat, duty, balances, the wait left, whether the service runs.
- **The rules and the chain work** are in `daemons/src/operator.ts`, the questions in `daemons/scripts/operator.ts`; the script itself only does the machine's parts (root, the key's lock, the service).
- **So that nothing needs restarting when an operator joins:** keepers now read their list of indexers afresh each time (it was read once at start); the results server re-reads the names file when it changes; an indexer takes its port from its own settings (`/etc/tao/<name>.env`), so a second one can run beside the first.
- **Two things the first rehearsals found, and what was done:**
  - **A keeper needs working money, not just fee money.** A keeper pays the deposit for each mining record it is first to report whenever the protocol's own deposit float is short, and gets it back when the record closes. In the kit's first sandbox run, a keeper given the stake and 0.05 SOL ran dry inside five windows and its votes failed. *Claude's call, added to 11G:* the kit also asks a keeper for working money - two windows of the measured attempts at one record's deposit each, never under 1 SOL nor over 3. With it the keeper worked without a failed vote. (The practice chain's setup gives its own seven keepers 2.5 SOL beyond the stake, which is why this hadn't shown before.)
  - **A leaving keeper's signing key must outlive its open records.** Those deposits return to the signing key's address as the records close, which can be after the stake is withdrawn. In the first run 0.105 SOL arrived at a key that had already been destroyed - lost for good. *Fixed:* `withdraw` counts the open records the key paid for; while there are any it keeps the key locked on the machine and says how much is still to come; a later `withdraw` (no withdrawal key needed) collects it and only then removes the key. In the second run: 135 records and 0.579 SOL were still open at withdrawal; the later run collected 1.0455 SOL; nothing arrived afterwards.
- **A design gap found, not fixed - needs a decision before devnet:** keepers learn where indexers are from a list file on their own machine, and an indexer answers only on its own machine (`127.0.0.1`). On the tower that is enough. A keeper on one machine has no way to find or reach an indexer on another. Options to weigh later: each indexer records a public address on the chain when it registers; or keepers stop depending on indexers' own servers.
- **Claude's calls, flagged:**
  - *The withdrawal key is shown on the screen once,* in the form of a Solana key file. It can stay in the terminal's scroll-back: close the terminal after saving it. (It is the same form the app's practice wallet restores from.)
  - *Practice chains only: a joining keeper is given stand-in USDC,* as the chain's setup gives its other keepers, because a keeper fills the treasury's conversions from USDC of its own and only the practice chain's setup key can make the stand-in kind. This is the one thing the kit gives rather than asks for; on devnet and mainnet it doesn't happen (a keeper will route through Jupiter).
  - *Names are `keeper-…` or `indexer-…`,* because the services are told apart by them.
  - *A keeper's line in the keeper list* (32 bytes, 0.0002 SOL) is paid on joining and doesn't come back; the kit's "deposits" line includes it.
  - *What a signing key is owed is found by reading every open mining record:* fine on a practice chain, too heavy for a busy public network - to be narrowed before then.
- **Tests:**
  - Unit (`tests/operator.ts`, 7, no chain): names (the next free one; nothing a service or file name could trip on); an indexer's port; running money and working money on worked figures; the withdrawal key as pasted, and eight things that aren't one; amounts and lengths of time in words; making the keys - the signing key kept owner-only, the withdrawal key in no file - and the machine's lists.
  - **End to end** (`daemons/scripts/e2e-operator.sh`, new, about 10 minutes): a fresh chain with 7 keepers, an indexer, the results server and simulated users; a practice wallet presses the faucet and funds an eighth keeper and a second indexer through Send SOL. Checked against the chain: what the kit asks for is what registering takes, to the lamport; a key short of the stake can't register; the withdrawal key is in no file on the machine; keeper-8 heartbeats, comes on duty and votes; indexer-2 reports the same transactions as indexer-1; the running keepers' list gains it; the results page names all ten; windows settle with 8 keepers. Then: a wrong key and the signing key can't leave; withdrawing before leaving and before the wait are refused; the stake and the record's deposit arrive to the lamport; the signing keys end empty and nothing arrives at them afterwards; 7 keepers and 1 indexer remain; windows go on settling; not paused.
  - **The script itself, in the sandbox** (a scratch run, not in the repo): `deploy/operator.sh` run as written, with stand-ins only for systemd's commands: both joins, status, a wrong key, leaving, withdrawing, and the second withdraw that collects returned deposits. Twice, the second time on the final code.
  - *Shown to fail:* with a taken name allowed, and with no floor under working money, the unit tests failed. With the withdrawal key kept in the kit's record, the end-to-end check failed. All put back.
- **Results in the sandbox:** anchor suite **138 passing** (131 + the 7 new unit tests). Operator end-to-end check PASS, 2 of 2 on the final code. Main end-to-end check PASS; simulator check PASS (keepers and the results server changed how they read their lists). The script's sandbox run passed on the final code, and its hidden key entry was checked on a real pseudo-terminal (the key never appears on screen). *Not rerun for this piece:* the browser runs (no page changed), and the stress, stall, watcher and Eternal Journey checks.
- **Honest limits:**
  - **Not run in the sandbox: the real key lock (systemd, the TPM) and the real service.** The script uses the same lines `setup-chain.sh` has used on the tower since step 5e, but its first true run is the tower rehearsal.
  - **The fresh-machine path (install first) is written, not run.**
  - **The 10x wait wasn't waited out:** the sandbox runs the test build (a 5-second wait). The tower's is 16.8 hours.
  - The test build makes keepers pay deposits far more often than a real chain should (its pools and float are tiny), so the working-money figure is tuned on a harsh case.
  - A keeper that leaves while it is the eighth of eight leaves the protocol at seven, which is the rotation's size: fine. The kit doesn't stop an operator from leaving when that would take the keepers below the rotation's size.
- **On the tower - the dress rehearsal:**
  ```bash
  sudo /opt/tao/tao-protocol/deploy/update.sh
  sudo /opt/tao/tao-protocol/deploy/operator.sh join      # keeper; save the withdrawal key; send the SOL from the app
  sudo /opt/tao/tao-protocol/deploy/operator.sh join      # indexer
  sudo /opt/tao/tao-protocol/deploy/operator.sh status
  ```
  and, later: `leave keeper-8`, then after 16.8 hours `withdraw keeper-8` (and the same for `indexer-2`).

**The dev's correction to piece 3 (2026-10-04): the money steps belong in the UI, and the kit is for a stranger.** Piece 3 put staking, leaving and withdrawing in the tower's terminal (a withdrawal key shown once and pasted back). The dev: on devnet and mainnet these go through the site, signed by the user's wallet - as the Keepers page's own "Connect a wallet to stake and become a keeper" button says - and the whole thing must be built for a user who has found the site and wants to take part, with a download, as other mineable tokens offer; the GitHub link goes on the site for when the code is public. Claude should have laid that choice out before building piece 3 and didn't.

**Decisions of 2026-10-04, after that correction (dev, all as recommended):**
- **11P. Who signs the registration: the programs stay as they are.** The owner's wallet sends the SOL to the operator's signing address; the machine registers itself, naming the owner's wallet as the withdrawal address. No program change, so the tower's 10x run carries on. *Noted for before mainnet:* a program change so the wallet stakes and registers in one transaction and the machine's key never touches the stake (with 11P as built, the stake sits in the machine's key for a few seconds).
- **11Q. Leaving and withdrawing are buttons on the site,** signed by the owner's wallet. (The programs already allow only the withdrawal address to do them.)
- **11R. Piece 3's terminal flow is replaced,** not kept beside the new one.
- **11S. The Keepers page's two cards become live:** requirements, the command, your operator's status, Leave, Withdraw. (This takes in the earlier 11K-11M, which were never answered.)
- **11T. The download is one file:** the daemons already built, their own copy of the runtime, an installer. No compiler, no GitHub account.
- **11U. Linux first** (also inside WSL on Windows); Windows and Mac installers later.
- **11V. The site serves the download, with its checksum on the page.** When the repo is public the same file is also published on GitHub and the page links the source; until then the link reads "source published at launch".
- **11W. Rehearsed on the tower through the stranger's path** (download from the site, its own folder and account, staked from the UI). "A second machine can join" is the piece after: open the practice chain to the home network, and let indexers publish an address (a program change; a fresh chain).
- **11X. `tao-operator update`** fetches the newest package from the site, checks its checksum, restarts the service.

**Implemented (operator kit, piece 4, 2026-10-04): the operator download, and an operator that registers itself.** This replaces piece 3's `deploy/operator.sh`; what piece 3 learned is kept (the key lock, a keeper's working money, keeping a leaving keeper's key until its deposits return).
- **The download** (`deploy/package.sh`, run by `update.sh`): `tao-operator-linux-x64.tar.gz`, about 45 MB - the keeper and indexer daemons each bundled into one file, the Node runtime they run on, the database module's compiled part, the program interface files, the installer, the `tao-operator` command and two service files. The builder checks that what it packed loads with nothing but what is in the package.
- **The site** (the results server) serves it at `/download/…` and states its size, checksum and version at `/api/download`. It also answers what a newcomer's machine needs: `/api/network` (the node it uses, the indexers there are) and `/api/operator-plan?role=…` (what becoming that operator takes right now: stake from the chain; running and working money from the site's own measured costs).
- **On the machine:** `install.sh --site <the site>` makes the account `tao-operator` and its three folders, and starts nothing. `tao-operator join keeper --owner <wallet address>` makes the signing key in memory-only storage, locks it to the machine, destroys the readable copy, starts the service, and prints the signing address. `status`, `logs`, `remove`, `update`, `version`.
- **The operator registers itself.** A daemon set up this way starts unregistered and waits; when its signing address holds the stake, the deposits and 0.01 SOL, it registers, naming the owner's wallet, and goes to work. Nothing about money is typed into the machine, and no wallet key comes near it.
- **Removal:** `tao-operator remove <name>` is refused while the operator is active or its stake not yet withdrawn, and while mining records its key paid deposits for are open; then it sends what the key holds to the owner's wallet and destroys the key.
- **Finding indexers, for now through the site** (stopgaps, both replaced when indexers publish an address on the chain - *done 2026-10-06, decisions 13A and 14A-14C; the first real use of this stopgap showed it didn't work: see "The indexers nobody read" below*):
  - a keeper from the download asks the site for the list of indexers, about once a minute;
  - an indexer from the download asks the site to list it; the site does so only if the call comes from its own machine, a daemon answers on that port, and the signing address it gives is an active indexer on the chain; it drops the entry when that indexer stops being active. The site still holds no key and moves nothing.
- **Claude's calls, flagged:**
  - *The site now does three more things than read:* it serves a file, keeps a list of indexers, and takes one more POST (an indexer's announcement). None can move funds.
  - *The checksum is the site vouching for its own file.* It catches a damaged download, not a dishonest site. The independent check comes with the public GitHub release (11V).
  - *A keeper from the download has no stand-in USDC on a practice chain,* so it leaves the treasury's SOL-to-USDC conversions to the chain's own keepers (a keeper holding no USDC now skips that chore quietly). Piece 3 handed a joining keeper stand-in USDC; a stranger's machine can't.
  - *An operator from the download appears on the Results page by its address,* not a name, and isn't in the cost figures (its counters are on its own machine).
  - *The bundler is the app's* (`app/node_modules`, which Vite brings): the package builder needs `npm ci --prefix app` first, as `update.sh` already does.
  - *The package runs on Linux x86_64 with system libraries from about 2022 on;* the installer checks and says so.
- **Tests:**
  - Unit (`tests/operator.ts`, 8, rewritten): names; an indexer's port; the owner must be a wallet address (a key's 64 numbers are refused); running and working money on worked figures; the site's measured costs as the plan reads them; amounts and times in words; making an operator writes one key, where told, owner-only, and a record with no key in it.
  - **End to end** (`daemons/scripts/e2e-operator.sh`, rewritten, about 12 minutes): builds the download; the site serves it with the checksum it states and serves nothing else from that folder; it is unpacked into a folder of its own with its own data; the *packed* command makes a keeper and an indexer with the owner's address only (no owner, and a non-address, are refused; the indexer gets a port that isn't taken); the *packed* daemons start unfunded and wait; a practice wallet funds them through Send SOL with what the site quotes. Checked against the chain: not registered while short of the stake; registered within seconds of being funded, active, with the stake required and the owner named; the keeper heartbeats, comes on duty and votes (so it found the indexers through the site); the indexer is listed by the site and reports the same transactions as the chain's own; an announcement for a port with no indexer is refused; windows settle with 8 keepers. Then: another wallet, and the operator's own signing key, can't leave or withdraw it; not before leaving; not before the wait; the stake and the record's deposit reach the owner's wallet to the lamport; removal is refused while active and while unstaking, allowed once nothing is owed to the key; the keys end empty and nothing arrives at them after; the site drops the indexer; 7 keepers and 1 indexer carry on, not paused.
  - **The stranger's path with the real commands, in the sandbox** (a scratch run, not in the repo), with stand-ins for systemd's commands only and a real `tao-operator` account: `curl` the download, `sha256sum -c`, `tar`, `install.sh` (refused without `--site`), `join` (refused without an owner and with a bad one), both operators funded through Send SOL and registering themselves, `status`, `remove` refused twice and then done, `update` (already newest; then a real update to a new version). The owner started with 3 practice SOL and ended with 2.99955: everything came back but fees and the keeper list's line.
  - *Shown to fail:* the end-to-end check's first full run failed on its own: "the stranger's keeper never voted". A real fault - a keeper that learns its indexers a moment after starting had already given up on voting for good (it had passed the sandbox's command-line run, which only watched for a heartbeat and "on duty"). Fixed; it then voted 142 times. Deliberately: with the owner check accepting anything, and with no floor under working money, the unit tests failed; with the site quoting a keeper's total without its working money, the end-to-end check failed. All put back.
- **Results in the sandbox:** anchor suite **139 passing** (138 + 1: the unit tests went from 7 to 8). Operator end-to-end check PASS, 2 of 2 on the final code. Main end-to-end check PASS. The stranger's path in the sandbox passed on the final code (there the keeper voted 58 times, 106 records and 0.444 SOL were still owed to its key at the first `remove`, and the second collected it). **Simulator check: 2 of 3.** Its one failure was "37 attempts were too late for their window (over 5%)" - 37 of 736, one over the limit; the two reruns passed (31 late in the last). Nothing in this piece touches when the simulator sends or when windows close, and the count sits close to that limit either way; reported as seen, the limit left alone. *Not rerun for this piece:* the browser runs (no page changed), and the stress, stall, watcher and Eternal Journey checks.
- **Honest limits:**
  - **Leaving and withdrawing aren't on the site yet** (the next patch). In these checks the owner's wallet key sends those two transactions directly.
  - **Not run in the sandbox: the real key lock (systemd, the TPM) and the real service.** Same lines the tower's setup uses.
  - **Only on the site's own machine,** for the reasons under 11W.
  - **`tao-operator update` trusts the site it was installed from.**
  - The 10x wait (16.8 hours) wasn't waited out; the test build's is 5 seconds.
- **On the tower:** no program changed. `sudo /opt/tao/tao-protocol/deploy/update.sh` builds the download and the site starts serving it. The rehearsal itself is best left until the next patch puts the steps on the Keepers page.

**Decisions of 2026-10-04, the Keepers page (dev, all as recommended):**
- **11Y. The page finds your operators by itself:** any keeper or indexer on the chain whose withdrawal address is the wallet shown appears on its card. (The signing address is pasted once, in the funding step.)
- **11Z. A "Send it more SOL" button on your operator's card,** for topping up its signing key.

**Implemented (operator kit, piece 5, 2026-10-04): the Keepers page walks a visitor in, and the owner's wallet leaves and withdraws there.**
- **"Become a keeper" / "Become an indexer"** on each card opens three steps:
  1. *Get the operator software onto the machine:* the four lines to paste (download, check against the checksum, unpack, install), with the site's own address, file and checksum filled in; a copy button; a direct download link with the size and version. "Source code: published at launch."
  2. *Set up your keeper there:* the one command, with the wallet's address filled in. (With no wallet yet, the step offers to create a practice wallet.)
  3. *Fund it from your wallet:* paste the signing address the machine printed; the page shows what it takes - stake required today, deposits, running money, a keeper's working money, the total - and what that address already holds, and offers one send for the rest, through the usual confirmation with the address in full. It refuses something that isn't an address, the wallet's own address, and an address that is already an operator owned by another wallet. Once the operator has registered itself the step says so.
- **"Your keepers" / "Your indexers"** on the card (11Y): each of the wallet's operators with its status, stake, its signing key's balance (marked "low" under 0.05 SOL), last heartbeat and uptime, and:
  - **Send it more SOL** (11Z);
  - **Leave** - a confirmation that says it can't be undone and asks for a second press;
  - once it has left, the time until the stake can be withdrawn, then **Withdraw stake**; its confirmation ends by saying how to finish on the machine (`sudo tao-operator remove <its name>`).
  A watched wallet's operators are shown too, without the buttons. The lists below mark them "yours".
- **The route** passes on four more actions, each alone and for the signing wallet: leaving and withdrawing, for a keeper and for an indexer (the programs' `begin_unstake` and `withdraw`). The programs themselves let only the withdrawal address do them, so another wallet's attempt is refused by the chain and comes back as "Only the wallet named as this operator's owner can do that."
- **The site's views** gain each operator's owner and unlock time, the two operator programs' addresses, and (read fresh for each transaction) the keeper last in the keeper list, which moves into a leaving keeper's place.
- **Claude's calls, flagged:**
  - *The card's "Leaving" line and the confirmations state the wait for this build* (7 days; 16.8 hours at 10x; 5 seconds on the test build), where the page used to say "7-day" on every build.
  - *The tag at the top of each card* now counts the operators the wallet owns ("Runs 1 keeper"); it used to ask whether the wallet's own address was an operator's, which with this design it never is.
  - *The page can't know the machine's name for an operator,* so the last step says `<its name>`; `sudo tao-operator status` on the machine lists them.
  - *The page can't check that a pasted address is really your machine's.* It shows the address in full and says to check it against what the machine printed.
  - *Hardware figures aren't on the page yet* (the earlier 11L): nothing has been measured on a second machine.
  - *Amounts on these buttons and confirmations are exact, to the lamport,* not rounded as elsewhere in the app: they are amounts about to be sent.
  - *Copying:* browsers allow the easy way only on https or on the machine itself; over a home-network address the page falls back to the older way, and failing that selects the text.
- **Tests:**
  - Unit (`tests/relay.ts`, 1 new, 15 in the file): the app builds a keeper's leave (with another keeper last, with nobody known as last, and when it is itself last), an indexer's leave, and both withdrawals exactly as the programs' interface files describe them; each is passed on alone for the signing wallet; refused are a wallet that didn't sign, two at once, a transfer riding along, and the operator programs' other instructions (registering, a heartbeat, naming a new owner, adding stake); the chain's refusals in plain words.
  - **Operator end-to-end check**, changed: the owner's leaving and withdrawing now go through the site with the transactions the page builds. Another wallet, and the operator's own signing key, are refused in the page's words; so are withdrawing before leaving and before the wait.
  - **In a headless browser against a live practice chain, as a visitor** (a scratch run), a keeper at 1440 px and an indexer at 390 px: the commands are read off the page and run exactly as shown (stand-ins for systemd's commands only); the page's three refusals in step 3; the send for exactly the site's total; "Registered", "Your keeper", "yours", "Runs 1 keeper"; a top-up; Leave with its second press; the wait; Withdraw - the wallet gains the stake and the record's deposit; the operator leaves the list; `tao-operator remove` on the machine empties its key. No page errors, nothing scrolls sideways.
  - **Found by the operator end-to-end check, and fixed: more comes back to a keeper's key than mining records' deposits.** In one run, 0.0017 SOL arrived at a keeper's signing key after `remove` had judged nothing was owed and emptied it. It was the deposit of a *payout day* the keeper had opened, returned when the day closed. A keeper also pays for the *payout entries* it adds. Both are now counted with the mining records before a key may be removed (`recordsPaidBy`), and the check now proves, in every run, that the kit finds the payout records a plain reading finds (10 times in the last run). On a real network these close a day after they open and a leaving keeper waits seven, so `remove` would have found them closed; the test build's 5-second wait is what exposed it.
  - *Shown to fail:* with the route not passing on an indexer's leaving, and with the app leaving out the "nobody moves" account when a keeper is last, the unit tests failed. With the route not passing on a keeper's withdrawal, the operator end-to-end check failed. All put back. And two faults were caught by the checks themselves, not planted: the browser run found the "Withdrawn" confirmation vanishing the instant the operator left the list (fixed: it stays), and an end-to-end run found money arriving at a keeper's key after the key was emptied (next item).
- **Results in the sandbox:** anchor suite **140 passing** (139 + the 1 new unit test). Operator end-to-end check PASS, 2 of 2 on the final code. Main end-to-end check PASS (run before the last fix, which touches only what the kit counts before removing a key). The visitor's walkthrough in a headless browser passed on the final code, at both widths. *Not rerun for this piece:* the simulator check (no keeper, indexer or simulator code changed in this piece; see piece 4 for its 2 of 3), the other browser runs, and the stress, stall, watcher and Eternal Journey checks.
- **Honest limits:**
  - **Practice wallet only.** On devnet and mainnet the same buttons will hand the same transactions to a real wallet instead of the route; that is the wallet work still to come.
  - **Still one machine** (11W).
  - The 10x wait (16.8 hours) wasn't waited out in the sandbox; the countdown and the Withdraw button were exercised on the test build's 5 seconds.
  - The browser run is a scratch check, not in the repo (it needs the stand-ins for systemd).
- **On the tower - the rehearsal, as a visitor:** `sudo /opt/tao/tao-protocol/deploy/update.sh`, then open the Keepers page and follow "Become a keeper" (the machine in step 1 is the tower itself; its commands run in the tower's terminal). Then the same for an indexer. Leave later from the page; withdraw 16.8 hours after; then `sudo tao-operator remove keeper-1`.

**Implemented (2026-10-04): a readout of the run, and the alerts taken apart.** Asked for by the dev at the end of the day: a script to work out the alerts the site has been showing, and a detailed readout for grading the run so far.
- **`sudo /opt/tao/tao-protocol/deploy/report.sh`** writes one text file (`/var/lib/tao/reports/tao-report-<time>.txt`). It only reads: the chain, the site's views, and the daemons' and the simulator's databases (opened read-only). The newest one can be opened from another device at `http://<the tower>:8780/api/report`.
- **Section 1 takes the alerts apart:**
  - every alert ever sent, by kind, with counts;
  - the simulator's own checks, by rule;
  - *check 4* (gift and acceleration totals): the chain's totals against the simulator's books, and **every blessed wallet** with whether the simulator runs it, its accelerations on the chain beside the simulator's count, and what it paid - then a reading: how much of the difference is wallets the simulator doesn't run, and whether any simulated user's books disagree with the chain;
  - *check 5* (transactions that count against facts confirmed): each failed window taken apart, wallet by wallet - facts from wallets the simulator doesn't run, facts from a simulated user's transactions it has no record of, ones it recorded but didn't count, and transactions it counted that never became facts (the only kind that would be the protocol's fault) - and the four added up over the run;
  - everything else that alerted, newest of each kind in full.
- **The rest, for grading:** every window against its schedule (minted, the books, how long it stayed open, the wait before the next); each operator's uptime, balance, and its own record of chores done and failed with the reasons; the indexer's speed and the keepers' margin before the voting deadline; the simulation's counts, lateness and refusals; pools, the gap between the two pools' prices through the run, the arbitrageur's holdings and round trips; the measured costs; governance; the named wallet as the app sees it; the machine; and, from root, each service's state, restarts, memory and CPU, and the lines in its log from the last day that say something went wrong.
- **Reproduced in the sandbox before writing it up:** with a simulation running, a wallet the simulation doesn't run blessed, accelerated and kept transacting. That set off exactly the two alerts the tower shows - "check 4: blessing gifts: the protocol recorded 2100000000 lamports, the users paid 2000000000" and "check 5: window 1: users made 140 transactions that count, 146 facts were confirmed" - in every window, and the readout traced all 35 extra facts to that one wallet. **So the simulator's checks 4 and 5 assume only simulated users are blessed, and the dev's own practice wallet breaks that assumption.** The protocol did the right thing each time (it mined that wallet's transactions and took its gifts); the alert is the simulator's.
- **Not yet explained from the screenshot alone:** the tower's acceleration alerts read 0.10 and then 0.14 SOL recorded, "users paid 0". One wallet's accelerations total 0.01, 0.03, 0.07, 0.15 - never 0.10. Either two outside wallets accelerated (a second practice wallet, in the phone's browser), or the simulator isn't counting its own users' accelerations. The readout's wallet-by-wallet table settles it.
- **Claude's calls, flagged:**
  - *The site serves the newest readout* (`/api/report`) to anyone who can open the site, so it can be saved from another device. No key is in it, and the phone-alert channel's address is left out.
  - *No fix to the simulator's checks yet:* whether they should leave out wallets the simulator doesn't run is put to the dev below, after the tower's readout.
- **Tests:** the main end-to-end check now runs the readout at its end and requires every section to be made, the windows' minting to read "N of N", the chain's blessed wallets to be counted as not simulated, and the alert channel not to appear. *Shown to fail:* with the readout reading the windows from a table that isn't there, the check failed. Put back. The sandbox reproduction above is a scratch run.
- **Results in the sandbox:** anchor suite **140 passing** (no new unit test). Main end-to-end check PASS, 2 of 2 on the final code, with the readout made at its end. The sandbox reproduction of the alerts passed as described. *Not rerun for this piece:* the operator, simulator, stress, stall, watcher and Eternal Journey checks and the browser runs (the only daemon change is one read-only view on the site).
- **Honest limits:** the services part of the readout (state, restarts, memory, the logs) asks systemd, which the sandbox doesn't run: its first real run is on the tower. If a section can't be made there, the readout says which and carries on.

**Decisions of 2026-10-05, the grassroots simulation fleshed out (dev; 12A-12E answered one by one, 12F-12M "go ahead with recommended", 12N the dev's own):**

*Why now:* three real days into the tower's grassroots run (window 210, 13 users), the dev wanted the scenario changed before a restart. The run's readout showed: the 300-user limit would be reached about protocol day 130 of roughly 661, leaving four fifths of the run flat; every miner trade was a sale (373 sells, no buys) and the only buyers in the whole run were one trader and one whale (39 buys), with the pools worth about $444; and 62 of the 69 alerts were the simulator's checks 4 and 5 tripping over the dev's two practice wallets.

- **12A. No limit on users: the blessing slots are the limit** (dev: "the cap should be the limited amount of blessings per window ... the ultimate cap would be the total amount of blessings possible"; 100,000 filled in Genesis "would be a huge success"). Newcomers come in while the line of users waiting to bless is shorter than two windows' worth of slots; the rest are owed and come as it moves. *With a safety (Claude's addition, accepted):* if more than 1% of the users' transactions go unconfirmed in 2 windows in a row, new users stop and the phone gets an alert; they start again after 8 clean windows in a row. (The dev's point: "we won't fully know that limit until we hit it" - so the run finds it, and marks it, without dying.)
- **12B. Growth stays at 2.3% a day** with the "word got out" jumps.
- **12C. A jump's newcomers land inside one or two windows,** so a jump bigger than a window's slots fills them and the protocol turns the rest away until the next window. *Found while building:* the simulator already put a whole day's newcomers into the day's first window - nobody had asked for that. Ordinary newcomers are now spread over the day's 8 windows; only a jump is concentrated.
- **12D. The selling mix stays 40/40/20** until the readout shows TAO mined against TAO sold (12M).
- **12E. Half of the users who drift away sell what they hold on the way out.**
- **12F. Buyers:** holders who buy a little on a schedule, and more after a dip.
- **12G. A "cover my costs" seller:** sells only enough to earn back the blessing gift and fees, then holds.
- **12H. Small liquidity providers:** ordinary miners pairing mined TAO with SOL, sometimes withdrawing (dev: "that's what I did with my two wallets").
- **12I. A wallet-splitter:** one person spreading attempts over many blessed wallets, to test whether the attempts^0.7 curve makes splitting pay at 0.1 SOL a wallet. *Claude's idea, accepted.*
- **12J. A daily rhythm:** some of a day's 8 windows busy, some quiet.
- **12K. Operator trouble** (a keeper dropping out): its own piece after the restart, since it touches the daemons.
- **12L. The simulator's checks leave out wallets it doesn't run.**
- **12M. The readout shows TAO mined against TAO sold, by type and habit.**
- **12N. Some miners also buy** (dev: "some mine and sell right away, some mine and sell some and hold some, some mine and buy more. That's really the nature of it" - and the dev's own plan when live is to buy at intervals as well as mine).

**In three pieces, one patch each:** (1) arrivals and the checks - 12A, 12B, 12C, 12L; (2) the market - 12D-12H, 12M, 12N; (3) 12I and 12J. Then the restart. 12K after it.

**Implemented (piece 1, 2026-10-05): arrivals by the blessing slots, and checks that leave out wallets the simulator doesn't run.**

- **Arrivals** (`sim/src/plan.ts`: `Arrivals.targetByWindow`, `admit`, `holdArrivals`; `sim/scenarios/grassroots.json`):
  - `cap` is gone from grassroots (a scenario may still set one; the quick check keeps its 40). New settings: `spikeWindows` [1, 2], `waitingWindows` 2, `hold` {1%, 2 windows, 8 to resume}.
  - The curve is read by the window. Day one's users are all there before the first window, as before.
  - The line: at each tick newcomers come in until the users waiting to bless number `waitingWindows` x the newest window's slots (162 in chapter 1). Traders and holders, who don't bless, come in with them and don't lengthen the line.
  - The hold is judged after each checked window, from the simulated users' transactions only (a practice wallet's facts can neither cause nor hide it), survives a restart, and alerts when it starts and when it ends.
  - Each window's log line says how many are waiting, the slots and how many more are owed; `status.json` has `arrivals`; the readout prints it.
- **Check 5** (`factsVerdict`, `outsideFacts`): the indexer's list for the window names each transaction's wallet. Transactions from wallets the simulator doesn't run are looked up on the chain, and the confirmed ones are left out of the count (`window_stats.outside`). A shortfall among the simulated users' own transactions still fails, also when someone else's facts would have hidden it in the total. If the others' facts can't be counted (the indexer doesn't answer, or the window has settled and the chain has closed its records), extra facts are logged, not alerted; a shortfall still alerts.
- **Check 4** (`giftsUnexplained`, `accelerationsCost`): when the chain's totals differ from the users', the others' gifts and accelerations are counted from the chain's blessing records (at most once a minute), the totals are read again, and what's still unexplained alerts only once it has been seen twice running with the same numbers.
- **Claude's calls, flagged:**
  - *Two windows of slots for the line.* One would leave no line at all once blessings land; more just parks idle wallets. It is one number in the scenario file.
  - *The hold looks only at unconfirmed transactions,* not at how late the simulator itself is running. The simulator sends at most 12 actions at once in a grassroots run (stress runs use 48); at some thousands of users that, not the protocol, may be what falls behind - it will show as "too late for their window" in the readout. Raising it is a question for when it shows.
  - *The alert's wording changed:* "N facts were confirmed for them (M more belong to wallets the simulator doesn't run)". The readout still reads it.
  - *The quick check's scenario got a short line* (`waitingWindows` 0.25: 20 users) so the end-to-end check exercises the line against a real chain.
- **Tests:** `tests/sim-plan.ts` goes from 12 checks to 16 (one rewritten, four new): no limit and still on the curve at day 400, with a set cap still honored; by the window - never shrinking, each day ending on its total, ordinary days spread, every jump's newcomers inside its one or two windows, replayable; the line - including a jump of 300 into 81-slot windows blessing 81, 81, 81, 57; the hold and its release; checks 4 and 5 on the tower's own numbers (window 101's 75 and 78; 1.3 SOL against 1.1; accelerations of 0.07 and 0.15 making the 0.22). The simulator's end-to-end check now has **a wallet the simulator doesn't run** that blesses, accelerates and transacts through the whole run: every window's facts must equal the users' transactions plus that wallet's, the simulator must have left out exactly that wallet's facts window by window, and no check may fail; and the day-one users must come in through the line, no window blessing more than it holds.
  - *Shown to fail:* with the two checks put back as they were (the others' gifts and facts not left out), the end-to-end check failed with 13 failed checks - "blessing gifts: the protocol recorded 2100000000 lamports, the users paid 2000000000", "window 1: users made 71 transactions that count, 77 facts were confirmed" and so on, every window: the tower's two alerts. Put back. And the first run of the new line check failed on its own: all 27 day-one blessers came in at once, because the line wasn't applied before the first window existed (the slots weren't known yet). Fixed - the first window always has chapter 1's 81 - and then the same users blessed 20 in window 0 and 7 in window 1.
- **Found by the stress check, and fixed: rewards booked to the wrong window on a long tick.** The simulator read "which window is being paid" near the top of a tick and looked at balances at the end of it. On a busy tick a window could start paying in between, and its first rewards were booked to the window before - a false check-1 alarm ("user 5 received ... for window -1 without a successful transaction in it", three users, one stress run of the piece's first version; the untouched code passed its one run, so this run may simply have been the unlucky one - the gap was there before this piece). It is now read right before each look at the balances. This would have shown on the tower as the user count, and so the length of a tick, grows.
- **Results in the sandbox** (2 processors, load 8-10 during a run):
  - anchor suite **144 passing** (140 + the 4 new plan checks; run before the wrong-window fix, which is in the simulator only - the suite doesn't run the simulator); the plan and stress unit checks alone, 3 of 3, and again on the final patch.
  - stress end-to-end check: PASS 3 of 3 with the fix above (and the 1 failure described there before it).
  - simulator end-to-end check: everything this piece adds held in **all 5 runs** since the line fix - the outside wallet mined in every window (29 to 50 transactions a run), the simulator leaving out exactly its facts window by window, no failed check, the line of 20. **3 runs PASS; 2 FAIL on one older line of the check, "attempts too late for their window (over 5%)": 5.2% and 5.3%,** against 3.6%, 4.3% and 4.7% in passing runs. The untouched code, run once in the same sandbox for comparison, was at 4.4% (PASS). This sandbox is slow enough that a tick takes about as long as the 5 seconds a late attempt has to spare, so that line sits on its limit here with or without this piece. On the final code: one PASS (4.7%), one FAIL (5.3%). The limit was left alone. On the tower the same figure is 0.1%.
  - *Not rerun for this piece:* the main, operator, watcher, stall and Eternal Journey checks and the browser runs (no program or daemon changed; the readout gained one printed line).
- **Honest limits:**
  - **The hold has not been seen to trigger against a chain** - only in the unit checks. Making a practice chain miss on purpose is the stress run's job; the first time the hold acts for real will be on the tower.
  - **The line was exercised with 30 users, not thousands.** Whether the simulator itself keeps up at thousands of users (it funds newcomers one small batch at a time, and sends 12 actions at once) is exactly what the run will show.
  - **If the indexer doesn't answer** when a window is checked, a practice wallet's extra facts are logged instead of traced. A shortfall still alerts.
- **On the tower:** no program changed. `sudo /opt/tao/tao-protocol/deploy/update.sh` restarts the simulator on the same run: the two kinds of false alarm stop (its log says how many blessed wallets it doesn't run), and arrivals follow the new rules from there. A fresh start (`sim-start.sh grassroots`) is planned after pieces 2 and 3.

**Decisions of 2026-10-06, the market (dev, all as recommended):**

- **12O. Miners who also buy (the dev's 12N):** 20% of the mining users, on top of whatever their selling habit is, buy a little about every 2-5 days.
- **12P. The selling mix with the new habit:** 30% hold, 30% sell half, 20% sell all, 20% cover their costs then hold. (This settles 12D.)
- **12Q. Holders keep buying:** every 2-5 days for as long as they're around, twice the size after a 15% dip; and they go from 5% to 10% of arrivals, taken from casual users (30% to 25%).
- **12R. Small liquidity providers:** 10% of the mining users pair half of what they hold with SOL once it's worth pairing; a quarter of them withdraw later.
- **12S. Leavers who sell out do it over their last day,** not in one trade.

**Implemented (piece 2, 2026-10-06): the market.**

- **In the scenario file** (`sim/scenarios/grassroots.json`): `selling` 30/30/20/20 with `cover`; `coverMinSol` 0.01; `minerBuys` {20%, every 2-5 days, 0.2-1% of the pool's SOL}; `minerPairs` {10%, from 0.2 SOL a side, a quarter out again after 10-40 days}; `leaving` {half sell out}; the holder's `buyEveryDays` [2, 5] and `dipBuy` {15%, 2x}; the mix. Each habit is drawn from its own generator, so who arrives, their type and when they leave are as they were for a given seed.
- **Covering costs (12G):** the simulator keeps what each user has spent - the 0.1 SOL gift, accelerations, 5,000 lamports a transaction and the 1,000 a mining attempt sends away - and what its sales have brought back. A cover-my-costs user's reward is set aside while anything is owed; the sale takes only the TAO that brings the difference back after the fee (`taoToRaise`, the swap turned around), in whichever pool pays more. Once covered it holds; as fees add up it sells a little again, never for less than 0.01 SOL.
- **Buying (12O, 12Q):** a purchase is planned in a window with a chance of one in (the user's interval in days x 8), from the seed. A miner's purchase is with SOL in TAO/SOL and uses what its own sales left wrapped first. The simulator now also keeps each pool's price averaged over about a day; a holder's purchase doubles when the price is 15% or more under it.
- **Small providers (12R):** when half of a pairing user's free TAO (not set aside to sell) is worth 0.2 SOL, it adds that and the matching SOL to TAO/SOL - less of both if it hasn't the SOL - and is recorded in a new `lp_moves` table. Those due to withdraw take everything out after their own number of windows. The whale's deposit is now remembered across a restart too (before, a restarted simulator would have had it deposit again).
- **Leaving (12S):** on a sell-out user's last day, any liquidity comes out and each window sells 1/(windows left in the day) of what it holds - equal eighths, everything by the last.
- **The readout (12M):** `status.json` gains `mined` - by user type, and by the mining users' selling habit: users, TAO mined, sold, sold as a share of mined, bought, put into liquidity, holding now, and how many also buy, pair, and sell out on leaving. `deploy/report.sh` prints both tables under the trades. It is worked out at most once a minute.
- **Claude's calls, flagged:**
  - *What counts as a cost:* the gift, accelerations and transaction fees - not SOL spent buying TAO or put into liquidity, which the user still owns as TAO.
  - *A cover-my-costs user with no fixed share:* it is its own habit (20% of miners), not a variation of holding.
  - *"Hoping to lose" users don't sell out on leaving* (their transactions per window are fixed for the BBBBB study), and don't buy or pair.
  - *A miner's purchases and pairings count as mining transactions* in their window, as its sales already did: any transaction the wallet pays for does. A miner who buys or pairs gets a little more participation for it.
  - *Small providers pair in TAO/SOL only,* and once. *A dip is measured against about a day's average.* *Buying miners use SOL only.*
  - *Top-ups stay as they were:* a user under half a SOL is given its starting SOL again - "the outside world's money coming in". Buyers therefore never run dry for long; how much comes in that way shows in the trades table.
- **Tests:** `tests/sim-plan.ts` goes from 16 checks to 20 (one rewritten, four new): the 30/30/20/20 mix with one habit each; the TAO to sell to cover a cost, checked against the AMM's own arithmetic on the tower's pool (0.13 SOL owed: about 36,000 TAO, and the sale brings 0.13 SOL, not more than rounding over); 20% of miners buying every 2-5 days across all four habits, holders at 10% all buying, one window in 24 for a 3-day interval, the dip at exactly 15%; 10% pairing, a quarter withdrawing after 80-320 windows, the amounts and the short-of-SOL case; half of leavers selling out, never a "hoping to lose" user or someone staying, eight equal eighths leaving nothing; and the habits leaving arrivals, types and leaving days untouched. The simulator's end-to-end check ("quick" scenario with every habit turned up so it shows in ten windows) now requires: cover-my-costs sales happened and no such user sold for more than it had spent; buying miners bought and no other miner did; pairings by pairing users only, once each, with TAO going in; a withdrawal, only by a user due one; sell-out sales, only by leaving users; a holder sells only if leaving; and the mined and sold totals in the summary equal the rewards and sales recorded. Every older line of the check still applies - in particular each window's rewards going to exactly the users who transacted in it, which is what would break if a purchase, a pairing or a withdrawal were mistaken for a reward.
  - *Shown to fail:* with the cover-my-costs limit taken out (such a user selling everything it had set aside) and a withdrawal's returned TAO not booked as the user's own, the end-to-end check failed on both: "user 2 covers its costs: it spent 110116000 lamports and sold for 429233720", and the simulator's own check 2, "user 4 was paid a second time for window 5" (the TAO coming back from its liquidity mistaken for a reward). Put back.
  - *The test, corrected once:* the second run failed with "nobody took liquidity out" - the quick scenario had withdrawals due 2-4 windows after a pairing, and that run ended before one came due. They are now due 1-2 windows after, for three quarters of the pairing users; the two runs since had 2 and 3.
- **Results in the sandbox:**
  - anchor suite **148 passing** (144 + the 4 new plan checks); the plan and stress unit checks alone, 3 of 3.
  - simulator end-to-end check: **PASS 2 of 2 on the final code** (and 2 of 3 before the test's correction above). A typical run: 8 cover-my-costs users making 9-11 sales, 10 of 12 buying miners buying, 7 pairings, 2-3 withdrawals, 5 sell-out sales by a leaving user; attempts too late 2.6-3.1% (limit 5%).
  - stress end-to-end check: PASS 2 of 2.
  - *Not rerun for this piece:* the main, operator, watcher, stall and Eternal Journey checks and the browser runs (no program or daemon changed; the readout gained two printed tables, laid out from a real run's summary but not printed by a live `report.sh` here).
- **Honest limits:**
  - **The numbers are assumptions, not findings.** 20% of miners buying, 10% pairing, half of leavers selling out: the dev's reading of how people behave, set in one file. The run shows what follows from them, not whether they're right.
  - **Ten windows, about 30 users.** Each behaviour was seen working and checked; none was run for weeks. A provider withdrawing after 10-40 days, and a holder's dip purchase against a day's average, first run at their real pace on the tower.
  - **A cover-my-costs sale in TAO/USDC** is counted in SOL at SOL's price at that moment.
- **On the tower:** no program changed. This piece changes who the users are (new habits are drawn when a user arrives), so it is meant for the fresh start after piece 3. `update.sh` on the current run is harmless - users already there keep their old habits, newcomers get the new ones, and the readout gains the tables.

**Decisions of 2026-10-06, the splitter and the rhythm (dev, all as recommended):**

- **12T. The wallet-splitter:** 2% of arrivals are one person running 10 blessed wallets (1 SOL in gifts), spreading a heavy user's 10-30 attempts a window across them.
- **12U. It holds everything,** so its comparison with a heavy user is clean.
- **12V. The answer is a readout table:** reward per attempt and per SOL spent, splitters beside heavy users.
- **12W. The daily rhythm:** of a day's 8 windows, two busy (x1.5) and two quiet (x0.5), for casual, regular, accelerator and voter users; heavy and hoping-to-lose users stay fixed.

**Implemented (piece 3, 2026-10-06): the wallet-splitter and the daily rhythm.**

- **A new user type, `splitter`** (`sim/src/scenario.ts`, every scenario file; weight 2 in grassroots, 0 in the stress runs). One arrival on the curve, `wallets` wallets (10): the first is the person, the others come in with it and aren't counted as arrivals - like the arbitrageurs, they sit on top of the curve. All of them join the line to bless, so a splitter takes 10 slots. Each window the person draws a number as a heavy user would (10-30) and `splitAttempts` spreads it over the wallets as evenly as it goes, the odd ones moving round from window to window.
- **The comparison (12V):** `status.json`'s `mined` gains `splitting` - for heavy users and for splitters: people, wallets, wallets blessed, transactions that counted, TAO mined, SOL spent (gifts, accelerations, fees - now kept across a restart for these two types as well), and TAO per transaction, per SOL spent and per person. The readout prints it as "does splitting pay?" with a one-line reading.
- **The rhythm (12W):** `rhythm.byWindow` [0.5, 0.5, 1, 1, 1, 1.5, 1.5, 1] in grassroots. A rhythm type's number of transactions in a window is multiplied by its window's figure and rounded up or down by chance, so the average is exact and a day's total is unchanged.
- **Claude's calls, flagged:**
  - *A splitter stays* (never drifts away), as well as holding: a splitter who left would muddy the comparison.
  - *Which windows are busy:* the day's first two quiet, its sixth and seventh busy - a night and an evening. Any placement tests the same thing.
  - *A splitter's wallets come in together,* so the last of them can stand up to 9 past the end of the line.
  - *The comparison is by type, not matched pairs:* heavy users also sell, buy and pair by their habits, and those transactions count for them too. It answers "what did a transaction earn", not "what would this same person have earned".
- **What to expect - and a correction.** Before building, Claude told the dev that on paper splitting should pay: the participation share goes by transactions^0.7, so ten wallets with 2 each weigh 10 x 2^0.7 = 16.2 against 20^0.7 = 8.1 for one wallet with 20. *That was half the picture.* The participation share is 31.5% of a window's reward; 54% goes to hash winners, split equally among the wallets that won, and a wallet with 20 transactions nearly always wins while one with 2 often doesn't (the dev's own point when keeping the 0.7 curve: heavy users "almost always hit the hash anyway"). Splitting helps on one share and hurts on the larger. The sandbox's small runs (one splitter on 4 wallets, ten windows) swung from 0.8 to 3.9 times a heavy user's reward per transaction - no finding either way; a mid-build note to the dev that said "2.5 to 4 times" was premature. The tower's run, with 10 wallets and hundreds of windows, is what measures it. What to do about it, if anything, is the dev's call once there are numbers.
- **Tests:** `tests/sim-plan.ts` goes from 20 checks to 22: the splitter - 2% of arrivals, the same activity as a heavy user, ten wallets as one person, every window's total between 10 and 30 and no wallet more than one transaction from another, the odd ones reaching every wallet, 20 a window on average, never quitting or trading; the rhythm - quiet windows at half and busy ones at one and a half of an ordinary window for each of the four types, the day's total within 3% of a run without it, heavy, hoping-to-lose and splitter users exactly as without it. One older check's bounds moved (a casual user up to 3 and a regular up to 6 in a busy window). The simulator's end-to-end check has a splitter with 4 wallets among its first arrivals (new seed, 2173, chosen so every type and habit still arrives early): all its wallets must bless, its transactions each window stay within its range and evenly spread, it never trades, the summary must count it as one person and its TAO must equal its wallets' rewards.
- **Two faults in the simulator's own bookkeeping, found by this piece's runs and fixed:**
  - **A false check-4 alarm when a practice wallet acts twice within a minute** (Claude's own, from piece 1). The count of what wallets the simulator doesn't run have paid is taken at most once a minute; a count from before a practice wallet's acceleration, less than a minute old, was trusted, and the first run failed with "accelerations: the protocol recorded 10000000 lamports, the users paid 0, wallets the simulator doesn't run paid 0". Piece 1's runs never showed it because the simulator happened to be busy until that wallet had done both. Now a difference is only ever judged against a count taken after it first showed, so the verdict waits up to a minute instead. On the tower this would have alerted whenever the dev blessed and accelerated a wallet in quick succession.
  - **A reward that was never counted** (older than this work; piece 2's pairings made it likelier). After an action that failed, the simulator read the user's TAO again "to be safe" - and if a reward had landed meanwhile, took it in without booking it. The second run failed with "window 4: 28 participants on-chain, the simulator saw 26 users paid": a pairing had failed on the chain while window 4 was being paid. A transaction that was refused, or ran and failed, moves none of the user's TAO, so the balance is no longer re-read after one (a whale's two-transaction deposit still is).
- **The test, corrected twice:**
  - "A cover-my-costs user sold for more than it spent" failed once at 0.8% over (100,925,508 lamports against 100,130,000): a sale is sized at the price when it's planned, and the price had moved in the seller's favour before it landed. The line now allows half again; the fault it guards against ran to 3-4 times when tried in piece 2.
  - The quick scenario's heavy users went from 10-30 to 8-16 transactions a window. With the splitter's wallets added, "attempts too late" was back at 4.2-4.8% against its 5% limit in this sandbox; since the change it is 0.0-0.2%. (Heavy users' bursts were what filled the simulator's 12 actions at once.)
  - And one of this piece's own unit checks said the quick scenario has no splitter, written before it was given one; the first full-suite run failed on it. Corrected.
- **Results in the sandbox:**
  - anchor suite **150 passing** (148 + the 2 new plan checks) on the final code; the run before it was 149 with the one failure described just above. The plan and stress unit checks alone, 3 of 3.
  - simulator end-to-end check: **PASS 2 of 2 on the final code.** Before that, on this piece: FAIL (the check-4 fault), FAIL (the uncounted reward), PASS, PASS, FAIL (the test's 0.8%). A run: the splitter's 4 wallets all blessed, 55 transactions spread evenly; 11-12 cover-my-costs sales; 8 pairings and 6 withdrawals; 17 sell-out sales by 4 leaving users; the outside wallet mined throughout and nothing alerting.
  - stress end-to-end check: PASS 2 of 2.
  - *Not rerun for this piece:* the main, operator, watcher, stall and Eternal Journey checks and the browser runs (no program or daemon changed).
- **Honest limits:**
  - **Does splitting pay? Not answered here** (see the correction above).
  - **The rhythm was checked in the unit checks only** - the quick scenario has none. Its first real run is on the tower.
  - **The check-4 fix has no unit check:** it is timing inside the running simulator. It is exercised by the outside wallet in every end-to-end run (6 of 6 clean on this point since the fix).
- **On the tower - the fresh start:** `sudo /opt/tao/tao-protocol/deploy/sim-start.sh grassroots`. It wipes the practice chain and its results and starts at window 0 with all three pieces. The dev's practice wallets will need blessing again on the new chain.

**The indexers nobody read (found by the dev on the tower, 2026-10-06).**

The dev became an operator from the site as a stranger would: two indexers, then three keepers, all from the download. The Keepers page showed all of them active at 100%. He then stopped the chain's own indexer for four minutes to see whether his carried on. Every keeper stopped voting until it came back.

- **The cause (Claude's, from the operator kit of 2026-10-05):** a downloaded indexer asked the site to list it, and the site took that request only from its own local address. The dev's operators were installed with the tower's network address as the site, so the request was refused. The indexer logged the refusal once, at start. From then on it was staked, heartbeating and counted for pay while no keeper read it; neither `tao-operator status` nor the site said so.
- **What the logs couldn't show:** a keeper logged only the indexers that failed, never the ones it read, so "is my indexer being used" had no answer. A stopped indexer cost every keeper a log line a second, and "nothing to collect" two lines every five seconds, which buried the rest. One failure printed as `[object Object]`.
- **What the dev asked next, and the honest answer:** whether keepers compare several indexers against each other, as in his original design. They don't. Since decision WWWWW (2026-09-27) each keeper checks every reported transaction against the chain itself, and 2/3 of the keepers on duty confirm it. That is stronger against an indexer that invents a transaction (no number of lying indexers gets one counted), but it dropped the cross-check on indexers: one that leaves transactions out is caught only by another indexer reporting them, nothing records an indexer's misses or lies, and an indexer can't be slashed. *That trade was never put to the dev as a decision. It should have been.*

**Decisions of 2026-10-06, operators (dev).**

- **13A. Each indexer records its own address on the chain,** in its operator record; keepers read the list from the chain. No site is involved. Not taken: keeping the site's list and accepting signed announcements from anywhere (whoever runs the site would decide which indexers are read).
- **13B. An indexer is paid only when it can be reached** - the dev's choice, against Claude's "show it, don't pay on it yet". Designed as 13M.
- **13C. `tao-operator status` and the site say when an indexer isn't being read, and why;** the log repeats it.
- **13D. Readable logs:** a dead indexer is logged once until it changes; "nothing to collect" is dropped; failures show their real reason; an indexer logs when its reports are read.
- **13E. No minimum number of indexers.** One is enough to run, since keepers verify everything; more is better, not required (the dev, against Claude's first "at least 2"). Keepers alert when they are down to one.
- **13F. Indexers are held to account with their stake** - the dev's choice ("keepers can get slashed; perhaps x bad facts is grounds for slashing"). Designed as 13K and 13L.
- **13G. A floor of 3 keepers.** Genesis can't start and no new window can open with fewer; "2/3 of the keepers" with one or two is one operator's say.
- **13H. The keeper/indexer fee split moves with the number of blessed wallets:** keepers get the larger share while the network is small, indexers' share grows as wallets do, between fixed limits. This settles 10S's shape; the numbers are set on devnet, where an indexer's real bill (a node provider) can be measured. Not taken: one fixed split; a governable split.
- **13J. Keepers' transaction fees are paid back first:** each day their measured fees are refunded from the keeper pool (capped), and the rest is split by presence.
- **13K. A bad fact is a claim an indexer signed that 2/3 of the keepers on duty vote false** (no such transaction, wrong wallet, wrong slot). Indexers sign what they report, so a false report is evidence and an honest indexer can't be framed. Leaving transactions out can't be proven this way; it can only cost pay.
- **13L. Three bad facts within 56 periods: the whole stake is lost and the indexer removed.** *The number is Claude's judgment call;* an honest indexer can report a transaction the chain later drops, and the run will show how often.
- **13M. Present for pay = heartbeated and a majority of the keepers on duty mark that they reached it,** on a transaction keepers already send. *Flagged and accepted:* a majority of colluding keepers could deny an indexer its pay.
- **13N. The countdown on a practice chain is the real length scaled by its speed.**
- **13P. The next run has no simulated operators** (the dev: "users should be the only operators"): the dev joins 8 or more keepers and 2 indexers in stages from the site, and the Genesis clock starts from operators being staked.
- **13Q. On practice chains and devnet a keeper converts through a practice-only exchange** (SOL for stand-in USDC at the Pyth price), routing through it mid-transaction as it will through Jupiter, holding no USDC. Not taken: the site handing a joining keeper stand-in USDC. The dev: the conversion "needs to be a real thing, not magic fairy dust accounting" - it is real on the chain; only where the USDC comes from is a stand-in.
- **13R. The real Jupiter step is built before mainnet, as planned (BBBBBB);** the keeper's side is written now so that only the swap itself differs. It stays the one piece that can't be proven until the mainnet-copy run.
- **14A. An indexer records one web address, up to 128 characters.** The site's list and the announce step are removed.
- **14B. The indexer's signing key sets it,** so the daemon keeps it current. *Flagged and accepted:* a stolen signing key could point keepers at a fake address; keepers verify every report, so the worst case is that indexer going unread.
- **14C. The machine's address is asked for once and the one detected is offered.** *Flagged and accepted:* this is the first step where an operator at home may need to open a port on a router - the least "average person" step in the kit. The only way around it found so far is indexers posting reports to the chain, which costs far more in fees.
- **14D. The floor bites on starting Genesis and on opening a window.** Windows already open still close, settle and pay.
- **14E. A keeper can always leave,** even when that takes the count below 3 and stops mining until another joins. Nobody's stake is trapped.

**The order (dev, as proposed):** piece 1 - addresses on the chain, the keeper floor, logs and status (13A, 13C, 13D, 13E, 13G, 14A-14E; this piece) → piece 2 - signed reports, reachability for pay, slashing (13K-13M) → piece 3 - pay (13H, 13J) → piece 4 - the practice exchange and the setup with no simulated operators (13N, 13P-13R). All change programs, so they land on the fresh chain at the restart.

**Implemented (operators piece 1, 2026-10-06): indexer addresses on the chain, the 3-keeper floor, logs and status.**

- **`tao-indexer`:** `IndexerOperator` gains `endpoint` (a string, at most 128 characters; empty at registering). `set_endpoint`, signed by the indexer's signing key, records or clears it: empty, or `http://` / `https://` followed by something, printable ASCII, no spaces (`endpoint_is_valid`; refused as `BadEndpoint`). Refused once the indexer has left. The chain can't know whether anything answers there.
- **`tao-mining`:** `MIN_ACTIVE_KEEPERS` = 3. `start_genesis` and `open_window` refuse with `TooFewKeepers` below it; `open_window` now takes tao-keeper's registry. Nothing else checks it, so closing, settling and paying go on.
- **Indexer daemon:** its address is `TAO_INDEXER_URL`, or `TAO_PUBLIC_HOST` with its port, or its own local address when neither is set (right only when the keepers share the machine). It records the address on the chain when it differs and says so; while it can't, it says `NOT BEING READ BY KEEPERS` with the reason every ten minutes. It listens on all the machine's addresses unless its address is the local one. Once a period it logs how often its reports were read and from how many addresses, or that nobody read them.
- **Keeper daemon:** reads every active indexer's address from the chain about every 30 seconds and says which it reads when the list changes. It asks all of them at once (one that hangs costs its own 3 seconds, nobody else's) and merges the answers in the list's order. An indexer that stops answering is logged once, with the reason, and once more when it answers again. Down to one of several: a line and an alert. None answering for a minute: an alert. With fewer than 3 keepers active it says so once, with an urgent alert, instead of trying to open a window every few seconds. "Nothing to do" answers no longer reach the log (they stay in its record). A failure that isn't an ordinary error now prints what it holds.
- **The site:** keeps no list and takes no announcement. `/api/state` gives each indexer's recorded address and whether it answers there with its own signing address when the site asks (every 30 seconds). The Keepers page shows "Answers" or "Not being read" for every indexer, the reason on the owner's card, and the address step in the walkthrough.
- **The kit:** the first `tao-operator join indexer` on a machine asks for its address, explains what must be open, and offers the address it finds (`--address` gives it up front; `tao-operator address` shows or changes it and restarts the indexers, which record the new one themselves). `status` shows `keepers read it at ...` or `NOT BEING READ BY KEEPERS: ...`.
- **Claude's calls, flagged:**
  - *The address is asked for at the first indexer, not at install* (14C said the install): a keeper-only operator never needs one.
  - *The check on the site and in `status` is that machine's own view.* Whether keepers elsewhere reach an indexer is what 13M will put on the chain.
  - *Readers protect themselves from an address they didn't choose:* a keeper or the site follows no redirect, waits 3 seconds, and reads at most 64 MB (keeper) or 64 KB (site) from an indexer. An address on the chain is whatever its operator typed.
  - *`TAO_INDEXERS` and `indexers.json` are gone,* not kept as overrides: two ways to name the indexers is how one of them ended up unread.
  - *The floor is on the count of active keepers,* not on how many are answering. Three registered keepers of which two are switched off still pass it; uptime, not the floor, deals with those.
  - *Starting Genesis is still done by the chain's setup,* not by a keeper. A keeper starting the clock itself once 3 keepers and an indexer are staked belongs to piece 4 (13P).
- **Tests:**
  - `tao-indexer` unit checks (2 new, 4 in all): the rules for an address, and the record's size (262 bytes), which the kit quotes a deposit for.
  - `tests/tao-operators.ts`: an indexer's address - none at registering; recorded, changed and cleared by its signing key; 7 bad addresses refused; the cold key and a stranger refused; the stake untouched; refused after leaving.
  - `tests/tao-mining.ts`: Genesis refused with 2 keepers; with Genesis started and one of three keepers gone, no window opens until a third joins.
  - `tests/operator.ts` (3 new checks): the address a machine's indexer is read at (the local one, a network address, a name, IPv6, a whole address); what a typed address is tidied to and what is refused; a failure's reason printing as itself.
  - **Main end-to-end check:** the lying indexer is now a real staked indexer whose signing address sorts first, recorded on the chain, so keepers find it there and read it first. Bad addresses and a stranger's key are refused on the live chain. The site must show the honest indexer answering and the lying one as "something else answers at" its address.
  - **Operator end-to-end check - the 2026-10-06 failure, as a test.** The stranger's indexer is given this machine's network address, not the local one, so it listens beyond the local address and is read there. Its record on the chain, its log, the site's readout and its keeper's log must all agree. Then the chain's own indexer is stopped for two whole windows: both must still confirm attempts, read from the stranger's indexer alone; the site must show the stopped one as not answering and the stranger's as answering; the keeper must say so between 1 and 3 times, say it is down to one indexer, and say when the other answers again. The site's quote for an indexer's deposit must equal what the chain holds for its record.
- **Found by these runs and fixed before delivery (all Claude's):**
  - *The site under-quoted an indexer's deposit.* The record is larger now that it carries an address, and the client library sizes a piece of text as nothing. The operator check failed on it twice: first by the old size, then by one byte, when Claude worked the new size out by hand (263) instead of measuring it (262). It is now a stated figure that the program's own unit check and the end-to-end check both hold.
  - *"127.example.org" was taken for the machine's own local address* (anything starting "127."). An indexer at such a name would have listened on the local address only and been unreachable. Caught by its unit check on the first run.
  - *Two of Claude's own test expectations were wrong* (a stale copy of the programs' interface files; "a/../b" expected to be refused, when the rule drops a path and keeps "a").
- **Results in the sandbox:**
  - anchor suite: **153 passing** (150 + the 3 new kit checks) on the final code; the first pass was 150 with the 3 failures described above.
  - main end-to-end check: FAIL once (the check still expected one indexer), then PASS twice (once on the final code).
  - operator end-to-end check: FAIL twice (the deposit quote, above), then PASS twice on the final code. The outage part passed in all four runs; in the first three: with the chain's own indexer stopped, the two windows confirmed attempts from 26 and 22 wallets, then 25 and 23, then 25 and 22 (the two windows before: at least 20).
  - watcher, stall, Eternal Journey, simulator and stress end-to-end checks: PASS, once each (the watcher check twice).
  - the Keepers page, looked at in a browser during an outage: "Not being read" on the stopped indexer, "Answers" on the other.
- **Honest limits:**
  - **Everything ran on one machine.** The stranger's indexer was read at the machine's network address, which proves the listening and the reading. A router, a firewall and a real second machine are not tested until one exists (11W).
  - **The kit's new prompts were run by hand outside the service manager** (this sandbox has none): finding the machine's address, keeping and changing it, refusing a bad one. Typing an answer at a terminal, and `tao-operator address` restarting the services, were not run. Their first real run is the dev's on the tower.
  - **No test shows this piece failing the old way,** because the old way no longer exists in the code; the outage check is what would catch its return.
  - **Starting Genesis by the operators themselves isn't built yet** (piece 4), so on this piece the chain's setup still starts it, and still makes its own 7 keepers and 1 indexer.
  - **The anchor suite was run against a chain started by the project's own script,** not by `anchor test`: this sandbox has no IPv6, which anchor's port check needs. The tests and programs are the same.
- **On the tower:** two programs changed, so this piece needs a fresh practice chain - it lands at the restart, with pieces 2-4. `update.sh` alone would leave the old programs on the chain with daemons that expect the new ones.

**Decisions of 2026-10-06, the two-machine test and piece 2 (dev).**

- **14F. The practice chain opens to the home network** (not the internet), so an operator on a second machine talks to a node on another machine at an address it was given - the shape devnet has. First recommended was an SSH tunnel, which keeps the chain closed but hides the network from the operator; the dev asked how either mimics the real connection, and Claude changed its recommendation. Built in piece 4. *What neither shows:* a provider's rate limits and cost, internet delay, signing up for a provider. Those are devnet's.
- **14G. The two-machine test: indexers on the laptop, three or more keepers on the tower, one wallet** (the dev's plan). The wallet is the owner, the machine is where the operator program runs; a second wallet on the same machine crosses no network. The laptop runs the kit inside WSL (systemd 255). *Flagged:* indexers on the laptop is the harder direction - the tower's keepers connect in, so Windows must let the port through. That is the point of trying it.
- **15A. An answer that isn't properly signed is no answer.** Nothing unsigned is read.
- **15B. Only inventions count as a bad fact:** no such transaction, the wrong wallet, or the wrong slot. Not taken: anything that fails a keeper's check (a failed transaction, a wallet blessed too late). *Why:* every indexer runs the same software, so a fault of Claude's in the finer rules could put false reports in all of them at once; inventions are what a fault is least likely to produce and a liar most.
- **15C. At most one strike per indexer per window,** so three strikes take at least three windows - nine hours on mainnet to notice a software fault before stakes are lost.
- **15D. A keeper accuses or votes only from a node that holds that stretch of the chain as final, and only after a second look a minute later says the same.** A keeper on a slow node must not accuse an honest indexer of inventing something it hasn't seen yet.
- **15E. An accusation stays open for two windows.** Not decided by then, it lapses and nothing happens to anyone.
- **15F. A slashed indexer's stake goes to the protocol's liquidity and it is barred for good;** no reward for the accuser. As for a slashed keeper.
- **15G. Reached = more than half of the keepers on duty** (4 of 7, 2 of 3).

**Implemented (operators piece 2, 2026-10-06/07): signed reports, pay only when reached, strikes and slashing.**

- **What an indexer signs** (`daemons/src/reports.ts`). Every report: fixed first bytes, the window, the slot that window opened at (which ties it to this chain), the wallet, the transaction's signature and the slot - 142 bytes, the same ones `tao-mining` rebuilds. And every answer as a whole: who, which window, when, and a digest of every report with its signature. `/health` is signed too. A keeper checks the whole answer's signature each time (one check however many reports) and a single report's only when it is about to be evidence. Signing uses Node's own Ed25519: no new library.
- **`tao-indexer`:** the record gains the periods it was reached in, the marks of the period under way (up to 11 keepers), and its strikes (count, periods, windows); it is 691 bytes. `mark_reached` and `strike` can only be called by `tao-mining`'s PDA. Present for pay (`pay_presence`) is heartbeat AND reached, period by period; `tao-treasury`'s roll call uses it. The third strike standing within 56 periods moves the whole stake to the treasury's pending SOL, sets the status `Slashed`, clears the address and takes it out of the registry's count; it can then neither heartbeat, leave nor withdraw.
- **`tao-mining`** (`instructions/indexer_conduct.rs`):
  - `mark_indexers`: a keeper on duty in the newest window marks the indexers given. It does nothing, and fails nothing, for a keeper that isn't on duty or a record that isn't an indexer's - so riding with the keeper's heartbeat can't cost it that heartbeat.
  - `accuse_indexer`: a keeper on duty puts a report on the chain as false. The transaction must carry Solana's built-in signature check of the accused indexer's key over exactly that report - only the plain kind, with key, signature and message inside the one instruction. The keepers on duty then are the judges; the accuser's vote is the first.
  - `vote_accusation`: at 2/3 it is upheld and the strike given. `close_accusation` (anyone): once upheld or lapsed, the deposit returns to the keeper who paid it.
- **Keeper daemon** (`daemons/src/conduct.ts`):
  - *Reading:* only signed answers; each claim remembers which indexers signed it.
  - *Marking:* indexers that answered properly in the last 30 seconds, once a period - in the same transaction as the keeper's heartbeat when that is due, alone otherwise. If the two together can't go through, the heartbeat goes alone. Between windows it asks the indexers itself, so a meditation or the Genesis countdown doesn't cost them their periods.
  - *Judging* (`judge`): a report is an invention when no block was made at its slot, the block there doesn't hold the transaction, or another wallet paid for it. It can't tell - and says nothing - when the slot isn't final on its node, when the node doesn't hold blocks on both sides of it, or when the block or the transaction can't be read.
  - *Accusing:* two looks 60 seconds apart (6 on the test build); at most one accusation per indexer and window; keepers step in a few seconds apart so they don't all open the same one. It votes on the others' accusations from its own two looks, and closes its own.
- **Indexer daemon:** signs each report when it finds it; says `STRIKE n of 3`, `SLASHED`, and `NOT COUNTED FOR PAY` for a period it heartbeated in without being reached - each with an alert where it matters.
- **The site and the kit:** an indexer's uptime is now its uptime for pay, with heartbeats alone beside it; strikes and "Slashed" show on the Keepers page; `tao-operator status` gives `reached` for this period and the one before, and its strikes; joining an indexer waits to say "the keepers on duty have reached it". What answers at an indexer's address must sign as that indexer to count as "Answers". A slashed operator can be removed from its machine (what its key still holds goes to its owner).
- **Claude's calls, flagged:**
  - *Marks can come at any time in a period, not only with the heartbeat.* With the heartbeat alone, an indexer joining mid-period would always miss its first period, and one missed period early on weighs heavily against the 95% for weeks. (13M said the mark rides on a transaction already sent: it does whenever the heartbeat is due.)
  - *Before any window exists, and until window 0's keepers are drawn, every active keeper may mark* and "more than half" is of all of them. Otherwise an indexer could not be present during the Genesis countdown.
  - *A strike is counted in the period it is upheld, against the window the report was about.*
  - *"No block at that slot" is believed only when the node shows blocks on both sides of it,* not from the node's own error for a missing block, which also covers a node that started from a recent snapshot.
  - *Who judges an accusation is who is on duty when it is opened,* not who was on duty in the window the report is about.
  - *The accuser pays a deposit (returned) and the fees, and gets nothing* - as 15F. The fee refund of 13J (piece 3) is what covers it.
  - *A properly signing indexer that lies is still marked reached until it is slashed:* being reached and being honest are judged separately.
  - *A keeper re-reads the list of indexers every 30 seconds, or every quarter of a heartbeat period if that is shorter.* On test timing (8-second periods) a 30-second-old list cost a newly started indexer its first four periods; in production 30 seconds is a small part of a 3-hour period.
- **A gap found and closed on the way:** a slashed keeper could never be removed from its machine (`tao-operator remove` refused anything still on the chain), which stranded what its signing key held. Slashed now counts as finished, for keepers and indexers.
- **Tests:**
  - `tao-indexer` unit checks (2 new, 6 in all): present for pay needs both a heartbeat and being reached, period by period, and 54 of 56 both ways is paid where 53 is not; strikes - one per window, the third within 56 periods, older ones no longer standing. `tao-mining` (4 new): the 142 bytes of a report; only the plain kind of signature check is read (two signatures, a part said to sit in another instruction, lengths past the end: refused); 2/3; an accusation lapsing two windows after it was opened.
  - `tests/reports.ts` (new, 6 checks, no chain): a report's bytes are the program's; signing and whose signature it is; an answer that isn't properly signed is no answer (a bare list, another key's signature, a report added, dropped or altered, the wrong window, played back late); judging a report - the three inventions, and every way a node can't tell; two looks a while apart; present for pay against the program's own figures.
  - `tests/tao-mining.ts` (1 new, on a chain): marks - three of seven keepers on duty is not reached, four is; a keeper counted once; a slashed or retired keeper, a window no longer the newest and a record that isn't an indexer's mark nothing and fail nothing; tao-indexer refuses a mark or a strike not from tao-mining. Accusations - refused without the indexer's signature, with another key's, with its signature over a different report, with a bad signature, with the wrong hash, against the honest indexer, from a keeper that isn't active; then accused, four of seven not enough, the fifth upholds it; a second in the same window is the same strike; a third window's takes the stake to the treasury, clears the address and bars it (no heartbeat, no new address, no leaving, no withdrawing); deposits returned only to the keeper who paid.
  - `tests/tao-treasury-payouts.ts`: a second indexer sends every heartbeat the first does and is never marked: the roll call refuses it. The first is marked by keepers on duty every period and is paid as before.
  - **Main end-to-end check:** the lying indexer signs its lies. It must be accused only of inventions (never the failed transaction it also reports), only it and never the honest indexer, struck in three different windows and slashed, its 1 SOL in the protocol's hands and the registry counting one indexer; every accusation closed; the honest indexer never struck and marked reached in all but at most 3 of the periods it heartbeated in.
  - **Operator end-to-end check:** the stranger's indexer's answers are signed and it is marked reached; then it is restarted at an address where nothing answers and goes on heartbeating for four periods - it must not be marked reached, its uptime for pay must fall below its uptime by heartbeats, and its own log, the site and the kit's `status` must each say so; back at its real address it must be marked again.
- **Found by these runs and fixed before delivery (all Claude's):**
  - *A mark could fail the transaction it rode in.* `mark_indexers` tied the window account to the newest window's address, so when a window opened between a keeper building its transaction and it landing - or a keeper's main loop was busy and its idea of the newest window was old - the whole transaction was refused, heartbeat included (the keeper then sent the heartbeat alone, as designed, but late). The stress run showed it: 8 refusals on one busy keeper; and the simulator's check failed once on "keeper-4's last heartbeat was 2 periods ago". Now the program marks nothing for a window that is no longer the newest and refuses nothing, and the keeper reads the newest window afresh just before marking and counts its marks as given only if that window was still the newest afterwards.
  - *The payout test's indexer stopped being paid,* correctly: it heartbeated and nobody marked it. The test now has keepers on duty mark it (`tests/shared.ts`).
  - *The main check expected no alerts but proposal ones;* a keeper that accuses an indexer now alerts, so it expects those too - about the lying indexer only.
- **Results in the sandbox:**
  - anchor suite: **160 passing** (153 + 6 + 1) twice on the final programs; the first pass was 159 with the payout test failing as described above.
  - main end-to-end check: FAIL once (the alerts it expected), then PASS 4 times, the last on the final code. Each run: 3 accusations, 12 agreeing votes, strikes in windows 0, 1 and 2, slashed; the honest indexer reached in 48 of 48 periods.
  - operator end-to-end check: PASS 4 of 4, the last on the final code. The unreachable indexer's uptime for pay fell to 89-93% against 100% by heartbeats.
  - simulator check: FAIL once (the late heartbeat above), then PASS 3 times, the last on the final code. Stress, watcher, stall and Eternal Journey checks: PASS (stress once; the other three twice).
- **Honest limits:**
  - **Only one kind of invention reached the chain in the end-to-end runs** (a real transaction at the wrong slot): it is the first the lying indexer tells in each window, and one accusation a window is all that is opened. The other kinds are judged in the unit checks, not on a live chain.
  - **Nobody tried to cheat as a keeper.** A colluding majority denying an honest indexer its marks, or 2/3 upholding a true report as false, is what the design accepts (13M, 13K) and no test plays it out.
  - **A lapsed accusation never happened on a live chain** (every one was upheld within seconds); the rule is unit-checked.
  - **One node.** "A keeper on a slow node" (15D) is exercised only through a stand-in for the node in the unit checks. Every keeper here read the same, healthy node.
  - **The periods here are 8 seconds.** Marks landing in the right period 48 times of 48 on test timing says little about 3-hour periods, where it is easier - and nothing about a busy public node.
  - **Cost isn't measured yet:** keepers now send marks each period and the odd accusation. The cost figures of 10S will pick them up on the next run; 13J (piece 3) is what repays them.
  - **A fault in Claude's own indexer code that invents reports would slash every indexer** within three windows. 15B and 15C narrow that; they don't remove it. The fresh run on the tower is the first long look.
- **On the tower:** three programs changed (`tao-indexer`, `tao-mining`, `tao-treasury`): a fresh practice chain, at the restart, with pieces 1, 3 and 4.

**Decisions of 2026-10-07, operators piece 3: pay (dev).**

- **16A. The split is turned around now: keepers 40% of the operations share, indexers 10%** (of all the fees the protocol's own liquidity earns: keepers 16%, indexers 4%). The treasury's half is unchanged. This replaces decision WW/JJ's 40% indexers / 10% keepers and settles 10S for now. *Why (the dev):* keepers carry the costs that grow with use - they check every reported transaction against the chain, vote, settle and pay, and pay a fee for each of those transactions; an indexer sends eight heartbeats a day. A split that moves with measured cost (13H) stays for devnet.
- **17A. A keeper's transactions of protocol work are counted on the chain,** by `tao-mining`, in the transaction that does the work: a vote on facts, opening, closing and finalizing a window, capturing the roll, resolving outcomes, drawing the lottery and the rotation, paying a reward, closing facts, accusing an indexer and voting on an accusation. Plus one a period for its heartbeat. Marks sent between heartbeats are not counted.
- **17B. A transaction that fails counts nothing** - a lost race among them. Its fee is the keeper's loss.
- **17C. The refund per counted transaction is a governed setting: 5,000 lamports at launch, 1,000-50,000.** The dev asked whether the program could follow whatever fee the chain asks instead of a fixed figure. Checked: the only figure a program can read is Solana's `Fees` sysvar, which Solana's own code marks "deprecated and will not be available in the future" (fees are meant to be asked of a node, which a program can't do). So it is a setting governance can move if fees change.
- **17D. Refunds come first out of the keepers' daily SOL, and never take more than half of it.** If the day can't afford them all, every keeper gets the same fraction of what it is owed. What is left is shared by periods present, as before. USDC and TAO are shared by periods present only.
- **17E. Counting can't be farmed at the launch figure:** a counted transaction costs its sender the 5,000 lamports it gets back, and a transaction with nothing to do fails.

**Implemented (operators piece 3, 2026-10-07): the flip, counted work, the fee refund.**

- **`tao-amm`:** `split_ops` gives keepers 40 and indexers 10 of each hundred. The two figures (`OPS_KEEPER_PCT`, `OPS_INDEXER_PCT`) are written into the program's interface file, and the site reads them from there: no page states the split on its own any more.
- **`tao-mining`** (`instructions/keeper_work.rs`): a small record per keeper, `KeeperWork` at `[b"work", keeper]` - the count for the payout day under way and for the day before (a day is paid during the day after it). `open_keeper_work` (a registered keeper, once; it pays the record's deposit, about 0.0013 SOL) and `close_keeper_work` (once it is no longer an active keeper; the deposit returns to its key).
  - Instructions only a keeper can send take the record at that keeper's address and add one. If the keeper never opened a record, nothing is counted and nothing fails.
  - Steps anyone may run (the roll, outcomes, the lottery, the rotation, a reward, closing facts) take an optional `worker` signer and its record: both, and its own, or neither. With neither the step runs as before.
- **`tao-treasury`:** the roll call reads the keeper's record at its pinned address (nobody can pass another) and writes the day's count into the keeper's place on the roll: what `tao-mining` tallied plus its periods present. A payout day remembers the total and the refund per transaction as it stood when the day was opened. `pay_operator`: SOL = its part of the refunds + its share of the rest. The record's layout is defined in `tao-treasury` (`payouts.rs`), because `tao-mining` can use that crate and not the other way round; a `tao-mining` unit test holds the two together.
- **`tao-governance`:** setting 10, the keepers' fee refund, 1,000-50,000 lamports; it goes through `tao-treasury`'s `set_governed_param` like the stake rates and uptime thresholds. Takes effect with the next payout day opened.
- **Keeper daemon:** opens its record when it first finds itself an active keeper, signs every step it runs as the worker, and closes the record when it has left. **The kit:** `tao-operator status` gives a keeper's counted transactions today and the day before; removing a keeper from its machine closes a record its daemon didn't get to, so the deposit goes to the owner with the rest.
- **The site:** the Keepers and Treasury pages take the split from the chain; the Keepers page states how a keeper is paid and the refund; the Governance page offers the new setting.
- **Claude's calls, flagged:**
  - *The count lives in a record of `tao-mining`'s, not in the keeper's registration.* The first build kept it in `tao-keeper` and had `tao-mining` call across; that cost two accounts in every transaction and the vote batches shrank (4 first reports to 3, 7 agreeing votes to 6) - more transactions, to count transactions. One record costs one account, and the votes fit as before. The room for outcomes and closings is one less (14 and 27); the keeper sends 12 and 20, so nothing changes there.
  - *Heartbeats are counted from the periods present,* which the roll call already has - no change to `tao-keeper`.
  - *The treasury's and governance's chores are not counted* (opening a payout day, the roll call, paying, pairing, the stake refresh, finalizing and applying a proposal). They are other programs' instructions, and 17A says the mining program's. A few dozen a day in all, shared among the keepers; they can be added if the cost figures say so.
  - *The refund arrives with the pay, at the owner's wallet, as wrapped SOL* - not back at the signing key that paid the fees. The owner still tops the signing key up.
  - *A keeper under its uptime threshold, or no longer active when paid, gets no refund either:* the refund is part of its pay.
  - *Anyone else running a step must now say "no worker"* (two empty accounts). A change for a stranger's own script, none for the keeper daemon.
- **A limit that comes with the setting:** above the real fee, splitting work into more transactions would pay. At 5,000 it doesn't. Governance raising it past what a transaction costs would open that; the bound of 50,000 leaves room for priority fees, which nobody pays today.
- **Found by these runs and fixed before delivery (all Claude's):**
  - *The practice builds counted work by the wrong clock.* `tao-mining`'s faster-timing switch didn't reach the `tao-keeper` code it now takes the heartbeat period from, so on a test build work was tallied in 3-hour periods while the treasury paid by 8-second ones: every keeper's refund count read as its heartbeats alone. The main end-to-end check caught it ("no keeper's protocol work was ever counted beyond its heartbeats"). The switch is passed on now, and a unit test holds the period under each timing. A production build was never affected.
  - *The site couldn't find the split in the interface file* (the client library re-spells the names); every page that needs the chain answered with an error. Caught by both end-to-end checks.
  - *The first way of counting shrank the vote batches* (above).
- **Tests:**
  - Unit checks. `tao-amm`: the split, turned around. `tao-treasury` (3 new, 35 in all): the two-day tally (the day rolls, a skipped day leaves nothing, the clock can't rewind it); a work record is read only if it is that keeper's (another keeper's, a short one, another kind of record: nothing); refunds first and never more than half (paid in full when the day can afford them; the same fraction for everyone when it can't; no work or a refund of nothing is exactly the old split). `tao-mining` (2 new): the treasury reads the record as this program writes it; this build counts in the same periods the treasury pays by, under each timing. `tao-governance`: setting 10's bounds are the treasury's.
  - `tests/tao-mining.ts` (on a chain, inside the settlement and Genesis tests): only a registered, active keeper can open a record; another keeper's record, or a worker with no record, is refused; an outcome resolved by a keeper signing as the worker counts one, the same step run by nobody in particular counts for no one, a step with nothing to do fails and counts nothing; finalizing a window counts one by itself. A record can't be closed while its keeper is active, nor by anyone else; once the keeper has left, its deposit is back with its key to the lamport.
  - `tests/tao-treasury-payouts.ts`: three keepers that only sent heartbeats are counted 8, 5 and 8; the day carries 21 and a refund of 5,000; an indexers' day carries none; each keeper's SOL is its refund plus its share of the rest, USDC and TAO as before, to the base unit.
  - `tests/tao-voting.ts`: a proposal for the refund outside 1,000-50,000 is refused; one for 8,000 is voted, waits out its timelock and is applied through the treasury. (The later proposals in that file are renumbered by one.)
  - `tests/tao-pools.ts`: collected fees land 50 / 40 / 10 at the treasury, the keepers' pool and the indexers' pool, in both tokens.
  - `tests/appviews.ts` (1 new, no chain): the split the site shows is read from the exchange program's interface file, equals the figures in its source, and a program without them is refused rather than guessed at.
  - `tests/daemons-batch.ts`: with the work record riding along, a transaction still carries 4 first reports or 7 agreeing votes; 14 outcomes; 27 closings.
  - **Main end-to-end check:** every keeper opened its record; each keeper's place on a payout day's roll is looked at while it exists, beside the keeper's own record - its counted transactions must equal what `tao-mining` tallied for that day plus its heartbeats, the day must carry a refund of 5,000, and at least one keeper must have been counted beyond its heartbeats. The site's split and refund must be the programs'.
  - **Operator end-to-end check:** the stranger's keeper opens its record by itself, its work is counted on it, `tao-operator status` says so; when it leaves, the record is closed and its deposit reaches the owner with the rest.
- **Results in the sandbox:**
  - anchor suite: **161 passing** (160 + the 1 new no-chain check), twice on the final programs. Before that: one pass with the first way of counting, where 35 failed - every caller of a step anyone may run has to say "no worker", and none did yet; and passes at 147 and 159 while the tests were being brought in line (the pools test still expected the old split; one proposal count).
  - main end-to-end check: FAIL once (the wrong clock, and the site's error, above), then PASS 3 times, the last two on the final code. In each passing run, 24 places on payout rolls were seen and all 24 matched tally plus heartbeats; the most counted for one keeper in one 64-second day was 32-35 transactions.
  - operator end-to-end check: FAIL once (the site's error), then PASS 3 times, the last two on the final code. The stranger's keeper's daemon closed its own record each time.
  - simulator check: PASS twice. Watcher, stall, Eternal Journey and stress checks: PASS, once each.
- **Honest limits:**
  - **Whether the pay now covers the cost is not answered here.** The refund is taken from the same 16% the keepers already share: it moves SOL toward whoever did the work, it adds none. When trading is thin the keepers' daily SOL is small and the refund stops at half of it. The lookups a keeper needs from a node provider - the larger bill at any size - are not refunded at all. What 16A and the refund buy can only be read off real fees, on devnet.
  - **The numbers here are a test build's:** 8-second periods, 64-second days, seven keepers and a few dozen wallets. That the count is right is shown; what a day's refund comes to is not.
  - **A day so thin that the cap bites was only checked in arithmetic** (the unit check), not on a chain.
  - **Nobody tried to cheat the count on a live chain.** The refusals are tested one at a time (another's record, a failed transaction, a step with nothing to do); a keeper splitting its batches to send more transactions is neutral at 5,000 by arithmetic, and was not played out.
  - **Lost races still cost the loser its fee** (17B). How much that is across seven keepers is in the cost figures (transactions sent against landed), not yet set against the refund.
  - **The treasury's and governance's chores, and the marks sent between heartbeats, are paid for by the keeper** (above).
  - **The founding documents under `docs/` still give the old split** (the User Guide, the Whitepaper, the Tokenomics and the Technical Architecture, with worked examples in dollars). Not touched in this piece; listed in §7.
- **On the tower:** four programs changed (`tao-amm`, `tao-mining`, `tao-treasury`, `tao-governance`): a fresh practice chain, at the restart, with pieces 1, 2 and 4.

**Decisions of 2026-10-07, after piece 3 (dev; all as recommended).**

- **18A. The documents under `docs/` take the new split** - figures and worked examples, in a small patch of their own. Done (this patch).
- **16B. A node-plan alert** when a provider starts refusing requests, and lookups per day in `tao-operator status`. Built with 16C.
- **16C. The idle lookups are cut before devnet** (719,000 of a keeper's 720,000 a day are steady polling). Right after piece 4.
- **18B. Piece 4 next,** then 16B/16C, then the two-machine run.
- **19A. Piece 4 comes as three patches:** the setup with no simulated operators and keepers starting Genesis; the chain opened to the home network; the practice exchange.
- **19B. Any active keeper starts Genesis by itself once it sees 3 active keepers and at least one indexer that answers it with signed reports** - not on staked counts alone (13N), since an indexer that is staked but unreachable would start a Genesis nobody can read.
- **19C. The simulated users stay** (miners and traders); only the operators are no longer simulated. The dev wants to see the users' changed behavior on the fresh run.
- **19D. The node listens on the tower's home-network address and the tower's firewall admits only the home subnet.**
- **19E. On a laptop under WSL the kit prints the two Windows commands** (port forward, firewall rule) for the owner to run once.
- **19F. The practice faucet's limit is raised** so one wallet can fund a full set of operators. Practice chain only.

**Implemented (operators piece 4a, 2026-10-07): a chain with nobody running it; keepers start Genesis themselves.**

- **The setup stops at the programs** (`daemons/scripts/localnet-setup.ts`, with `TAO_OPERATORS=none`): all six initialized, the registries empty, no key made, Genesis not started (13N, 13P). The tower's `setup-chain.sh` sets its chain up this way and starts only the chain and the site; `sim-start.sh` then starts the simulated users, who wait (19C). The tests and the older end-to-end checks still ask for the 7 keepers and the indexer they were written around.
- **Keepers start Genesis** (`keeper.ts`, 19B). Before Genesis each active keeper looks, every few seconds, for the 3 active keepers the program asks for and for at least one indexer that has given *it* a properly signed answer in the last 30 seconds. With both, it sends `start_genesis` - the first keeper in the list at once, the others stepping in one at a time if it doesn't, so they don't all pay for the same transaction. Until then it says once what it is waiting for: "2 of the 3 keepers needed are active", "no indexer has joined and recorded its address yet", "no indexer answers this keeper with signed reports yet (address)". Whoever starts it says `GENESIS STARTED` and sends an alert. No program changed: `start_genesis` already asked for 3 keepers and 1 indexer; the "answers" part is the keepers' own caution.
- **A practice chain that is replaced** (`operator.ts`: `recordsVerdict`, `recordsForThisChain`). An operator installed from the download outlives the chain it joined - on the tower as much as on another machine. Its key holds nothing on the new chain, so it waits for its owner's SOL and registers again, as built in the kit. But its *records* (which windows it settled, which transactions it read) would be wrong there: a keeper would skip the new chain's first windows as settled long ago. Each daemon now notes which chain its records are from, by the chain's first-block hash, and when it finds itself on another it sets them aside (kept, in `data/another-chain-…`), says so, and starts afresh. Records nobody noted a chain for are set aside on a practice chain and kept on a public network.
- **The faucet** gives 5 practice SOL a press and stops at a wallet holding 25 (19F): three keepers and an indexer come to about 10 SOL at test timing and more at 10x.
- **The site** says what the protocol is waiting for before Genesis (Home, Mining, Results, and a note on the Keepers page): how many keepers of 3 are active and whether an indexer has joined.
- **The tower's scripts:** `check-tower.sh` checks the operators installed on that machine from the download (`tao-operator-*`), says where the protocol stands, and skips the kill-and-return check if no keeper lives there. `deploy/README.md` follows.
- **Found on the way, and fixed:** `setup-chain.sh` wiped `/etc/credstore.encrypted/tao-*.cred` - a pattern that also matches the keys of operators installed from the download (`tao-operator-….cred`). A fresh chain on the tower would have destroyed the signing keys of every kit operator living there. It now removes only the old built-in daemons' keys.
- **Claude's calls, flagged:**
  - *"An indexer that answers" means: answered this keeper, signed, within the last 30 seconds.* Each keeper judges for itself; one that can't reach any indexer never starts Genesis, and another does.
  - *Starting Genesis is not counted as work* for the fee refund (17A): one transaction, once.
  - *Old records are set aside, not deleted,* and never looked at again by the daemon.
  - *On a practice chain, records with no chain noted are set aside once* - that is every operator's first start on this code, including one in the middle of a run. A keeper then re-reads the windows from the chain; nothing is lost but a little time. Since the next thing on the tower is a fresh chain, it is also exactly what is wanted there.
  - *5 SOL a press, 25 at most:* the numbers are Claude's; 19F asked only that one wallet can fund a full set.
- **Tests:**
  - `tests/operator.ts` (1 new, no chain): the rule for an operator's records - the same chain keeps them, another chain sets them aside, records with no chain noted are set aside on a practice chain and kept on mainnet and devnet.
  - **A new end-to-end check, `daemons/scripts/e2e-genesis.sh`:** a fresh chain set up with nobody on it, the site and the simulated users running from the start. One wallet then joins operators from the operator download, pressing the faucet and sending each key what the site says. Step by step: with 2 keepers Genesis is not started and both say they wait for a third; with 3 keepers and no indexer, not started, and they say no indexer has joined; with an indexer that is staked and heartbeating but recorded at an address where nothing answers - the program alone would allow Genesis - still not started, and they say no indexer answers them; with the indexer back where it can be read, Genesis is started by exactly one keeper and nobody's attempt fails. Then three windows settle with the simulated users blessed and mining; every keeper's work is counted; the site shows 3 keepers and 1 indexer. Last, a keeper is stopped, its records are noted as another chain's and it is started again: it sets them aside whole, says so, notes the chain it is on, doesn't do it a second time, and two more windows settle.
  - **The same check on deliberately broken code** (a keeper that doesn't ask whether an indexer answers): FAIL, twice - "Genesis was started" with the unreadable indexer, by keeper-1, with the site showing Genesis.
- **Results in the sandbox:**
  - anchor suite: **162 passing** (161 + the 1 new no-chain check), once. No program changed in this piece.
  - the new check: PASS 3 times on the real code; FAIL twice on the broken code, as it should. Each passing run: Genesis started by keeper-1 within about 15 seconds of the indexer becoming readable; 29 wallets blessed; 2 + 47 + 82 attempts confirmed in windows 0-2; the faucet pressed twice.
  - main end-to-end check, operator check, simulator check (all still on the 7-keeper setup): PASS, once each. The watcher, stall, Eternal Journey and stress checks were not run again: nothing they exercise changed.
- **Claude's own slip, caught:** the new check's progress lines at first said "no keeper started it" whatever was found, so the broken-code run *read* as passing until its last line. Each line now says what was found wrong in that step, if anything was.
- **Honest limits:**
  - **Still one machine.** The operators ran from the unpacked download with a data folder of their own, but beside the chain. The home network is piece 4b.
  - **An installed operator carried from one chain to the next was not played through** (it takes two chains in one run). Its two halves are tested apart: records noted as another chain's are set aside (the new check), and a key that holds nothing waits for SOL and registers (the operator check). The tower's fresh chain will be the first time both happen to the same operator.
  - **The tower's scripts** (`setup-chain.sh`, `check-tower.sh`, `sim-start.sh`) were rewritten and only checked for syntax: the sandbox has no service manager. Their first real run is the dev's.
  - **The site's cost panel will be empty on a chain with no operators of its own.** It reads the daemons' counters from the site's own data folder; an operator installed from the download keeps its counters in its own folder (closed to other accounts), or on another machine. The site's quote of an operator's running money falls back to its floor. Getting the counters to the site belongs with 16B (lookups per day in `status`), which comes before the two-machine run.
  - **The same goes for a keeper's watcher column on the Keepers page:** it shows a dash for keepers that don't share the site's folder, as it already did for a stranger's.
  - **Keepers joined from the download hold no stand-in USDC,** so on a chain with no built-in keepers nobody can fill the treasury's SOL-to-USDC conversion and the TAO/USDC pool stays closed. That is piece 4c (the practice exchange), and it has to land before the fresh run.
  - **At 10x a keeper's working money is larger than here;** the faucet's 5-a-press was sized by arithmetic, not by a 10x run.
- **On the tower:** nothing yet. This piece changes how the fresh chain is set up; it is used at the restart, after 4b and 4c.

**Implemented (operators piece 4b, 2026-10-07): operators on other machines - the home network, the firewall, WSL.**

- **Found first, and it changes the picture: the practice node was never closed.** `deploy/README.md` said the practice chain listened on the tower only, and 14F/19D were decided on that footing. Measured on the node itself in this piece: Solana's test validator listens on *every* address its machine has - the node's port 8899, its companion 8900, and its faucet's 9900 - whatever it is told (its one address setting covers other ports, not these; there is no setting for these). So the tower's node has been reachable from the whole home network all along, unless the tower's firewall was on. Nothing was "opened" by this piece and nothing could be "closed" by a setting: **the firewall is the only thing on the tower that decides who reaches the chain,** and behind it the router. The first build of this piece added a listening setting and a restart; a check that should have shown a closed node answering nowhere showed it answering everywhere, and the setting was taken out again.
- **`deploy/open-chain.sh`** (new; `--close`, `--status`). It works out the network the tower is on from the system's own routes and refuses if that isn't a private range.
  - *Firewall on:* it adds rules letting that network, and nothing else, reach the node (8899-8900), the site (8780) and indexers living on the tower (8765-8799) - never the faucet's port - and checks the node answers at the tower's network address. `--close` takes the node's and indexers' rules away.
  - *Firewall off:* it says how things stand - the home network reaches the node, the faucet and everything else already, and only the router keeps the internet out - and prints how to turn the firewall on without being locked out (allow the SSH port first). It does not turn a firewall on by itself: that blocks every port not allowed first, on a machine that serves other things. `--close` says it can't.
  - It restarts nothing and never touches the router.
- **The site hands a newcomer the node's address as the newcomer reaches it** (`nodeAddressFor`). The site's own node address is `127.0.0.1` when both live on the tower, which would point a laptop at itself. Asked at `http://192.168.0.60:8780`, it now names the node at `http://192.168.0.60:8899`. A setting (`TAO_PUBLIC_RPC`) can name it outright.
- **The installer checks the node answers from the machine it is on** before it sets anything up, and on a practice chain says what to run on the tower if it doesn't.
- **An indexer inside WSL (19E).** `tao-operator` notices Linux under Windows, asks Windows for the Windows machine's own network address, offers that as the address for keepers (not the Linux side's private one), and prints the two PowerShell commands to paste as administrator: pass the port on to the Linux inside, and let the home network - only - in. When WSL shares Windows' address it prints the firewall lines alone. `sudo tao-operator windows` prints them again, for after a restart has changed the Linux side's address. The wording is built in `operator.ts` (`windowsSteps`) so it can be tested.
- **`check-tower.sh`** says who can reach the node: a home-network rule in place (PASS), the firewall letting anyone in (FAIL), the firewall keeping it to the tower, or the firewall off.
- **Claude's calls, flagged:**
  - *19D(a) can't be built as worded* ("the node listens on the tower's home-network address"): the node doesn't offer it. What 19D was after - the home network and nobody else - is what the firewall rules give, when the firewall is on.
  - *With the firewall off the script succeeds, loudly,* rather than stopping: operators on the laptop can in fact use the node, and refusing to say so would be pretending. It states that the tower itself limits nothing.
  - *The site's port stays allowed after `--close`:* the site was on the home network before this piece.
  - *The indexers' port range (8765-8799) is let in with the node,* so an indexer living on the tower can be read by a keeper on the laptop.
  - *Inside WSL the kit only prints the Windows commands.* Nothing inside WSL has Windows' administrator rights.
- **Tests:**
  - `tests/operator.ts` (2 new, no chain): the node's address for the machine asking - a laptop asking at the tower's address, asked on the machine itself, a provider's address left as it is, the setting winning, nonsense changing nothing, and a node that isn't there said so within seconds; the Windows commands - the pass-on line and the firewall line for the usual case, limited to the local network and never "Any", the shared-address case with no pass-on line, and Windows' address unknown.
  - `deploy/open-chain.test.sh` (new, 17 checks): the script run with stand-ins for the system's commands, which record what was asked of them. Firewall on: exactly three rules, each from the home network only, the faucet's port never among them, nothing restarted; `--close`; firewall off: says the network reaches the node already, changes nothing, can't close; a public network refused either way; other private ranges; no chain running; `--status`.
  - **`e2e-genesis.sh` now runs over the machine's network address:** the operators' machine is given the site at that address, the site must name the node there (and at the local address to a local asker), the packed command must find the node answering there and a node that isn't there not answering, and all four operators then join, start Genesis and settle windows through that address.
  - **Measured by hand:** a practice node started as before answers at the machine's network address as well as the local one, and listens on 0.0.0.0 on 8899, 8900 and 9900.
- **Results in the sandbox:** anchor suite **164 passing** (162 + 2), once; no program changed. `e2e-genesis`: PASS 4 times, the last on the final code; operator check and main check: PASS once each. `open-chain.test.sh`: 17 of 17.
- **Honest limits:**
  - **`open-chain.sh` has only run against stand-ins.** The sandbox has no firewall, no `ip` command and no service manager. Its first real run is the dev's, and `--status` is the safe first thing to run: it changes nothing.
  - **Nothing about WSL could be run here:** not the detection, not asking Windows for its address (which may fail under `sudo`; the kit then says which address to find by hand), and not the PowerShell commands themselves, which are written from Microsoft's documentation and not tried. The Hyper-V firewall line for the shared-address case is the least certain.
  - **"Another machine" was this machine's other address.** The operators reached the site and the node at a non-local address, which proves the addresses handed out and the listening - not a second machine, a router, or Wi-Fi.
  - **A keeper on the tower reading an indexer on the laptop** - the direction 14G flagged as the hard one - is exactly what could not be tried here.
  - **The faucet's own port (9900) is open to the home network whenever the firewall is off.** Practice SOL is worthless, so nothing is at risk; it is said because the old text said otherwise.
- **On the tower:** nothing yet; `sudo deploy/open-chain.sh --status` after the next update shows how it stands today.

**Decisions of 2026-10-07, piece 4c and the restart (dev; all as recommended).**

- **19G. Whether to turn the tower's firewall on - deferred by the dev** (he believes it is off). To be settled before devnet, when real keys live on that machine.
- **20A. The practice exchange is a seventh program of its own,** on practice chains and devnet only. None of the six real programs changes for it.
- **20B. It is the stand-in USDC's only mint authority** and mints what it pays out: it can't run dry, and nobody else can make stand-in USDC.
- **20C. Its price is Pyth's less 0.30%,** about a real route's cost: a keeper keeps roughly 0.7% of a conversion, not the whole 1% the treasury's check leaves room for.
- **20D. Anyone may use it;** the simulated users get their stand-in USDC there.
- **20E. The setup hands no stand-in USDC to anyone,** tests included.
- **20F. The keeper has one "route" step with two ways behind it:** the practice exchange (built) and Jupiter (not built - 13R; it says so). With no route, the conversion is left alone and the keeper says why, once.
- **20G. The SOL the exchange takes in never comes back.**
- **20H. The fresh chain waits for 4c and for 16B/16C,** so the run has usable cost figures from its first window. (The dev: keep working through all the pieces.)

**Implemented (operators piece 4c, 2026-10-07): the practice exchange.**

- **`programs/tao-practice-exchange`** (new). Three instructions and nothing else: `initialize` (once, by anyone: creates the stand-in USDC with this program's address as its only mint authority, and a wrapped-SOL vault), `swap` (wrapped SOL for stand-in USDC - the step for the middle of a conversion), `buy` (plain SOL for an exact amount of stand-in USDC, into any stand-in USDC account). The price is Pyth's SOL/USD read with the treasury's own reader (`tao_treasury::pyth`), so the exchange and the treasury's check can't disagree about it; less 0.30%; rounded against whoever is trading. No owner, no settings, no way to take the SOL out.
- **The setup** (`localnet-setup.ts`) sets the exchange up first and gives its stand-in USDC to the treasury as the chain's USDC. The 1,000,000 stand-in USDC each built-in keeper used to be handed is gone, and so is the setup's own mint.
- **The keeper** (`daemons/src/route.ts`, `cranks.ts`): a conversion is one transaction - borrow the queued SOL, swap it, hand back the USDC due. The swap comes from the route for the chain: the practice exchange where one is set up and sells the treasury's USDC; on mainnet none yet (Jupiter isn't built), and never the practice exchange, whatever is deployed there. What the swap pays above the treasury's 99% stays with the keeper, as USDC at its signing key.
- **The simulator** buys its users' stand-in USDC at the exchange with its own wallet's SOL; it could mint it before.
- **The chain's start scripts** load seven programs.
- **Claude's calls, flagged:**
  - *Two ways in:* `swap` takes wrapped SOL because that is how the treasury's loan arrives; `buy` takes plain SOL and an exact USDC amount because that is what a wallet funding itself wants. Same price, same rounding rule.
  - *A keeper's old fallback - paying from USDC of its own - is removed,* not kept beside the route. One path, tested, on every practice chain.
  - *The exchange's address was made for this piece* and is written in the program and `Anchor.toml`; its key is not kept. A practice chain loads the program at that address without it; a devnet deploy would need a key (and so a new address) - as the six programs do.
  - *The keeper's kept share arrives as stand-in USDC at its signing key,* and stays there. On a practice chain it has no further use; on mainnet it would be real USDC at the hot key, to be swept to the owner. Not built: noted for the Jupiter piece.
- **Tests:**
  - `tao-practice-exchange` unit checks (4): the price is Pyth's less 0.30%, rounded down, dust buying nothing; buying an exact amount never costs less than selling would pay, and one lamport fewer would not be enough; a conversion through it always clears the treasury's 99% and leaves the keeper between 0.6% and 0.8%, at four prices and four sizes; it is its own program.
  - `tests/tao-practice-exchange.ts` (new, 3 on a chain): set up once (a second time refused); the stand-in USDC's only mint authority is the exchange's address, nobody can freeze; the vault is the exchange's; the program has exactly three instructions; the wallet that set it up cannot mint. `buy`: 149.55 USDC costs exactly 1 SOL at $150, one unit costs 7 lamports not 6, nothing buys nothing, only against the real price account and only into this exchange's USDC. `swap`: 0.4 SOL pays 59.82 USDC; no selling more than you hold, or someone else's SOL; every unit of stand-in USDC in existence was paid for, and the vault holds every lamport taken.
  - `tests/route.ts` (new, 3, no chain): the practice exchange on a practice chain and on devnet; never on mainnet, whatever is deployed there, and it says Jupiter isn't built; no exchange, or one selling another USDC: no route, and it says which.
  - **`e2e-genesis.sh` now follows a conversion through:** the three keepers joined from the download were handed nothing. One borrows the treasury's queued SOL, sells it at the exchange mid-transaction and hands back the USDC; the treasury must have received between 99% and 100% of the SOL's value, the keepers must hold the difference and no more, the exchange must have taken in the SOL, and the TAO/USDC pool must open.
  - **The same check with the exchange made to pay too little** (a fee of 1.5%, below what the treasury accepts): FAIL, as it should - "no keeper converted the treasury's SOL to USDC". The treasury refused every attempt, nothing was lent and nothing lost: its 99% check holds whatever the market in the middle pays.
  - The main check, the simulator check and the others run on the new setup: every conversion in them goes through the exchange, and the simulator's users buy their USDC there.
- **Results in the sandbox:** anchor suite **170 passing** (164 + 3 + 3) on the final code; one pass before it at 169, where one of the new test's refusal cases named an account that only existed when the file ran alone. `e2e-genesis`: PASS once (and FAIL once on the bad price, above), with keeper-2 converting 0.936 SOL: the treasury got 138.97 USDC, the keepers kept 0.98 (0.70% of its value), the TAO/USDC pool opened. Main, simulator, operator, watcher, stall, Eternal Journey and stress checks: PASS, once each.
- **Honest limits:**
  - **This proves the keeper's side of a conversion, not Jupiter.** The borrow, the place the swap goes and the hand-back are the real ones; the swap itself is one instruction against a program that always has USDC and always gives Pyth's price. A real route has several instructions, moving prices, and can fail. That stays for the mainnet-copy run (13R).
  - **Devnet needs one more switch.** The treasury accepts a stand-in USDC only in the practice builds (test and 10x timing); a production-timing build takes real USDC alone, which devnet doesn't have. 13Q names devnet, so a devnet build will need to accept the exchange's stand-in. Not built; to be decided at the move.
  - **The price here never moves** (the local chain's Pyth account is a fixed $150), so the exchange was never seen following a changing price, and the treasury's refusal of a stale or uncertain price was not exercised through it.
  - **The SOL the exchange takes in is gone from the practice economy.** Over a long run that is a slow drain of the treasury's converted SOL into a vault nobody can open - as intended (20G), and as on a real market, but it means "SOL in existence" in a run's readout counts SOL nobody can spend.
  - **The simulator pays the exchange's 0.30% when it funds a user's USDC,** which it didn't before: a simulated user's starting USDC costs the outside world slightly more SOL. No user's balance changes.
- **On the tower:** a program was added: this lands with the fresh practice chain, after 16B and 16C.

**Decisions of 2026-10-08, 16B and 16C (dev; all as recommended).**

- **21A. Each operator sends its cost counters to its site once a minute, signed with its operator key;** the site takes them only from registered operators.
- **21B. A keeper reads the chain about once a minute when nothing is due,** working out from the chain's clock when the next thing is (a window closing, the next opening, a deadline), and back to quick looks around those moments and right after acting. Not live subscriptions (QQQQQ: checking, not subscriptions, stands).
- **21C. When the node refuses requests for being over its plan's limit several times within ten minutes,** the operator logs it, sends one alert an hour, and `status` shows it.
- **21D. `status` shows the lookups of the last 24 hours and what that comes to in a month,** as plain numbers, no provider's plan named.
- **21E. The indexer's lookups are measured and shown the same way;** how it reads is not changed.

**Implemented (16B and 16C, 2026-10-08): node use - fewer lookups, counted, reported, and a warning when the plan runs out.**

- **Looking at the chain only as often as there is reason to** (`keeper.ts`, `timing.ts`: `quietMs`, `nextLookMs`). A keeper's three loops used to read the same few records every second or so all day. Now the slow-changing records - its own registration, the protocol's settings, a window - are read at most once per quiet interval (60 seconds in production, 10 at 10x) and shared by the three loops, and read afresh the moment the keeper has acted. The chain's clock is read as seldom and carried forward by the machine's clock in between. The main round runs a quiet interval apart when nothing is due and wakes early for what it knows is coming (a window closing, the next one opening, the reporting deadline, the roll and lottery slots); after acting, or while something is overdue and undone, it looks again at the ordinary pace. A claim it can do nothing about (already voted, not its judge) isn't looked up again every second. Maintenance chores that had nothing to do rest for five quiet intervals (each asking costs lookups and a trial transaction); the price log keeps its own cadence. On the test build the quiet interval equals the ordinary one: nothing is slowed there unless a check asks (`TAO_QUIET_MS`, taken only between the two bounds).
- **The node's refusals** (`chain.ts`: every request passes through a counting `fetch`): an over-the-limit answer (HTTP 429) is counted; five within ten minutes make the keeper or indexer log `THE NODE IS REFUSING REQUESTS` and send an alert, at most once an hour.
- **The counters** (`meter.ts`): the file each operator keeps now also holds the last 48 hours hour by hour, and the refusals. `tao-operator status` reads it: `node lookups  N in the last 24 hours - about M a month; T transactions sent` (scaled up, and saying so, while it has run less than a day), and a line of its own if the node refused anything.
- **The counters reach the site wherever the operator runs** (`meter.ts` `signReading`/`checkReading`, `dashboard.ts` `POST /api/cost-reading`): once a minute, the totals as JSON, signed with the operator key under a domain of their own. The site checks the signature, the reading's shape and age (five minutes either way), that the key is a registered operator of the role it claims, and a rate limit; it keeps the newest per operator and uses it where it used to read a file from its own folder (which it still does for daemons that share it). The hourly history stays on the operator's machine.
- **Claude's calls, flagged:**
  - *Sixty seconds in production, ten at 10x:* each is under the step-in time (120 and 12 seconds), so a lead one quiet interval late is still ahead of its back-ups.
  - *The auto-pause watcher runs once per round,* so in production it notices a broken rule within two minutes rather than twenty seconds (it acts on two checks in a row).
  - *A carried-forward clock* decides only what to look at; every deadline that matters is checked by the programs.
  - *Resting idle chores:* a back-up that sees "not my turn" also rests, so if a lead drops out of a maintenance chore its back-ups take it up within a few minutes rather than seconds. None of them has a deadline of minutes.
  - *No alert threshold is governed or set by the operator:* five in ten minutes, once an hour.
  - *The site doesn't show refusals;* the operator's own log, alert and `status` do.
- **Tests:**
  - `tests/node-use.ts` (new, 7, no chain): a keeper's round runs a minute apart in production and ten seconds at 10x when nothing is due, and on the test build nothing changes; `TAO_QUIET_MS` is taken only between the ordinary pace and the step-in time; it wakes for what is coming, and looks again at the ordinary pace after acting or while something is overdue; the last 24 hours come from whole hours only, scaled up (and saying so) under a day; a refusal is counted where every request passes, five in ten minutes make an alert, the next not for an hour; the site takes a reading signed by the operator's key - and nothing unsigned, altered, signed by another, stale, oversized or malformed. `tests/costs.ts`: one expectation updated for the hour-by-hour counters.
  - **`e2e-genesis.sh` now checks the counters reach the site:** the site's cost figures cover the three keepers and the indexer, from the readings each sends signed; an unsigned reading is refused (400), an outsider's signed one too (403); `status` has a `node lookups` line.
  - **The same checks with the slowed-down keeper** (`TAO_QUIET_MS=6000` on the test build: a round every 6 seconds when nothing is due, instead of every 2): main, Genesis and simulator checks PASS. So Genesis, windows, payouts and conversions still happen on time with the keeper waiting.
  - **Two broken versions, checked:** with the site's signature check removed, the unit test of what the site refuses fails; with production's quiet interval set to 200 seconds (beyond the step-in time), three unit tests fail. Both put back, all 7 pass.
  - **Measured: an idle keeper's lookups** (the 10x build, seven keepers waiting through the Genesis countdown, an hour each, counted by the keepers' own meters): **45,812 an hour per keeper before; 17,746 with the shared reads and the quiet interval; 7,306 with idle chores resting too** - about a sixth. Of the 7,306: 5,367 single-record reads, 584 recent-block asks (one per transaction tried), 563 whole-program scans, about 360 each of balance reads.
- **Results in the sandbox:** anchor suite **177 passing** (170 + 7). Main check, `e2e-genesis` (with the new step) and operator check: PASS on the final code; `e2e-genesis` PASS once more before the last changes; main, Genesis and simulator checks PASS with the slowed-down keeper.
- **Honest limits:**
  - **The production figure is worked out, not measured.** At 10x the quiet interval is ten seconds; in production it is sixty, and most chores rest for five minutes. Scaling the measured 10x mix gives roughly **30,000-40,000 lookups a day per idle keeper in production, against about 720,000 measured before** (about twenty times fewer). The first real figure is the one `status` shows after a day on the fresh chain.
  - **Not every lookup costs the same.** Providers charge whole-program scans (`getProgramAccounts`) several times an ordinary read; the 563 an hour at 10x are the share most worth watching against a plan. Counted here, not priced.
  - **Busy is not idle.** The measurement is of keepers waiting. During a window, with claims to vote on and attempts to confirm, a keeper looks at the ordinary pace and its lookups rise; that was not measured by the hour.
  - **A node's refusal was made in a test, not met.** A local node never refuses; the counting `fetch` was given a stand-in node answering 429. How a real provider's refusals arrive (and whether some say so another way) is for devnet.
  - **The indexer's reading is unchanged** (21E): it is counted and shown, not cut.
- **Housekeeping, 2026-10-07:** the repo's `.gitignore` now leaves out `/tao-operator/` and `/tao-operator-linux-x64.tar.gz`. The dev had the operator download unpacked inside the repo folder, and a commit picked up its 119 MB `node`, which GitHub refused; the commit was redone without it (86f2b6b).
- **On the tower:** lands with the fresh practice chain. After a few hours, `tao-operator status` on each machine shows its own `node lookups` line, and the site's cost figures cover the laptop's operators too.

**Decisions of 2026-10-08, the fresh run (dev).**

- **22A. The fresh chain is started with `sim-start.sh grassroots`** (10x, the simulated users waiting for the first window).
- **22B. The run is on the tower alone;** the laptop is shut down. Its operators were already seen working against the tower (keepers on the laptop reading an indexer on the tower) and are not funded on the new chain. The tower's own operators from earlier rehearsals (keepers 1-7, indexers 1-3, installed from the download) are funded there instead.
- **22C. The README's passage saying an operator can't run on another machine is replaced** (it was overtaken by 13C and 4b).

**Fixed (2026-10-08): `setup-chain.sh` stopped at its closing message, so `sim-start.sh` never started the users.**

- **What happened on the tower:** `sim-start.sh grassroots` built, wiped and set up the chain, then stopped with `bad substitution: no closing '}'`. The last line of `setup-chain.sh` printed the site's address as `${ip:-<this machine's address>}`, and the apostrophe inside `${...}` is a quote to bash: it can't find the closing brace, and with `set -e` the script ends there with an error. `sim-start.sh` stops when `setup-chain.sh` fails, so the simulated users were never started. The chain itself, the site and the operators were up. This line came in with 4a (894449e), so the restart before this one started no users either: the dev noticed there were none.
- **Why the checks missed it:** nothing in the sandbox runs `setup-chain.sh` (it needs systemd and the tower's folders), and the messages were never run on their own.
- **The fix** (`setup-chain.sh`): the address is worked out before the message, which no longer has a quote inside `${...}`. The header now says seven programs.
- **`deploy/messages.test.sh`** (new): cuts the closing messages out of `setup-chain.sh` and `sim-start.sh` and runs each the way its script does, with and without an address, at both speeds. 8 of 8 on the fixed script; on the old one, 6 of 8 fail, including "runs to the end".
- **A correction of Claude's:** in the run's plan Claude said a decision label in the README (QQQQQQ, about owners' keys) had never been filled in. It is a real decision (cold keys made away from the tower), so it stays. The same mistake had crept into the 16B/16C record, where QQQQQ (checking rather than subscriptions) was replaced with words; it is put back.

**The fresh run's first 13 hours (2026-10-08, tower, 10x, grassroots; read from `tao-operator status`, `check-tower.sh` and the readout).**

- Genesis was started by keeper-1 at 11:57Z with 7 keepers and 1 indexer, all installed from the download on the tower and funded from the dev's practice wallet; the first window opened 2.4 hours later. 33 windows opened and 32 settled: each minted exactly the schedule, every window's books add up, each stayed open 1,080-1,083 seconds with 4-6 seconds between windows. No alert was sent; the simulator's five checks: no failure; 169 attempts sent, all landed, none late.
- **Node lookups, first figures on the dev's machine** (10x, busy, scaled up from 13 hours by `status`): each keeper about 252,000 a day (about 10,500 an hour, the seven within 2% of each other), the indexer about 181,000. An idle keeper measured in the sandbox before 16B/16C: 45,800 an hour; after: 7,300. Working costs more than idle, as 16B/16C expected.
- Two wallets the simulator doesn't run blessed (window 0 and window 17): both the dev's own.
- Small findings, no action: about a dozen keeper votes failed with `FactAlreadyFinalized` (6005) - a vote landing after enough others had settled the fact, one fee each; the two pools' prices were once 601% apart (window ~18) - the TAO/USDC pool held $42 of USDC and an accelerator sells half its rewards, and the arbitrageur closed it; the practice node's "ForwardingStage is backed up" warnings came while every transaction landed.

**Decisions of 2026-10-09, after the first readout (dev; all as recommended).**

- **22D. `check-tower.sh` asks the chain which operators wait for their owner's SOL** (through `tao-operator status`) and shows them as INFO; it used to look for the operator saying so in its last 10 minutes of log, which it says only once, and called two unfunded indexers missing heartbeats.
- **22E. The grassroots run keeps going** at least another day (a full day of lookups, the first newcomers), then the quick scenario for every user type.
- **22F. The low-balance warning fires below 0.02 SOL,** under the 0.05 SOL of running money the site sends. An indexer funded as the site says warned "top it up" every 10 minutes from its first fee (73 times in 13 hours) with decades of heartbeats in hand.
- **22G. The simulated accelerator waits out the cooldown** as the app shows it, instead of being refused (30 of its 32 tries were).
- **22H. The site's operator-cost projection scales a keeper's watching by the quiet interval,** not the poll: since 21B a keeper looks once a minute in production when nothing is due. The projection said about 148,600 lookups a day for a keeper at production speed; that figure assumed a look every 10 seconds.

**Implemented (22D-22H, and a fix, 2026-10-09).**

- **`deploy/check-tower.sh`** (22D): reads `sudo tao-operator status` once; an operator it lists as "not registered" is INFO, whatever its log says.
- **`daemons/src/operator.ts` `LOW_BALANCE_WARN_LAMPORTS`** (22F): 0.02 SOL, used by keeper and indexer alike.
- **`sim/src/plan.ts` `accelerationAllowed`, `sim.ts`** (22G): the simulator reads the cooldown from the chain's genesis record (so each build's own: 3 days, 7.2 hours at 10x, 4 seconds on the test build) and a user on cooldown simply doesn't send.
- **`daemons/src/costs.ts`, `dashboard.ts`** (22H): the measured stretch carries the quiet interval; a keeper's steady lookups are read back per quiet round (1,440 a production day) instead of per poll (8,640). An indexer's are unchanged (21E: its reading wasn't changed). The quick looks a keeper takes around a deadline are counted as steady too, so the projection still overstates a little.
- **Fixed: `sudo tao-operator windows` never ran.** The command's first check let through join, status, logs, remove, update and address only, so `windows` printed the help and stopped; the part that prints the Windows commands (19E) was never reached. Found by the docs review; nothing had run it through the real command.
- **Tests:**
  - `deploy/messages.test.sh` now also checks `check-tower.sh`'s reading of `tao-operator status` on the tower's real output (indexer-2 and indexer-3 waiting, nobody else; nobody from nothing), and that the operator command lets through every command it handles. 17 of 17; with the old gate, `windows` fails; with the reading broken, the waiting operators aren't found.
  - `tests/operator.ts`: the warning sits at most half the running money, under what a year of an indexer's heartbeats leaves, and above 0.005 SOL.
  - `tests/sim-plan.ts`: the first acceleration has no cooldown; one second short is refused, on the second it is allowed.
  - `tests/costs.ts`: a 10x keeper's 864 rounds of 10 lookups read back as 14,400 a production day, not the 43,200 the poll would give; the test build's 2-second rounds read back at a minute; the worked production day is unchanged.
- **Results in the sandbox:** anchor suite **180 passing** (177 + 3). Simulator, Genesis and operator checks: PASS on the final code. `deploy/messages.test.sh`: 17 of 17.
- **Honest limits:**
  - **The projection is still a projection.** It is better founded than before, not measured: the figure that settles it is a day of a production-speed build, idle through its Genesis countdown.
  - **The warning threshold is one number for both roles.** A busy keeper at mainnet volume could spend 0.02 SOL in hours; its running money is sized from measured fees and is far above the floor there, but the warning gives less notice than for an indexer.
  - **22G was not seen in a run here.** The test build's cooldown is 4 seconds, so its users were seldom refused for it anyway; the rule is checked by the unit test, and the tower's next readout should show the accelerator's "AccelerationCooldown" refusals gone.
  - **Nothing here was run on the tower.** `update.sh` brings it there without wiping the chain.
- **On the tower:** `update.sh`, then `sudo tao-operator update` (the operators came from the download, and `update.sh` doesn't update them yet - 23K).

**Decisions of 2026-10-09, the documents (dev; all as recommended).** A review of every document against this file and the code (four separate readers, one per document or group) found the Whitepaper and Tokenomics right on the core economics but wrong on several mechanics and missing nearly everything decided since late September; the Technical Architecture still mostly the legacy Python simulation; the User Guide wrong on when mining results come.

- **23A. Burns: the documents say what is built, and whether burns should be larger is an open question for before devnet.** As built (WWWW), the protocol's share is taken only of fees paid in SOL/USDC on its own liquidity, settled half in SOL/USDC and half in TAO; TAO that sellers pay as fees stays in the pools for every LP. At each chapter's end in the Eternal Journey, 50% of the treasury's TAO from that share burns. That is about 5% of the value of buy-side fees on the protocol's liquidity (40% operations share x 50% treasury x 50% in TAO x 50% burned), roughly 0.0135% of buy volume when the protocol holds 90% of a pool - 10 to 20 times less than the Tokenomics doc's table said, and the 10M floor is out of practical reach. The dev's words of November 2025 ("the protocol burns 50% of the tao collected in fees") read more widely than WWWW; the narrowing was not put to him plainly at the time. The other way, not chosen now: the protocol also takes its share of TAO paid as fees and burns half of it - a change to tao-amm and a fresh chain.
- **23B. The split is described as 40/10 today, planned to move with the number of blessed wallets (13H)** within limits set on devnet.
- **23C. "Deployed once" is said honestly:** the economics are fixed in the genesis record; code changes only through governance's upgrade votes, until a freeze.
- **23D. The whale claim says what holds** (diminishing returns per wallet) **and that splitting across wallets is being measured (12I).**
- **23E. The Technical Architecture doc is rewritten around the system as built;** the legacy Python is a short note.
- **23F. The User Guide is written for mainnet users,** with a box on the practice chain and a short section on becoming an operator.
- **23G. The passover doc is kept, with a "superseded" banner** and notes where its instructions are now backwards. The session hand-offs stay as history.
- **23H. What was described but never built is replaced by what is:** the watcher instead of health levels; backing as what burn-to-claim pays at sunset, not a floor or a yield; hardware "to be measured on devnet".
- **23I. The deposit float is described as built,** with its open question (§7).
- **23J. This file's own stale spots are corrected with a note** (the §1.9 table and AA before the 16A flip; the 1-keeper Genesis line; the "immediate unstake" legacy line; the fastest-maturation note).
- **23K. `update.sh` will update the tower's own operators too** (code, next).
- **23L. Operators' alerts: the installer asks for an alert channel (it may be skipped), and operators' alerts reach the site** with their signed readings (code, a piece of its own).

**Implemented (the documents, 23A-23J, 2026-10-09).**

- **Rewritten or brought up to date:** `docs/TAO-Vision-Whitepaper-v2.md`, `docs/TAO-Tokenomics-v2.md` (fees and burns rebuilt on the built mechanism with labeled estimates; the Python models replaced by plain formulas; scenarios recomputed; a governance, upgrades and sunset section), `docs/TAO-Technical-Architecture-v2.md` (rewritten: the seven programs, accounts, the window lifecycle and settlement order, payouts and refunds, governance and upgrades, safety, the daemons, the operator kit, practice-only parts), `docs/TAO-User-Guide-v2.md`, `docs/WALKTHROUGHS.md`, `docs/TAO-PASSOVER.md` (banner and notes), `README.md` (status through 22H), `deploy/README.md` (the practice exchange, node lookups in `status`, signed cost readings, how updates and alerts stand for operators from the download today, the alert list), `sim/README.md`, `design/ui/README.md`. One code comment (`daemons/src/relay.ts`) no longer says the node listens only on the tower.
- **Claude's calls, flagged:**
  - *The rewrites were drafted by four separate readers, each confined to its own documents,* from the same decisions and rules; Claude checked the burn figures agree across them (about 0.0135% of buy volume at a 90% protocol share; 0.015% x the share) and that no name, key or token is in any of them.
  - *Program comments that still give the old split* (`tao-amm` lib.rs, above `collect_protocol_fees`) and *the emergency lane's comment* in `tao-governance` rules.rs ("only while paused"; it also runs during a wind-down) are left for the next piece that changes a program: a comment there changes the programs' interface files, and the tower would be told the programs changed.
  - *ARCHITECTURE.md cites 13N where 13P/19A-19C are meant* in two places (the no-operator setup); left as written - the documents cite the right ones.
- **Checked by a fifth reader** that hadn't written them: about 115 claims against the code; 13 were wrong or inconsistent and are corrected - among them that the deposit float delays the pools' opening (it never takes more than half a pairing's SOL, so they open at the first one), that splitting across wallets "hurts on the hash share" (it helps: the hash pool and the lottery count wallets), 80 meditations (81), the emergency lane's 100-voter minimum (it has none), and the faucet's 25 SOL (a balance cap, not a total).
- **A finding about the code, for the dev:** a window's payout reads the wallet's maturation when its last attempt is *confirmed* (`submit_facts`), and confirmations come up to 30 minutes after the window closes; `accelerate` doesn't look at windows. So a boost bought in that half hour counts for the window just closed. The outcome isn't known yet then (the roll comes after the deadline), so nothing is learned by waiting; the documents now say how it works. Whether to change it is a question for a later piece.
- **Honest limits:**
  - **No document was rendered or link-checked;** they were read. A reader may still find a slip; the decisions here are the reference.
  - **The burn estimates are arithmetic on assumptions** (fee 0.30%, the protocol's share of the pools, the buy share of volume, price); they are labeled so in each document.

**Implemented (23K and 23L, 2026-10-09): the tower's operators kept up to date, and every operator's alerts reaching its owner's phone and its site.**

- **23K** (`deploy/update.sh`, `deploy/setup-chain.sh`): after the restart, `update.sh` waits for the site to answer and runs `tao-operator update` when the machine has operators from the download - they take the new download from the site as anyone's would, restart for a few seconds and carry on. `setup-chain.sh` does the same before restarting them onto the new chain (it already ran `update.sh --no-restart` through `sim-start.sh`, which never reached them). Both now name only the operators' own services when they restart them, never their alert units (restarting one would send an alert).
- **23L-a** (`deploy/package/tao-operator`): `sudo tao-operator alerts` shows the channel; `... alerts <address>` takes an `https://` address with a host and a path and nothing else, writes it to `/etc/tao-operator/operator.env`, restarts the operators on it and sends a test alert; `... alerts off` removes it. The installer's closing words say how to turn alerts on, or that the machine's channel is used.
- **23L-b** (`deploy/package/install.sh` `adopt_machine_alerts`): on a machine that has a TAO alert channel already (`/etc/tao/tao.env` - the tower), an operator without one of its own takes it, at install and at every update. One of its own is kept.
- **23L-c** (`deploy/package/alert.sh`, `systemd/tao-operator-alert@.service`; `OnFailure=` on the keeper and indexer services): five crashes in ten minutes and systemd gives up - an urgent alert through the operator's channel. To the phone only: the daemon isn't running to tell the site.
- **23L-d** (`daemons/src/alerts.ts`, `meter.ts`, `dashboard.ts`): every alert a daemon sends (not the held-back repeats) also waits in an outbox (at most 50, the oldest dropped first). Each minute's signed reading carries up to 10 of them; they leave the outbox only when the site answers 200, so a site that was down gets them later. The site checks each alert whole with the reading (its time, a key, title and message within set lengths, one of the three priorities; one bad alert and the reading isn't taken), keeps a row per operator, time and key so each is listed once, and writes it into its own alert history - what `/api/alerts`, the results view and `report.sh` show - named by operator, with the operator's address.
- **23L-e**: an alert carries its time, key, title, priority and message, as before; nothing else.
- **Claude's calls, flagged:**
  - *A channel set with `tao-operator alerts` applies to every operator on that machine:* they share one settings file. One channel per owner is the usual case.
  - *The outbox lives in memory:* alerts that hadn't reached the site when a daemon restarts are gone from the site (they reached the phone, and the daemon's own log and history file still have them).
  - *`store.run` now returns how many rows it changed* (the site needs to know whether an alert was new); nothing else used its result.
- **Tests:**
  - `tests/node-use.ts` (+3, no chain): an alert that goes out waits in the outbox until delivered, a held-back repeat doesn't, only what the site took leaves, the outbox stays at 50; the site takes a reading's alerts as signed, a reading without alerts is as before; a reading whose alerts were changed after signing fails its signature, and one whose alerts are malformed (unknown priority, empty or over-long message, a title that isn't text, an hour in the future, a negative time) or more than ten is refused.
  - `deploy/messages.test.sh` (30 checks): every command the operator command handles gets through, `alerts` included; the alert command takes `https://` channel addresses and refuses `http://`, no path, no scheme, spaces, `;` and `$(...)`; an operator with no channel takes the tower's, one with its own keeps it, and nothing changes on a machine with no channel. With the address check loosened, `http://` is taken: FAIL; with the "keep its own" line removed: FAIL.
  - **`e2e-genesis.sh` now checks the alerts reach the site:** the keeper that started Genesis alerted it on its own machine; the site's alert list must hold that alert exactly once, named by operator, after further readings have gone. With keepers not handing their alerts to the reading: FAIL.
- **Results in the sandbox:** anchor suite **183 passing** (180 + 3). Genesis check (with the new step), operator check and main check: PASS on the final code; the Genesis check with keepers not handing over their alerts: FAIL, as it should ("0 times"). `deploy/messages.test.sh`: 30 of 30. The alert reached the site named `Djmx…6ioZ` - the site names operators it knows only from the chain by their address.
- **Honest limits:**
  - **`tao-operator alerts`, the installer's adoption of the tower's channel, the crash alert and `update.sh`'s new step have not run as a whole here** - the sandbox has no systemd and no tower. Their pieces are checked (the address rule, the adoption, the packaging in the operator check); the dev's next `update.sh` on the tower is their first real run.
  - **No phone alert was sent from here.** The stand-in channel in the alert tests receives them; ntfy itself was not used.
- **On the tower:** `update.sh` (it now updates the tower's operators itself), then `sudo tao-operator alerts` should show the tower's channel. An alert from an operator then shows on the site's alert list as well as the phone.

**The second readout (2026-10-09, 94 windows).** All 94 windows minted the schedule exactly and their books add up; the first chapter change (window 59) had its meditation (4,320 s at 10x); no simulator check failed. 22F: indexer-1's "top it up" lines stopped when it landed. 22G: the accelerator's 35 refusals all date from before it (since then one boost per cooldown, 4 in 94 windows). 22H: the site's projection for a keeper at production speed fell from about 148,600 lookups a day to about 49,700. Keepers' fee balances fall slowly (about 0.9 SOL each after a day and a half at 10x).

**Decisions of 2026-10-09, fees, burns and the name (dev).**

- **23A, answered: burns are what the dev intended, not what WWWW built.** The dev: the Eternal Journey burn is a share of the ZIRAN collected as fees, into the burn vault and burned at each chapter's end; WWWW's "half of the treasury's share of the TAO half of the operations cut" (about 5% of buy-side fee value) was not it.
- **24A. Only fees earned by the protocol's own liquidity;** outside liquidity providers keep all of theirs (AA stands).
- **24D/25C. Genesis, ZIRAN fees: all stay in the pool** (as 2026-09-24).
- **25A. SOL/USDC fees, both phases: 60% stays in the pool, 40% to operations** - treasury reserve 50%, keepers 40%, indexers 10%.
- **25B. Eternal Journey, ZIRAN fees: 60% stays in the pool, 40% is burned** (the burn vault, at each chapter's end, never below the 10M floor). (The dev, in his words: "In Genesis 60% of SOL/USDC is reinvested and 40% goes to operations and treasury... All ZIRAN is reinvested back into LP. In the Eternal Journey 60% of SOL/USDC gets reinvested back into LP, 40% goes to operations and treasury. 60% of ZIRAN goes back into LP and 40% burned." An earlier 50/50 idea was withdrawn.)
- **25D. Operations are paid in SOL/USDC only:** the 40% of SOL/USDC fees is paid as SOL/USDC; operators and the treasury receive no ZIRAN from fees.
- **26A. A carve-out is taken out of the pool in its own token, paid for by burning just enough of the protocol's own LP units that no other unit loses.**
- **26B. The pools learn the Eternal Journey has begun from the treasury** (a one-time step any keeper runs).
- **26C. The burn carve-out goes straight to the burn vault;** other ZIRAN reaching the treasury in the Eternal Journey goes back to the pools.
- **26D. Operators' and the treasury's ZIRAN from fees stops** (their ZIRAN pay accounts stay, unused by fees).
- **24E. The token: name "Tao Protocol", ticker ZIRAN, the same 道 logo.** Everything a person sees says ZIRAN; internal names (`tao-*` programs, services, commands) stay. **24F. Token metadata** (name, symbol, logo shown by wallets) with the devnet piece.
- **A boost bought in the half hour after a window closes still counts for it** (as built; the dev didn't ask for a change).
- **Security: a TODO for now** - the list Claude gave (a per-program review against the known Solana attack list and fuzzing; governance capture - 100 voters cost about 10 SOL of blessings; verifiable builds; a multisig for upgrade keys before the handover; dependency audits; GitHub 2FA and branch protection; an external audit before mainnet; a bug bounty at launch) is in §7.

**Implemented (25A-25D, 26A-26D, 2026-10-09): the fee split and the Eternal Journey burn as the dev intends.**

- **`tao-amm`:**
  - `swap`: a SOL/USDC fee owes 40% of its protocol-owned part to operations (as before); in the Eternal Journey a ZIRAN fee owes 40% of its protocol-owned part to the burn vault (`burn_owed_tao`; nothing in Genesis).
  - `collect_protocol_fees` (rewritten): takes the SOL/USDC owed out of the pool as SOL/USDC and splits it 50/40/10 to the treasury reserve, keepers' and indexers' pools; in the Eternal Journey takes the ZIRAN owed out as ZIRAN into the treasury's burn vault (waiting while the vault doesn't exist yet). Each is paid for with the protocol's own LP units: `math::single_sided_settle` burns enough that sqrt(reserve x reserve) per remaining LP unit never goes down, every step rounded against the protocol; if the protocol's units can't cover a debt, less is taken.
  - `set_eternal_journey` (new): only the treasury's authority; sets `AmmConfig.eternal_journey` once.
  - Removed: `protocol_fee_burn` (the old half-and-half cash-out) and the accounts for the waiting room and the operators' ZIRAN pools in `collect_protocol_fees`.
- **`tao-treasury`:** `tell_amm_eternal` (new, permissionless, Eternal Journey only) signs `set_eternal_journey`; `route_eternal_tao` now earmarks all new waiting-room ZIRAN for the pools (`BURN_SHARE_PCT` 0); `burn_chapter` unchanged.
- **Keepers** (`cranks.ts`): the fee chore passes the burn vault; the Eternal Journey chore tells the pools once.
- **Claude's calls, flagged:**
  - *Fairness measure:* sqrt(reserve x reserve) per LP unit - the standard measure of a constant-product LP unit's worth, which a proportional withdrawal keeps exactly and a one-sided one must not lower.
  - *The carve-out is computed per swap and settled later,* as before; between a swap and the next collection the owed amount sits in the pool's reserves (for every LP, until taken).
  - *A collection is refused only when neither side has anything to take;* the ZIRAN side simply waits while the burn vault doesn't exist.
- **Tests:**
  - `tao-amm` unit tests: the carve-out on 9 chosen and 20,000 random pools of every size: never more than owed or half the reserve, only the protocol's units, nothing burned means nothing taken, no other LP unit loses; repeated collection pays a fee-sized debt in one go and stops. With the kept units rounded up by one (a deliberately broken version): both fail.
  - `tests/tao-pools.ts`: a Genesis sell owes nothing; collection takes exactly what was owed as SOL only (the ZIRAN reserve untouched), splits it 50/40/10, sends no ZIRAN to the treasury or the operators, burns only protocol LP, leaves every other LP unit at least as well off, and costs the protocol at most a hair more than half its share.
  - `tests/tao-voting.ts` (rewritten burn test): waiting-room ZIRAN goes to the pools, not the vault; only the treasury can tell the pools (a wallet is refused), once is enough; after that a sell owes exactly 40% of the protocol-owned part of its fee; collection moves it into the burn vault, fairly; the chapter's burn burns it and supply falls by exactly that.
  - `e2e-eternal.sh`: the keepers create the burn vault, tell the pools (checked: the pools know), route and run the chapter's burn by themselves. (Nothing trades in that check, so the vault burned is empty; the sell-to-burn path is the program test above.)
- **Results in the sandbox:** anchor suite **183 passing** on the final code (one run before at 181: the test's own bound on the protocol's burn was too tight for a pool that small, and the payouts test still expected ZIRAN in the keepers' pool - both test expectations, corrected; another stopped at a duplicated name in the test file). In the burn test a sell of 2,340.2 ZIRAN owed 2.3402 ZIRAN to the burn vault - 40% of its 0.25% fee (the governance tests had set the fee to 0.25%) - and the chapter's burn burned exactly that. Main, Eternal Journey, simulator and Genesis checks: PASS. `tao-amm` unit tests 16 of 16, `tao-treasury` 35 of 35.
- **Honest limits:**
  - **No pool has seen an Eternal Journey with real trading.** The burn path is checked once, in the program test, with one sell; the practice chain reaches the Eternal Journey only by fast-forward.
  - **The documents' burn figures are arithmetic** (sell volume x fee x the protocol's share x 40%), labeled so.
  - **Operators' ZIRAN pay accounts stay** and receive nothing from fees; their removal would change the treasury's accounts for nothing.
- **On the tower:** the programs changed: a fresh chain with the quick scenario, after the ZIRAN name patch.

**Implemented (24E, 2026-10-10): the token is ZIRAN wherever a person sees it.**

- **What changed:** every word a person reads - the app's pages and buttons ("Buy ZIRAN", "ZIRAN price", "ZIRAN/SOL"), the site's pool names and alerts, `tao-operator status`, the readout, the scripts' messages, the documents (whitepaper, tokenomics, technical architecture, user guide, walkthroughs, READMEs) the programs' own log messages (what an explorer shows: "Paired ... ZIRAN units into ZIRAN/USDC") and the code's comments - calls the token **ZIRAN** and the protocol **Tao Protocol** (phone alerts begin "Tao Protocol: ..."; services are described as "Tao Protocol keeper ...", "Tao Protocol indexer ..."; the Windows firewall rules are named "Tao Protocol indexer <port>").
- **What did not:** the programs' names (`tao-mining` ...), account seeds, field names (`taoReserve`, `burn_owed_tao` ...), commands (`tao-operator`), services (`tao-*`), folders and settings (`TAO_HOME` ...), the document file names, and this file's record (history stays as it was written). And four signing domains: an indexer's signed report, answer and health reply, and an operator's cost reading still begin "TAO indexer report v1" and so on - tao-mining checks the report's domain on the chain, and changing what is signed would make every running operator's signatures stop matching. They are labels inside signatures, never shown.
- **How:** a word-by-word replacement of the token's name, with "TAO Protocol" -> "Tao Protocol", then a read of every changed phrase: where "TAO" meant the protocol ("TAO daemons", "TAO service", "TAO tower") it reads "Tao Protocol". The readout's heading stays "TAO PROTOCOL - READOUT OF THE RUN" (the name, in capitals).
- **Also in this patch:** the readout no longer lists the operators' alert units among the services (they showed as `tao-operator-alert@...service.service`, never run); `tao-governance`'s comment on the emergency lane says what the code does (paused *or winding down*, no 100-voter minimum).
- **Claude's calls, flagged:** *Pool names in the site's data are now "ZIRAN/SOL" and "ZIRAN/USDC";* a site's history from before (its database) would carry the old names - the fresh chain starts it empty. *The app's tab title and header read "Tao Protocol".*
- **Results in the sandbox:** anchor suite **183 passing** on the final code (once before at 182: a test read the program's log for "Opening TAO/USDC" after the rename had changed what it looked for - the programs' log messages now say ZIRAN, and so does the test). The app builds. Simulator, Genesis, operator, stall and watcher checks: PASS (before the log messages were renamed - nothing they check reads them). The main check: PASS twice on the final code, and FAIL twice between - once the practice wallet's sends hit the site's rate limit ("Too many at once") during the proposal step, once indexer-1's uptime came to 94.3% against the 95% the check expects. Both are timing: the sandbox had dropped to two processors after a restart, and nothing renamed touches either. Noted, not fixed: on a slow machine the main check's practice-wallet steps and its uptime bar are tight.
- **Honest limits:** the replacement was checked by reading the changed phrases and by the checks; a stray "ZIRAN" where the protocol was meant may remain in a comment.

**The quick-scenario run on the tower (2026-10-09/10, 60-second windows).** Every user type showed up and windows ran on time, but the simulator's check 5 failed in windows 8-9 (113 transactions counted, 39 confirmed; 108/30): facts got only 2 keeper votes. keeper-2's log: from 22:25:17 every transaction it sent - votes, heartbeats, fees, rotations, payday - ended "not confirmed in 30 seconds", while its reads still worked (a chore was "skipped (WindowAlreadyFinalized)" in the same second); keeper-4 had fewer of the same. A keeper works one chore at a time, so each failure cost it 30 seconds and its votes came after the windows closed. The validator logged "ForwardingStage is backed up, dropping packets". The daemons sent each transaction once and waited for the node to push word back over a websocket (Anchor's and web3.js's way); either the node dropped the packets and nobody sent them again, or keeper-2's push channel died quietly and it never heard that they landed. Also seen: each keeper's "deposit float short" was its own line in the site's history (five lines for one shortage); the simulated accelerator was refused AlreadyFullyMatured 10 times (on the 60-second build a wallet matures fully in 30 seconds).

**Decisions of 2026-10-09 (dev: "all recommended").**

- **27A. Transactions are sent until they land, checked by asking the node** - every 1.5 seconds, sending the same signed transaction again every 3 seconds until it lands or its blockhash runs out (about a minute). One sender for keepers, indexers, their chores and `tao-operator`. No push channel.
- **27B. A watchdog: five transactions in a row that never land raise one alert,** and one more when they land again.
- **27C. The simulated accelerator doesn't accelerate a wallet already at 100%.**
- **27D. One line in the site's history for an alert about the protocol that several operators report,** naming who reported it.
- **27E. The validator's settings stay as they are for now;** looked at again only if transactions still drop after 27A (changing two things at once would hide which one helped).

**Implemented (27A-27E, 2026-10-10).**

- **`daemons/src/send.ts` (new):**
  - `sendRawUntilLanded`: the first send goes through the node's simulation, so a refusal still comes back at once with its reason; then the daemon asks for the signature's status every 1.5 seconds and resends the same bytes every 3 seconds (the node's simulation skipped). A transaction that lands and fails comes back as an error carrying its logs (so the program's error code is read as before: "someone else did it" stays a skip). One that never lands before its blockhash runs out (checked after 20 seconds without word, with a 2-minute hard stop and a last look) is "never landed: sent N time(s)". Counted per process: landed, failed when it ran, never landed, never landed in a row, resends.
  - `SteadyProvider`: Anchor's provider with its sending replaced, so every `.rpc()` the daemons make goes through it; `sendTx` / `sendAndConfirmTransaction` for the rest (the USDC conversion chore, `tao-operator`'s transfers, the simulator's users).
  - `LandingWatch` (27B): "lost" once at five never-landed in a row, "back" once when one lands. Keepers and indexers check it where they check their balance; the alert is "transactions not landing" (high), then "transactions landing again".
- **The site** (`daemons/src/sitealerts.ts`, moved out of `dashboard.ts`): alerts whose key is about the protocol - `float-short`, `too-few-keepers`, `genesis-started`, `stall-...`, `rule-...`, `pause-...` - are one line for an hour after the first report; later reports add their operator's name. The app shows the names in the line's "from"; the readout marks the line "protocol-wide". An operator's own alerts (low balance, not landing, node limit, indexers it can't reach, strikes) stay one line each.
- **The simulator** (`sim/plan.ts` `maturationAt` / `worthAccelerating`): the chain's maturation rule read from the genesis record; a user at 100% doesn't send the acceleration.
- **Claude's calls, flagged:**
  - *27B doesn't reconnect anything:* with 27A no daemon keeps a connection open (each question is its own request), so there is nothing to rebuild. What helps is a person knowing: the alert says the node may be dropping this operator's transactions or be down.
  - *The phone still gets one alert per operator* for a protocol-wide problem: in production each operator is a different person who wants to know. On the tower, where all of them share one channel, that is still several pings; only the site's history merges them.
  - *Asking costs lookups:* one status question per 1.5 seconds while a transaction is in flight (usually one or two). Measured, it came out cheaper: the main check's projection for a keeper at 215,859 wallets was 10.5-11.7 million lookups a day in the four runs before, 8.6-9.3 million in the four after. Why it fell wasn't measured; the operators' counters count every request either way.
  - *Which keys are "about the protocol"* is a fixed list in the code; a new protocol-wide alert has to be added to it.

- **Tests** (`tests/daemons-send.ts`, against the test validator, with a stand-in node that drops sends): a transaction lands; a node that drops the first two sends - the same bytes go again and land once (the balance moved by exactly one transfer and one fee); a refusal comes back at once with its reason; one that lands and fails comes back with its logs; every `.rpc()` through the daemons' provider lands through a dropping node; a node that drops everything - "never landed", nothing moved, the watchdog says "lost" once at the fifth and "back" once when one lands. `tests/site-alerts.ts`: five keepers' short-float reports are one line naming all five; the same report again isn't counted twice; after an hour it is news again; stalls, rules and pauses merge by their own key; an operator's own alerts stay separate. `tests/sim-plan.ts`: the simulator's maturation matches the program's own unit-test values; at 100% no acceleration.
- **Deliberately broken versions,** each caught: no resending (2 tests fail), a landed-and-failed transaction counted as landed (1), a watchdog that fires every time (1), a site that never merges (4), a simulator that ignores maturation (1).
- **Results in the sandbox:** anchor suite **196 passing**, twice. Simulator check PASS twice: 2,811 keeper chores in one run and not one failed to land; no acceleration refused (the refusals left were trades and pairings refused for slippage, pools not open yet, and a setting already under proposal). Operator, Genesis and Eternal Journey checks PASS. The main check: PASS twice on the final code; the two runs before failed on the known timing points (once indexer-1's uptime 94.4% against 95%, twice the practice wallet's vote refused by the site's limit of 20 sends a minute per wallet). The check's practice wallet now waits and tries again when told "Too many at once" (up to a minute, as a person would); the limit itself is tested in `tests/relay.ts`.
- **Honest limits:**
  - **The sandbox never reproduced the tower's failure** - the dropping node in the tests is a stand-in. Whether keeper-2's packets were dropped or its push channel died isn't known; the new sending covers both, and the tower run will show it.
  - **Keepers still log "ALERT: the deposit float couldn't cover ..." every time the count rises** (403 lines across seven keepers in one 10-minute simulator run at 60-second windows); the phone gets it at most once in 10 minutes and the site's history once an hour. Left as it is: it is a log line, not an alert.
  - **27E:** the validator's settings are unchanged.

**The quick run, concluded (2026-10-10).** After 27A-27D went onto the tower (simulator restarted on the new code at window 294), windows ran 60-65 s again and every counted transaction was confirmed: 11 windows in a row, against 8-16 of about 120 per window before. Check 5 had failed in 265 of the 293 windows before the patch. The dev: the simulation needs no more refinement (28A-28C, proposed for the quick scenario's missing trader and voter types, were dropped); on to the next phase.

**Threat model (2026-10-10).** The dev asked for security against attacks on the protocol, not only gaming: how it can monitor, protect and heal itself. `docs/THREAT-MODEL.md` lists what exists, seven attack surfaces (keeper takeover, upgrade capture, program bugs, the price feed, the website and app, liveness griefing, keys), monitoring (independent sentinels, a public status page), protections (scaling keeper stake, a stricter upgrade lane, outflow circuit breakers, price-feed checks), healing (liveness heals itself; integrity is contained automatically, repaired through people, and made whole by a restitution plan written before launch) and priorities, with five open questions for the dev. Its fixes become decisions from 28A.

**Operator security: where it comes from (2026-10-10; dev: "all recommended").** The dev's aim: security without the price of a seat getting so high that only people with a lot of money can operate, as with Bitcoin's hardware and Ethereum's stake. *(These 28A-28E are the operator decisions below; the 28A-28C proposed for the simulator were dropped and never recorded.)*

What the review of the code found:

- **A seat can never cost much:** the stake is max(floor, min(cap, assets x rate / SOL price)) - keepers 0.5-2.5 SOL at 0.05%, indexers 1-5 SOL at 0.10% (§1.9, §1.17). At SOL $200 a keeper's requirement leaves the floor at $200,000 of protocol assets and reaches the cap at $1,000,000.
- **So the stake is not what protects the protocol.** One person can register any number of keepers. What a takeover costs is the price of a seat times the number of seats needed, and that depends on how many honest keepers there are. With 20 honest keepers, 10 more seats (5 SOL at the floor) put 5 of the 7 on duty in one window about every 5 days; with 100 honest, 52 seats do it about every 3 days.
- **A false fact costs nothing:** a keeper is slashed only for vouching for two versions of one transaction. Five keepers confirming a transaction that never happened lose nothing.
- **The pause counted every active keeper,** so whoever registered twice as many seats as there were honest keepers could pause the protocol and keep it paused until the 14-day limit let anyone wind it down.
- **Indexers can't forge anything:** keepers read every indexer and check each reported transaction against the chain themselves. An indexer's only attack is leaving transactions out, and one honest indexer defeats that. Rotating indexers would mean reading fewer of them; it would weaken the protocol.
- **A keeper that is switched off still holds its seat:** the draw picks from the list whether or not a keeper has sent a heartbeat. *(Found while building 29; it bears on 29D, below.)*

- **28A. Security comes from making a takeover slow, visible and punishable, not from a bigger stake per seat.**
- **28B. Seasoning:** a new keeper works and heartbeats for a set time before it can be drawn for duty or count toward a pause. Time can't be bought.
- **28C. False facts are punished:** a confirmed fact can be challenged for a period; a larger group of seasoned keepers re-checks it; keepers that vouched for a transaction that isn't on the chain lose their stake; that window's rewards wait out the challenge period. *Not built yet - the biggest piece.*
- **28D. Stake follows responsibility:** keepers 1-5 SOL, indexers 0.5-2.5 SOL (turned around, as the pay was in 16A). *Not built yet.*
- **28E. The pause's 2/3 is of the seasoned keepers.**

**Seasoning, as decided (2026-10-10; dev: "all recommended").** The dev's catch on 28B: the first three keepers, which start the protocol, could never have served any seasoning.

- **29A. Founding keepers:** every keeper registered when Genesis starts is seasoned from the first day.
- **29B. A flat 14 days** for every keeper that registers after Genesis has started. Not taken: a ramp (half the protocol's age, up to 14 days) - the reward per window is the same from window 1, so the first weeks are not a small prize.
- **29C. Seasoned means 14 days since registering and the uptime threshold met over the last 7 days.** A seat that was parked and never ran doesn't season.
- **29D. Too few seasoned keepers present: unseasoned ones fill the gap, up to 3.** *Not built - see below. Withdrawn the same day: 30A.*
- **29E. Leaving resets the clock:** a keeper that unstakes and registers again starts over.

**Implemented (28B, 28E, 29A-29C, 29E; 2026-10-10).**

- **`tao-keeper`:**
  - The keeper list is now the **duty list**: the founding keepers, and those that have served their seasoning. `register` puts a keeper on it only before Genesis has started; afterwards the keeper is active but off the list (`list_index` = none).
  - `season` (anyone, for any keeper; the caller pays the list's 32 bytes of rent): 14 days since `registered_at` (`SEASONING_SECS`; 24 seconds on the test build, a tenth on the 10x build) and uptime at 90% over the last 56 periods, then onto the list.
  - `mark_genesis_started`: only `tao-mining`'s `[b"genesis_marker"]` PDA can sign it; `start_genesis` calls it. The registry records `genesis_started_at` and `seasoned_count` (always the list's count).
  - Leaving or being slashed takes a keeper off the list only if it was on it. A keeper that registers again gets a new registration, so its 14 days start over (29E).
- **`tao-mining`:** the draw is unchanged - it draws from the list, which now holds only seasoned keepers. `signal_pause`, `signal_resume` and `signal_wind_down` are refused for a keeper still seasoning (`KeeperNotSeasoned`) and need 2/3 of `seasoned_count` (28E). `mark_indexers` counts only seasoned keepers.
- **`tao-treasury`:** the roll call refuses a keeper still seasoning (`NotSeasoned`): pay follows duty.
- **The keeper's software:** says once in its log when it will join the duty list, puts itself on it as soon as the program accepts, and says so. Until then it heartbeats and does the chores anyone may do; it doesn't mark indexers or signal a pause (it still raises its alerts). The roll-call chore skips keepers still seasoning.
- **The site:** the Keepers page shows "Seasoning" and the time left beside a keeper still seasoning; a keeper's owner sees the same on the Operate page.
- **Claude's calls, flagged:**
  - *One list, not two.* The existing list became the duty list, so the draw, the slashing and the unstaking code barely changed, and the draw never has to look at up to 1,000 keepers' ages.
  - *A keeper still seasoning isn't paid.* The dev can change this; it is one line in the roll call.
  - *Wind-down signals follow the pause* (28E named only the pause): the same keepers, the same 2/3.
  - *The 90% for seasoning is the launch value, fixed in `tao-keeper`.* Governance can move the threshold for pay (85-99%), which lives in `tao-treasury`; `tao-keeper` can't read it. Seasoning stays at 90%.
  - *"At least 3 keepers" still counts every active keeper* (`start_genesis`, `open_window`), seasoned or not. Whether it should count only seasoned ones belongs to 29D.
- **29D is not built, and the reason should be decided on, not assumed.** As worded, it lets unseasoned keepers fill seats when fewer than 3 seasoned keepers are present. Two things came out of the code:
  - The program has no way to know a keeper is absent: a switched-off keeper stays on the list and is still drawn. 29D needs a rule for standing an absent keeper down (how many missed heartbeats), and one for its return.
  - If all the seasoned keepers are absent - the tower down in the first two weeks - the three fill-ins are the whole duty. Claude's line to the dev that "one newcomer among three can't confirm anything alone" holds only while two seasoned keepers are present. So 29D trades safety for staying alive, exactly when the protocol is youngest.
- **A program change:** the keeper registry has two new fields, so this goes onto a fresh chain, as every program change has.
- **Tests:**
  - *Rust (`tao-keeper`, 9 passing at production timing):* seasoning is 14 days to the second and refused below 90% uptime however long the seat was parked; only an active keeper on the list is seasoned.
  - *On a local chain (`tests/tao-mining.ts`, `tao-operators.ts`, `tao-treasury-payouts.ts`, `tao-voting.ts`):* before Genesis every registered keeper is on the duty list; starting Genesis records it in `tao-keeper`; a keeper registered afterwards is active but not on the list, the seasoned count doesn't move, `season` is refused before its time (`NotYetSeasoned`), and its pause signal is refused (`KeeperNotSeasoned`); after its seasoning (24 seconds on the test build) with every heartbeat sent it is put on the list, not a second early, and can't be put on twice (`AlreadySeasoned`); six keepers that registered before window 0 and heartbeated since are not drawn until they are put on the list, and window 1's rotation is then 7 of the 9; a keeper still seasoning leaves without touching the list; a keeper that was present in the day's last period but is still seasoning is refused at the roll call (`NotSeasoned`) while the three seasoned ones are paid as before; the pause is reached by 2/3 of the seasoned keepers while unseasoned ones stand registered.
  - *The existing tests changed only where a keeper registers after Genesis:* they now season it first, as its software would.
- **Deliberately broken versions,** each caught: `season` accepting a keeper at any time (the first seasoning check fails: "expected NotYetSeasoned, but the transaction succeeded", and everything after it); a keeper still seasoning allowed to signal a pause, with the 2/3 taken of every active keeper ("expected KeeperNotSeasoned, but the transaction succeeded"); the roll call paying a keeper still seasoning (exactly 1 test fails: "expected NotSeasoned, but the transaction succeeded").
- **Results in the sandbox:** anchor suite **196 passing**, twice on the final code (the new checks sit inside existing tests, so the count is unchanged). `tao-keeper`'s Rust unit tests 9 passing. End-to-end checks, each PASS once: the main check (with its lying indexer), Genesis (operators from the download start Genesis themselves), the operator check (a stranger's keeper joins a running chain, is seasoned by its own daemon after 24 seconds, comes on duty and voted 91 times), watcher (5 of 7 founding keepers pause the protocol), Eternal Journey, and the simulator. The daemons and the app type-check.
- **One check had to change, and why:** the operator check required that registering take the stake and all the deposits from the signing key at once. A keeper that joins after Genesis now pays the deposit for its line in the duty list (0.00022272 SOL) when it is seasoned, not when it registers. The site's total is unchanged.
- **Honest limits:**
  - **14 real days were not waited out anywhere.** The rule is tested at 24 seconds on the test build and by arithmetic at production values (the Rust unit test). The 10x build's 1.4 days will be seen on the tower.
  - **On the test build a keeper must not miss a single heartbeat to season on time** (90% of 4 periods is all 4); in production it can miss 5 of 56. A keeper that registers seconds before a period ends may so season a period or two late on the test build.
  - **The "2/3 of seasoned keepers" count was not broken on its own:** the broken version above failed at its first check (an unseasoned keeper's signal went through) and stopped there. The voting test does reach a pause with unseasoned keepers registered, which the old count could not have.
  - **Not rerun for this piece:** the stress and stall checks (their code is untouched).
  - **The first two weeks belong to the founding keepers alone.** Nobody else can be drawn, and nothing replaces a founding keeper that is switched off (29D, open). On the tower that is three keepers on one machine and one on another.

**Absent keepers (2026-10-10; dev: "all recommended").** What Claude brought back on 29D: the draw can't see that a keeper is switched off, and the claim that "one newcomer among three can't confirm anything alone" holds only while two seasoned keepers are present - with all of them absent, three cheap seats would be the whole duty.

- **30A. Nothing fills in for missing seasoned keepers.** Windows wait until a seasoned keeper is back. This replaces 29D, which is withdrawn. The price: for the first 14 days the founding keepers are the only ones that can serve, so they should run on at least two machines in two places. Looked at again together with 28C (punishing false facts is what would make a fill-in safe). Not taken: fill-ins as 29D said; fill-ins only from keepers halfway through their seasoning, at most one for every two seasoned keepers present.
- **30B. An absent keeper is stood down:** a seasoned keeper that misses 8 heartbeats in a row (one day) comes off the duty list, and goes back on with its next heartbeat, with no seasoning served again.

**Implemented (30B; 2026-10-10).**

- **`tao-keeper`:**
  - `stand_down` (anyone): for a keeper on the duty list whose last heartbeat is more than 8 periods back - 8 whole periods missed, the one under way not counted. It comes off the list (the list's last keeper moves into its place, as when a keeper leaves) and is marked stood down. It stays active, keeps its stake, and is never slashed for this.
  - `return_to_duty` (anyone): for a stood-down keeper whose heartbeat for the period under way is on the chain. Back onto the list, in its last place.
  - A keeper's place on the list now tells three things apart: a real place (on duty), "not listed" (still seasoning, unstaking or slashed), and "stood down". No record changed size.
  - Stood down, a keeper is not drawn, can't signal a pause or a wind-down, doesn't count toward their 2/3, and isn't paid - the same as a keeper still seasoning.
- **The keeper's software:**
  - A new chore, taken in turn like the others: once a heartbeat period it reads the keepers, and stands down any on the duty list that has missed 8 periods. It says so in its log.
  - A keeper that finds itself stood down sends its heartbeat and `return_to_duty` in one transaction, says "STOOD DOWN" and "BACK ON DUTY" in its log, and sends one phone alert that it had been off the list.
- **The site and `tao-operator status`** show "Stood down" for such a keeper.
- **Claude's calls, flagged:**
  - **The floor: nobody is stood down if that would leave fewer than 3 on the duty list.** Not asked for, and it matters. Without it, standing down the absent hands the whole duty to whoever is left: with four founding keepers and three of them off, the fourth alone would confirm every fact and could pause the protocol by itself. With the floor, the absent stay on the list, votes don't reach 2/3, and the protocol waits - which is 30A. It follows 13G (with fewer than 3, a 2/3 vote is one operator's say).
  - *Even above the floor, standing down shifts weight to those who remain.* With 7 on the list and 4 stood down, the 3 left are the duty, and 2 of them confirm a fact. That is the price of not stalling whenever a few machines are off; the floor is where it stops.
  - *8 periods on every build* (a day in production, 2.4 hours at 10x, 64 seconds on the test build): periods, like the uptime rule.
  - *Returning needs no uptime.* One heartbeat and it is back; its 7-day uptime still decides its pay, as before.
- **Tests:**
  - *Rust (`tao-keeper`, 11 passing):* stood down only once the 8th missed period has ended; a stood-down keeper is neither on the list nor still seasoning.
  - *On a local chain:* with 3 on the duty list, standing a keeper down is refused (`TooFewOnDuty`); a keeper not on the list can't be stood down (`NotOnDutyList`); one that heartbeated is refused (`NotAbsent`) until 8 whole periods have passed, and then anyone stands it down; it stays active with its stake, off the list and out of the seasoned count, and the keeper moved into its place knows its new place; it can't be stood down twice, seasoned again (`AlreadySeasoned`), or brought back without a heartbeat in the period under way (`NoHeartbeatThisPeriod`); one heartbeat and it is back, the same registration, and can't be brought back twice (`NotStoodDown`).
  - *The main end-to-end check* stops keeper-1 for about two windows (15 periods): exactly one other keeper must stand it down, and after the restart keeper-1 must say so, put itself back, and end the run on the list with every other keeper.
- **Deliberately broken versions,** each caught: no floor ("expected TooFewOnDuty, but the transaction succeeded"); a keeper stood down without having been absent ("expected NotAbsent, but the transaction succeeded"); a keeper brought back with no heartbeat ("expected NoHeartbeatThisPeriod, but the transaction succeeded").
- **Results in the sandbox:** anchor suite **197 passing**, twice (196 + the standing-down test). `tao-keeper`'s Rust unit tests 11 passing. The main end-to-end check PASS twice on the final code: both times keeper-1 was stood down by keeper-7 while it was off, put itself back on the list with its first heartbeat after the restart, and sent its one alert. Operator, Genesis and simulator checks PASS once each. The daemons and the app type-check.
- **Fixed before delivery:**
  - *The main check's first run failed on a rule of its own,* not on the protocol: it allows no alerts but proposals and accusations, and keeper-1's new "back on duty" alert is a third kind. The check now expects exactly that one, from keeper-1.
  - *A fault in the seasoning patch's tests (already pushed), found while breaking things on purpose:* if a test failed while test keepers were still heartbeating in the background, the test run printed its failures and then never ended. Those heartbeats no longer hold the run open.
- **Honest limits:**
  - **A real day of absence was not waited out:** 64 seconds on the test build, and arithmetic at production values.
  - **The floor is tested where the list holds exactly 3,** in the first minutes of the test chain. Above the floor, the shift of weight to the keepers that remain (Claude's second call above) is by design and not something a test can pass or fail.
  - **Reading every keeper once a period costs each keeper's node one larger lookup per 3 hours.** Not measured against a node provider's limits.
  - **Not rerun for this piece:** the watcher, Eternal Journey, stress and stall checks.

**Stake follows responsibility (2026-10-11; dev: "all recommended").** 28D, as built:

- **31A. The whole formula is turned around, not only the range:** keepers 1-5 SOL at 0.10% of protocol assets, indexers 0.5-2.5 SOL at 0.05%; governance's limits on the two rates swap with them (keepers 0-0.20%, indexers 0-0.10%: still zero to double the launch rate, decision VVV).
- **31B. A keeper's floor is 1 SOL from launch** (about $200 at SOL $200): still a stake and not a barrier, and the amount 28C will put at risk for a false fact.

**Implemented (28D, 31A, 31B; 2026-10-11).**

- **Constants only; no instruction or record changed.** `tao-keeper` (floor, cap), `tao-indexer` (floor, cap), `tao-treasury` `stake.rs` (launch rates and the governed limits), `tao-governance` `rules.rs` (the same limits, checked there too).
- With SOL at $200, a keeper's requirement now leaves its floor at $200,000 of protocol assets and reaches its cap at $1,000,000 - the same asset levels as before, twice the SOL. An indexer's: the same levels, half the SOL it was.
- **The site** reads the requirement from the chain; its two fixed ranges and the governance page's limits are changed. `tao-operator` and the site's quote for joining read the requirement from the chain and needed nothing.
- **Docs:** User Guide, Tokenomics (table, examples, constants), Technical Architecture, Whitepaper, threat model, READMEs, and §1.9's table above (with the old values kept beside the new).
- **Tests:** the Rust unit tests state the new floors, caps, rates and limits and that each of a keeper's is twice an indexer's; on a local chain every keeper registers with 1 SOL and every indexer with 0.5, a registration one hundredth of a SOL short of either floor is refused, the daily refresh puts both at their floors on a small protocol and at 5 and 2.5 SOL after $10M lands in the reserve, a keeper at 1 SOL is then marked short and cleared by adding 4, a slashed keeper's whole 1 SOL goes to the protocol's liquidity, and a proposal for a keeper rate of 0.21% is refused where 0.08% passes.
- **Results in the sandbox:** anchor suite **197 passing**, twice. Rust unit tests: `tao-treasury` 36 (one new: each of a keeper's floor, cap and rate is twice an indexer's, and each rate is governable from zero to double), `tao-keeper` 11, `tao-indexer` 6, `tao-governance` 16. Operator, Genesis and simulator end-to-end checks PASS once each; the main check PASS once on the final code. The daemons and the app type-check.
- **Fixed before delivery:** the main check's first run failed on a number of its own - after the lying indexer is slashed it expected 1 SOL left staked in the indexer registry, the honest indexer's old floor; it is 0.5 now.
- **Not broken on purpose this time:** the change is numbers only, and the tests state each number outright (a floor of 1 SOL where the code says 0.5 fails the registration, refresh and slashing checks by itself).
- **Honest limits:**
  - **Nothing here makes a keeper's stake matter more than before.** Until 28C is built a false fact still costs a keeper nothing; 28D only sets the amount that will be at risk.
  - **A keeper now puts up twice the SOL to join** (1 SOL plus about 1.05 SOL of working and running money on the practice chain, as the site quotes).
  - **Not rerun for this piece:** the watcher, Eternal Journey, stress and stall checks.
- **The tower:** a change of programs needs a fresh chain, and `setup-chain.sh` stops the simulated users without starting them again - which is why the two patches before this one left the simulation with no users (Claude gave `update.sh` and `setup-chain.sh` as the tower step). The step for a run with users is `sim-start.sh <scenario>`, which updates, starts the fresh chain and then starts the users.

**Why a keeper's signing key runs down (2026-10-11; found reading the pay code after the dev saw it on the tower).** Nothing is miscalculated; three things in the design add up to it:

- **Pay never returns to the signing key.** Fees leave the signing key; the daily pay, fee refund included, goes to the owner's wallet as wrapped SOL and USDC (decision JJJJJ). The signing key's balance can only fall.
- **Income and cost follow different things.** Keepers earn 16% of the fees on protocol-owned liquidity - swap volume. Their cost follows the number of mining transactions: about 2 keeper transactions (0.00001 SOL) per confirmed fact, which about 0.02 SOL of swaps through the protocol's liquidity pays for. Simulated users make many mining attempts for each swap.
- **The refund has two holes.** It is capped at half of the day's keeper SOL (17D), so a thin day refunds a fraction. And only `tao-mining`'s work is counted (17A) plus heartbeats: the treasury, pool and governance chores - the price log (576 transactions a day in production), fee collection, pairing, the USDC conversion, the roll call and pay runs, proposals - are paid for by whichever keeper's turn it is and never refunded. Seasoning and standing-down chores (this week's) are uncounted too.
- Record deposits are not part of it: they return to the key that paid them.
- **Open, for the dev (32A-32D):** see the next piece.

**The keepers' costs, decided (2026-10-11; dev: "go with recommended but defer on 32D").**

- **32A. The fee refund goes to the signing key,** as plain SOL; the profit share still goes to the owner's wallet. *Built 2026-10-11, below.*
- **32B. Every chore is counted for the refund,** not only `tao-mining`'s work: the treasury, pool and governance chores, and seasoning and standing down. *Built 2026-10-11, below.*
- **32C. Refunds come first, up to all of a day's keeper SOL** (17D's cap of half is lifted). *Built 2026-10-11, below.*
- **32D. Where the money comes from when swap volume is thin: deferred.**

**Correction (2026-10-11): the larger cost is the window record, not transaction fees.** Claude wrote above that record deposits "are not part of it". That is wrong for one record. The dev's readout of a 47-window run showed it:

- Each keeper's signing key held about 0.92 SOL after 51 minutes. Funded as the site quotes, a keeper has 1.05 SOL left once it has staked, so each was down about 0.13 SOL (the starting balance is assumed, not read). Each had landed about 1,180 transactions: about 0.006 SOL of fees. Fees explain a twentieth of it.
- **`open_window` creates the window's record and the keeper that opens it pays its deposit: 0.00733584 SOL** (926 bytes). Nothing reimburses it - the deposit float covers facts and payout records only - and a window's record is never closed, so the deposit never comes back.
- 48 windows opened: 0.352 SOL, or 0.117 SOL from each of three keepers. That is the readout's number.
- **In production:** 5,288 windows in Genesis is 38.8 SOL of deposits paid by keepers and never returned; the Eternal Journey adds 21.4 SOL a year, for ever. Against that, the fee refund is small change: the site's own figure for a keeper's fees is 0.0009 SOL a day at this size.
- Two thirds of the record is the two lists of up to 11 keepers on duty (704 of 926 bytes).
- **Open, for the dev (33A-33C):** who pays for a window's record, whether it is closed once it is long settled, and whether it should be smaller. *Decided and built the same day - see "The window's record" below.*

**Where every ZIRAN is (2026-10-11).** The dev: 700,000+ ZIRAN minted with almost nobody mining, and the liquidity page shows about 60% of it.

- **Nothing is missing; two places weren't shown.** A window nobody mines in still mints its whole reward (18,910.74 ZIRAN), and all of it is the protocol's. 60% is paired into ZIRAN/SOL and 40% is meant for ZIRAN/USDC (decision in §1.14). So the ZIRAN/SOL pool alone holding about 60% is the design, and the other pool holds most of the rest.
- At the readout: 888,804.841 minted = ZIRAN/SOL 508,150.469 + ZIRAN/USDC 316,074.038 + the waiting room 18,910.743 (window 46, not yet paired) + the two wallets about 28,083 + **about 17,587 queued for the ZIRAN/USDC pool** (by subtraction; not read from the chain).
- **The queue was on no page and in no readout.** Once the ZIRAN/USDC pool is open, the protocol's 40% goes into it only after a new conversion of SOL to USDC (`pair_usdc_liquidity` requires one), and SOL only arrives with a blessing or an acceleration. With nobody blessing, the 40% of every window waits in the queue. The ZIRAN/SOL side has no such wait: ZIRAN arriving alone is put in whole (decision HH).
- **Built:** the Results page's "Pools & treasury" card and the readout's money section now end with "Where every ZIRAN is" - each pool, the waiting room, the queue for the USDC pool, the operator pools and burn vault when they hold any, and wallets (the rest) - with each line's share, adding up to the supply. The site's state carries it as `supply.where`.
- **Also fixed in the readout:** "keepers on duty 7" was the number drawn per window, not the number on duty (3 in that run).
- **Tests:** a unit test with the readout's own numbers (the lines add up to the supply exactly; more held than exists shows as a negative, not as zero); the main end-to-end check requires the lines to add up to the supply on a live chain, with wallets holding something.
- **Results in the sandbox:** anchor suite **199 passing** (197 + the 2 new unit tests), once. Main end-to-end check PASS once: on its chain the lines came to ZIRAN/SOL 16,682.93, ZIRAN/USDC 11,346.44, waiting 0.00006, queued 0.00009, wallets 85,435.07, adding up to the supply. Simulator check PASS once. The daemons and the app type-check. No program changed, so no fresh chain is needed. *One run each, not several: the change only reads and displays.*
- **Honest limits:**
  - *The pools' lines are their books,* not their vaults. If a vault holds more than its book (the watcher only requires it never holds less), the difference shows under wallets.
  - *"In wallets" is whatever is left,* not a count of wallets. Counting every holder would cost a large lookup on a real network.
- **Claude's question, decided 2026-10-11 as 34A (leave it for now): should the 40% wait at all?** In a quiet stretch it piles up, then lands in the ZIRAN/USDC pool in one piece when the next blessing arrives. The alternative is to put it in alone, as ZIRAN/SOL does. Left for the dev (34A).

**The window's record (2026-10-11; dev: "all recommended").**

- **33A. The deposit float pays for a window's record,** as it does for facts and payout records. Keepers front nothing. Not taken: keepers pay and are refunded daily (that depends on fee income that may not be there).
- **33B. A window's record is closed 56 windows (7 days) after it settles, and its deposit returned.** Otherwise the float drains where the keepers did. The chain then no longer holds an old window's details; the site keeps its own history of each one.
- **33C. The record is not made smaller for now** (two thirds of it is the two lists of keepers on duty): with 33A and 33B the deposit comes back anyway.
- **34A. The ZIRAN/USDC pool's 40% goes on waiting for USDC,** for now: it is on the page since the last patch, and changing it is better judged with the simulator's arbitrage running.

**Implemented (33A, 33B; 2026-10-11).**

- **`open_window`:** the keeper that opens the window still puts the deposit up (0.0075864 SOL: the record is 962 bytes with its two new fields); the float gives exactly that back in the same transaction and is written into the record as its payer. If the float can't cover it and keep its reserve - before the first pairing it is empty by design - the keeper stays the payer, and the shortfall is counted as for any record.
- **The record gains two fields:** `rent_payer`, and `facts_open` - how many of its fact records are still open (a vote that creates a fact adds one; `close_facts` takes them off).
- **`retire_window` (new; anyone):** closes the record and sends its whole balance to the payer it names, and to nobody else. Allowed when 56 newer windows have opened (`WINDOW_RETENTION_WINDOWS`, windows not time, on every build), the window is settled, and `facts_open` is 0. Counted as a keeper's work when a keeper does it.
- **Why 56 is safe:** opening a window reads only the window before it; an accusation the last two; closing a fact needs its window, which is what `facts_open` guards.
- **The keeper's software:** passes the float's accounts when it opens a window; a new step each round retires the oldest windows that are ready, at most four a round, in turn like the other chores, and remembers how far it has got. A window that isn't ready holds the queue.
- **The watcher:** a window with no record that 56 newer windows have opened after is taken as retired, not as a gap. A gap among the recent ones is still a violation on a production build.
- **Claude's calls, flagged:**
  - *"56 windows after it settles" is built as "56 newer windows have opened".* The same thing while windows run; during a long pause nothing is retired, because no new windows open.
  - *When the float is empty, keepers front the deposits again - but now they come back.* With no blessings arriving the float isn't topped up (it only ever takes from SOL about to be paired). In the dev's 47-window run it held 0.11 SOL: about 14 windows' records. After that the keepers pay, and get each deposit back when that window is retired. What a keeper has out at any time is bounded: at most 57 windows' deposits between all of them (0.43 SOL), not growing for ever.
  - *The "deposit float short" alert will fire in a long quiet stretch,* once per window record it couldn't cover. It is true, and it is the signal that no SOL is coming in.
  - *After a restart a keeper's watcher can't re-check windows already retired.* They were checked while they stood by the keepers running then; the running total minted is still checked on every pass.
  - *The site's history of a retired window lives only in the site's own database.* If that database is lost, an old window's tallies can't be read back from a record; they would have to be rebuilt from the chain's transactions, which isn't built.
- **A program change:** the window's record changed size, so this goes onto a fresh chain.
- **Tests:**
  - *Rust (`tao-mining`, 52 passing):* a window is old enough only once 56 newer ones have opened.
  - *On a local chain:* each window opened in the mining tests is checked for who paid: the float when it could cover the deposit and keep its reserve - its balance down by exactly the deposit, its book up by the same - and otherwise the opener, with the float untouched; window 2's is paid by the float; window 0 can't be retired while it is recent (`WindowTooRecent`); a window's count of open facts goes down by one when a fact is closed. After the fast-forward past window 5,287: the newest window can't be retired; a window with facts still open can't (`FactsStillOpen`), and its count equals the fact records found on the chain; with its facts closed it can; a stranger's address as the payer is refused (`ConstraintAddress`); each of windows 0-3 is retired to its own payer - the float gets the whole deposit back, to the lamport - and can't be retired twice.
  - *The Eternal Journey end-to-end check:* after its jumps, a keeper must have retired window 0 within a minute, the newest window's record must stand, and no keeper's watcher may raise an alarm.
- **Deliberately broken versions,** each caught: retiring at any age (the mining test's first check fails: it expects `WindowTooRecent`); retiring with facts still open ("expected FactsStillOpen, but the transaction succeeded" - 1 test fails, 199 pass); a deposit payable to any address ("expected ConstraintAddress, but the transaction succeeded" - 1 fails, 199 pass); a float that never pays for a window ("window 2: the float could cover its record and should be its payer").
- **Results in the sandbox:** anchor suite **200 passing**, twice (199 + the retiring test). `tao-mining`'s Rust unit tests 52 passing. End-to-end checks: Eternal Journey PASS (the keepers retired window 0 themselves; no watcher alarm); main PASS on the final code, its float balancing to the lamport with 4 window records among what it holds (0.57281328 SOL + 0.0303456 SOL in records = 0.60315888 SOL put in); operator, Genesis and watcher PASS once each; simulator PASS 1 of 2. The daemons type-check.
- **Fixed before delivery:**
  - *The checks' own account of the float* counted facts and payout records but not the windows it now pays for, so it came out exactly four window deposits short. It counts all three kinds now, and balances.
  - *An old test blessed into window 3* to show nothing starts after a wind-down; the new test had just retired window 3. It uses the newest window now.
- **Honest limits:**
  - **The simulator check failed once of two runs,** on its check 5: in one window 3 of 121 transactions were reported, got one vote, and weren't confirmed. Its float balanced in both runs. That is the kind of miss the sandbox has shown before (27A); Claude sees nothing in this change that would cause it, but didn't prove that.
  - **The simulator check counted about 510-520 records the float couldn't cover,** in both runs. No run without this change was made to compare, so how many of those are new isn't known. By arithmetic the windows' own records are a small part: 8 windows are 0.06 SOL of deposits against 2.1 SOL paid out for records in the run.
  - **56 real windows were never run:** retiring is tested by the test-only fast-forward and by arithmetic.
  - **"Not settled" was not shown refusing a retirement on a chain** (the fast-forward needs every window settled first); the rule is three lines, read and unit-level only.
  - **Not rerun for this piece:** the stress and stall checks.

**The keepers' fee refund, how it is built: decided (2026-10-11; dev: "with decisions 35A&B: all recommended").**

- **35A. The refund is unwrapped inside the payout,** so plain SOL arrives at the signing key. Not taken: sending wrapped SOL to the signing key (the key pays fees in plain SOL; someone would have to unwrap it by hand).
- **35B. The treasury keeps its own tally of each keeper's chores,** and the payout adds it to `tao-mining`'s. Not taken: every program reporting into `tao-mining`'s one record (four programs changed, and `tao-mining` is the fullest already).

**Implemented (32A-32C, 35A, 35B; 2026-10-11).**

- **32C, refunds first, up to all of the day's SOL:** `REFUND_CAP_PCT` is 100 (was 50). On a day that can't cover every fee, each keeper gets the same fraction of what it is owed and nothing is left to share by periods present.
- **32A/35A, to the signing key as plain SOL (`pay_operator`):** a keeper's SOL for the day is now two parts. The fee refund leaves the keepers' pool as wrapped SOL into an account that exists only inside that one instruction (`[b"unwrap", payout entry]`), which is closed at once - that is what turns wrapped SOL into plain SOL - and the same amount goes on to the keeper's signing key, pinned to the payout entry. Whoever runs the payout lends that account's deposit and has it back before the instruction ends. The share of what is left, and the USDC, go to the owner's wallet as before.
- **32B/35B, every chore counts:**
  - *A second record per keeper,* `ChoreTally` at `[b"chores", keeper]` in `tao-treasury`: the count for the payout day under way and the day before, the same shape as `tao-mining`'s. `open_chore_tally` (an active keeper only; it pays the deposit), `close_chore_tally` (only once it is no longer an active keeper; the deposit returns to its signing key).
  - *`count_chore`:* the keeper adds this one instruction to a transaction that does a chore. The program reads the transaction's own list of instructions and counts **one** for the transaction - only if at least one chore from the list is in it, and only if it is the only count in it. One fee, one count.
  - *The list* (`chore_kind`): `tao-treasury` - pairing into both pools, the USDC conversion, a price reading, opening a payout day, the roll call, paying an operator, closing the day, the daily stake refresh, routing and the chapter burn; `tao-amm` - collecting the protocol's fees; `tao-governance` - finalizing a proposal, executing one, closing a vote receipt; `tao-keeper` - seasoning, standing a keeper down, returning one to duty. Every one of these fails when it has nothing to do, and a failed transaction counts nothing.
  - *Not on the list:* `tao-mining`'s work (it counts its own) and heartbeats (counted by presence), so nothing is counted twice; marking operators below their stake (`check_stake` succeeds whether or not it changed anything, so it could be repeated for nothing); the two once-only Eternal Journey set-up steps.
  - *The roll call* reads both tallies: counted transactions = `tao-mining`'s tally + the chore tally + one per period present.
  - *Who is paid for a count is not decided at the count.* Anyone with a tally can count; only an active, seasoned keeper gets onto the day's roll, and a tally can only be opened by an active keeper.
- **The keeper's software:** opens its chore tally beside its work record, and closes both once it has left. Where every transaction it sends passes (`send.ts`), a chore transaction gets the count added automatically - so no chore can be forgotten, and a new chore only needs adding to one list. If the count would make a transaction too big to send, it goes uncounted rather than not at all. The operator kit's `status` adds the two tallies together and says the refund is paid to the signing key; removing an operator closes both records.
- **`tao-governance`** is known to the treasury only by its address and three instruction tags, written into the treasury (governance depends on the treasury, not the other way round). A `tao-governance` unit test holds them to the real ones.
- **Claude's calls, flagged:**
  - *A count needs no proof that the keeper itself signed the chore instruction,* only that it signed the transaction. Both are true of every transaction a keeper's software sends.
  - *At 5,000 lamports a count gives back exactly what the transaction cost,* so padding out counts gains nothing - but it can take from the other keepers on a thin day, when refunds are shared out by counts. A price reading while a pool is still closed succeeds without doing anything and is on the list (it is real work from the pool's opening on). **If governance ever raises the refund above the real fee, counting cheap chores would pay;** that setting's upper limit (50,000) is ten times the fee. Worth a look when 28C's punishments are designed.
  - *The refund still comes only from the keepers' share of the pools' fees (32D is deferred).* When that is thin, refunds are a fraction; when it is nothing, they are nothing.
  - *The owner no longer has to top the signing key up for fees* as long as fee income covers them; deposits it fronts while the float is short still come back only when those records close.
- **A program change** (`tao-treasury`: two new records' worth of instructions, and `pay_operator` and `roll_call` take new accounts): this goes onto a fresh chain.
- **Tests:**
  - *Rust (`tao-treasury`, 37 passing):* a day that can afford the refunds pays them in full and shares the rest; a thin day (1,000,000 set aside, 1,500,000 owed) gives everything to refunds, two thirds of each keeper's fees, nothing shared; a count stands only once and only beside a chore. *(`tao-governance`, 17 passing):* its three steps carry the tags the treasury knows them by.
  - *On a local chain (the payouts test):* a wallet that isn't a keeper can't open a tally; a count alone is refused (`NoChoreToCount`), so is a count beside a heartbeat, so are two counts in one transaction (`ChoreCountedTwice`); keeper A seasons itself and counts it - its tally reads 1 for the day; the same chore again fails (`AlreadySeasoned`) and the tally still reads 1; A can't close its tally while it is a keeper (`StillAKeeper`). At the roll call A's counted transactions are 9 (8 heartbeats and the chore), B's 5, C's 8. At the payout **A's signing key rises by exactly 45,000 lamports and B's by 25,000, in plain SOL**; C, inactive by then, gets nothing; the owners' wallets get exactly their shares of what is left; the pass-through accounts are gone; the wallet that ran the payouts is out only its fees and the new token accounts; the pool is down by exactly the total.
  - *The main end-to-end check* (the real keeper software): every keeper opened its chore tally; each keeper's place on a payout roll equals its two tallies plus its heartbeats, in all 11 places seen; chores were counted for every keeper (up to 16 in a day).
- **Deliberately broken versions,** each run against the whole suite: a count that stands with no chore beside it ("expected NoChoreToCount, but the transaction succeeded" - 2 tests fail, 198 pass); a roll call that ignores the chore tally (A's counted transactions come out 8, not 9 - 1 fails, 199 pass); a refund sent to the owner's wallet with the rest (A's owner gets 907,492 lamports where 862,492 was its share - 1 fails, 199 pass). The cap put back to half is caught by the Rust test.
- **Results in the sandbox:** anchor suite **200 passing**, twice. Rust unit tests: `tao-treasury` 37, `tao-governance` 17. End-to-end checks, once each, all PASS: main, operator (joining, leaving and removal with both records closed and every lamport accounted for), Genesis, Eternal Journey, simulator (its float balanced; 502 records the float couldn't cover, against 510-520 before this change). The daemons and the site type-check.
- **Fixed before delivery:**
  - *Claude's own new test* compared the test wallet's balance to the lamport. That wallet holds so much SOL that JavaScript can only read its balance to the nearest 64 lamports, so the check was out by 40 in one run and 24 in another. It allows 200 now, against refunds of 70,000; the signing keys' and pools' balances are still checked exactly.
  - *A test that pins the treasury's full list of instructions* (so nothing that moves money is added unnoticed) now names the three new ones.
- **Honest limits:**
  - **A thin day was not produced on a chain,** only in the Rust test: in the chain test the day's SOL (2,374,043 lamports) covered the 110,000 owed twenty times over.
  - **Whether refunds now keep a signing key level was not measured.** That needs the dev's speed run on the tower: the readout's signing-key balances, before and after a stretch with trading.
  - **Governance and Eternal Journey chores were counted only by the list** - the end-to-end checks ran them with the count attached and passed, but no check reads off that those particular transactions raised a tally.
  - **Not rerun for this piece:** the stress, stall and watcher checks.

**False facts: how they are punished, decided (2026-10-11; dev: "ok, go with them" - the lean version).** Claude first proposed a fuller design: every window's rewards waiting one window for challenges, a false fact struck out, every keeper re-checking every confirmed fact, and an outside "sentinel". The dev: off-duty keepers confirming transactions would bring back the bleed, from fees and from node lookups; "the more we try to protect, the more it costs and more parts that could break". The rule the lean version follows: **a protection must cost nothing while nothing is wrong.**

- **36A. Anyone may challenge a confirmed fact,** with a bond. Not taken: seasoned keepers only.
- **36B. The bond is 0.05 SOL:** returned if the challenge is upheld, forfeit to the treasury's pending SOL if it isn't. Not taken: 0.5 SOL.
- **36C. Nothing waits.** Windows settle and pay exactly as before. Not taken: every window's rewards waiting one window (or a day) for challenges.
- **36D. The jury is the whole duty list** - every seasoned keeper - not only the 7 drawn. Not taken: a second random draw of 15.
- **36E. Two thirds of the jury slashes; nothing is undone.** The false fact stays counted and its reward stays paid; the keepers who vouched pay with their stakes. Not taken: a lower bar (more than half) that strikes the fact out.
- **36F. The punishment is the whole stake, and barred for good,** as for double-reporting. Not taken: three strikes, as for indexers.
- **36G. No reward for the challenger;** the bond comes back (as decided for double-reporting on 2026-09-22). Flagged by Claude as a judgment call: a bounty would draw more outside watchers, and can be added later.
- **36H. 30A stays as it is** (nothing fills in for missing seasoned keepers) until this has run on the tower.
- **36I. Only those who already hold the data check:** the honest keepers drawn for the window (they looked the transaction up to decide their own vote) and the indexers (a confirmed fact none of them reported stands out against records they keep). Keepers that weren't drawn check nothing. Not taken: every keeper looking up every confirmed fact; random sampling.
- **Considered and dropped, the dev's idea of a keeper run by the protocol with the final say.** A program on the chain can't look a transaction up, so such a keeper is a server with a key that somebody runs; open code doesn't show what a given server runs; and whoever took that one machine would decide which facts are true. The dev: "Fair points... Completely didn't think about those not running on the chain."
- **A sentinel** (an outside watcher that can challenge and decide nothing) **is not built and not required.** The dev: nobody will pay out of pocket for that role and the protocol has no mechanism to pay it. 36A is all one would need if anyone ever wants to run one.
- **Claude's correction, recorded:** Claude said every honest keeper's software "already compares confirmed facts with the chain". It doesn't: only the keepers drawn for a window look at a fact, before they vote, and the watcher checks accounting, not facts.

**Implemented, piece 1 of 2: the programs (2026-10-11).** `tao-mining` only (`instructions/fact_challenge.rs`); `tao-keeper`'s existing `slash` does the punishing.

- **`challenge_fact` (anyone):** opens a `Challenge` record at `[b"challenge", fact record]` - one per fact - holding what the fact said, the keepers who vouched for it, and the bond. Only a confirmed fact can be challenged.
- **`vote_challenge`:** a seasoned keeper that didn't vouch for the fact says it is false. A small receipt record, `[b"jury_vote", challenge, keeper]`, is what stops a second vote (the duty list can hold 1,000 keepers - too many to list inside the challenge). Counted as the keeper's work for its fee refund. The vote that reaches 2/3 returns the bond.
- **`slash_false_voucher` (anyone, once upheld):** one keeper that vouched, a call. Its whole stake goes to the treasury's pending SOL and it is barred. A keeper that is already gone or already slashed is marked as dealt with.
- **`close_challenge` (anyone):** when it is upheld and every keeper that vouched has been dealt with, or when it has lapsed - not upheld within the window it was opened in and the two after, as for an accusation against an indexer - and then the bond goes to pending SOL. The record's deposit returns to the challenger either way.
- **`close_jury_vote`:** a juror takes its receipt's deposit back once the challenge is finished.
- **`close_facts` waits:** a window's fact records can't be closed until one window's length after the window's scheduled end (3 hours; `FACT_CHALLENGE_SECS`). Without that, the keepers who vouched could close the record - the evidence - seconds after the window settles. The keeper's software waits that long before trying, and reads nothing for that window while it waits.
- **Claude's calls, flagged:**
  - **The keepers who vouched are not on the jury, and a jury is never fewer than 3.** If the vouchers counted, five of seven could never be found false by the other two. If one or two keepers could be a jury, they could take honest keepers' stakes. So with fewer than 3 seasoned keepers besides the vouchers a challenge is refused (no bond taken) - **with the three founding keepers, and at any time the duty list is not at least 3 larger than a fact's vouchers, nothing can be challenged.** With 7 drawn and 5 vouching that means 8 seasoned keepers.
  - **This is the one cost that is not zero while nothing is wrong:** fact records stand one window longer, so their deposits are out one window longer. The float pays most of them; when it is short, keepers front them for that much longer. It costs no fees and no lookups.
  - **Only a confirmed fact can be challenged,** not a record that some keepers voted for and that never reached 2/3. Otherwise an accomplice could challenge a false record while only one keeper had vouched, using up the one challenge and shielding the keepers who vouch after. The price: a keeper whose false vote didn't carry is not punished.
  - **The jury is counted when the challenge opens** (the seasoned keepers then, less the vouchers); a keeper that finishes seasoning afterwards may vote.
  - **Votes are only ever "false".** There is nothing to vote for a true fact: an unanswered challenge lapses and costs the challenger its bond.
  - **A keeper that vouched can leave before it is slashed only if it has already withdrawn:** unstaking takes 7 days, a challenge is decided within three windows, and `slash` takes an unstaking keeper's stake too.
  - **36F's promise is moved to piece 2:** Claude said it would check that a keeper only vouches for finalized transactions. It doesn't: `verify` reads at "confirmed". Changing that touches how a keeper treats a transaction it can't see yet (today: rejected for good, and held against the indexer), so it is built and tested with the software, not slipped in here. **Until then an honest keeper could in principle vouch for a transaction that a rare chain rollback then drops.**
- **Not built yet (piece 2):** nothing raises or judges a challenge by itself. The keepers' and indexers' software has to notice a false fact (36I), challenge it, vote as jurors, slash and close. Until then the instructions are there for anyone to call by hand.
- **A program change** (`tao-mining`): this goes onto a fresh chain.
- **Tests:**
  - *Rust (`tao-mining`, 55 passing):* a fact's record stands for one window's length after its window; the jury is the duty list less the vouchers, never fewer than 3, and 2/3 of it decides; a challenge lapses two windows after it was opened and closes only when every voucher is dealt with.
  - *On a local chain (new test in the mining tests):* five of window 2's keepers vouch for two transactions that never happened. A fact with one vote can't be challenged (`FactNotConfirmed`). With six seasoned keepers a challenge is refused and no bond taken (`TooFewToJudge`). Three more keepers season: an outside wallet challenges, and exactly the record's deposit and 0.05 SOL leave it; the jury is 4. A keeper that vouched can't judge (`VouchedForIt`), nor one still seasoning (`KeeperNotSeasoned`), nor a stranger; nobody can be slashed and nothing closed before it is upheld. Two votes of four don't decide; a juror can't vote twice; the third vote upholds it and the bond is back with the challenger to the lamport. A keeper that didn't vouch can't be slashed (`DidNotVouch`); one that did loses its 1.0 SOL to pending SOL, is off the duty list and barred, and can't be slashed twice (`AlreadyHandled`). The challenge can't be closed while other vouchers are left (`VouchersNotHandled`). The fact is still confirmed. A juror takes its receipt's deposit back.
  - *Later in the suite:* window 2 now has a participant (the wallet the false facts were made up for) and settles like any window with attempts - nothing was undone. The second challenge, never voted on, has lapsed: anyone closes it, 0.05 SOL arrives in pending SOL, and the challenger has only the record's deposit back.
  - *Closing facts:* a settled window's facts are refused closing while they can still be challenged (`FactsTooRecent`), then close.
- **Deliberately broken versions,** each run against the whole suite: a keeper that vouched allowed to judge its own fact ("expected VouchedForIt, but the transaction succeeded"); a keeper slashable before the challenge is upheld ("expected ChallengeNotUpheld, but the transaction succeeded"); fact records closable at once ("expected FactsTooRecent, but the transaction succeeded", in the settlement test); a lapsed challenge's bond left with the challenger ("the bond went to the treasury's pending SOL": 0 arrived, not 50,000,000). In the first two the mining test stops at the check, and some later tests fail after it for that reason.
- **Results in the sandbox:** anchor suite **201 passing**, three times (200 + the false-facts test; one run before the test build's challenge period was lengthened from 20 to 45 seconds, see below). Rust unit tests: `tao-mining` 55. End-to-end checks, once each, all PASS: main, operator, Genesis, Eternal Journey, simulator (its float balanced; 490 records the float couldn't cover, against 490-520 in the runs before this change). The daemons type-check.
- **Fixed before delivery:** *the refusal to close facts early was never actually exercised* on the first run: with 20 seconds on the test build, every window had been settled for longer than that by the time the tests tried. The test build's period is 45 seconds now, the refusal was seen for windows 0 and 1 in every later run, and the test now fails if it isn't seen at all.
- **Honest limits:**
  - **Only one of the five keepers that vouched is slashed in the test** (the later tests need the other four), so a challenge closing after every voucher is dealt with is covered by the Rust test, not on a chain. Piece 2's end-to-end check, with keepers that really lie, is where the whole path runs.
  - **It deters; it doesn't prevent.** A group holding five of seven seats can still collect a window or two of false rewards before it is barred, at the cost of 5-25 SOL of stake.
  - **If every drawn keeper and every indexer is in on it, nobody notices** (36I).
  - **Not rerun for this piece:** the stress, stall and watcher checks.

**False facts, piece 2 - the software: decided (2026-10-12; dev: "all recommended").** First, Claude's correction: the honest keepers drawn for a window do **not** already know a false fact. They look only at transactions an indexer reported to them, and a liar can create a fact record with no indexer behind it. What they can do at no cost: compare the window's count of confirmed facts, from the window record they read anyway, with the facts they checked themselves.

- **37A. Any keeper or indexer whose own check finds a false fact challenges it;** the first one wins, a second is refused at no cost. Not taken: only the keeper settling the window.
- **37B. The bond comes from the operator's signing key;** if it holds too little, its owner is told instead. Not taken: always leave it to the owner by hand.
- **37C. The protocol's settings record counts open challenges,** so keepers learn of one from a record they read every round anyway - nothing is looked for while there are none. A small program change, on the same fresh chain as piece 1. Not taken: each keeper searching once a window.
- **37D. A juror votes only on its own lookup** of the one transaction - never on anyone's say-so.
- **37E. A challenge of a true fact gets no vote;** it lapses, the challenger's bond goes to the treasury, and each keeper that could judge it tells its owner once. Not taken: the same without the alert.
- **37F. The challenger slashes and closes; any keeper steps in** under the usual lead-and-back-up rule. Jurors close their own receipts.
- **37G. Only finalized transactions are vouched for** on the production and 10x builds; one not yet final is looked at again later - not rejected, and not held against the indexer. The 60-second test build stays at "confirmed": its 6-second reporting deadline is shorter than finality takes.
- **37H. Phone alerts** on raising a challenge, on one this operator raised or judged being upheld, and on a challenge of a true fact.

**Implemented, piece 2 of 2: the software (2026-10-12).**

- **`tao-mining`:** the settings record gains `open_challenges` - one more when a challenge opens, one fewer when it closes. *(A change to the settings record's size: a fresh chain, as for piece 1.)*
- **`daemons/src/challenges.ts` (new):** what both kinds of operator share. `factTruth` - does the chain hold that transaction, paid for by that wallet, in that slot, succeeded (at "finalized" where 37G says so; a transaction the node knows but hasn't finalized is "not yet", neither true nor false). `Suspicions` - a fact found false is looked at again after `recheckSecs` (a minute in production, as for indexers' reports, 15D) and only then challenged; before challenging, the signing key's balance is checked (37B). `Jury` - judge, slash, close, take back receipts.
- **The keeper (`keeper.ts`):**
  - Every fact record it checked and found true is remembered (a new local table, `checked`).
  - After the reporting deadline of a window it was on duty for, it compares the window's count of confirmed facts with what it checked. Only if the window has more does it read the window's facts; only the ones it never checked are looked up (37A). Once per window, and given up once the window's facts may be closed.
  - Each round, only if the settings record counts an open challenge, at most once per quiet interval: it reads the open challenges and does its part (37C-37F).
  - `verify` reads at the build's `vouchAt` (37G).
- **The indexer (`indexer.ts`):** once a window's reporting deadline has passed, one read of its facts; a confirmed fact it never found is looked up and challenged if false. Windows from before the indexer started aren't checked (it didn't watch them whole).
- **The new end-to-end check, `e2e-liars`** (about 9 minutes): nine keepers and an indexer run the real software. Keepers 4-9 are "in on it" (a check-only setting, `TAO_TEST_NO_CHALLENGES=1`: they neither check confirmed facts nor judge). (1) Honest windows: a wallet's real transactions are confirmed and nothing is challenged - the settings record's count stays 0 throughout. (2) An outsider challenges a true fact: no keeper votes, every honest keeper that could judge it tells its owner, it lapses, a keeper closes it, and the outsider is out exactly the bond. (3) In a window where five or more liars are on duty, five of them vouch for a transaction that never happened, and it is confirmed. (4) With nobody touching anything: it is challenged, upheld 3 of 4, all five liars are slashed (5 SOL to pending SOL), the challenge is closed, jurors' receipts are closed, the challenger and every juror tell their owners, the count is back to 0. (5) Windows go on settling with the four keepers left. Checks also: the keeper that didn't vouch isn't slashed, and the honest keepers are still active.
- **Claude's calls, flagged:**
  - **The two looks before challenging** (a minute apart in production) are Claude's, as for indexers' reports (15D): a node a moment behind isn't evidence, and a wrong challenge costs the bond.
  - **A keeper drawn mid-window sees facts the earlier keepers confirmed as strangers** (the rotation is drawn shortly after a window opens; facts confirmed before by the inherited keepers were never checked by it). It looks those up - real lookups, but few, and only in that window.
  - **A keeper whose node has pruned old transactions would find a real one "missing".** Challenges are judged within three windows of a fact, so this needs a node that keeps less than about nine hours of history; ordinary providers keep far more.
  - **Liars' daemons in the check are switched off from challenging only by a check-only setting;** a real liar would simply run modified software.
- **Results in the sandbox:** anchor suite **201 passing**, three times (the settings record's count checked in the false-facts test). Rust: `tao-mining` 55. **The new false-facts check (`e2e-liars`) PASS 5 times on the final code** (and 3 failures on the way, below); in those runs the false fact was challenged by the indexer three times and by an honest keeper on duty once or more - both ways of noticing were seen. Other end-to-end checks: main PASS 3 times of 4 (one failure, below), operator, Genesis, Eternal Journey and simulator PASS once each. **The main check run with finalized vouching** (`TAO_VOUCH_AT=finalized`, 37G): PASS, 98 of 98 expected facts confirmed. The daemons type-check.
- **Deliberately broken versions,** each run against the false-facts check: nobody's check ever finding a fact false ("nobody challenged the made-up fact", five liars not slashed, 10 failures); jurors voting whether or not the fact is false (caught by the challenge of a true fact: "only 0 of the 1 honest keepers that could judge the true fact's challenge told their owners" - with one honest juror of four, its wrong vote couldn't uphold it); the settings record never counting a challenge ("the challenge of the made-up fact was never seen upheld", five liars not slashed). *Two earlier attempts at the first two didn't compile and so proved nothing; they were redone.*
- **Fixed before delivery:**
  - *A juror whose own vote upheld a challenge never told its owner:* in the same round it found the challenge upheld and took its receipt back, and the alert went only to keepers that still held one. It now tells first.
  - *Jurors stopped looking once the challenge was closed* - the settings record's count went to 0 - with their receipts still open. A keeper now keeps looking while it holds a receipt.
  - *An indexer that raised a challenge never heard how it ended* (only keepers judge). It now follows up its own challenges and tells its owner when one is upheld or lapses (37H).
  - *The check expected every honest keeper to judge a challenged true fact,* but the ones that vouched for it don't; it now counts only those that could.
- **The main check failed once,** before any of the fixes above, on "keeper-6's watcher only checked windows up to 3" (the run's last window not yet looked at by one keeper's watcher when the check read its status). Its logs were gone before Claude could look. It passed 3 times after; it doesn't touch challenges (none is opened in it), and Claude sees nothing in this change that would slow a watcher, but this is not proven.
- **Honest limits:**
  - **The finalized path (37G) ran once, in the main check, by a check-only setting** (`TAO_VOUCH_AT=finalized`) - see the results line. The first real runs at that setting are the tower's 10x runs.
  - **Detection needs one honest operator that was there:** an honest keeper on duty for the window, or an indexer that watched it. With every drawn keeper and every indexer in on it, nobody notices (as recorded for 36I).
  - **With three founding keepers nothing can be challenged** (a jury of at least 3 besides the vouchers; recorded with piece 1).
  - **Not rerun for this piece:** the stress, stall and watcher checks.

**The overnight speed run's keeper throughput (2026-10-12; read from the tower's journal by another instance of Claude, its numbers spot-checked by this one).** Recorded for a later piece of its own, after the program review and before scale:

- **Batching works but tops out at about 4 facts a transaction:** 3.9 on average; 4 is by far the most common size (the limit when a batch carries first reports); full batches of 8 are rare. In the busiest hour three keepers cast about 17,000 fact votes in about 4,350 transactions.
- **The run was on the 60-second test build after its 17:02 restart,** so it put 180 times production's pressure on the keepers. At the same keeper speed a 3-hour window would take about 25,000 facts - roughly 5,000 users at the run's rate: far above today's needs, short of the 100,000-blessing Genesis goal.
- **Keepers race each other:** all three were on duty for every fact and worked the same backlog in the same order; in the busiest hour about 1 vote attempt in 4 was skipped because others had already confirmed everything in it. Each keeper checks its whole backlog (three lookups a fact, one at a time) before sending anything, so the list goes stale. About half the facts missed got no vote at all and half got one of the two needed.
- **The indexer has no fee refund:** indexer-1 was down to 0.0189 SOL, falling about 0.0004 SOL every 10 minutes.
- **No change** in rotation evenness, the window cycle, the deposit float catching up, or crashes.
- **To do, in this order:** (1) a timing line in the keeper's log - time verifying against time sending and confirming - before choosing among the rest; (2) split the backlog between keepers by rotation position instead of racing (Claude's addition: a missing keeper's share falls to the others after a delay, by the lead-and-back-up rule, or its facts miss the deadline); (3) check and send in small chunks; (4) run each fact's lookups at the same time; (5) batch agreeing votes apart from first reports (7-8 fit a transaction, against 4); (6) a fee refund for indexers; (7) run speed tests on the 10x build, or report per real hour of production time.

**The program review, decided (2026-10-12; dev: "All recommended").** The dev runs it in a new chat that is told not to read earlier chats, only the repository; `docs/SESSION-HANDOFF-2026-10-12-REVIEW.md` is its brief.

- **38A. Scope:** all six production programs, and a light pass over the practice exchange. Not taken: mining and treasury only.
- **38B. Independent reviewers** that haven't seen the code being written - one per program, given a checklist and no hints - and every finding verified before it is reported. Not taken: Claude reviewing its own code alone.
- **38C. The checklist:** signers; owners and account types; substituted accounts; the same account twice; addresses and their seeds; arithmetic and rounding; calls into other programs; accounts created twice, revived or closed to the wrong place; lamport and token drains; price-feed trust; who holds authority, including whether a test-only path could reach a production build; checks that read a transaction's own instruction list.
- **38D. A written review first,** `docs/PROGRAM-REVIEW.md`, every finding with severity and how sure it is, before any code changes. Not taken: fixing as it goes.
- **38E. Fixes afterwards,** grouped by program, each with a test that fails without it; anything that changes behaviour gets its own decision round first.

**The program review, done (2026-10-12).** Eight reviewers that hadn't seen the code being written, one per program (two for `tao-mining`), each with the 38C checklist and no hints; every finding then checked against the code by Claude, and the per-instruction work count shown on a local chain. The baseline suite passed first (201). The written review of 38D (`docs/PROGRAM-REVIEW.md`) was not delivered: the findings were given to the dev in the chat as a fix list - what is wrong, where, how sure, the fix - and the dev chose to work through them. Nothing found lets an outsider mint ZIRAN or empty a vault directly; the Pyth reading checks everything it should (the threat model's open question 4). The fix list, by program, most severe first ([test] shown on a local chain; [code] read through; [likely] reasoned, not shown):

- **tao-treasury:** (1) the ZIRAN/USDC opening price could be moved just before it was set (High; first called Critical by Claude, downgraded - it happens once, and only the protocol's first USDC deposit is exposed) [code]; (2) `pay_operator` didn't check the operator account it was given, so anyone could forfeit any operator's day (High) [code]; (3) SOL sent ahead to the refund's pass-through address blocked that payment and the day's close for good (High) [code]; (4) some counted chores succeeded with nothing to do (Medium) [code]; (5) no price guard just after ZIRAN/USDC opens (Medium) [likely]; (6) the stake refresh valued the protocol's LP at spot (Low) [likely].
- **tao-keeper:** (7) a keeper's record could be passed twice in one instruction, and the stale copy overwrote the real one - undoing an unstake, a stand-down or a slash (High) [code]; (8) the rotation draw reads the duty list as it stands when drawn, not when the window opened (Medium) [likely].
- **tao-mining:** (9) a wallet that hands its ZIRAN token account to another owner can't be paid, so its window never settles (High) [code]; (10) the first keeper to report a transaction fixes its details at the only address it can have (High) [code]; (11) work counted per instruction, not per transaction, against 17E (Medium) [test]; (12) pause, resume and wind-down signals outlive the keepers that sent them (Medium) [code]; (13) challenges and accusations lapse only as windows open - never during a pause or after a wind-down (Medium) [code]; (14) the jury size subtracts vouchers who have left (Low) [code]; (15) the 3-keeper floor counts active, not seasoned, keepers (Low) [code]; (16) uncounted payout records orphaned once their window is retired (Low) [code]; (17) a report can be accused again once its strike ages out (Low) [code].
- **tao-governance:** (18) one upload can be pinned by a normal and an emergency proposal at once, and the address re-filled between vote and execution (High) [code]; (19) a passed code change that can't execute blocks its lane for good (Medium) [code/likely]; (20) the one-proposal-per-setting slot can be held with junk proposals (Medium) [likely]; (21) anyone can pin someone else's upload and take its rent; the emergency lane's condition is checked only at creation (Low) [code].
- **tao-indexer:** (22) strikes counted per reported window, not per window upheld, against 15C (Medium) [code]; (23) with 22 or more founding keepers no indexer is "reached" in the countdown (11-mark cap) (Medium) [code]; (24) marks pile up across two duty groups in a period (Low) [code].
- **tao-amm:** (25) fee collection burns more protocol LP than needed (a 32-bit rounding step) (Low) [code]; (26) fee debts left on the books after the final withdrawal; dust carve-outs round to zero (Info).
- **Devnet:** (27) practice builds accepted any 6-decimal "USDC", chosen by whoever initializes first (devnet blocker) [code].

**Decisions of 2026-10-12 on the review's "second look" items (dev):**

- **D1. No wind-down in the first 12 months** - the dev's own window for stepping back from operational control. To build in the governance piece; which of the three ways in it covers (the vote, 2/3 of keepers in a pause, a 14-day pause) is that piece's first question.
- **D2. The founding keepers will be the dev's.** Whoever is registered when Genesis starts serves without seasoning (29A); accepted.
- **D3. Accepted as recorded:** the challenge jury's voters aren't fixed when it opens, and the vouchers are off the jury (36D).
- **Still open:** the emergency lane's missing voter minimum (UUUU); a guard so no devnet or mainnet build carries a timing feature (`deploy/install.sh` defaults to `test-timing` for the practice tower).

**Decisions of 2026-10-12, the treasury fixes (dev: "all recommended").**

- **39A. The ZIRAN/USDC opening is priced from ZIRAN/SOL's price log** - the average from its settled reference, the newest reading at least the lookback old (30 minutes in production) - never spot, never "since the last pairing". No such reading yet: the opening waits. ZIRAN/SOL's spot must also be within 5% of that average. Not taken: keeping "since the last pairing" with a 30-minute minimum.
- **39B. The refund's pass-through account is made even if SOL was sent to its address first;** the stray SOL goes to whoever runs the payout. Not taken: a throwaway account signed by the cranker.
- **39C. Chores that do nothing are refused, so they can't be counted:** a price reading of a pool that isn't open; a conversion of less than the whole queue and less than 0.1 SOL; Eternal Journey routing of less than one whole ZIRAN. Not taken: a daily cap on counted chores.
- **39D. ZIRAN/USDC pairings after the opening wait until its own log has a settled reading.** Not taken: leaving it.
- **39E. The stake refresh values the protocol's LP at each pool's settled average price** - the quote side as the square root of the reserves' product times the average, which a swap can't move. Not taken: spot.
- **39F. The 10x practice build accepts only the practice exchange's stand-in USDC.** Not taken: leaving it to the devnet piece.
- **No decision needed:** `pay_operator` requires the operator account to be that operator's real registration address.

**Implemented (2026-10-12): the treasury fixes (39A-39F).**

- **`tao-treasury`:** `prices.rs` gains `settled_reference` (only a reading at least the lookback old, no fallback) and `settled_average`. `pair_usdc_liquidity` takes ZIRAN/SOL's price log (a new account) and opens at its settled average x Pyth, behind the 5% guard on ZIRAN/SOL; after the opening it refuses with `NoSettledPrice` until ZIRAN/USDC's own log has a settled reading. `pay_operator` checks the operator account against `[b"operator", authority]` under the role's program (`WrongOperator`). The pass-through account is created by `create_or_adopt`: `create_account` when the address is empty, otherwise top up, allocate and assign. `observe_price` refuses a closed pool (`PoolNotOpen`); `begin_usdc_conversion` refuses less than the whole queue and less than `MIN_CONVERSION_LAMPORTS` (0.1 SOL, `ConversionTooSmall`); `route_eternal_tao` needs `MIN_ROUTE_UNITS` (1 ZIRAN). `refresh_stake_requirements` takes both pools' price logs and values the LP with `stake::lp_quote_side`. The 10x build's `initialize` requires the practice exchange's mint (`practice_usdc_mint()`).
- **`tao-amm`:** the 10x build's `create_pool` accepts only SOL and the practice exchange's mint; `Pool` derives `Default` (for a unit test).
- **`tao-practice-exchange`:** a unit test holds tao-treasury's copy of its address and mint to its own; a treasury test holds tao-amm's copy to tao-treasury's.
- **Keeper daemon:** passes the new price-log accounts; `NoSettledPrice` is a quiet "nothing to do yet"; Eternal Journey routing is tried only once a whole ZIRAN has arrived.
- **Claude's calls, flagged:**
  - *The 0.1 SOL minimum* (39C) is Claude's figure.
  - *39F covers the 10x build, not the 60-second test build.* The test suite mints its own stand-in USDC on a local validator nobody else reaches; pinning that build too would mean reworking every test that mints USDC. The devnet build must carry the same pin - recorded for the devnet piece.
  - *With no settled reading yet, the stake refresh falls back to spot* (39E) rather than refusing; the floors still hold. Keepers take a reading every 5 minutes, so in practice the average is used.
- **Tests:** 201 passing, twice (no new test cases: the new checks sit inside the existing ones). `cargo test --lib`: tao-treasury 40 (41 on the 10x build), tao-amm 16, tao-practice-exchange 6. `daemons/scripts/e2e.sh` passes (ZIRAN/USDC opened by the keepers through the new price rule).
  - *In the suite:* the opening refuses with no settled ZIRAN/SOL reading, refuses after a push on ZIRAN/SOL, and opens at the settled average x Pyth, re-derived by the test; its first pairing after waits for ZIRAN/USDC's own reading; a reading of the closed pool, a 14-lamport and a just-under-0.1-SOL conversion are refused; a wrong operator account (the system program, another keeper's record) is refused, and SOL sent ahead to a keeper's pass-through address doesn't stop its payment (the stray SOL ends with the cranker, to the lamport); a 1-unit donation can't be routed; the stake refresh is re-derived at the averaged price.
  - *Shown to fail without each fix* (the old code put back, the suite run): the opening (opened with no settled reading), `pay_operator` (a wrong account accepted), routing (a 1-unit donation routed) - one run; the closed-pool reading and the conversion minimum - one run; the post-opening wait - one run; the pass-through address ("account already in use") - one run.
  - *39F* on a 10x build: a fresh chain set up with the practice exchange's mint, and a pool on any other 6-decimal mint refused (`WrongMint`).
  - *Not shown to fail in the suite:* 39E. At the point the suite refreshes, the pools' prices haven't moved since their last reading, so the averaged and spot values agree; its unit test shows the difference (a 4x push counts in full at spot and for nothing at the average).

**Decisions of 2026-10-13, the keeper fixes (dev: "all recommended").**

- **39G. The rotation is drawn only from the duty list as it stood when the window opened.** tao-keeper counts every change to the list (a keeper seasoned, stood down, returned, unstaking or slashed); a window notes the count when it opens; if the list has changed by the draw, the draw re-arms about 32 slots later and notes the list as it is then. The keepers on duty serve meanwhile, as they do before any draw. No limit on re-arms: each costs whoever causes it a real change to the list. Not taken: freezing list changes between the opening and the draw (an unstake must always work, and it changes the list too); leaving it to seasoning and challenges.
- **No decision needed:** a keeper's own record can't also be passed as the "moved" one in `begin_unstake`, `stand_down` or `slash`; `slash` checks the operator's address itself.

**Implemented (2026-10-13): the keeper fixes (items 7, 8; 39G).**

- **`tao-keeper`:** `KeeperRegistry` gains `list_version`, raised by `list_changed` wherever the duty list changes (register as a founding keeper, `season`, `stand_down`, `return_to_duty`, `begin_unstake`, `slash`) - the same places that already set `seasoned_count`. `begin_unstake`, `stand_down` and `slash` refuse `moved_operator` equal to `operator` (`MovedOperatorMismatch`): Anchor 0.32 doesn't refuse the same account passed twice, and writes the two copies back in turn, so the second, unchanged one undid the unstake (leaving a keeper counted as on the duty list after unstaking), the stand-down or the slash. `Slash`'s operator is pinned to `[b"operator", authority]`.
- **`tao-mining`:** `MiningWindow` gains `list_version`, set at `open_window`; `draw_rotation` takes tao-keeper's registry and re-arms instead of drawing when the version has moved.
- **Keeper daemon:** passes the registry to `draw_rotation`; a re-armed draw is simply tried again when its slot comes.
- **Claude's calls, flagged:** *the count lives on the registry record,* not the list's (the list's header has no room without moving every entry); both records grow, which needs the fresh chain this piece needs anyway. *Window records are 8 bytes larger* (a deposit about 0.00006 SOL higher, paid by the float and returned at retirement).
- **Tests:** 201 passing, twice; `cargo test --lib` tao-keeper 11, tao-mining 55; `daemons/scripts/e2e.sh` passes.
  - *In the suite:* window 1's draw - six keepers seasoned after it opened - re-arms instead of drawing, and the rotation is then drawn from the list as noted after the change; a stood-down keeper and an unstaking one can't pass their own record as the moved one (the stand-down is tried with it at every attempt); nor can a slashed one, through `slash_false_voucher`.
  - *Shown to fail without each fix* (the old code put back, the suite run): the draw used a list that changed after the window opened; `stand_down` accepted the keeper's own record twice; in a second run with only those two checks left in, `begin_unstake` accepted it too.
  - *Not shown to fail:* the same check in `slash`. In the suite the slashed keeper isn't the list's last, so the old code refused the doubled record anyway (as the wrong "last keeper"); it is the same three lines as in the two that were shown.
  - *Found by the first run and fixed before delivery (Claude's):* the version check first came after the slot-hash lookup, so a changed list cost two waits instead of one, and a later test ran out of time; it now comes before the hash is looked at.

**Decisions of 2026-10-13, the mining fixes (dev: "all recommended").** Two patches: 3a the window lifecycle (39H-39J, item 16), 3b safety and accountability (39K-39P, item 14, and indexer items 22-23, whose code is in tao-mining).

- **39H. A wallet whose own ZIRAN account belongs to someone else** (classic SPL Token lets a token account's owner change) **can't be paid there: its matured share goes to the treasury as unclaimed, and the window settles.** Not taken: holding it in a per-wallet escrow to claim later.
- **39I. A fact's address includes the wallet and the landing slot,** not only the signature: a false version of a transaction sits at another address and can't block the true one; only the version 2/3 agree with is confirmed; a keeper voting for two versions is slashable as before. A vote on the wrong version is skipped and the rest of the batch goes on. Not taken: one address, with an unconfirmed record replaceable after a delay.
- **39J. A keeper's work is counted once per transaction** (17E as written): only the first counted mining instruction in a transaction counts, and only when the transaction sends it itself. Not taken: moving all counting to the treasury's `count_chore`.
- **39K. A pause, resume or wind-down signalling round lasts at most 1 day;** older signals no longer count. Not taken: removing a keeper's signal when it leaves.
- **39L. Challenges and accusations lapse after the window they opened in and the two after, or after 24 hours, whichever comes first.** Not taken: 9 hours.
- **39M. Opening a window and starting Genesis need 3 seasoned keepers** (on the duty list), not 3 active ones. Not taken: leaving it.
- **39N. An indexer report can be accused only if it is about the current window or the two before.** Not taken: a permanent "judged" marker per report.
- **39O. One strike per window is counted against the window the accusation is upheld in** (15C as written). Not taken: leaving it against the window the report was about.
- **39P. Before window 0's rotation is drawn, "more than half of the keepers on duty" is capped at 11,** the most marks an indexer's record holds. Not taken: raising the record's limit.
- **No decision needed:** the jury size subtracts only vouchers still on the duty list (36D as meant); payout records that never reached consensus are closed after settlement and hold off the window's retirement (item 16).

**Implemented (2026-10-13): mining 3a (39H, 39I, 39J, item 16).**

- **39H, `distribute_reward`:** the wallet's ZIRAN account is taken by address (its associated token account; `WrongTokenAccount` otherwise), made if it isn't there, and paid only if it still belongs to the wallet; otherwise the matured share is minted to the treasury and counted in `treasury_tao_unclaimed`. A record that never reached consensus no longer needs the wallet's token account at all.
- **39I, `submit_facts`:** the seed is `fact_seed` = sha256(signature, wallet, landing slot). An existing record whose wallet or details differ from the vote is skipped (`WindowMismatch` if nothing else in the batch went through). The daemon, simulator and tests compute the same address (`factSeed` in `daemons/src/chain.ts`).
- **39J, `keeper_work.rs`:** `first_count_in_transaction` reads Solana's record of the instructions already run in the transaction (`get_processed_sibling_instruction`) and the call depth (`get_stack_height`), so it needs no account. *Claude's call, flagged and measured:* the first build used the instructions sysvar, one more account in every counted transaction; `tests/daemons-batch.ts` showed it cost a fact per vote batch (4 first reports to 3, 7 agreeing votes to 6, 27 closings to 26), so it was replaced before delivery.
- **Item 16:** `MiningWindow.participations_open` counts payout records, up when one is created, down when `distribute_reward` closes it, counted or not; `retire_window` waits for 0 (`FactsStillOpen`, its message widened). The keeper daemon closes a settled window's uncounted records before its facts.
- **Tests:** 201 passing, three times (the last after the retirement test was tightened, below); `cargo test --lib` tao-mining 57; `daemons/scripts/e2e.sh` passes; the batch test still fits 4 first reports, 7 agreeing votes, 14 outcomes and 27 closings in a transaction.
  - *In the suite:* one transaction holding two `resolve_outcomes`, both signed by the same keeper as worker, is counted once; a wallet that hands its ZIRAN account to another owner is paid nothing there, its matured share is counted unclaimed, and its window settles (the account is handed back for the tests after); a report with another landing slot makes a second record at another address and leaves the true one as it was, and another wallet's record passed with a vote is skipped; window 1 counts its two open payout records, and every early window refuses retirement while it has one, its facts already closed.
  - *Shown to fail without each fix* (the old code put back, the suite run): 39J - the two-step transaction was counted twice; 39H - the payout to the wallet failed ("token owner constraint") and the window never settled; item 16 - a window with an open payout record was retired.
  - *Found by those runs and fixed before delivery (Claude's):* the first version of the retirement test tried to retire only windows whose payout records were already closed, so it passed with the check removed. It now tries each early window while its records are open.
  - *Not shown to fail:* 39I. Putting the old address back breaks every fact address in the tests, which proves nothing; the unit test shows the address changes with the wallet and the landing slot, and the suite shows a second version can't touch the first.


**Implemented (2026-10-13): mining 3b (39K-39P, item 14).**

- **39K, signal rounds:** `ProtocolConfig` gains `pause_round` / `pause_round_started_at` and `wind_down_round` / `wind_down_round_started_at`. A signal starts a new round when there are no signals yet (the state just flipped) or `SIGNAL_ROUND_SECS` (1 day; 60 s in test builds) have passed since the round's first signal; the count starts again from that signal. A keeper's signal record stores the round it signalled in, so it can signal once a round. `pause_epoch` still counts the flips.
- **39L, `Challenge::lapsed` / `Accusation::lapsed`:** both records gain `opened_at`; either lapses after the window it opened in and the two after, or `JUDGING_MAX_SECS` (24 hours; 15 minutes in test builds) after it opened, whichever comes first. The keeper and indexer software know the same rule (`judgingMaxSecs` in `daemons/src/timing.ts`), so a time-lapsed challenge or accusation is closed during a pause or after a wind-down too.
- **39M:** `open_window` and `start_genesis` count `seasoned_count` (keepers on the duty list), not `active_count`. Before Genesis every registered keeper is a founding keeper on the list, so starting Genesis is unchanged in practice; after it, a keeper still seasoning (or stood down) doesn't make up the floor. `TooFewKeepers`' message says so.
- **39N, `accuse_indexer`:** refuses a report about a window more than two before the newest (`ReportTooOld`, the error list's last). The keeper software drops a suspect report at the same age.
- **39O:** the strike is given against the window the accusation is upheld in - the newest window, in `accuse_indexer` and `vote_accusation` alike - not the window the report was about. The keeper software no longer drops a report because the report's window already cost a strike; it waits for the next window if the newest one already has.
- **39P, `mark_indexers`:** before window 0's rotation is drawn, "the keepers on duty" are every seasoned keeper but at most 11 (`before_the_draw`), the most marks an indexer's record holds.
- **Item 14, `challenge_fact`:** takes each voucher's registration as remaining accounts, in order, each checked against its address (`VoucherRecordsMismatch`); a registration that no longer exists counts as off the list. Only vouchers still on the duty list come off the jury. The keeper and indexer software pass them.
- **Claude's calls, flagged:** *the 24-hour limit is measured from opening,* not from the last vote. *Test-build values:* a signal round of 60 s and a judging limit of 15 minutes, so the suite can show both without waiting a day. *The new errors go at the end of the list,* so the existing error codes keep their numbers.
- **Tests:** 201 passing, three times (the last two after the window-1 change below); `cargo test --lib` tao-mining 59; `daemons/scripts/e2e.sh` passes (116 of 116 true facts confirmed, none of the lies). The suite takes about 5 minutes longer: the time-lapse check waits for the challenge's 15 minutes.
  - *In the suite:* a pause round whose first three signals are over a minute old no longer counts them: the fourth signal starts a new round alone, and the pause comes only when 4 of 6 have signalled again in it; a keeper can't signal twice in the new round. One lying indexer is struck in windows 0, 1 and 2 and loses its stake at the third (strikes stand for 56 periods, under 8 minutes on the test build, so its strikes have to come in the windows the mining tests pass through); in window 1 a report about window 0 is the same strike as one about window 1. A second liar's reports about windows 2, 1 and 0, all upheld in window 2, are one strike; it then starts to unstake, so the files after see the same indexers as before. With window 3 the newest, a report about window 0 is refused as too old. A challenge passes its vouchers' registrations; one missing, or two out of order, is refused; with one voucher slashed, the jury is the 8 seasoned keepers less the 4 vouchers still on the list. The unvoted challenge, opened in window 2, is closed with window 3 the newest - by windows still open - once its 15 minutes have passed.
  - *Shown to fail without each fix* (the old code put back, the suite run): 39K - the fourth signal, counted with three stale ones, paused the protocol; 39L - the unvoted challenge couldn't be closed after its 15 minutes (`ChallengeStillOpen`); 39N - with window 3 the newest, a report about window 0 was accused; 39O - the second liar's reports about windows 2, 1 and 0, upheld in window 2, gave 3 strikes; item 14 - the jury was 8 less 5, counting the slashed voucher.
  - *Found by the runs and fixed before delivery (Claude's):* window 1 lasts a minute on the test build, and its test began with about 16 seconds left; the 39G re-armed draw alone takes about 14, so the check that a keeper off duty can't close it in the 8 seconds after its end was hit or miss (it failed the first full run and the first 39N run). The six extra keepers now season, and window 1's first draw re-arms, right when window 1 opens; the draw is done long before it ends. The 39G checks are unchanged, only earlier.
  - *Not shown to fail:* 39M and 39P. The suite never has fewer than 3 keepers on the list while more are registered, nor 22 founding keepers; both are one-line counts, and 39P has a unit test (more than half of the keepers counted is always within an indexer's 11 marks). 39K for the wind-down uses the same `round_over` as the pause, shown above. 39L for accusations is the same line as for challenges.

**Next:** the threat model's open questions and its before-devnet fixes (from 28A); then back to grassroots at 10x while the devnet piece is built: a devnet build that takes stand-in USDC, program keys and addresses, production timing, token metadata (24F: Tao Protocol / ZIRAN / the 道 logo), a day of idle production-speed lookups, whether Jupiter runs on devnet, the stranger's walkthrough. Security is a TODO (§7). The two-machine direction not yet seen - keepers on the tower reading an indexer on the laptop through WSL - waits for another day. Open: 19G (the tower's firewall, before devnet); the numbers for 13H (set on devnet); the keeper's kept USDC to be swept to its owner (with Jupiter); hardware figures; 12K. The next new label is **39Q**. 5f-iii (the simulation panel) is still owed.

---

## 2. Legacy Code — Reference Only, Not a Foundation

Two legacy files (`server.py`, a ~9,776-line Flask economic simulation, and `tao-ui.jsx`, a ~11,551-line monolithic React UI with no real wallet integration) were reviewed. **Neither is a foundation to build on.** They are reference-only for logic/layout. The old GitHub repo itself is excluded from consideration entirely.

### Logic confirmed correct — worth porting:

- Maturation curve: starts 50%, +0.714%/day to 100% over 70 days.
- Acceleration mechanics: 8 max, +5% each, cost doubles from 0.01 SOL, 3-day cooldown.
- Reward pool split: 10% treasury / 54% hash winners / 31.5% participation / 4.5% lottery, with unmatured-wallet clawback to treasury.
- AMM constant-product swap math (`x·y=k`) with slippage/drain limits, 60% LP / 40% protocol fee split.
- Keeper/indexer immediate unstake (no cooldown) *(superseded by A: a 7-day cooldown)*, rotation size 7 (governable 3–11), uptime thresholds (90%/95%).
- Time-weighted governance voting (wallet age tiers + activity bonus, not token-weighted) — confirmed correct against the delivered whitepapers, exact tier weights now in §1.10.
- Keeper/indexer hybrid stake model (floor + variable% of protocol assets + cap) — **note:** the original passover handoff (written before the `-v2.md` docs were in hand) called this "overengineered" and claimed the real spec was simpler flat SOL ranges. That was wrong: the delivered `TAO-Technical-Architecture-v2.md`/`TAO-Tokenomics-v2.md` confirm the exact same hybrid floor/variable/cap formula server.py used (§1.9). Port the formula, not the surrounding scaffolding.
- 12-view UI decomposition (Home/Mining/Chapters/Swap/Liquidity/Treasury/AssetBacking/Keepers/Governance/PersonalStats/CommunityStats/HowTo) — reasonable layout to reuse conceptually.

### Logic confirmed WRONG — must be built fresh, not ported:

- Active mining loop (wallets generate/test candidate signatures) — incompatible with §1.2, needs full redesign.
- Plain `SHA256(signature)` hash formula — the exact vulnerability §1.3 fixes.
- Decaying reward (`chapter_decay = 0.95`) — superseded by §1.1.
- `sqrt(attempts)` (0.5 exponent) participation weighting — the docs' `attempts^0.7` (§1.6) is what's built; the dev confirmed keeping it on 2026-09-27 (BBBBB, §1.23).
- `CHAR_TO_HEX` mapping via `i % 16` over sorted characters — a fake placeholder. Use the real mapping in `chapters.json` (§5), now compiled into `character_hex_table.rs`.
- Old UI hardcoding numbers that drift from backend truth (e.g. "80% approval" copy vs. actual 60% logic) — build UI copy to always derive from on-chain state, never hardcode duplicated numbers.
- CLMM-style concentrated-liquidity math — scope creep beyond the specified plain dual constant-product pools; leave out unless explicitly revisited.

server.py's 0.10% AMM fee floor is the same 0.10%-vs-0.15% question as §1.4. It was first resolved as 0.15%, then revised by the dev on 2026-09-24 to **0.10%**, the value server.py already used.

---

## 3. Data: `chapters.json`

Extracted and validated against the old repo's copy (programmatic cross-check, zero discrepancies):

- 81 chapters, 5,288 characters total, Wang Bi source.
- Full Chinese text + English translations per chapter, with character start positions.
- **Real hex mapping**: 796 unique characters, each deterministically mapped to a hex digit 0–f, roughly evenly distributed (45–57 characters per digit). This is the genuine table — **not** the fake `i % 16` placeholder from `server.py`.

Now landed at `data/chapters.json` and compiled into `programs/tao-mining/src/character_hex_table.rs` (§1.3).

---

## 4. Repo Layout

```
tao-protocol/
├── ARCHITECTURE.md          # this file
├── README.md
├── Anchor.toml
├── Cargo.toml                # workspace root
├── docs/
│   ├── TAO-PASSOVER.md
│   ├── TAO-User-Guide-v2.md
│   ├── TAO-Technical-Architecture-v2.md
│   ├── TAO-Tokenomics-v2.md
│   └── TAO-Vision-Whitepaper-v2.md
├── data/
│   └── chapters.json
├── programs/
│   ├── tao-mining/
│   ├── tao-keeper/
│   ├── tao-indexer/
│   ├── tao-treasury/
│   ├── tao-amm/
│   └── tao-governance/
├── tests/                     # Anchor/TypeScript integration tests
├── sim/                       # Node/TS simulation bot (§6)
├── design/ui/                 # the agreed UI look and layout (sample data; 2026-09-30)
└── app/                       # the app (step 6): the twelve pages and the results view; a practice wallet can bless, swap, provide liquidity, accelerate, vote and propose (6b-ii)
    ├── src/pages/             # one file per page
    └── public/
        ├── chapters/          # the 81 interactive chapter pages (checked against data/chapters.json)
        └── brand/             # the token design (square PNGs)
```

## 5. Build Order

Sequenced so the core mechanism can be reviewed before everything else is built on top of it:

1. **`ARCHITECTURE.md`** — this file. Done first, before any code, so no future session has to re-derive any of this.
2. **`tao-mining`** program — blessing, window/chapter state, passive mining record/finalize flow, the two-part consensus split from §1.3 (fact consensus vs. on-chain-computed outcome). Current status: step-2 order revised 2026-09-22 (each piece depends on the one before): **(a)** window timing & chapters (§1.8), **(b)** blessing economics (§1.5), **(c)** maturation & acceleration (§1.7), **(d)** `finalize_window` + payouts + TAO mint (§1.6). **(a) is done** (2026-09-22: `start_genesis`/`open_window`/`close_window`, countdown, meditation, facts limited to the window's open period). **(b) is done** (2026-09-22: 0.1 SOL self-paid blessing into the liquidity vault, open-window only, `82 − chapter` slots per window). **(c) is done** (2026-09-22: maturation formula + `accelerate`). **(d) is done** (2026-09-22: TAO mint, `finalize_window`, `draw_lottery`, automatic `distribute_reward`). **Step 2 is complete** (signed off by the dev 2026-09-22 by proceeding to step 3). Built so far: the win/loss engine (blessing record, window open, fact submit/consensus with on-chain blessing check, on-chain outcome resolution against the real `CHARACTER_HEX` table, skipped-slot handling) works and passes `anchor test` end to end on a local validator.
3. **`tao-keeper`** / **`tao-indexer`** — registries, rotation, staking, the reporting/voting flow that feeds `tao-mining`. Status: **3a done** (registries, staking, unstake cooldown, `tao-mining` wired to them); **3b done** (rotation with handover, committee consensus, liveness fallback, heartbeats & uptime); **3c done** (slashing for double-reporting, emergency pause). **Step 3 complete** (signed off by the dev 2026-09-23 by proceeding to step 4).
4. **`tao-treasury`**, **`tao-amm`**, **`tao-governance`**. Split into 4a–4e (§1.11). Status: **4a done** (2026-09-23: `tao-treasury` holds the SOL/USDC reserves and the TAO waiting room; nothing can leave yet). **4b done** (2026-09-24: `tao-amm` — two pools, swaps, LP, fair fee model, time-weighted price, backing quote; §1.13). **4c-i-a done** (2026-09-24: fee routing 50/40/10, pending SOL in the treasury, settlement-driven pairing into TAO/SOL with the zap; §1.14). **4c-i-b done** (2026-09-24: flash-fill USDC conversion checked against Pyth, TAO/USDC pairing, depositor stand-in removed; §1.15). **4c-ii-a done** (2026-09-25: daily operator payouts, paid by periods present; §1.16). **4c-ii-b done** (2026-09-26: variable operator stake with 14-day grace; pause relayed to the AMM; §1.17). **Step 4c complete.** **4d-i-a done** (2026-09-26: `tao-governance` proposals with a 2 SOL bond, time-weighted votes, quorum, finalizing; `last_mined_at` on blessing records; §1.18). **4d-i-b done** (2026-09-26: passed changes applied after the timelock through each owning program's governed setter; §1.18). **Step 4d-i complete.** **4d-ii-a done** (2026-09-26: voluntary, keeper and expired-pause wind-down; what stops; minting retired; §1.19). **4d-ii-b done** (2026-09-26: terminal state, claim vaults, burn-to-claim in kind; §1.20). **Step 4d-ii complete.** **4d-iii-a done** (2026-09-26: the genesis record; §1.21). **4d-iii-b done** (2026-09-26: governance-held upgrade keys, upgrade proposals, the 12-month emergency lane, the freeze; §1.21). **Step 4d complete.** **4d-iv done** (2026-09-27: code changes allowed during a wind-down; 100-voter minimum for upgrades; §1.21). **4e-i done** (2026-09-27: the switch into the Eternal Journey, ceremonial windows cycling the text, blessing's end, chapter-end notices; §1.22). **4e-ii done** (2026-09-27: 50/50 routing, the burn vault, chapter burns, the 10M floor; §1.22). **Step 4 complete: all six programs are built.**
5. Keeper/indexer daemons (off-chain, watch chain + SQLite + submit votes). **Status:** JJJJJ and KKKKK (program changes) done 2026-09-27; **5a done** (2026-09-27: keeper daemon, local setup, end-to-end check; §1.23) **5b done** (2026-09-27: indexer, keepers checking and voting on facts, lying-indexer test; §1.23). **5c-i done** (2026-09-28: treasury and AMM chores; §1.23). **5c-ii done** (2026-09-28: governance and Eternal Journey chores; §1.23). **Step 5c complete.** **5d done** (2026-09-28: the auto-pause watcher; §1.23). **5e-i done** (2026-09-29: services, install/update/check scripts, encrypted keys, phone alerts; §1.23). **5e-ii done** (2026-09-29: installed on the tower, all checks passed, keys TPM-locked). **Step 5e complete.** *(Order from here, VVVVVV: 5e → 6a → 5f → long runs → devnet → 6b.)* *(dev, 2026-09-26: the daemons and the simulation bot run on the Athena tower, not a laptop — room for many randomized simulated users and long stress runs.)*
6. UI (fresh build, real wallet-adapter integration, informed by old UI's view layout but none of its code). *(dev, 2026-09-26: the old `tao-ui.jsx` is the layout reference; the look changes, in the spirit of the token design. The 81 interactive chapter pages (`tao_chapter_N.html`) go with the UI; chapters 1 and 2 were checked character-for-character against `data/chapters.json`, and all 81 get that check when added — an older package was built from a 5,205-character text.)* **The 81 chapter pages and the token design added 2026-09-29** (`app/public/`; all 81 now checked against `data/chapters.json`, 10 corrected; §1.23). Step 6 splits into **6a** read-only results views and **6b** the wallet side (VVVVVV). **6a done** (2026-09-29: the results view, `app/` and `daemons/src/dashboard.ts`; §1.23). **5f-i done** (2026-09-29: the 10x `sim-timing` build; §1.23). **5f-ii-a done** (2026-09-30: the simulator with users, the grassroots scenario, `sim-start.sh`; §1.23). **5f-ii-b done** (2026-09-30: the stress run; §1.23). **The UI look agreed** (2026-09-30: `design/ui/`; §1.23). **6b-i done** (2026-10-02: the app, read-only; confirmed by the dev 2026-10-03; §1.23). **6b-ii-a done** (2026-10-03: the practice wallet, the results server's send route, practice SOL, blessing; §1.23). **6b-ii-b done** (2026-10-03: swapping in both pools with the practice wallet; §1.23). **6b-ii-c done** (2026-10-03: adding and withdrawing liquidity; §1.23). **6b-ii-d done** (2026-10-03: acceleration and voting; §1.23). **6b-ii-e done** (2026-10-03: making a proposal; §1.23). **6b-iii done** (2026-10-03: the meditation shown as a meditation; §1.23). **6c done** (2026-10-03: phone alerts for proposals; simulated voters wait for the operator's vote; §1.23).

**Stop and get sign-off after step 2** before proceeding — don't build the whole stack blind.

## 6. Dev/Test Gameplan

Core principle: devnet SOL is free (faucet); the "costs thousands of dollars" fear only applies to mainnet. Never iterate on mainnet — deploy there once, at the end, with high confidence.

Three-tier ladder:

1. **Local validator (`solana-test-validator`)** — ~90% of iteration happens here. Unlimited free airdropped SOL. Can **clone real mainnet programs/accounts** (`--clone <address> --url mainnet-beta`) — forks the real Jupiter program and real USDC mint state locally, interacted with using fake airdropped SOL. Zero cost, zero network dependency, real bytecode. Slots/time can be warped so 3-hour windows and 12-hour meditations don't require real waiting.
2. **Devnet** — once local tests pass. Real network latency, multiple independently-run keeper/indexer daemons across machines, real wallet UX. Free but faucet-rate-limited/flaky — for network-realism checks, not rapid iteration.
3. **Mainnet** — one deploy, after a sustained clean run through tiers 1–2.

**Simulation bot** (needed because mining is passive — ambient transaction behavior can't be unit-tested alone): a Node/TS script (`@solana/web3.js`, lives in `sim/`) that generates many keypairs, airdrops them SOL, blesses a subset, fires real transactions at randomized intervals (transfers, swaps against the protocol's own AMM), and runs the real indexer/keeper daemons against the same validator — a genuine end-to-end integration harness, and the best way to stress-test the delayed-blockhash mining logic under real slot progression.

**Where this actually runs:** the dev's WSL machine is the source of truth for `anchor build` / `anchor test`. Cloud sandboxes can usually reproduce the full toolchain too by downloading the Solana, Anchor and platform-tools release archives directly from GitHub (the `release.anza.xyz` installer domain is blocked there, GitHub is not), and run `anchor test` against a manually started `solana-test-validator` (`anchor test --skip-local-validator --skip-build --skip-deploy`, because Anchor's own validator start trips on the sandbox's disabled IPv6). See `docs/WALKTHROUGHS.md` for exact setup and per-milestone commands.

## 7. Open Items / Housekeeping

- [x] `data/chapters.json` added, and validated end to end: `full_text` (5,288 chars) × `hex_mappings` (796 unique chars) compiled into `programs/tao-mining/src/character_hex_table.rs`'s `CHARACTER_HEX` table; nibble distribution checked roughly even across 0-f.
- [x] Four `-v2.md` whitepaper docs added to `docs/`.
- [x] AMM fee floor (§1.4): resolved as 0.15% on 2026-09-22, then **revised to 0.10% on 2026-09-24**. All four `-v2.md` docs read 0.10%–0.50%.
- [x] `anchor test` runs the win/loss engine end to end (2026-09-22); test runner switched from yarn to npm.
- [x] Skipped resolution slots (use first produced slot at/after target) and on-chain blessing verification in `submit_fact` — both decided by the dev and implemented 2026-09-22.
- [x] **Step 3 decisions** A–J recorded in §1.9 (2026-09-22), including the keeper-rotation liveness fallback (D).
- [x] Step 3a: keeper/indexer registries with staking and 7-day unstake cooldown; `tao-mining`'s temporary keeper list removed — 2026-09-22.
- [x] Step 3b: rotation (with the dev's handover design), consensus among the rotation, liveness fallback, heartbeats & uptime — 2026-09-22.
- [x] Step 3c: slashing for double-reporting, emergency pause — 2026-09-23. **Step 3 complete.**
- [x] **Committee backdating gap** (found 2026-09-23) — closed by decision O (§1.3): first report before the target slot; resolution delay 150 slots. *Since 2026-09-27 (KKKKK): closed per window instead — no votes after the reporting deadline, roll from blocks after it.*
- [x] Window timing & chapters (step 2a): `start_genesis`, `open_window`/`close_window`, countdown, meditation, window-bounded facts — 2026-09-22.
- [x] Blessing economics (step 2b): 0.1 SOL self-paid into the liquidity vault, open-window only, `82 − chapter` slots per window — 2026-09-22.
- [x] Maturation & acceleration (step 2c): exact 70-day curve, `accelerate` with doubling cost, cooldown and 100% cap — 2026-09-22.
- [x] Settlement & TAO token (step 2d): mint with on-chain 100M cap, `finalize_window`, `draw_lottery`, automatic `distribute_reward` — 2026-09-22. **Step 2 complete; awaiting sign-off.**
- [x] **Fact rent reclamation** (found and fixed 2026-09-22): `MiningFact` records its `rent_payer`; permissionless `close_fact` closes any fact once its window is settled and refunds the ~0.0043 SOL rent to that payer. Keepers are meant to crank it after payouts, like `distribute_reward`.
- [x] **Build-list:** the TAO waiting room (formerly the temporary treasury TAO account) now belongs to `tao-treasury` (step 4a, 2026-09-23, §1.11).
- [x] **Build-list (4c-i-a):** operations fees routed 50/40/10 in both tokens; pairing drives `add_protocol_liquidity` from `tao-treasury` (2026-09-24, §1.14).
- [x] **Build-list:** the temporary blessing/acceleration SOL vault is replaced by the treasury's pending SOL, paired into the pools (2026-09-24, §1.14).
- [x] **4c-i-b:** flash-fill USDC conversion (Pyth-checked), TAO/USDC pairing, depositor stand-in removed (2026-09-24, §1.15).
- [ ] **Before mainnet:** exercise a real Jupiter route and the real Pyth SOL/USD account on devnet or a mainnet fork (confirm the account's owner program, §1.15).
- [x] **TAO/USDC opening price:** anchored to TAO/SOL × Pyth (FFF, dev 2026-09-25, §1.15).
- [x] **Operator fee payouts** (4% / 16%): daily, by periods present (4c-ii-a, 2026-09-25, §1.16).
- [x] **The split turned around** (keepers 16% / indexers 4%) **and keepers' transaction fees refunded** from counted work (16A, 17A-17E, 2026-10-07).
- [x] **The documents under `docs/` brought in line with 16A** (18A, 2026-10-07): the User Guide, the Whitepaper, the Tokenomics and the Technical Architecture give keepers 16% and indexers 4%, worked examples redone, the fee refund named. *(Not in the Technical Architecture doc, as the 2026-10-09 review found; its rewrite (23E) names it.)*
- [x] **4c-ii-b:** variable operator stake (Pyth EMA), 14-day grace, pause covering the AMM (2026-09-26, §1.17).
- [x] **Variable operator stake** (was waiting on a SOL price since step 3, decision F) — built.
- [x] **4d-i-a:** governance proposals, weighted votes, quorum, bond (2026-09-26, §1.18).
- [x] **4d-i-b:** passed changes applied after the timelock; governed setters in mining and treasury (2026-09-26, §1.18).
- [x] **4d-ii-a:** wind-down triggers, what stops, minting retired (2026-09-26, §1.19). Pause limit now 14 days (EEEE).
- [x] **4d-ii-b:** terminal state after the 7-day LP withdrawal period; burn-to-claim in kind (2026-09-26, §1.20).
- [x] **4d-iii-a:** the genesis record (2026-09-26, §1.21).
- [x] **4d-iii-b:** upgrade proposals (governance holds the keys; 2/3 + 10%; 2-day timelock), the 12-month emergency lane, and the freeze (2026-09-26, §1.21). **Step 4d complete.**
- [x] **4d-iv:** TTTT (code changes during a wind-down) and UUUU (100-voter minimum), 2026-09-27, §1.21.
- [x] **4e-i:** the Eternal Journey's mining side (2026-09-27, §1.22).
- [x] **4e-ii:** the 50/50 split, the burn vault, chapter burns, the 10M floor (2026-09-27, §1.22). **Step 4 complete.**
- [x] **Are burns large enough?** (23A) - answered 2026-10-09: the dev's intent is built (25A-26D): in the Eternal Journey 40% of the ZIRAN fees on protocol-owned liquidity burns.
- [x] **Operator security, first piece (2026-10-10):** seasoning and the pause counted over seasoned keepers (28B, 28E, 29A-29C, 29E).
- [x] **Absent keepers (2026-10-10):** stood down after 8 missed periods, back with the next heartbeat, never below 3 on the duty list (30B); nothing fills in for missing seasoned keepers (30A; 29D withdrawn).
- [x] **Stake follows responsibility (2026-10-11):** keepers 1-5 SOL at 0.10%, indexers 0.5-2.5 SOL at 0.05% (28D, 31A, 31B).
- [x] **Keepers' fee refund (2026-10-11):** to the signing key as plain SOL, every chore counted, refunds first up to all of the day's keeper SOL (32A-32C, 35A, 35B). Where the money comes from when swap volume is thin (32D) is deferred.
- [x] **False facts, the programs (2026-10-11):** challenge with a bond, the seasoned keepers who didn't vouch judge, 2/3 slashes (28C in the lean form of 36A-36I).
- [x] **False facts, the software (2026-10-12):** keepers and indexers notice, challenge, judge and slash by themselves; finalized-only vouching on the production and 10x builds (37A-37H).
- [ ] **The program review (38A-38E):** done 2026-10-12 (the fix list in the decision log); fixes by program: tao-treasury (39A-39F), tao-keeper (39G), tao-mining 3a (39H-39J) and 3b (39K-39P, item 14) done; tao-governance (with D1), tao-indexer, tao-amm to come.
- [ ] **Keeper throughput** (the overnight speed run, 2026-10-12): measure first, then split the backlog, chunked checking, parallel lookups, separate batches for agreeing votes; an indexer fee refund.
- [ ] **Operator security, still to build:** whether anyone may fill in for missing seasoned keepers (30A, left by 36H); the site and the Tokenomics doc still to say that a founding keeper serves from day one.
- [ ] **Security (TODO, the dev, 2026-10-09; threat model in `docs/THREAT-MODEL.md`, 2026-10-10):** a per-program review against the known Solana attack list, and fuzzing of the key instructions; governance capture (the 100-voter bar costs about 10 SOL of blessings - measure, maybe raise); verifiable builds; a multisig for upgrade keys between deploy and the handover; dependency audits; GitHub two-factor and branch protection; an external audit before mainnet (budget); a bug bounty at launch.
- [ ] **Deposit float at wind-down** (piece 2, 2026-10-01): decide whether the float's SOL is swept to the pools at wind-down or the terminal state, and whether it counts in backing (§1.23).
- [ ] **Launch checklist:** hand each program's upgrade key to governance's PDA right after deploy; deploy with a generous `--max-len`.
- [x] **Personal names removed from the repo (dev, 2026-09-24):** decisions are attributed to "dev". Earlier commits in git history still contain the old wording.
- [x] **AMM fee floor confirmed as 0.10% (dev, 2026-09-24)**, which reverses the §1.4 decision of 2026-09-22. All the docs now agree.
- [ ] A GitHub fine-grained PAT was pasted directly into a prior chat and used once to clone the old (abandoned) repo. **If it's still active, revoke/rotate it** — it's been exposed in conversation history.
- [ ] New repo: use a read-only or scoped, short-expiration, single-repo fine-grained PAT. Revoke after each session where practical, or at least after major milestones.
- [ ] Old repo (`sehnsucht-pixel/tao-protocol`) can be deleted once `chapters.json` is confirmed carried forward (done, see above).

---

*This file supersedes `docs/TAO-PASSOVER.md` as the live source of truth. The passover doc is retained for audit trail only — if they ever disagree, this file wins and the passover doc should be corrected or annotated, not silently trusted.*
