# deploy/

*Last updated 2026-11-10 (120M).*

- `play.sh` - the play chain on the tower: `setup | pull | start | site | stop | status | logs`,
  run as the `ziran` account with the `z` shortcut. See `app/README.md`. The site and the chain's
  network ports listen on the tower's Tailscale address only, and the chore runner signs with a
  key of its own (`~/.ziran-play/chores.json`), not the play wallet that deployed the program
  (120M). The chain's RPC (8899, 8900) and faucet (9900) listen on every address however the
  validator is started, so on the tower the firewall keeps the home network off them, once,
  in the dev's own account:

      sudo ufw insert 1 deny proto tcp from 192.168.0.0/24 to any port 8899,8900,9900,5173

- `program-addresses.json` - the program's address on devnet and mainnet. A site built for one
  of those chains must carry that program's interface (120F); `devnet.sh` will write devnet's.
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
