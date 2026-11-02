# Ziran Protocol

*Last updated 2026-10-25.*

Ziran Protocol is a Solana protocol that reveals the Tao Te Ching (道德經) one character at a time, one character every 3-hour window, through passive mining. The token is ZIRAN: 100M total supply, capped on-chain. There is no team allocation and no VC funding; every ZIRAN is mined.

This page says what the protocol is and where it stands today. Every decision, with its reasons, is in [`ARCHITECTURE.md`](./ARCHITECTURE.md), which is the source of truth; where anything else disagrees with it or with the code, those win. The build log that used to be this page is now [`docs/BUILD-HISTORY.md`](./docs/BUILD-HISTORY.md).

## How it works, in brief

- **Blessing.** A wallet joins by giving a one-time 0.1 SOL blessing gift while a window is open. Each window has a limited number of blessing slots (`82 − chapter`, 215,859 over Genesis). The gift goes to the protocol's own liquidity (part may first top up the deposit float that pays the keepers' record deposits), never to a person.
- **Passive mining.** After that, the wallet's ordinary transactions are its mining attempts; nothing extra to run. Each attempt wins at 1 in 16, decided by a roll from the blocks after the window's reporting deadline. Only a wallet's first 50 transactions in a window count, and a wallet wins the hash share at most once a window.
- **Rewards.** Each window's ZIRAN is split 54% to hash winners, 31.5% by participation (attempts^0.7), 4.5% by lottery and 10% to the treasury, then scaled by each wallet's maturation.
- **Maturation and acceleration.** A wallet starts at 50% and reaches 100% over 70 days. An acceleration adds 5%; the first costs 0.1 SOL, each next one 1.5 times the last, at most 7, 3 days apart.
- **Keepers and indexers.** Independent operators run the protocol. Indexers watch blessed wallets and sign each wallet's list of attempts; once a window closes, its keepers on duty check each list against the chain and confirm it by a 2/3 vote - one vote per wallet per window - then prove the winning attempts, open and close windows, and run every chore. (Older windows on the practice chain were confirmed one transaction at a time; the switch is made at a set window.) Operators stake SOL (keepers 1-5, indexers 0.5-2.5), are paid daily from the protocol's fees, and lose their stake for provable lies. A new keeper waits 14 days ("seasoning") before it can be drawn for duty. Genesis needs 3 keepers and an indexer.
- **Protocol-owned liquidity.** Blessing gifts, accelerations, slashed stake and the treasury's 10% are paired into the protocol's own ZIRAN/SOL and ZIRAN/USDC pools. The swap fee is 0.30% (governance can set 0.10-0.50%). On the protocol's own liquidity, 40% of fees paid in SOL/USDC go to operations (treasury 50%, keepers 40%, indexers 10%); the rest stays in the pool.
- **The Eternal Journey.** After all 5,288 characters are revealed (Genesis), minting ends for good and the text cycles again in ceremonial windows. From then on, 40% of the ZIRAN fees the protocol's own liquidity earns goes to a burn vault, burned at each chapter end, never taking supply below 10M ZIRAN.
- **Governance.** Any blessed wallet can propose a change to one of seven settings, within fixed bounds, with a 2 SOL bond; votes are weighted by time since blessing. Code upgrades need 2/3 of weighted votes, a 10% quorum, at least 100 voters and a 2-day timelock. The economics and the text are locked in a permanent genesis record.
- **No wind-down in the first 12 months.** A wind-down (by a 60% vote of blessed wallets, by 2/3 of seasoned keepers during a pause, or by a pause lasting 14 days) is not possible for 12 months after Genesis starts. After a wind-down, any holder can burn ZIRAN for its proportional share of the protocol's SOL and USDC.

## Where it stands (2026-10-25)

