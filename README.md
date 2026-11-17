# Ziran Protocol

*2026-11-05.* One Solana program that reveals the Tao Te Ching (道德經), one character every three hours, 5,288 windows in all, by proof of work. People earn chapter NFTs with tickets in each window's draws; every NFT then mines the window's character, up to 50 proofs a window, and is paid in ZIRAN for what it found. At most 100M ZIRAN, every unit mined. No team share, no sale, no treasury, no fees, no governance; the rules are fixed at deploy and the code is frozen a year after mainnet.

[`ARCHITECTURE.md`](./ARCHITECTURE.md) holds every decision, dated, and is the source of truth; where anything else disagrees with it or with the code, those win.

## Read more

| Document | What it is |
| --- | --- |
| [Vision whitepaper](./docs/ZIRAN-Vision-Whitepaper-v3.md) | Why the protocol exists, how it works, and what it is not |
| [Tokenomics](./docs/ZIRAN-Tokenomics-v3.md) | The supply, the pay rule with a worked example, the NFTs, what taking part costs |
| [User guide](./docs/ZIRAN-User-Guide-v3.md) | The site, page by page: Mint, Mine, NFTs, You, Community |
| [Technical architecture](./docs/ZIRAN-Technical-Architecture-v3.md) | The program's accounts, instructions, randomness and pay, and the software around it |
| Security reviews ([first](./docs/security/2026-11-review.md), [second](./docs/security/2026-11-09-review.md)) and [threat model](./docs/THREAT-MODEL.md) | What was checked, what was found, what is accepted, what's still open |
| [Walkthroughs](./docs/WALKTHROUGHS.md) | Tools, tests, the play chain, the native miner, the simulator, the patch routine |
| [Simulator reports](./docs/sim/) | All of Genesis under five kinds of community |
| [`docs/archive/`](./docs/archive/) | The documents of the design before the 2026-11-02 overhaul, kept as written |

## Where it stands

- **The program** is built and tested; it runs on the dev's play chain.
- **The site** runs against the play chain, with a practice wallet; its build for real wallets is checked against the play chain with a stand-in wallet.
- **The NFTs' art and metadata,** and ZIRAN's metadata, are on Arweave.
- **Two internal security reviews** are done (2026-11-04 and 2026-11-09), and their fixes are in.
- **To come:**
  - devnet: a fresh deploy for testers, with the genesis record stating every rule (146C);
  - mainnet's upgrade key in a Squads vault with a 7-day time lock - the dev alone, every upgrade a week in public (146B-146F);
  - the native miner's downloads, with the public release at mainnet (118D);
  - an outside audit;
  - a lawyer's view (77P);
  - mainnet, with a public countdown to Genesis;
  - a bug bounty at launch.

## Repository

- `programs/ziran` - the program (Anchor 0.32.1).
- `client/` - the TypeScript client: addresses, readers, instruction builders, the rules mirrored, the wallet-history and community readers, the chore runner.
- `app/` - the site (React and Vite), with the 81 chapter pages in `app/public/chapters/`.
- `tools/`:
  - `ziran-miner`, the native miner;
  - `ziran-ticket`, a ticket solver for the tests;
  - `drillx-wasm`, the browser's drillx;
  - `ziran-sim`, the Genesis simulator.
- `deploy/`:
  - the tower's play chain (`play.sh`);
  - the program's chain tests (`test-ziran.sh`);
  - ZIRAN's metadata (`token/`) and the NFTs' files (`nft/`);
  - the upload-only key (`upload-key.mjs`).
- `data/chapters.json` - the text: 81 chapters, 5,288 characters, with an English translation.
- `design/ui/` - the agreed look of the site.
- `tests/`:
  - `tests/ziran/`: the program on local chains;
  - `tests/*.ts`: chain-free checks of the site, the chapter pages and the docs' numbers.

## Running the tests

```
cargo test --release -p ziran
```
```
npm test
```
```
bash deploy/test-ziran.sh
```

Details, and the rest, in the [walkthroughs](./docs/WALKTHROUGHS.md).

## Links

- Domain: `ziranprotocol.org`
- Code: `sehnsucht-pixel/ziran-protocol` on GitHub, made public at mainnet
- Discord: <https://discord.gg/WNVHTUjv8M>

No other channels are official.
