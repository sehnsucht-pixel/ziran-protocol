#!/usr/bin/env bash
# The simulator end to end with one vote per wallet per window (66; piece 4 of 66, 70F-70H):
# as e2e-sim.sh, but the chain switches to wallet tallies from window 1, the simulator checks
# each wallet's tally against its own count, the site's history must agree with the chain,
# and the report is written to $ZIRAN_HOME/e2e-sim-tallies-report.txt. About 15 minutes;
# exit code 0 = PASS.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
ZIRAN_E2E_TALLIES=1 NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-sim.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
