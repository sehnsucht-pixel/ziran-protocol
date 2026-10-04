#!/usr/bin/env bash
# The operator kit end to end (operator kit, piece 3) on test timing: fresh chain -> setup -> 7 keepers
# + the indexer + the results server + simulated users -> an eighth keeper and a second
# indexer join as a person would, work, leave and withdraw -> checks.
# About 10 minutes; exit code 0 = PASS.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-operator.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