- **On Solana devnet.** The 6 production programs were deployed on 2026-10-24 under the Ziran names, with the practice exchange (devnet's stand-in for a USDC route). The addresses and build hashes are in [`deploy/devnet/deployment.json`](./deploy/devnet/deployment.json) and [`deploy/devnet/build-hashes.txt`](./deploy/devnet/build-hashes.txt); the programs are verifiable builds.
- **Genesis has not started.** It waits for the founding keepers: 3 keepers and an indexer.
- **The public devnet site:** <https://devnet.ziranprotocol.org>. Connect Phantom, Solflare, Backpack or any standard Solana wallet. Devnet SOL is free test money from QuickNode's faucet (the wallet sheet's "Get devnet SOL" opens it); about 0.5 SOL covers a blessing, a few accelerations, swaps and votes.
- **Upgrade keys.** On devnet the deploying wallet still holds the programs' upgrade keys; they are handed to governance at mainnet launch, so no person can change the code after that.
- **A practice chain** on the dev's machine runs the 10x build with simulated users for long runs and measurements.

**Still open before mainnet** (the full list is ARCHITECTURE.md §7):

- a real Jupiter route for SOL→USDC conversion, and the real Pyth SOL/USD account, exercised on devnet or a mainnet fork;
- an outside security audit, and a bug bounty at launch;
- handing every upgrade key to governance, rehearsed at the end of devnet, and the stricter lane for code upgrades (higher quorum, longer timelock; numbers not set yet), settled with that rehearsal;
- the remaining security items in [`docs/THREAT-MODEL.md`](./docs/THREAT-MODEL.md): independent sentinels, outflow circuit breakers, fuzzing, development tokens revoked, branch protection once the repo is public;
- keeper throughput measured;
- operators' node use as users grow (streaming, and the watchers idea) - the standing reads that repeated on a timer were cut on 2026-10-27 (64A-64G), to be confirmed on devnet;
- whether anyone may fill in for missing seasoned keepers, and what happens to the deposit float at a wind-down;
- burn-to-claim from the site (the programs have it; the page doesn't yet).

## Official links

- Devnet site: <https://devnet.ziranprotocol.org>
- Domain: `ziranprotocol.org`
- Code: `sehnsucht-pixel/ziran-protocol` on GitHub, made public at mainnet launch
- Discord: <https://discord.gg/WNVHTUjv8M>

No other channels are official.

## Documents

| Document | What it is |
| --- | --- |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | Every decision, dated, and the open items (§7). The source of truth. |
| [`docs/ZIRAN-Vision-Whitepaper-v2.md`](./docs/ZIRAN-Vision-Whitepaper-v2.md) | Why the protocol exists and what it means. |
| [`docs/ZIRAN-User-Guide-v2.md`](./docs/ZIRAN-User-Guide-v2.md) | How to take part: blessing, mining, swapping, voting, operating. |
| [`docs/ZIRAN-Tokenomics-v2.md`](./docs/ZIRAN-Tokenomics-v2.md) | Supply, rewards, fees, liquidity and burns, with worked numbers. |
| [`docs/ZIRAN-Technical-Architecture-v2.md`](./docs/ZIRAN-Technical-Architecture-v2.md) | How the programs and off-chain software fit together. |
| [`docs/THREAT-MODEL.md`](./docs/THREAT-MODEL.md) | Who might attack the protocol, what defends it, and what's still to build. |
| [`docs/BUILD-HISTORY.md`](./docs/BUILD-HISTORY.md) | The build log up to 2026-10-12, kept as written. |
| [`docs/DEVNET-SHAKEDOWN.md`](./docs/DEVNET-SHAKEDOWN.md) | The private devnet run before testers: what to check, when, and the go/no-go. |
| [`docs/WALKTHROUGHS.md`](./docs/WALKTHROUGHS.md) | Setting up a machine, building, testing, and git. |
| [`daemons/README.md`](./daemons/README.md) | The keeper and indexer software and the site's server. |
| [`deploy/README.md`](./deploy/README.md) | Installing and running on a machine; the operator download; devnet deploys and the devnet site. |
| [`sim/README.md`](./sim/README.md) | The simulator and its scenarios. |
| [`design/ui/README.md`](./design/ui/README.md) | The agreed look of the app. |

## Repo layout

- `programs/` - 8 Anchor programs:
  - 6 production: `ziran-mining` (blessing, windows, mining, rewards, the ZIRAN mint; the security-critical core), `ziran-keeper`, `ziran-indexer`, `ziran-treasury`, `ziran-amm`, `ziran-governance`;
  - `ziran-practice-exchange` - stand-in USDC for practice chains and devnet; never on mainnet;
  - `ziran-outside-dex` - an outside market for arbitrage tests; practice chains only, not on devnet or mainnet.
- `daemons/` - the keeper and indexer software and the site's results server.
- `app/` - the web app (React), including the 81 chapter pages in `app/public/chapters/`.
- `sim/` - simulated users for practice-chain runs.
- `deploy/` - install, update and check scripts, the operator download, devnet deploy and site scripts, token metadata.
- `design/` - the agreed UI look (`design/ui/`).
- `data/` - `chapters.json`, the canonical text (81 chapters, 5,288 characters).
- `tests/` - TypeScript tests: the programs on a local chain, the daemons, the site and the app.

## Testing

- **359 TypeScript test cases** in `tests/` (359 passed at the last full run on a local chain, about 30 minutes, 2026-11-01).
- **176 Rust unit tests** in the programs on the default build (74 in `ziran-mining`).
- 14 end-to-end checks in `daemons/scripts/` run keepers, indexers, the site and simulated users together on a fresh local chain. A fresh practice chain counts one wallet at a time from its first window (74A), and so do the checks (74B), except the three of the per-transaction way and the switch: `e2e-tallies.sh` (a window the per-transaction way, the switch, then a per-wallet window the daemons vote, prove and close, and what the site shows at each step, 66/67/69/70), `e2e-tally-liars.sh` (false tallies and a lying indexer caught and punished by the daemons, 68/69) and `e2e-liars.sh` (false facts). The simulator's check (`e2e-sim.sh`) checks its users wallet by wallet, with the site and the report (70).

The commands are in [`docs/WALKTHROUGHS.md`](./docs/WALKTHROUGHS.md) §3.
