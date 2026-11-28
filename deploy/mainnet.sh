#!/usr/bin/env bash
# Ziran on mainnet (154D): deploy/devnet.sh's steps, for mainnet - its own program key
# (~/ziran-keys/mainnet-program.json), build record and interface (deploy/mainnet/), its address
# in deploy/program-addresses.json, and your mainnet node:
#
#   export ZIRAN_MAINNET_RPC="https://mainnet.helius-rpc.com/?api-key=<your key>"
#   bash deploy/mainnet.sh key | build | deploy | init "<start time>" | squads <multisig> <vault> | verify | status
#
# deploy/README.md, "Mainnet", has the whole sitting in order.
set -euo pipefail
cd "$(dirname "$0")/.."
ZIRAN_CHAIN=mainnet exec bash deploy/devnet.sh "$@"
