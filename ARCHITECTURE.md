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

**The vulnerability this fixes:** the original mechanism computed the mining outcome as `SHA256(tx_signature)[-1]`. A wallet can sign a transaction locally without broadcasting it, so an attacker could generate many candidate transactions offline, compute the outcome for each, and broadcast only the winner — "grinding," free, offline, undetectable. Open-sourcing the repo doesn't create this vulnerability (the formula was always effectively derivable) but makes it trivial to confirm/exploit.

**The fix:**

```
outcome_hash = SHA256(tx_signature_bytes ‖ future_blockhash_bytes)
```

- `future_blockhash` = the blockhash at `landing_slot + resolution_delay_slots` (default `resolution_delay_slots = 32`), read from Solana's `SlotHashes` sysvar.
- This value doesn't exist at signing time, so it can't be precomputed or ground offline, and no single validator controls it.
- Mining resolves ~15 seconds after a transaction lands (~32 slots), not instantly.
- Chosen over a VRF/oracle solution: no external dependency, consistent with "deploy once, immutable, no admin keys."

**Design refinement — how this interacts with passive mining + keeper consensus:**

2/3 keeper consensus alone does **not** fix grinding. Consensus only verifies keepers *agree on what indexers reported* — it says nothing about whether the underlying value being agreed on was unpredictable. If indexers computed `SHA256(signature)` themselves and just reported win/loss, colluding or careless indexers could report a pre-ground winning signature as legitimate, and keepers would happily reach consensus on a lie.

**Resolution — split what needs consensus from what needs zero trust:**

1. **Reported fact** (what indexers report, keepers vote 2/3 on): *"wallet X sent transaction with signature S, and it landed at slot N."* Legitimately something only off-chain observation can establish (an on-chain program can't see arbitrary transactions it wasn't invoked by) — so it's the correct and *only* thing that requires consensus.
2. **Computed outcome** (must NEVER be reported/voted on — computed on-chain by the program itself): once `(signature, landing_slot)` is finalized by consensus, the on-chain program computes `SHA256(S ‖ SlotHashes[N + 32])[-1]` directly, reading the sysvar itself. No indexer or keeper ever asserts win/loss — the program derives it deterministically from data it verifies independently.

