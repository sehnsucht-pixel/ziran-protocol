#!/usr/bin/env bash
# One vote per wallet per window end to end (66A-66H, piece 1: 67A-67G) on test timing: a
# fresh chain, the 7 keepers and the indexer, one window the per-transaction way, then the
# switch and a per-wallet window voted, proven, settled and closed. About 6 minutes;
# exit code 0 = PASS. See daemons/scripts/e2e-tallies.ts.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
ZIRAN_PER_TRANSACTION=1 NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-tallies.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
