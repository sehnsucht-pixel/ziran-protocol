#!/usr/bin/env bash
# The stress run's mechanics end to end (step 5f-ii-b) on test timing: fresh chain -> setup -> 7 keepers
# + the indexer + a small stress run ("stress-quick", fixed seed) until it stops itself -> checks.
# About 12 minutes; exit code 0 = PASS. Checks the mechanics, not capacity (test timing).
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-stress.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
