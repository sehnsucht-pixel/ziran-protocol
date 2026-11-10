#!/usr/bin/env bash
# Builds the new program (programs/ziran) as a test build, starts a local chain with
# only it loaded, runs its tests (tests/ziran), and stops the chain (80B, 80E).
# (The programs before the overhaul were removed in 101A.)
#
# Run from the repo root:  bash deploy/test-ziran.sh
# Optional: a test file name to run just that one, e.g.  bash deploy/test-ziran.sh clock
# Each test file gets a fresh local chain: every file initializes the protocol itself.
set -euo pipefail
cd "$(dirname "$0")/.."

PROGRAM_ID="71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW"
WALLET="${ANCHOR_WALLET:-$HOME/.config/solana/id.json}"
LEDGER=".anchor/ziran-test-ledger"
PORT=8899
# Metaplex Core, built from its public source at the commit tagged core-mainnet-beta on
# 2026-11-02 (82C), once, and kept in target/ (never committed).
CORE_ID="CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
CORE_COMMIT="8c5cee35199a7d103e181de7b13f2e20b1e20103"
CORE_DIR="target/fixtures/mpl-core"
CORE_SO="target/fixtures/mpl_core_program-$CORE_COMMIT.so"

if [ ! -f "$WALLET" ]; then
  echo "No wallet at $WALLET (solana-keygen new makes one)." >&2
  exit 1
fi
if curl -s "http://127.0.0.1:$PORT" -o /dev/null; then
  echo "Something is already using port $PORT - stop that chain first." >&2
  exit 1
fi

echo "== Building the test build"
cargo-build-sbf --manifest-path programs/ziran/Cargo.toml --tools-version v1.56 --features "test-timing localnet" >/dev/null
mkdir -p target/idl target/types
# --features localnet: the interface carries the local-test address, as the build does (121A).
anchor idl build -p ziran -o target/idl/ziran.json -t target/types/ziran.ts -- --features localnet >/dev/null 2>&1
# The ticket solver the tests mint with (83A).
cargo build --release -q --manifest-path tools/ziran-ticket/Cargo.toml

if [ ! -f "$CORE_SO" ]; then
  echo "== Building Metaplex Core from source, once (a few minutes)"
  rm -rf "$CORE_DIR"
  mkdir -p "$CORE_DIR"
  git -C "$CORE_DIR" init -q
  git -C "$CORE_DIR" remote add origin https://github.com/metaplex-foundation/mpl-core
  git -C "$CORE_DIR" fetch -q --depth 1 origin "$CORE_COMMIT"
  git -C "$CORE_DIR" checkout -q FETCH_HEAD
  # Its pinned host toolchain isn't needed: the program builds with Solana's own.
  rm -f "$CORE_DIR/rust-toolchain.toml"
  if ! cargo-build-sbf --manifest-path "$CORE_DIR/programs/mpl-core/Cargo.toml" --tools-version v1.56 >"$CORE_DIR/build.log" 2>&1; then
    echo "Building Metaplex Core failed - see $CORE_DIR/build.log" >&2
    exit 1
  fi
  cp "$CORE_DIR/target/deploy/mpl_core_program.so" "$CORE_SO"
fi

start_chain() {
  rm -rf "$LEDGER"
  mkdir -p "$(dirname "$LEDGER")"
  # --limit-ledger-size: the default keeps only 10,000 shreds of history, which a long test
  # (the crowd's 12 windows) outgrows - its oldest NFT's pay history was pruned (102).
  solana-test-validator --quiet --reset --ledger "$LEDGER" --rpc-port "$PORT" --limit-ledger-size 1000000 \
    --upgradeable-program "$PROGRAM_ID" target/deploy/ziran.so "$WALLET" \
    --bpf-program "$CORE_ID" "$CORE_SO" >/dev/null 2>&1 &
  VALIDATOR=$!
  local up=no
  for _ in $(seq 1 60); do
    if solana -u "http://127.0.0.1:$PORT" cluster-version >/dev/null 2>&1; then up=yes; break; fi
    sleep 1
  done
  if [ "$up" != yes ]; then
    echo "The local chain didn't start - see $LEDGER/validator.log" >&2
    exit 1
  fi
  # Let the first few slots pass so recent block hashes exist.
  sleep 3
}
stop_chain() {
  kill "$VALIDATOR" 2>/dev/null || true
  wait "$VALIDATOR" 2>/dev/null || true
  VALIDATOR=""
}
VALIDATOR=""
trap '[ -n "$VALIDATOR" ] && stop_chain' EXIT

FILES=()
for f in tests/ziran/*.ts; do
  # helpers.ts holds shared steps, not tests.
  [ "$(basename "$f")" = helpers.ts ] || FILES+=("$f")
done
if [ $# -gt 0 ]; then FILES=("tests/ziran/$1.ts"); fi
FAILED=0
for f in "${FILES[@]}"; do
  echo "== $f, on a fresh local chain"
  start_chain
  if ! ANCHOR_PROVIDER_URL="http://127.0.0.1:$PORT" ANCHOR_WALLET="$WALLET" \
    npx ts-mocha -p ./tsconfig.json -t 1000000 "$f"; then
    FAILED=1
  fi
  stop_chain
done
exit $FAILED
