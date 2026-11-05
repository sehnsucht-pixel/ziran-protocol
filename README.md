# Ziran Protocol

*Last updated 2026-11-04. A short page until the docs are rewritten for the new design (99C);
[`ARCHITECTURE.md`](./ARCHITECTURE.md) is the source of truth.*

Ziran Protocol is one Solana program that reveals the Tao Te Ching (道德經), one character
every 3-hour window, 5,288 windows in all (Genesis), through proof of work. Its token is
ZIRAN: at most 100M, every unit mined. No team allocation, no VC funding, no admin keys over
the economics.

## How it works, in brief (76A-98J)

- **Mint an NFT with tickets.** Each window has 6 draws. A ticket is a drillx proof of work
  tied to the wallet; a draw mints one chapter NFT for every 10 tickets (at most 81 tickets
  per NFT slot), its winners picked by blocks nobody could see when the tickets went in. The
  ticket difficulty retargets draw by draw. Mint runs in the browser; a native miner
  (`tools/ziran-miner`) makes tickets many times faster on a laptop or desktop.
- **Mine with the NFT.** An NFT holds a seat: up to 50 SHA-256 proofs a window at 24 bits.
  Each seat's pay is 60% participation, 35% hash wins (1 in 64 a proof) and 5% a lottery,
  scaled by the NFT's maturation.
- **The NFTs** are Metaplex Core assets in one collection, "Ziran · Chapter 12 · #4812", with
  the chapter's interactive page as their art.

## Repo layout

- `programs/ziran` - the program (Anchor 0.32.1).
- `client/` - the TypeScript client library and the chore runner.
- `app/` - the site (React and Vite), with the 81 chapter pages in `app/public/chapters/`.
- `tools/` - `ziran-miner` (the native miner), `ziran-ticket`, `drillx-wasm` (the browser's
  drillx), `ziran-sim` (the Genesis simulator; reports in `docs/sim/`).
- `deploy/` - the tower's play chain (`play.sh`), the program's test run (`test-ziran.sh`),
  ZIRAN's metadata (`token/`) and the NFTs' files (`nft/`).
- `data/chapters.json` - the canonical text (81 chapters, 5,288 characters).
- `design/ui/` - the agreed look of the site.
- `tests/` - `tests/ziran/` on a local chain (`bash deploy/test-ziran.sh`); the chain-free
  checks of the site and the chapter pages in `tests/*.ts` (`npm test`).

Security: the review of 2026-11 ([`docs/security/2026-11-review.md`](./docs/security/2026-11-review.md)) and the threat model
([`docs/THREAT-MODEL.md`](./docs/THREAT-MODEL.md)), both for the new design.

The eight programs, the keeper and indexer daemons, the old simulator and their scripts from
before the overhaul were removed on 2026-11-04 (101A); they're in git history. The other documents
in `docs/` still describe that design until they're rewritten.
