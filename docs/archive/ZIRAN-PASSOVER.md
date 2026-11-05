# Ziran Protocol — Passover / Session Handoff

> **Superseded - see `ARCHITECTURE.md`.** This is the handoff of 2026-09-20, kept as a record. `ARCHITECTURE.md` is the source of truth for every decision since, and where the two disagree, it wins. Several instructions below were later reversed; each is marked with a "*Since then:*" note. (Note added 2026-10-09.)

**Purpose:** Bring this into a new chat to resume work with zero context loss. This captures every architectural decision made in the September 2026 review session, why each was made, and the concrete plan for the rebuild.

**Status as of this handoff:** Docs are finalized and internally consistent. The old GitHub repo (`sehnsucht-pixel/ziran-protocol`) is being deleted / abandoned — it contains no working on-chain programs, an unwired frontend, and an old build-status doc that documents a design contradiction (see below, now resolved). Do not resurrect anything from it except the `chapters.json` data file, which has already been extracted and validated (see Data section). A new repo will be started fresh.

---

## 1. What Ziran Protocol Is

A Solana protocol that reveals the Tao Te Ching (Wang Bi edition — 81 chapters, 5,288 characters) one character at a time through passive crypto mining. No team allocation, no VC funding, 100M ZIRAN total supply, fair-launch philosophy modeled on Wu Wei (effortless action).

## 2. Finalized Whitepaper Docs

Four docs were reviewed, corrected for internal numerical consistency, and updated with the two design changes below. These are the source of truth for economics and mechanics:

- `ZIRAN-User-Guide-v2.md`
- `ZIRAN-Technical-Architecture-v2.md`
- `ZIRAN-Tokenomics-v2.md`
- `ZIRAN-Vision-Whitepaper-v2.md`

**Bring these four files into the new chat/repo along with this passover doc.**

*Since then:* `ARCHITECTURE.md` is the source of truth; the four docs follow it.

---

## 3. Key Architectural Decisions Made This Session

### 3.1 Reward emission: flat per character, not decaying

- **Old design:** rewards decayed 5% per chapter (front-loaded).
- **New design:** every character pays an identical flat reward: **18,910.741301059003 ZIRAN/character** (exact fraction: 12,500,000⁄661).
- **Reasoning:** blessing-slot scarcity (215,859 max blessed wallets, shrinking availability) already creates the urgency/scarcity effect on its own. Decay was redundant and unnecessarily punished patient participants.
- Implemented across all four docs (tables, formulas, governance-immutables lists, CONFIG constants).

### 3.2 Mining model: PASSIVE ONLY — confirmed, do not deviate

- **This was always the intended design.** A prior session (before this one) incorrectly changed this to an active `mine()` instruction during an editing pass, which caused significant frustration and was a contributing factor to abandoning the project for ~10 months. **Do not reintroduce an active mine() call.**
- **Correct model:** Blessed wallets do NOT call any special mining instruction. Any normal Solana transaction from a blessed wallet is automatically an implicit mining attempt, observed off-chain.
- Indexers watch chain activity and report facts (see 3.3 for exactly what they report).
- Keepers read indexer reports and vote on-chain; 2/3 consensus finalizes each window. *(Since then: 2/3 of the keepers on duty confirm each reported transaction, after checking it on the chain themselves.)*
- Keepers/indexers also handle: window advancement, reward distribution, protocol maintenance. They are NOT deciders of mining outcomes (see below) — only observers/reporters of facts.

### 3.3 Anti-grinding fix: delayed blockhash binding (CRITICAL — this is the core security fix of the session)

**The vulnerability (now fixed in docs, must be correctly implemented in code):**
The original mechanism computed mining outcome as `SHA256(tx_signature)[-1]`. Because a wallet can sign a transaction locally without broadcasting it, an attacker could generate many candidate transactions offline, compute the outcome for each, and only broadcast the one that wins. This is "grinding" — free, offline, undetectable. Open-sourcing the repo does not create this vulnerability (the formula was always effectively public/derivable) but does make it trivial to confirm/exploit.

