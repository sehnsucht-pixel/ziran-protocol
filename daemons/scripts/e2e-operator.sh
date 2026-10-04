#!/usr/bin/env bash
# The operator kit end to end (operator kit, piece 3) on test timing: fresh chain -> setup -> 7 keepers
# + the indexer + the site + simulated users -> a stranger's keeper and indexer run from
# the operator download, are funded by their owner's wallet, register themselves, work,
# and are left, withdrawn and removed -> checks. Needs `npm ci --prefix app` (the bundler).
# About 10 minutes; exit code 0 = PASS.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-operator.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