**Implementation implication for `tao-mining`:** the keeper `submit_window_result` / finalize instruction carries `(wallet, signature, landing_slot)` tuples as the consensus payload — **not** a precomputed hash or win/loss result. The program computes the outcome itself after consensus is reached. (This deviates from the old repo's `TAO-Protocol-Extraction.md`, which described keepers submitting a `results_hash` — that design is wrong and must not be ported.)

### 1.4 AMM fee floor: 0.15%, not 0.10%

- Two independent sources in the old repo (`config/protocol.ts` and `TAO-Protocol-Extraction.md`) both specify **0.15%** as the floor. An earlier editing pass incorrectly standardized the four whitepaper docs to 0.10%.
- **Correct values:** AMM fee floor = 0.15% (governable range 0.15%–0.50%), current/default fee = 0.30%.
- Action item: verify the four `-v2.md` docs read 0.15% before relying on them; the version referenced in the original passover handoff still said 0.10% and was wrong.

---

## 2. Legacy Code — Reference Only, Not a Foundation

Two legacy files (`server.py`, a ~9,776-line Flask economic simulation, and `tao-ui.jsx`, a ~11,551-line monolithic React UI with no real wallet integration) were reviewed. **Neither is a foundation to build on.** They are reference-only for logic/layout. The old GitHub repo itself is excluded from consideration entirely.

### Logic confirmed correct — worth porting:

- Maturation curve: starts 50%, +0.714%/day to 100% over 70 days.
- Acceleration mechanics: 8 max, +5% each, cost doubles from 0.01 SOL, 3-day cooldown.
- Reward pool split: 10% treasury / 54% hash winners / 31.5% participation / 4.5% lottery, with unmatured-wallet clawback to treasury.
- AMM constant-product swap math (`x·y=k`) with slippage/drain limits, 60% LP / 40% protocol fee split.
- Keeper/indexer immediate unstake (no cooldown), rotation size 7 (governable 3–11), uptime thresholds (90%/95%).
- Time-weighted governance voting (wallet age tiers + activity bonus, not token-weighted) — structure correct, **verify exact tier weights against the whitepaper before reuse.**
- 12-view UI decomposition (Home/Mining/Chapters/Swap/Liquidity/Treasury/AssetBacking/Keepers/Governance/PersonalStats/CommunityStats/HowTo) — reasonable layout to reuse conceptually.

### Logic confirmed WRONG — must be built fresh, not ported:

- Active mining loop (wallets generate/test candidate signatures) — incompatible with §1.2, needs full redesign.
- Plain `SHA256(signature)` hash formula — the exact vulnerability §1.3 fixes.
- Decaying reward (`chapter_decay = 0.95`) — superseded by §1.1.
- `sqrt(attempts)` (0.5 exponent) participation weighting — spec calls for `attempts^0.7`.
- 0.10% AMM fee floor — same bug as §1.4, fix to 0.15%.
- `CHAR_TO_HEX` mapping via `i % 16` over sorted characters — a fake placeholder. Use the real mapping in `chapters.json` (§5).
- Old UI hardcoding numbers that drift from backend truth (e.g. "80% approval" copy vs. actual 60% logic) — build UI copy to always derive from on-chain state, never hardcode duplicated numbers.
- Overengineered keeper/indexer stake model (floor + variable% + cap) — spec is simpler: flat 0.5–2.5 SOL / 1.0–5.0 SOL ranges.
- CLMM-style concentrated-liquidity math — scope creep beyond the specified plain dual constant-product pools; leave out unless explicitly revisited.

---

## 3. Data: `chapters.json`

Extracted and validated against the old repo's copy (programmatic cross-check, zero discrepancies):

- 81 chapters, 5,288 characters total, Wang Bi source.
- Full Chinese text + English translations per chapter, with character start positions.
- **Real hex mapping**: 796 unique characters, each deterministically mapped to a hex digit 0–f, roughly evenly distributed (45–57 characters per digit). This is the genuine table — **not** the fake `i % 16` placeholder from `server.py`.

the dev has this file ready; it needs to land at `data/chapters.json` in this repo (see open items, §7).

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
└── app/                       # UI (built last, per build order)
```

## 5. Build Order

Sequenced so the core mechanism can be reviewed before everything else is built on top of it:

1. **`ARCHITECTURE.md`** — this file. Done first, before any code, so no future session has to re-derive any of this.
2. **`tao-mining`** program — blessing, window/chapter state, passive mining record/finalize flow, the two-part consensus split from §1.3 (fact consensus vs. on-chain-computed outcome).
3. **`tao-keeper`** / **`tao-indexer`** — registries, rotation, staking, the reporting/voting flow that feeds `tao-mining`.
4. **`tao-treasury`**, **`tao-amm`**, **`tao-governance`**.
5. Keeper/indexer daemons (off-chain, watch chain + SQLite + submit votes).
6. UI (fresh build, real wallet-adapter integration, informed by old UI's view layout but none of its code).

**Stop and get sign-off after step 2** before proceeding — don't build the whole stack blind.

## 6. Dev/Test Gameplan

Core principle: devnet SOL is free (faucet); the "costs thousands of dollars" fear only applies to mainnet. Never iterate on mainnet — deploy there once, at the end, with high confidence.

Three-tier ladder:

1. **Local validator (`solana-test-validator`)** — ~90% of iteration happens here. Unlimited free airdropped SOL. Can **clone real mainnet programs/accounts** (`--clone <address> --url mainnet-beta`) — forks the real Jupiter program and real USDC mint state locally, interacted with using fake airdropped SOL. Zero cost, zero network dependency, real bytecode. Slots/time can be warped so 3-hour windows and 12-hour meditations don't require real waiting.
2. **Devnet** — once local tests pass. Real network latency, multiple independently-run keeper/indexer daemons across machines, real wallet UX. Free but faucet-rate-limited/flaky — for network-realism checks, not rapid iteration.
3. **Mainnet** — one deploy, after a sustained clean run through tiers 1–2.

**Simulation bot** (needed because mining is passive — ambient transaction behavior can't be unit-tested alone): a Node/TS script (`@solana/web3.js`, lives in `sim/`) that generates many keypairs, airdrops them SOL, blesses a subset, fires real transactions at randomized intervals (transfers, swaps against the protocol's own AMM), and runs the real indexer/keeper daemons against the same validator — a genuine end-to-end integration harness, and the best way to stress-test the delayed-blockhash mining logic under real slot progression.

**Where this actually runs:** this project is being built from a cloud sandbox that can compile and `cargo check` Rust/Anchor code (crates.io is reachable) but cannot install the Solana CLI, the `anchor` CLI, or run `solana-test-validator` (those installers are blocked here). Tiers 1–3 above run on the dev's WSL machine. See `docs/WALKTHROUGHS.md` for exact setup and per-milestone commands.

## 7. Open Items / Housekeeping

- [ ] `data/chapters.json` needs to be added to this repo — the dev has it ready.
- [ ] Confirm the four `-v2.md` whitepaper docs are added to `docs/` (only the passover doc has been provided into this session so far) and confirm they read 0.15% AMM floor, not 0.10% (§1.4).
- [ ] A GitHub fine-grained PAT was pasted directly into a prior chat and used once to clone the old (abandoned) repo. **If it's still active, revoke/rotate it** — it's been exposed in conversation history.
- [ ] New repo: use a read-only or scoped, short-expiration, single-repo fine-grained PAT. Revoke after each session where practical, or at least after major milestones.
- [ ] Old repo (`sehnsucht-pixel/tao-protocol`) can be deleted once `chapters.json` is confirmed carried forward.

---

*This file supersedes `docs/TAO-PASSOVER.md` as the live source of truth. The passover doc is retained for audit trail only — if they ever disagree, this file wins and the passover doc should be corrected or annotated, not silently trusted.*