**The fix:**
```
outcome_hash = SHA256(tx_signature_bytes ‖ future_blockhash_bytes)
```
- `future_blockhash` = the blockhash at `landing_slot + resolution_delay_slots` (default `resolution_delay_slots = 32`), read from Solana's `SlotHashes` sysvar.
- This value does not exist at the moment the transaction is signed, so it cannot be precomputed or ground offline. It also isn't controlled by any single validator.
- Result: mining resolves ~15 seconds after a transaction lands (time for ~32 slots to pass), not instantly.
- This was chosen over a VRF/oracle solution because it requires no external dependency, consistent with the "deploy once, immutable, no admin keys" philosophy.
- *Since then (2026-09-27):* the roll is per window, not per transaction. Reporting closes 30 minutes after a window ends; one roll is then mixed from the next 32 block hashes, and every attempt in the window is decided against it. Results come after that deadline, not ~15 seconds after a transaction. And "deploy once, immutable" became: the economic constants are fixed, while program code can be upgraded only through governance until a freeze vote. See `ARCHITECTURE.md` §1.3, §1.21 and §1.23.

**CRITICAL DESIGN REFINEMENT discovered this session — how this interacts with passive mining + keeper consensus:**

The dev correctly identified a subtlety: 2/3 keeper consensus alone does NOT fix grinding. Consensus only verifies that keepers *agree on what indexers reported* — it says nothing about whether the underlying value being agreed upon was unpredictable. If indexers were still computing `SHA256(signature)` themselves and just reporting a win/loss, colluding or even just careless indexers could still report a pre-ground winning signature as a legitimate win, and keepers would happily reach consensus on a lie (or an ambiguous truth).

**The resolution — split what needs consensus from what needs zero trust:**

1. **Reported fact (this is what indexers report and keepers vote 2/3 on):** "wallet X sent transaction with signature S, and it landed at slot N." This is legitimately something only off-chain observation can establish (an on-chain program can't see arbitrary transactions it wasn't invoked by), so it's the correct and *only* thing that should require consensus.
2. **Computed outcome (this must NEVER be reported/voted on — it must be computed on-chain by the program itself):** once `(signature, landing_slot)` is finalized by consensus, the on-chain program computes `SHA256(S ‖ SlotHashes[N + 32])[-1]` directly, reading the sysvar itself. No indexer or keeper ever asserts a win/loss — the program derives it deterministically from data it verifies independently.

**Practical implication for the `ziran-mining` program design:** the keeper "submit_window_result" / finalize instruction needs to carry `(wallet, signature, landing_slot)` tuples as the consensus payload — NOT a precomputed hash or win/loss result. The program computes the outcome itself after consensus is reached. This is a deviation from what's implied in the old repo's `ZIRAN-Protocol-Extraction.md` (which described keepers submitting a "results_hash") and must be corrected in the real implementation.

### 3.4 AMM fee floor: 0.15%, not 0.10%

- An earlier editing pass in this session standardized all four docs to a 0.10% governable floor based on a 3-of-4 majority vote across the docs (without repo access at the time).
- Repo inspection later showed two independent sources (`config/protocol.ts` and `ZIRAN-Protocol-Extraction.md`) both specifying **0.15%** as the floor.
- **This needs to be reverted to 0.15% in all four docs — flagged but not yet executed as of this handoff.** Current value in the docs you're bringing forward is still 0.10% and is WRONG. Fix this early in the new session.
- AMM fee: current 0.30%, governable range should be 0.15%–0.50%.
- *Since then (2026-09-24):* reversed. The floor is **0.10%**, the range 0.10%–0.50%, as the docs already said. See `ARCHITECTURE.md` §1.4.

---

