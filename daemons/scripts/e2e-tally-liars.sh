#!/usr/bin/env bash
# False wallet tallies found and punished (66E; piece 2: 68A-68H; piece 3: 69A-69H) on test
# timing: a fresh chain, nine honest keeper daemons and an indexer that serves a planted false
# list; the keepers turn the list away and accuse the indexer (a strike), then challenge the
# false tallies five keepers vouch for - one entry and the whole tally - judge them and slash
# the vouchers; a true tally's challenge lapses. About 8-20 minutes (the true tally's
# challenge has to lapse); exit code 0 = PASS. See daemons/scripts/e2e-tally-liars.ts.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
ZIRAN_PER_TRANSACTION=1 ZIRAN_KEEPERS=9 NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-tally-liars.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
