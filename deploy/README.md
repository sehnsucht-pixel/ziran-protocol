# deploy/

*Last updated 2026-11-10 (121).*

- `play.sh` - the play chain on the tower: `setup | pull | start | site | stop | status | logs`,
  run as the `ziran` account with the `z` shortcut. See `app/README.md`. The site and the chain's
  network ports listen on the tower's Tailscale address only, and the chore runner signs with a
  key of its own (`~/.ziran-play/chores.json`), not the play wallet that deployed the program
  (120M). The chain's RPC (8899, 8900) and faucet (9900) listen on every address however the
  validator is started, so on the tower the firewall keeps the home network off them, once,
  in the dev's own account:

      sudo ufw insert 1 deny proto tcp from 192.168.0.0/24 to any port 8899,8900,9900,5173

- `devnet.sh` - Ziran on devnet, step by step (121): see **Devnet** below.
- `devnet/` - what `devnet.sh build` writes and you commit: `ziran.json`, the interface the
  devnet site is built with (121B), and `build.txt`, the build's commit and hash.
- `program-addresses.json` - the program's address on devnet and mainnet. A site built for one
  of those chains must carry that program's interface (120F); `devnet.sh key` writes devnet's.
- `play-check.mjs` - a check of the site left working in a hidden tab, on a running play chain.
- `test-ziran.sh` - builds the program with Metaplex Core, starts a local chain with only them,
  runs `tests/ziran`, and stops the chain.
- `token/` - ZIRAN's metadata file and its one-time upload (`upload-metadata.mjs`).
- `nft/` - the NFTs' stills, traits and one-time upload (`upload-nfts.mjs`); see its README.
- `upload-key.mjs` - the upload-only key both uploads sign with (101, Z-07): made on first use at
  `~/ziran-keys/arweave-upload.json`, never the deployer's.

