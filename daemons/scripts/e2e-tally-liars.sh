#!/usr/bin/env bash
# False wallet tallies found and punished (66E; piece 2: 68A-68H) on test timing: a fresh
# chain, nine keepers and the indexer; tallies with a made-up entry and with a list nobody
# has are challenged and their vouchers slashed; a true tally's challenge lapses; an
# indexer's false signed per-wallet report earns a strike. About 6-20 minutes (the true
# tally's challenge has to lapse); exit code 0 = PASS. See daemons/scripts/e2e-tally-liars.ts.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
ZIRAN_KEEPERS=9 NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-tally-liars.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
