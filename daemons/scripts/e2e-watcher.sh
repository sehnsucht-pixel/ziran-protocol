#!/usr/bin/env bash
# The auto-pause watcher's signal path end to end (uses a TEST-ONLY daemon setting to
# fake a violation): fresh local validator -> setup -> 7 keepers -> 4 of 7 "see" it (no
# pause) -> 5 of 7 (pause) -> stays paused.
# About 4 minutes; exit code 0 = PASS.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-watcher.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
