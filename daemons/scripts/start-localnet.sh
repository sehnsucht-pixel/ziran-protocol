#!/usr/bin/env bash
# Starts a fresh local validator with the six Ziran Protocol programs (built by
# `anchor build -- --features test-timing`), loaded as upgradeable, plus the Pyth
# SOL/USD stand-in the tests use. Wipes $ZIRAN_HOME (default ~/.ziran/localnet) first:
# keys, databases and logs belong to one chain.
#
#   daemons/scripts/start-localnet.sh          # runs in the background, logs to $ZIRAN_HOME/validator.log
#   daemons/scripts/stop-localnet.sh           # stops it
set -euo pipefail
cd "$(dirname "$0")/../.."

ZIRAN_HOME="${ZIRAN_HOME:-$HOME/.ziran/localnet}"
if pgrep -x solana-test-val >/dev/null || pgrep -f "solana-test-validator" >/dev/null; then
  echo "a solana-test-validator is already running - stop it first (daemons/scripts/stop-localnet.sh)"
  exit 1
fi
for p in ziran_mining ziran_keeper ziran_indexer ziran_treasury ziran_amm ziran_governance ziran_practice_exchange ziran_outside_dex; do
  [ -f "target/deploy/$p.so" ] || { echo "missing target/deploy/$p.so - run: anchor build -- --features test-timing"; exit 1; }
done

rm -rf "$ZIRAN_HOME"
mkdir -p "$ZIRAN_HOME"
AUTH=$(solana-keygen pubkey ~/.config/solana/id.json)
ARGS=()
for p in ziran_mining ziran_keeper ziran_indexer ziran_treasury ziran_amm ziran_governance ziran_practice_exchange ziran_outside_dex; do
  id=$(grep "^$p = " Anchor.toml | cut -d'"' -f2)
  ARGS+=(--upgradeable-program "$id" "target/deploy/$p.so" "$AUTH")
done
nohup solana-test-validator --reset --quiet --ledger "$ZIRAN_HOME/ledger" "${ARGS[@]}" \
  --account 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE tests/fixtures/pyth-sol-usd.json \
  > "$ZIRAN_HOME/validator.log" 2>&1 &
for i in $(seq 1 60); do
  if solana slot -u localhost >/dev/null 2>&1; then echo "local validator ready (ledger in $ZIRAN_HOME/ledger)"; exit 0; fi
  sleep 1
done
echo "validator did not start - see $ZIRAN_HOME/validator.log"
exit 1