The install, update, operator-download, practice-chain, devnet-deploy and devnet-site scripts
from before the overhaul were removed in 101A (they're in git history).

## Devnet (119G-119J, 121)

All on the laptop, in WSL, from `~/ziran-protocol`. Every step says what it will do and asks
you to type `yes` before it spends anything; each can be run again. `bash deploy/devnet.sh
status` shows where you are.

**What it costs:** about 9 SOL stays spent (the program's rent about 5.8, the almanac's about
3.2), and the deploy needs about 5.8 more for a moment, back at once. Have about **15.4 SOL** on
the laptop key before `deploy`; the step checks.

**Before you start**
1. Docker Desktop running on Windows, with *Settings → Resources → WSL integration* on for your
   Ubuntu.
2. `bash deploy/devnet.sh setup` - the Solana tools (as the tower's) and `solana-verify`.
3. The transmuted upload (119P): `deploy/nft/transmuted-uri.txt` and `transmuted-art-uri.txt`
   filled, committed and pushed. `build` refuses while any link file is empty.
4. Optional but steadier for the deploy's many writes: a Helius devnet address,
   `export ZIRAN_DEVNET_RPC="https://devnet.helius-rpc.com/?api-key=<your key>"`. Use a key
   that isn't the site's (the site's is locked to its domain).

**A fresh deploy** (126P, 144): a new program at a new address, Genesis again - when the
program's accounts change shape, or for a fresh start for testers. Run 1's program and its NFTs
stay where they are until closed.
1. `bash deploy/devnet.sh key --fresh` - keeps the deployed program's key as
   `~/ziran-keys/devnet-program-run1.json` (run2, run3... later) and makes a new one, its address
   written in as below. Commit and push.
2. `bash deploy/devnet.sh close-old` - now lists run 1's program: close it for its SOL (about 5.8),
   which the deploy needs. Its NFTs can't be mined after.
3. Then `build` (commit and push it), `deploy` and `init` as below - `build` first: `deploy` and
   `init` refuse the last address's build (144b). A program already at the address that isn't the
   build is upgraded by `deploy`. Skip `squads` on devnet (123A).

**The steps**
1. `bash deploy/devnet.sh key` - makes the program key in `~/ziran-keys/devnet-program.json`
   and writes its address into the program, the client and `program-addresses.json`. Commit and
   push. (Back the key up with the upload key; after the deploy it has no power.)
2. `bash deploy/devnet.sh build` - the verifiable build of the pushed commit, in Docker
   (several minutes the first time), and `deploy/devnet/ziran.json` and `build.txt`. Commit and
   push those.
3. `bash deploy/devnet.sh deploy` - deploys with the laptop key as the upgrade authority, then
   checks the deployed program's hash against the build's.
4. `bash deploy/devnet.sh init "2026-11-16 18:00 CST"` - Genesis's start, with its time zone,
   at least 24 hours ahead. It shows the time back in UTC and US Central before you confirm,
   then makes the almanac, sets up Genesis, writes ZIRAN's token metadata, and reads it all
   back - every line should say `ok`.
5. **In the same sitting,** the Squads multisig (119H: the laptop key, your phone wallet, a paper
   key kept offline; 2 of 3). Make it at app.squads.so on devnet, copy its **vault** address
   (Squads shows it on the multisig's page - not the multisig's own address), and run
   `bash deploy/devnet.sh squads <vault address>`.
6. `bash deploy/devnet.sh verify` - any time, the deployed program against the build.
7. `bash deploy/devnet.sh close-old` - the seven retired programs of 2026-10-24 and any leftover
   deploy buffers, closed for their SOL (119J). It lists them and asks for each. Ziran's own
   program is never on the list.

## Mainnet (154)

`bash deploy/mainnet.sh <step>` runs devnet.sh's steps for mainnet: its own program key
(`~/ziran-keys/mainnet-program.json`), build record and interface (`deploy/mainnet/`), its address
in `program-addresses.json`, and **your** mainnet node, which it requires:
`export ZIRAN_MAINNET_RPC="https://mainnet.helius-rpc.com/?api-key=<your key>"`. A devnet node is
refused, and there's no `key --fresh`: there's one mainnet program. The program's address line in
`lib.rs` is marked with its chain; after `mainnet.sh key` it's mainnet's, so a devnet build would
need `devnet.sh key` first (devnet stays as deployed until it's retired).

**What it costs:** about 20 SOL on the laptop key: about 10 stays (the program's rent and the
almanac's), the rest comes back once the upload's buffer closes; priority fees on top are small
(`ZIRAN_PRIORITY`, micro-lamports a compute unit, default 20,000). The uploads below are paid
from the upload key's SOL if Turbo's free tier is used up - cents.

**The sitting, in order** (one command at a time; each step says what it will do and asks first):
1. The uploads, before the build - their links are built into the program:
   - `node deploy/nft/upload-nfts.mjs --rewrite --pay` - the NFTs' chapter files again, with the
     maturation line (154F); the stills and pages already up are reused.
   - `node deploy/token/upload-metadata.mjs --replace --pay` - ZIRAN's metadata with the site's
     address (154A).
   - Commit and push `deploy/nft` and `deploy/token`.
2. `bash deploy/mainnet.sh key` - commit and push what it writes.
3. `bash deploy/mainnet.sh build` (Docker running) - commit and push `deploy/mainnet/`.
4. `bash deploy/mainnet.sh deploy` - the program, with the laptop key as its upgrade authority.
   It uploads to a buffer whose key is kept (`~/ziran-keys/mainnet-buffer.json`), checks that the
   buffer holds the build byte for byte, and only then deploys from it (156A). If the upload comes
   up short it says how many bytes still differ: run it again to carry on in the same buffer, or
   give the buffer up for its SOL with `bash deploy/mainnet.sh close-old`.
5. `bash deploy/mainnet.sh init "<start time with its zone>"` - at least 24 hours ahead; 2-3 days
   gives time to announce it (154C).
6. Same sitting: `bash deploy/mainnet.sh squads <multisig> <vault>` - both addresses as Squads
   shows them (Settings: the multisig; Home: the vault). The script reads the multisig from the
   chain and refuses one with a config authority, fewer than 2 approvals or a time lock under 7
   days (604,800 seconds - set it in Squads first if it isn't); it works the vault out from the
   multisig and refuses if it isn't the one you gave. Then the upgrade key is the vault's. There's
   no rehearsal: the Squads app runs only on mainnet (146G), so the checks stand in for one.
   The Squads app signs only with a browser wallet. To approve with the laptop key, from the
   terminal (`cargo install squads-multisig-cli --locked` once): `squads-multisig-cli proposal-vote
   --rpc-url "$ZIRAN_MAINNET_RPC" --program-id SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf --keypair
   ~/.config/solana/id.json --multisig-pubkey <multisig> --transaction-index <n> --action Approve`,
   with the number Squads' Transactions page shows; then Execute in the app.
7. `bash deploy/mainnet.sh verify`, and `bash deploy/mainnet.sh status`.
8. The site - its own Vercel project, `ziran-mainnet`, for `ziranprotocol.org`:
   `npx vercel link --project ziran-mainnet` (a new project the first time), then the settings as
   devnet's below but `VITE_ZIRAN_RPC` = `https://solana-rpc.publicnode.com` (157B: Solana's public
   mainnet node answers websites "403 Access forbidden"), `VITE_ZIRAN_CHAIN` = `solana:mainnet`,
   `VITE_ZIRAN_SITE_URL` = `https://ziranprotocol.org`; `npx vercel deploy --prod`;
   `npx vercel domains add ziranprotocol.org`. Back to devnet's project: `npx vercel link --project
   ziran-devnet`.
9. Make the repository public, so the build can be checked (below, with `deploy/mainnet/build.txt`).

**Done 2026-11-28 (steps 1-8):** the program `DVmYp2c18Z7SLTetpszTGTWNT3TeJ1Y2wmCBNu89URzV`, verified
against `deploy/mainnet/build.txt`; its upgrade key the Squads vault
`J7nrZJSCkJFKv2utdhioVNuKpfG8oZ4Mfqoyqagh9yiq` (multisig `CQsKVbaTUES2YP1YXMC8mtBzw6UJpmVvhSrfgjZdY9gS`,
2 of 3, 7 days); Genesis from 2026-11-30 00:00 UTC; the site at ziranprotocol.org. Step 9 done 2026-11-29.

**Checking a build yourself** (146D). Anyone can rebuild the program and compare it with what's
deployed (the repository is public since 2026-11-29). The tools are pinned: Solana command line
2.3.0, Anchor 0.32.1, platform tools v1.56 (`build.txt` says which made each build); the build
itself runs in Docker, so the same commit gives the same program wherever it's built.
1. Clone the repository at the commit `deploy/mainnet/build.txt` (or `deploy/devnet/build.txt`) names.
2. `solana-verify build --library-name ziran --cargo-build-sbf-args="--tools-version v1.56"`
3. `solana-verify get-executable-hash target/deploy/ziran.so` - the build's fingerprint.
4. `solana-verify get-program-hash -u <chain> <program address>` - the deployed program's. The
   two match if the deployed program is that commit's.

**A Squads vault's upgrade** (146B-146F; mainnet, and devnet to practise): the program's upgrade
authority is the vault, so an upgrade is a proposal. Write the new program to a buffer
(`solana program write-buffer target/deploy/ziran.so`), hand the buffer's authority to the vault
(`solana program set-buffer-authority <buffer> --new-buffer-authority <vault>`), propose the upgrade
in Squads (its program-upgrade page - check Squads' own docs for where it is today), approve it with 2 of the 3 keys, wait out the time lock -
7 days on mainnet, the pending upgrade public all the while - and execute it. Then
`bash deploy/mainnet.sh verify`.

**The site on Vercel**, from the laptop with Vercel's command-line tool, as the old site was (53C),
once step 2 is pushed. `vercel.json` at the repository's top installs the repository's and the
site's packages and builds the site, which reads `deploy/devnet/ziran.json`; `.vercelignore` keeps
the upload to what the site needs (about 12 MB - not the local chains, builds and packages). From
`~/ziran-protocol`, `npx` in front of each command (no install needed):
1. `npx vercel login`, then `npx vercel link`: a new project (`ziran-devnet`), the directory `./`.
2. The three settings, each `npx vercel env add <NAME> --environment production`, type *Config*:
   - `VITE_ZIRAN_RPC` = the chain's **public** node, `https://api.devnet.solana.com` (136F): visitors
     look through it; anyone doing work - tickets, mining, helping - adds their own node in the
     wallet panel (136B). No paid key goes here: every `VITE_` value is in the site's public code.
     (Before 136 this held the dev's Helius key - to change it, `npx vercel env rm VITE_ZIRAN_RPC
     production`, then add it again; and retire that key in Helius, as it's in the old builds' code.)
   - `VITE_ZIRAN_CHAIN` = `solana:devnet`;
   - `VITE_ZIRAN_SITE_URL` = `https://devnet.ziranprotocol.org`.
   Not `VITE_ZIRAN_PLAY`. A build with anything wrong stops and says why (120F).
3. `npx vercel deploy --prod` - it ends with the site's `....vercel.app` address.
4. `npx vercel domains add devnet.ziranprotocol.org` (if the old protocol's project still has it,
   remove it there first, in its Settings -> Domains). Add the record Vercel shows in Cloudflare's
   DNS for ziranprotocol.org: a CNAME named `devnet`, **DNS only** (grey cloud).
5. Later changes: `git pull`, then `npx vercel deploy --prod` again.

The site works with the program from the moment `init` is done: before Genesis it shows the
countdown.

*Checked here on a local chain (121H):* every step with a stand-in program key, laptop key and
vault; the site built from a fresh copy as Vercel does, reading Genesis's countdown. *Not
checked here:* the Docker build (Docker's image registry isn't reachable from here), ZIRAN's
token metadata (Metaplex's Token Metadata program doesn't run on a local chain), a real Squads
vault, and devnet itself. If any of those stops, its error says where; send it over.
