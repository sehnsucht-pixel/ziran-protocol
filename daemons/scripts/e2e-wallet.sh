#!/usr/bin/env bash
# The site with a real wallet, end to end (51I): fresh chain -> setup -> 7 keepers + the
# indexer + the results server treating the chain as devnet -> a headless browser with a
# stand-in wallet blesses, sends SOL (declined, then approved), buys ZIRAN, proposes and
# votes through the page's own buttons -> then measures the site's own reading cost.
# About 15 minutes; exit code 0 = PASS. Needs a Chromium (ZIRAN_CHROMIUM; the sandbox has
# /opt/pw-browsers/chromium) - it runs in the sandbox, not as part of the tower's checks.
set -uo pipefail
cd "$(dirname "$0")/../.."
[ -d node_modules/playwright-core ] || npm install --no-save playwright-core@1.56.1 >/dev/null || exit 1
npm run build --prefix app >/dev/null || exit 1
daemons/scripts/start-localnet.sh || exit 1
NODE_OPTIONS=--no-deprecation npx ts-node daemons/scripts/e2e-wallet.ts
code=$?
daemons/scripts/stop-localnet.sh
exit $code
