#!/usr/bin/env bash
# The attempt cap end to end (49A) on test timing: fresh chain -> setup -> 7 keepers + the
# indexer + one bot sending about 60 transactions a window -> 5 settled windows -> checks.
# About 8 minutes; exit code 0 = PASS. With ZIRAN_TEST_IGNORE_CAP=1 the indexer and keepers
# report past the cap, so the check proves the chain holds it by itself.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-cap.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
