#!/usr/bin/env bash
# A chain nobody runs yet (decisions 13N, 13P, 19B) end to end on test timing: fresh chain
# -> the programs set up with NO operators and Genesis not started -> the site + simulated
# users -> one owner's wallet joins three keepers and an indexer from the operator download
# -> the keepers start Genesis themselves, and only when they should -> windows open and
# settle -> checks. Needs `npm ci --prefix app` (the bundler). About 8 minutes; exit 0 = PASS.
set -uo pipefail
cd "$(dirname "$0")/../.."
# (14F) The operators below reach the node, and the site, at this machine's network
# address - as a laptop reaches the tower's once its firewall lets the home network in.
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-genesis.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
