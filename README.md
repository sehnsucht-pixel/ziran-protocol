# TAO Protocol

A Solana protocol that reveals the Tao Te Ching one character at a time through passive crypto mining. No team allocation, no VC funding, 100M TAO total supply.

**Start here:** [`ARCHITECTURE.md`](./ARCHITECTURE.md) — every architectural decision, the build order, and open items. Read it before touching any code in `programs/`.

**Setting up your machine / running tests / pushing to GitHub:** [`docs/WALKTHROUGHS.md`](./docs/WALKTHROUGHS.md).

## Layout

See ARCHITECTURE.md §4 for the full repo layout and §6 for build order. In short: `programs/` holds six Anchor programs, `tao-mining` is first and is the security-critical core (blessing + passive mining + the delayed-blockhash anti-grinding fix), everything else is scaffolded but intentionally not yet implemented.

## Status

`tao-mining`'s win/loss engine works and is tested end to end against a local validator (`anchor test`, 4 passing): initialize, bless_wallet, open_window, submit_fact, resolve_outcome, checking each mining attempt against the real Tao Te Ching character sequence (`data/chapters.json` → `character_hex_table.rs`) at the correct 1/16 odds (ARCHITECTURE.md §1.3). The test sends an ordinary transaction from a blessed wallet (passive mining), reaches 2-of-3 keeper consensus, waits out the 32-slot resolution delay, and independently re-derives the on-chain outcome from the SlotHashes sysvar. It also checks every guard: bad fact seed, non-keeper, duplicate vote, resolving before consensus / before the delay / twice, unblessed wallets, and transactions sent before a wallet was blessed. Skipped-slot handling in `resolve_outcome` is covered by Rust unit tests (`cargo test -p tao-mining --lib`).

**Not yet implemented** (tracked in ARCHITECTURE.md §5/§7): blessing SOL collection + per-chapter slot decay, the window-level reward-distribution instruction (`finalize_window`) + SPL token mint, the maturation/acceleration formula, and window/meditation timing enforcement.
