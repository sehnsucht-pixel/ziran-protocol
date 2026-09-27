#!/usr/bin/env bash
# Step 5a end-to-end check in one command: fresh local validator -> setup -> 7 keeper
# daemons carry windows 0-4 to settlement -> checks -> validator stopped.
# Needs: anchor build -- --features test-timing   (about 8-10 minutes; exit code 0 = PASS)
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-5a.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
