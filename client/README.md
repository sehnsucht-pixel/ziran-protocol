# The client library (86B)

Everything a client needs to talk to the Ziran program: addresses, the clock and draws,
both puzzles, the pay rule, every instruction, a miner's steps, and the chore runner.
The tests, the crowd test and the chore runner use it now; the site and a command-line
miner will.

- `src/schedule.ts`, `src/puzzles.ts`, `src/pay.ts` mirror the program's own rules
  (`schedule.rs`, `draws.rs`, `seats.rs`, `rewards.rs`); the crowd test checks that what
  the client predicts is what the chain does.
- `src/ziran.ts` - the `Ziran` class: instructions and a miner's steps.
- `src/chores.ts` - opens, closes and captures windows and draws (77M). Anyone can run it:

      npx ts-node -P client/tsconfig.json client/bin/chores.ts <rpc-url> <keypair.json> <program-id>

  All three are needed, and it refuses the Solana command line's own key
  (`~/.config/solana/id.json`) and the program's upgrade key: its key signs all the time, so
  give it one of its own with a little SOL (120M).

- `src/node-solver.ts` - solves ticket puzzles with `tools/ziran-ticket` (Node only).
