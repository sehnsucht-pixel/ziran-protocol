#!/usr/bin/env bash
# The stall alarm end to end (JJJJJJJJ), replaying the tower's stress-run failure:
# fresh local validator -> setup -> 7 keepers run windows -> every keeper's SOL is
# drained -> windows stop closing -> each keeper sends a "protocol stalled" alert and
# nobody signals a pause -> the keepers are refilled -> the clock runs again.
# About 6 minutes; exit code 0 = PASS.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-stall.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
