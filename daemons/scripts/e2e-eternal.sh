#!/usr/bin/env bash
# The Eternal Journey chores end to end (uses the TEST-ONLY fast-forward, so it needs
# a test-timing build): fresh local validator -> setup -> 7 keeper daemons -> jump to
# the end of Genesis -> keepers carry it into the Eternal Journey and burn chapter 1.
# About 6-8 minutes; exit code 0 = PASS.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-eternal.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
