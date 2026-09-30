#!/usr/bin/env bash
# The simulator end to end (step 5f-ii-a) on test timing: fresh chain -> setup -> 7 keepers
# + the indexer + the simulator ("quick" scenario, fixed seed) -> 8 settled windows -> checks.
# About 12 minutes; exit code 0 = PASS.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-sim.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
