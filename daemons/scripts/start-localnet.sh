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
# 64F: the programs' folder - target/deploy (the test-timing build), or another build's
# (ZIRAN_DEPLOY_DIR=target/sim-deploy: the 10x build, for measuring the daemons' reads).
DEPLOY="${ZIRAN_DEPLOY_DIR:-target/deploy}"
if pgrep -x solana-test-val >/dev/null || pgrep -f "solana-test-validator" >/dev/null; then
  echo "a solana-test-validator is already running - stop it first (daemons/scripts/stop-localnet.sh)"
  exit 1
fi
for p in ziran_mining ziran_keeper ziran_indexer ziran_treasury ziran_amm ziran_governance ziran_practice_exchange ziran_outside_dex; do
  [ -f "$DEPLOY/$p.so" ] || { echo "missing $DEPLOY/$p.so - run: anchor build -- --features test-timing"; exit 1; }
done

rm -rf "$ZIRAN_HOME"
mkdir -p "$ZIRAN_HOME"
AUTH=$(solana-keygen pubkey ~/.config/solana/id.json)
ARGS=()
for p in ziran_mining ziran_keeper ziran_indexer ziran_treasury ziran_amm ziran_governance ziran_practice_exchange ziran_outside_dex; do
  id=$(grep "^$p = " Anchor.toml | cut -d'"' -f2)
  ARGS+=(--upgradeable-program "$id" "$DEPLOY/$p.so" "$AUTH")
done
# A program from outside the repo, for a check that needs it (e2e-market: Raydium's, 61H):
# ZIRAN_EXTRA_PROGRAM="<address> <path to .so>".
if [ -n "${ZIRAN_EXTRA_PROGRAM:-}" ]; then
  read -r xid xso <<<"$ZIRAN_EXTRA_PROGRAM"
  [ -f "$xso" ] || { echo "ZIRAN_EXTRA_PROGRAM: no file $xso"; exit 1; }
  ARGS+=(--upgradeable-program "$xid" "$xso" "$AUTH")
fi
# An account a check needs on the chain from the start: ZIRAN_EXTRA_ACCOUNT="<address> <json file>".
if [ -n "${ZIRAN_EXTRA_ACCOUNT:-}" ]; then
  read -r aid ajson <<<"$ZIRAN_EXTRA_ACCOUNT"
  [ -f "$ajson" ] || { echo "ZIRAN_EXTRA_ACCOUNT: no file $ajson"; exit 1; }
  ARGS+=(--account "$aid" "$ajson")
fi
nohup solana-test-validator --reset --quiet --ledger "$ZIRAN_HOME/ledger" "${ARGS[@]}" \
  --account 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE tests/fixtures/pyth-sol-usd.json \
  > "$ZIRAN_HOME/validator.log" 2>&1 &
for i in $(seq 1 60); do
  if solana slot -u localhost >/dev/null 2>&1; then echo "local validator ready (ledger in $ZIRAN_HOME/ledger)"; exit 0; fi
  sleep 1
done
echo "validator did not start - see $ZIRAN_HOME/validator.log"
exit 1
