#!/usr/bin/env bash
# Runs the practice chain in the foreground, for ziran-localnet.service (DDDDDDD).
# A new ledger gets the six Ziran Protocol programs (as built in target/deploy) and the Pyth
# SOL/USD stand-in the tests use; an existing ledger is simply resumed, so a restart
# never loses the chain. deploy/setup-chain.sh wipes it for a fresh start.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH=/opt/ziran/tools/solana-release/bin:$PATH
LEDGER="${ZIRAN_HOME:-/var/lib/ziran}/ledger"
ARGS=()
if [ ! -f "$LEDGER/genesis.bin" ]; then
  AUTH=$(solana-keygen pubkey "$HOME/.config/solana/id.json")
  for p in ziran_mining ziran_keeper ziran_indexer ziran_treasury ziran_amm ziran_governance ziran_practice_exchange ziran_outside_dex; do
    [ -f "target/deploy/$p.so" ] || { echo "missing target/deploy/$p.so - run deploy/update.sh"; exit 1; }
    id=$(grep "^$p = " Anchor.toml | cut -d'"' -f2)
    ARGS+=(--upgradeable-program "$id" "target/deploy/$p.so" "$AUTH")
  done
  ARGS+=(--account 7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE tests/fixtures/pyth-sol-usd.json)
  echo "starting a NEW practice chain in $LEDGER"
else
  echo "resuming the practice chain in $LEDGER"
fi
# Warnings only, streamed to the system log (capped in size - SSSSSS).
export RUST_LOG="${RUST_LOG:-solana=warn}"
# Transaction history: the validator's default keeps only 10,000 shreds (about 30 minutes
# here), too little to look into a problem found hours later (5f-ii-a follow-up, C).
# 45 million shreds keeps about 2 days at 10x: a slot holds about 100 shreds and about
# 290 KB on disk here, so up to about 125 GB (dev, 2026-09-30: the tower has the room).
# Note which settings this chain was started with, so update.sh can tell when a change
# to this script needs a chain restart (5f-ii-b, F).
mkdir -p "$LEDGER" && sha256sum "$0" | cut -c1-16 > "$LEDGER/started-with"
exec solana-test-validator --ledger "$LEDGER" --limit-ledger-size "${ZIRAN_LEDGER_SHREDS:-45000000}" --log "${ARGS[@]}"
