# TAO Protocol

A Solana protocol that reveals the Tao Te Ching one character at a time through passive crypto mining. No team allocation, no VC funding, 100M TAO total supply.

**Start here:** [`ARCHITECTURE.md`](./ARCHITECTURE.md) — every architectural decision, the build order, and open items. Read it before touching any code in `programs/`.

**Setting up your machine / running tests / pushing to GitHub:** [`docs/WALKTHROUGHS.md`](./docs/WALKTHROUGHS.md).

## Layout

See ARCHITECTURE.md §4 for the full repo layout and §6 for build order. In short: `programs/` holds six Anchor programs, `tao-mining` is first and is the security-critical core (blessing + passive mining + the delayed-blockhash anti-grinding fix), everything else is scaffolded but intentionally not yet implemented.

## Status

`tao-mining`'s win/loss engine and window lifecycle work and are tested end to end against a local validator (`anchor test -- --features test-timing`, 6 passing; the flag shortens 3-hour windows to 60 seconds for testing — see docs/WALKTHROUGHS.md §3.3):

- **Window lifecycle (§1.8):** `start_genesis` → countdown → `open_window` → window duration → `close_window` reveals the character → next window (after a 12h meditation at chapter ends). Keeper-driven, on-chain timestamps.
- **Win/loss engine (§1.3):** a blessed wallet's ordinary transaction (passive mining) → 2-of-3 keeper consensus → 32-slot resolution delay → on-chain outcome against the real Tao Te Ching character sequence at 1/16 odds, independently re-derived off-chain by the test from the SlotHashes sysvar.
- **Guards, all tested:** bad fact seed, non-keeper, duplicate vote, resolving before consensus / before the delay / twice, unblessed wallets, transactions sent before blessing, transactions outside the window's open period, windows opening during countdown / overlapping / closing early.
- **Rust unit tests** (`cargo test -p tao-mining --lib`): skipped-slot handling in `resolve_outcome`, and the chapter-boundary/meditation rule across all 5,288 characters.

**Not yet implemented** (tracked in ARCHITECTURE.md §5/§7), in build order: blessing economics (0.1 SOL + per-window slot limit), maturation & acceleration, then `finalize_window` + automatic payouts + the TAO SPL mint.
