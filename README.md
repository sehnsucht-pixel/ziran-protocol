# TAO Protocol

A Solana protocol that reveals the Tao Te Ching one character at a time through passive crypto mining. No team allocation, no VC funding, 100M TAO total supply.

**Start here:** [`ARCHITECTURE.md`](./ARCHITECTURE.md) — every architectural decision, the build order, and open items. Read it before touching any code in `programs/`.

**Setting up your machine / running tests / pushing to GitHub:** [`docs/WALKTHROUGHS.md`](./docs/WALKTHROUGHS.md).

## Layout

See ARCHITECTURE.md §4 for the full repo layout and §6 for build order. In short: `programs/` holds six Anchor programs, `tao-mining` is first and is the security-critical core (blessing + passive mining + the delayed-blockhash anti-grinding fix), everything else is scaffolded but intentionally not yet implemented.

## Status

`tao-mining`'s win/loss engine and window lifecycle work and are tested end to end against a local validator (`anchor test -- --features test-timing`, 8 passing; the flag shortens 3-hour windows to 60 seconds for testing — see docs/WALKTHROUGHS.md §3.3):

- **Window lifecycle (§1.8):** `start_genesis` → countdown → `open_window` → window duration → `close_window` reveals the character → next window (after a 12h meditation at chapter ends). Keeper-driven, on-chain timestamps.
- **Blessing (§1.5):** the wallet signs and pays exactly 0.1 SOL into the liquidity vault (a program PDA with no withdrawal path; replaced by direct AMM deposit once `tao-amm` exists), only while a window is open, up to `82 − chapter` slots per window — tested by filling all 81 slots of a chapter-1 window and having the 82nd refused.
- **Maturation & acceleration (§1.7):** exactly 50% → 100% over 70 days (integer fixed-point); `accelerate` costs 0.01 SOL doubling each time (8 max) into the same vault, no wait before the first, 3 days between, refused at 100%.
- **Win/loss engine (§1.3):** a blessed wallet's ordinary transaction (passive mining) → 2-of-3 keeper consensus → 32-slot resolution delay → on-chain outcome against the real Tao Te Ching character sequence at 1/16 odds, independently re-derived off-chain by the test from the SlotHashes sysvar.
- **Guards, all tested:** blessing before any window / between windows / twice, bad fact seed, non-keeper, duplicate vote, resolving before consensus / before the delay / twice, unblessed wallets, transactions sent before blessing, transactions outside the window's open period, windows opening during countdown / overlapping / closing early.
- **Rust unit tests** (`cargo test -p tao-mining --lib`): skipped-slot handling in `resolve_outcome`, the chapter-boundary/meditation rule across all 5,288 characters, the blessing-slot formula summing to exactly 215,859, and the maturation/acceleration math at production values (70 days, 3-day cooldown).

**Not yet implemented** (tracked in ARCHITECTURE.md §5/§7), in build order: `finalize_window` + automatic payouts + the TAO SPL mint.
