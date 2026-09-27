# TAO daemons (step 5)

Off-chain software that keeps the protocol running: keepers, indexers (5b) and the auto-pause watcher (5d). Decisions are recorded in `ARCHITECTURE.md` §1.23.

## What's here (step 5a)

| Path | What it is |
|---|---|
| `src/keeper.ts` | The keeper daemon. One process per keeper signing key. |
| `src/chain.ts` | Connection, programs, addresses, key files, the on-chain clock. |
| `src/store.ts` | Each daemon's own SQLite file (what it has seen and done). |
| `src/timing.ts` | Timing that isn't stored on-chain (heartbeat period, step-in delays). |
| `idl/` | Copies of the program interface files (`daemons/scripts/sync-idl.sh` refreshes them; `tests/daemons-idl.ts` fails if they drift). |
| `scripts/start-localnet.sh` / `stop-localnet.sh` | A fresh local validator with the six programs. |
| `scripts/localnet-setup.ts` | Sets up a fresh local chain: all programs, 7 keepers and 1 indexer (each with a cold key), Genesis started. |
| `scripts/launch-keepers.ts` | Starts one keeper process per key. Ctrl-C stops them. |
| `scripts/e2e-5a.sh` | The 5a end-to-end check in one command. |

## Where things live

Everything a chain needs lives in `$TAO_HOME` (default `~/.tao/localnet`), never in the repo:

- `keys/<name>.json` — signing keys (what a daemon holds)
- `cold/<name>.json` — cold keys. **Local chains only.** On a real network, cold keys never live on the machine that runs the daemons.
- `data/<name>.sqlite` — each daemon's database
- `logs/<name>.log` — each daemon's log
- `setup.json`, `e2e-5a-report.json`

`start-localnet.sh` wipes `$TAO_HOME`, because keys and databases belong to one chain.

## Running it by hand

```bash
anchor build -- --features test-timing
daemons/scripts/start-localnet.sh
npx ts-node daemons/scripts/localnet-setup.ts
npx ts-node daemons/scripts/launch-keepers.ts      # Ctrl-C to stop
daemons/scripts/stop-localnet.sh
```

## What a keeper does

Every few seconds (2 locally, 10 in production), it reads the chain and does whatever is due:

- a heartbeat once per period;
- opening the next window, drawing its rotation, closing it;
- after the reporting deadline: capturing the window's outcome roll, resolving every confirmed fact, finalizing;
- drawing the lottery, paying out every participant, closing facts for their rent.

**Who does a chore:** the window's on-duty keeper picked by the window's number (the lead). The other on-duty keepers step in one at a time if it's still undone after a delay (10 seconds locally, 2 minutes in production). Off-duty keepers step in last, and only where the program allows them.

**Not yet:** fact reporting (5b), treasury/AMM/governance cranks (5c), the auto-pause watcher (5d), running on Athena as services (5e).
