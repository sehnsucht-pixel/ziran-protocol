#!/usr/bin/env bash
# Runs the practice chain in the foreground, for tao-localnet.service (DDDDDDD).
# A new ledger gets the six TAO programs (as built in target/deploy) and the Pyth
# SOL/USD stand-in the tests use; an existing ledger is simply resumed, so a restart
# never loses the chain. deploy/setup-chain.sh wipes it for a fresh start.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH=/opt/tao/tools/solana-release/bin:$PATH
LEDGER="${TAO_HOME:-/var/lib/tao}/ledger"
ARGS=()
if [ ! -f "$LEDGER/genesis.bin" ]; then
  AUTH=$(solana-keygen pubkey "$HOME/.config/solana/id.json")
  for p in tao_mining tao_keeper tao_indexer tao_treasury tao_amm tao_governance; do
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
exec solana-test-validator --ledger "$LEDGER" --log "${ARGS[@]}"
