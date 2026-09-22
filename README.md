# TAO Protocol

A Solana protocol that reveals the Tao Te Ching one character at a time through passive crypto mining. No team allocation, no VC funding, 100M TAO total supply.

**Start here:** [`ARCHITECTURE.md`](./ARCHITECTURE.md) — every architectural decision, the build order, and open items. Read it before touching any code in `programs/`.

**Setting up your machine / running tests / pushing to GitHub:** [`docs/WALKTHROUGHS.md`](./docs/WALKTHROUGHS.md).

## Layout

See ARCHITECTURE.md §4 for the full repo layout and §6 for build order. In short: `programs/` holds six Anchor programs, `tao-mining` is first and is the security-critical core (blessing + passive mining + the delayed-blockhash anti-grinding fix), everything else is scaffolded but intentionally not yet implemented.

## Status

`tao-mining`'s win/loss engine works: initialize, bless_wallet, open_window, submit_fact, resolve_outcome, checking each mining attempt against the real Tao Te Ching character sequence (`data/chapters.json` → `character_hex_table.rs`) at the correct 1/16 odds (ARCHITECTURE.md §1.3). Type-checks and passes `cargo clippy` cleanly. **Not yet built for BPF or run against a local validator** — needs the Solana CLI + Anchor CLI, not installable in the sandbox this was scaffolded in. See `docs/WALKTHROUGHS.md`.

**Not yet implemented** (tracked in ARCHITECTURE.md §5/§7): blessing SOL collection + per-chapter slot decay, the window-level reward-distribution instruction (`finalize_window`) + SPL token mint, the maturation/acceleration formula, and window/meditation timing enforcement. There's also one open policy conflict — the AMM fee floor is 0.15% per the original passover handoff vs. 0.10% per all four delivered whitepaper docs (ARCHITECTURE.md §1.4) — that needs a decision, not a guess.
