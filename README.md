# TAO Protocol

A Solana protocol that reveals the Tao Te Ching one character at a time through passive crypto mining. No team allocation, no VC funding, 100M TAO total supply.

**Start here:** [`ARCHITECTURE.md`](./ARCHITECTURE.md) — every architectural decision, the build order, and open items. Read it before touching any code in `programs/`.

**Setting up your machine / running tests / pushing to GitHub:** [`docs/WALKTHROUGHS.md`](./docs/WALKTHROUGHS.md).

## Layout

See ARCHITECTURE.md §4 for the full repo layout and §6 for build order. In short: `programs/` holds six Anchor programs, `tao-mining` is first and is the security-critical core (blessing + passive mining + the delayed-blockhash anti-grinding fix), everything else is scaffolded but intentionally not yet implemented.

## Status

`tao-mining` has a working skeleton (initialize, bless_wallet, open_window, submit_fact, resolve_outcome) that type-checks and passes `cargo clippy` cleanly. It has **not** been built for BPF or run against a local validator yet — that step needs the Solana CLI + Anchor CLI, which aren't installable in the sandbox this was scaffolded in. See WALKTHROUGHS.md.
