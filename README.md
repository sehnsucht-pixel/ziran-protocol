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

- **Live on Solana mainnet since 2026-11-30 00:00 UTC** at <https://ziranprotocol.org>. Program `DVmYp2c18Z7SLTetpszTGTWNT3TeJ1Y2wmCBNu89URzV`, ZIRAN mint `CUoV4CpCXRa7jwQGNyVSLLVhGNhWRW1Qtw8r4zPALyi5`, NFT collection `GiXw5JfmTkTa3SXLfgui8D3PoEkXGd4JWxMMpxw5Zevf`.
- **The upgrade key** is a Squads vault, `J7nrZJSCkJFKv2utdhioVNuKpfG8oZ4Mfqoyqagh9yiq`: 2 of the dev's 3 keys, and every upgrade waits 7 days in public. Bug fixes only, for 12 months; then the key is removed.
- **The build can be checked:** `deploy/mainnet/build.txt` names the commit and the program's hash; how to rebuild it and compare is in [`deploy/README.md`](./deploy/README.md) ("Checking a build yourself").
- **Not audited.** Two internal security reviews (2026-11-04 and 2026-11-09) are done and their fixes are in; no outside firm has audited the program.
- **Devnet** stays up for practice at <https://devnet.ziranprotocol.org> until it's retired.
- **The native miner's downloads** for Windows, Mac and Linux are on the [releases page](https://github.com/sehnsucht-pixel/ziran-protocol/releases), built by GitHub from this source and not code-signed.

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
- Code: `sehnsucht-pixel/ziran-protocol` on GitHub, public since 2026-11-29 (160A: its history was rewritten first, to take the dev's name and email out; [`docs/history-commit-map.txt`](./docs/history-commit-map.txt) maps the old commit IDs to the new)
- Discord: <https://discord.gg/WNVHTUjv8M>

No other channels are official.
