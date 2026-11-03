#!/usr/bin/env bash
# Builds the new program (programs/ziran) as a test build, starts a local chain with
# only it loaded, runs its tests (tests/ziran), and stops the chain (80B, 80E).
# The old programs and their tests aren't touched.
#
# Run from the repo root:  bash deploy/test-ziran.sh
# Optional: a test file name to run just that one, e.g.  bash deploy/test-ziran.sh clock
set -euo pipefail
cd "$(dirname "$0")/.."

PROGRAM_ID="71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW"
WALLET="${ANCHOR_WALLET:-$HOME/.config/solana/id.json}"
LEDGER=".anchor/ziran-test-ledger"
PORT=8899

if [ ! -f "$WALLET" ]; then
  echo "No wallet at $WALLET (solana-keygen new makes one)." >&2
  exit 1
fi
if curl -s "http://127.0.0.1:$PORT" -o /dev/null; then
  echo "Something is already using port $PORT - stop that chain first." >&2
  exit 1
fi

echo "== Building the test build"
cargo-build-sbf --manifest-path programs/ziran/Cargo.toml --tools-version v1.56 --features test-timing >/dev/null
mkdir -p target/idl target/types
anchor idl build -p ziran -o target/idl/ziran.json -t target/types/ziran.ts >/dev/null 2>&1

echo "== Starting a local chain"
rm -rf "$LEDGER"
mkdir -p "$(dirname "$LEDGER")"
solana-test-validator --quiet --reset --ledger "$LEDGER" --rpc-port "$PORT" \
  --upgradeable-program "$PROGRAM_ID" target/deploy/ziran.so "$WALLET" >/dev/null 2>&1 &
VALIDATOR=$!
trap 'kill $VALIDATOR 2>/dev/null; wait $VALIDATOR 2>/dev/null || true' EXIT
UP=no
for _ in $(seq 1 60); do
  if solana -u "http://127.0.0.1:$PORT" cluster-version >/dev/null 2>&1; then UP=yes; break; fi
  sleep 1
done
if [ "$UP" != yes ]; then
  echo "The local chain didn't start - see $LEDGER/validator.log" >&2
  exit 1
fi
# Let the first few slots pass so recent block hashes exist.
sleep 3

echo "== Running the tests"
FILES="tests/ziran/*.ts"
if [ $# -gt 0 ]; then FILES="tests/ziran/$1.ts"; fi
ANCHOR_PROVIDER_URL="http://127.0.0.1:$PORT" ANCHOR_WALLET="$WALLET" \
  npx ts-mocha -p ./tsconfig.json -t 1000000 $FILES
