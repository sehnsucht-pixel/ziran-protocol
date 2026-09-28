#!/usr/bin/env bash
# The daemons' end-to-end check in one command: fresh local validator -> setup ->
# indexer + 7 keeper daemons (plus a lying indexer) carry windows 0-4 to settlement ->
# checks -> validator stopped.
# Needs: anchor build -- --features test-timing   (about 8-10 minutes; exit code 0 = PASS)
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
