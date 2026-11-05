# deploy/

*Last updated 2026-11-04 (101A).*

- `play.sh` - the play chain on the tower: `setup | pull | start | site | stop | status | logs`,
  run as the `ziran` account with the `z` shortcut. See `app/README.md`.
- `play-check.mjs` - a check of the site left working in a hidden tab, on a running play chain.
- `test-ziran.sh` - builds the program with Metaplex Core, starts a local chain with only them,
  runs `tests/ziran`, and stops the chain.
- `token/` - ZIRAN's metadata file and its one-time upload (`upload-metadata.mjs`).
- `nft/` - the NFTs' stills, traits and one-time upload (`upload-nfts.mjs`); see its README.
- `upload-key.mjs` - the upload-only key both uploads sign with (101, Z-07): made on first use at
  `~/ziran-keys/arweave-upload.json`, never the deployer's.

The install, update, operator-download, practice-chain, devnet-deploy and devnet-site scripts
from before the overhaul were removed in 101A (they're in git history). A devnet deploy
script for the new program comes with devnet.