## 4. Legacy Code Review Findings (server.py + ziran-ui.jsx)

Two legacy files were reviewed in depth: a ~9,776-line Python Flask simulation (`server.py`) and a ~11,551-line monolithic React UI (`ziran-ui.jsx`). **Neither is a foundation to build on top of** — server.py is a pure economic simulation (not real chain code), and ziran-ui.jsx has zero real Solana wallet integration (hardcoded fake address, no wallet-adapter, no web3.js). Both are reference-only for logic/layout, and per the dev's explicit instruction, the old GitHub repo itself is now excluded from consideration entirely — these two files plus the finalized docs plus the extracted `chapters.json` are the complete reference set.

**Logic confirmed correct and worth porting into real code:**
- Maturation curve: starts 50%, +0.714%/day to 100% over 70 days — correct, portable formula
- Acceleration mechanics: 8 max, +5% each, cost doubles from 0.01 SOL, 3-day cooldown — correct
- Reward pool split: 10% treasury / 54% hash winners / 31.5% participation / 4.5% lottery, with unmatured-wallet clawback to treasury — correct structure
- AMM constant-product swap math (x·y=k) with slippage/drain limits, 60% LP / 40% protocol fee split — correct core math
- Keeper/indexer immediate unstake (no cooldown), rotation size 7 (governable 3-11), uptime thresholds (90%/95%) — correct *(Since then: unstaking takes an operator off duty at once, but the stake returns only after a 7-day cooldown; `ARCHITECTURE.md` §1.9.)*
- Time-weighted governance voting (wallet age tiers + activity bonus, not token-weighted) — correct structure, but verify exact tier weights against whitepaper before reuse
- 12-view UI decomposition (Home/Mining/Chapters/Swap/Liquidity/Treasury/AssetBacking/Keepers/Governance/PersonalStats/CommunityStats/HowTo) — reasonable layout to reuse conceptually

**Logic confirmed WRONG — must NOT be ported, must be built fresh:**
- server.py's mining loop is active (wallets directly generate/test candidate signatures) — incompatible with passive model, needs full redesign per section 3.2–3.3
- server.py's hash formula is plain `SHA256(signature)` — the exact vulnerability being fixed, do not reuse
- server.py's reward is decaying (5%/chapter via `chapter_decay = 0.95`) — superseded by flat-reward decision
- server.py's participation weighting uses `sqrt(attempts)` (0.5 exponent) — spec calls for `attempts^0.7`
- server.py's AMM fee floor is also hardcoded to 0.10% — same bug as the docs, confirms it needs fixing in 0.15%, not carried forward at 0.10% *(Since then: reversed; 0.10% is the floor. See 3.4.)*
- server.py's `CHAR_TO_HEX` mapping is a fake placeholder (`i % 16` over sorted characters) — NOT the real hex mapping. Use the real one from `chapters.json` (see Data section).
- Old UI's wind-down modal text says "80% approval" while the actual backend logic used 60% — an example of UI copy drifting from truth; build UI copy to always derive from on-chain state, never hardcode duplicated numbers
- server.py has an overengineered keeper/indexer stake model (floor + variable% + cap) not matching the simpler spec (flat 0.5-2.5 SOL / 1.0-5.0 SOL ranges) — leave out *(Since then: this was wrong. The delivered docs specify the same hybrid floor/variable/cap model, and it is built; `ARCHITECTURE.md` §1.9 and §2.)*
- server.py has CLMM-style concentrated-liquidity math that's scope creep beyond the specified plain dual constant-product pools — leave out unless explicitly revisited

---

## 5. Data: `chapters.json` — VALIDATED, USE THIS

