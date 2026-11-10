# The Ziran site (89A)

Mint chapter NFTs, mine with them, and watch the Tao Te Ching revealed. React and Vite;
it reads the chain directly through the client library (`../client`, 89B) - there is no
server in between. On a play chain a practice wallet in the browser signs (89F).

## Playing on the tower (89E, 92J-92K)

On the tower it runs as the `ziran` account, through the `z` shortcut, with the whole
command in quotes. The shortcut, pasted once into a terminal (or kept with
`declare -f z >> ~/.bashrc`):

    z() { sudo runuser -u ziran -- env HOME=/opt/ziran PATH="/opt/ziran/tools/node/bin:/opt/ziran/tools/bin:/opt/ziran/tools/solana-release/bin:/opt/ziran/tools/cargo/bin:/usr/local/bin:/usr/bin:/bin" CARGO_HOME=/opt/ziran/tools/cargo RUSTUP_HOME=/opt/ziran/tools/rustup GIT_SSH_COMMAND="ssh -i /opt/ziran/.ssh/ziran_deploy -o IdentitiesOnly=yes -o UserKnownHostsFile=/opt/ziran/.ssh/known_hosts -o StrictHostKeyChecking=yes" bash -c "cd /opt/ziran/ziran-protocol && $1"; }

Then:

    z 'bash deploy/play.sh setup'      # tools, the play wallet, packages (once; checks and skips what's there)
    z 'bash deploy/play.sh pull'       # the latest code from GitHub
    z 'bash deploy/play.sh start'      # a FRESH chain: the play build, Metaplex Core, Genesis from 道, chores, the site
    z 'bash deploy/play.sh site'       # rebuild and restart only the site - the game keeps going
    z 'bash deploy/play.sh status'
    z 'bash deploy/play.sh logs'
    z 'bash deploy/play.sh stop'

Then open `http://<the tower's Tailscale address>:5173` on the laptop or phone. The play
build has 6-minute windows (1-minute draws), 2-minute meditations, 2 hours to mature, and
production's difficulty: 24-bit seats, tickets from 10 bits with a floor of 8.

`ZIRAN_PLAY_BUILD=test-timing bash deploy/play.sh start` uses the test build instead
(60-second windows, easy puzzles): a quick check that everything works, not for playing.

## Play build and other builds (102D)

`deploy/play.sh` builds the site with `VITE_ZIRAN_PLAY=1`: a practice wallet kept in the
browser, and `?rpc=` to point it at a chain (`src/build.ts`). Any other build talks to one
fixed chain (`VITE_ZIRAN_RPC`), ignores `?rpc=`, and keeps no key. For the play site by hand:
`VITE_ZIRAN_PLAY=1 npx vite build`.

The build checks itself (120F, `buildRefusal` in `src/build.ts`, run by `vite.config.ts`):

- `VITE_ZIRAN_PLAY` is `1` or unset - nothing else;
- a play build is never for a public address (`VITE_ZIRAN_SITE_URL`);
- any other build sets `VITE_ZIRAN_RPC`, and unless that chain is on the same computer (a check
  against a local chain), the program's interface in `src/generated/` must be the one committed
  for its chain in `deploy/program-addresses.json` (`VITE_ZIRAN_CHAIN`, devnet by default) -
  so a play chain's leftover interface never goes into a real site.

And the page checks itself as it starts: a play build at a public address doesn't run, and a
build for a real chain refuses a chain whose genesis record says it runs a test or play build.

## The native miner (98A-98J)

Mint looks for `ziran-miner` on `127.0.0.1:47681` (`src/native.ts`) and makes its tickets
there when it's found ("Native miner connected"), back in the browser's workers if it stops.
The wallet in the page still signs every ticket. For the play site, start it on the same computer
as the browser with `--allow-origin http://<the tower's Tailscale address>:5173`, and see
`tools/ziran-miner/README.md`.

## Pages

- **Home** - the character being revealed (hidden as "?" until its window closes, 92L), its
  chapter so far with the English unfolding (92F), your mining at a glance (92H), how to
  take part, and what the site did for you.
- **Mint** - the draw now running; making tickets (drillx in Web Workers,
  `public/drillx/`); your tickets. Wins mint and losses refund by themselves.
- **Mine** - the miner (SHA-256 in Web Workers, `src/workers/seat.ts`): most-matured
  NFTs first, a seat sent at 50 proofs or 30 seconds before the window ends, last seats
  paid as their rolls come in; a live view of the hashes being tried against the target
  and each proof landing in its seat (92G).
- **My NFTs** - each NFT's card, maturation and last seat; settling. `#/nfts/<number>`
  opens any NFT in full (93C): who holds it, its lifetime totals (kept on the NFT, 93B) and
  its pay history, read from the chain when asked (93A).
- **Supply** - minted so far against what has been offered, and the most that can still exist.
- **Chapters** - the 81 chapters with their English titles, the chapter under way with its
  English unfolding; a revealed chapter opens its page.

The work keeps going in a hidden tab (92B-92E): every step reads the time fresh, waiting
happens in a worker (`src/timer.ts`, `src/workers/clock.ts`), every call to the chain has a
20-second limit, a watchdog restarts ticket making or mining that stops moving, and "Keep
screen awake" holds the screen on (browsers allow that only on https:// pages).
`node deploy/play-check.mjs` checks it against a running play chain with the tab hidden.

`public/drillx/` holds the browser build of drillx made by `tools/drillx-wasm` (see its
README to rebuild it); `src/generated/` is the program's interface, copied in by
`deploy/play.sh` from `target/idl`.
