# The Ziran site (89A)

Mint chapter NFTs, mine with them, and watch the Tao Te Ching revealed. React and Vite;
it reads the chain directly through the client library (`../client`, 89B) - there is no
server in between. On a play chain a practice wallet in the browser signs (89F).

## Playing on the tower (89E)

    bash deploy/play.sh start        # the play build, Metaplex Core, Genesis from 道, chores, the site
    bash deploy/play.sh status
    bash deploy/play.sh logs
    bash deploy/play.sh stop

Then open `http://<the tower's Tailscale address>:5173` on the laptop or phone. The play
build has 6-minute windows (1-minute draws), 2-minute meditations, 2 hours to mature, and
production's difficulty: 24-bit seats, tickets from 10 bits with a floor of 8.

`ZIRAN_PLAY_BUILD=test-timing bash deploy/play.sh start` uses the test build instead
(60-second windows, easy puzzles): a quick check that everything works, not for playing.

## Pages

- **Home** - the character being revealed, its chapter so far, how to take part, and what
  the site did for you.
- **Mint** - the draw now running; making tickets (drillx in Web Workers,
  `public/drillx/`); your tickets. Wins mint and losses refund by themselves.
- **Mine** - the miner (SHA-256 in Web Workers, `src/workers/seat.ts`): most-matured
  NFTs first, a seat sent at 50 proofs or 30 seconds before the window ends, last seats
  paid as their rolls come in.
- **My NFTs** - each NFT's card, maturation and last seat; settling.
- **Supply** - minted so far against what has been offered, and the most that can still exist.
- **Chapters** - the 81 chapters; a revealed chapter opens its page.

`public/drillx/` holds the browser build of drillx made by `tools/drillx-wasm` (see its
README to rebuild it); `src/generated/` is the program's interface, copied in by
`deploy/play.sh` from `target/idl`.
