#!/usr/bin/env bash
# False facts found and punished (28C, 36A-36I, 37A-37H) end to end on test timing: nine
# keepers (six of them in on a lie) and an indexer run the real software; five liars vouch
# for a transaction that never happened, and the honest software must notice, challenge,
# judge and slash them by itself - and challenge nothing while every fact is true. About
# 15 minutes; exit 0 = PASS.
set -uo pipefail
cd "$(dirname "$0")/../.."
daemons/scripts/start-localnet.sh || exit 1
ZIRAN_PER_TRANSACTION=1 ZIRAN_KEEPERS=9 NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-liars.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