A `chapters.json` file was extracted and confirmed to be the real, authoritative data source (matches the old repo's copy exactly, cross-checked programmatically):

- 81 chapters, 5,288 characters total, Wang Bi source, zero discrepancies
- Full Chinese text + English translations per chapter, with character start positions
- **Real hex mapping**: 796 unique characters, each deterministically mapped to a hex digit 0–f, roughly evenly distributed (45–57 characters per digit) — this is NOT the fake placeholder from server.py, it's a genuine table
- **Bring this file into the new repo/session — it's the one piece of "code-adjacent" material worth keeping from the old repo, since it's data, not architecture, and doesn't carry any of the contradictions the old repo's docs did.**

---

## 6. Build Order (once resumed)

Rebuild sequenced so the core mechanism can be reviewed before everything else is built on top of it:

1. **`ARCHITECTURE.md`** — write this FIRST, before any code. Consolidate all decisions in this passover doc into the new repo as the permanent source of truth, so a future session (or a future you) never has to re-derive any of this.
2. **`ziran-mining`** program — blessing, window/chapter state, passive mining record/finalize flow, the two-part consensus split from 3.3 (fact consensus vs. on-chain-computed outcome)
3. **`ziran-keeper`** / **`ziran-indexer`** — registries, rotation, staking, the reporting/voting flow that feeds `ziran-mining`
4. **`ziran-treasury`**, **`ziran-amm`**, **`ziran-governance`**
5. Keeper/indexer daemons (off-chain, watch chain + SQLite + submit votes)
6. UI (fresh build, real wallet-adapter integration, informed by old UI's view layout but none of its code)

Deliver and get sign-off after step 2 before proceeding — don't build the whole stack blind.

---

## 7. Dev/Test Gameplan (avoids spending real SOL while iterating)

**The core misconception to avoid:** devnet SOL is free (faucet), so the "costs thousands of dollars" fear only applies to mainnet. Plan is to never iterate on mainnet — only deploy there once, at the end, with high confidence.

**Three-tier ladder:**

1. **Local validator (`solana-test-validator`)** — where ~90% of iteration happens. Unlimited free airdropped SOL. Can **clone real mainnet programs/accounts** (`--clone <address> --url mainnet-beta`) — this solves the "devnet doesn't have real Jupiter/DEX liquidity" problem: fork the real Jupiter program and real USDC mint state into the local validator and interact with them using fake airdropped SOL. Zero cost, zero network dependency, real bytecode. Also lets you warp slots/time so 3-hour windows and 12-hour meditations don't require real waiting.
2. **Devnet** — once local tests pass. Used for real network latency, multiple independently-run keeper/indexer daemons across machines, real wallet UX. Free but faucet-rate-limited/flaky — not for rapid iteration, for network-realism checks.
3. **Mainnet** — one deploy, after a sustained clean run through tiers 1–2.

**Simulation bot (needed because mining is passive — can't unit-test ambient transaction behavior alone):**
A Node/TS script (`@solana/web3.js`) that:
- Generates many keypairs, airdrops them SOL (free, unlimited locally)
- Blesses a subset
- Fires real transactions from them at randomized intervals (transfers, swaps against the protocol's own AMM, etc.)
- Runs the real indexer/keeper daemons against the same validator, watching real transactions and finalizing windows for real

This is a genuine end-to-end integration harness (not mocks) and doubles as the best way to stress-test the delayed-blockhash mining logic under real slot progression.

---

## 8. Housekeeping

- A GitHub fine-grained PAT was pasted directly into a prior chat and used once to clone the (now-abandoned) repo. If it's still active, revoke/rotate it — it's been exposed in conversation history.
- For the new repo: a read-only, short-expiration, single-repo-scoped fine-grained PAT is the recommended way to grant access, same as before. Revoke after each session where practical, or at least after major milestones.
- New repo should be created fresh; old repo (`sehnsucht-pixel/ziran-protocol`) can be deleted — only `chapters.json` is worth carrying forward from it, and that's already been extracted into this handoff's context.

---

*Passover prepared 2026-09-20. Bring this file plus the four `-v2.md` whitepaper docs and `chapters.json` into the next session.*
