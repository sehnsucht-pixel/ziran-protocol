#!/usr/bin/env bash
# Play Ziran on a local chain at a human pace (89D, 89E): the play build of the program,
# Metaplex Core, Genesis from 道, the chore runner and the site. Meant for the tower;
# open the site from the laptop or phone at the tower's Tailscale address, port 5173.
#
#   bash deploy/play.sh start [first-character]   start everything (a fresh chain)
#   bash deploy/play.sh stop                      stop everything (the chain's data is kept)
#   bash deploy/play.sh status                    what's running
#   bash deploy/play.sh logs                      the chore runner's and the site's last lines
#
# The play build can never go to devnet or mainnet: its genesis record says so.
# ZIRAN_PLAY_BUILD=test-timing uses the test build instead (60-second windows, easy
# puzzles) - for a quick check that everything works, not for playing.
set -euo pipefail
cd "$(dirname "$0")/.."

PROGRAM_ID="71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW"
CORE_ID="CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
CORE_COMMIT="8c5cee35199a7d103e181de7b13f2e20b1e20103"
CORE_DIR="target/fixtures/mpl-core"
CORE_SO="target/fixtures/mpl_core_program-$CORE_COMMIT.so"
WALLET="${ANCHOR_WALLET:-$HOME/.config/solana/id.json}"
HERE="$HOME/.ziran-play"
FEATURE="${ZIRAN_PLAY_BUILD:-play-timing}"
RPC="http://127.0.0.1:8899"

running() { [ -f "$HERE/$1.pid" ] && kill -0 "$(cat "$HERE/$1.pid")" 2>/dev/null; }
stop_one() {
  if running "$1"; then
    kill -- "-$(cat "$HERE/$1.pid")" 2>/dev/null || kill "$(cat "$HERE/$1.pid")" 2>/dev/null || true
    echo "stopped $1"
  fi
  rm -f "$HERE/$1.pid"
}
address() {
  if command -v tailscale >/dev/null && tailscale ip -4 >/dev/null 2>&1; then tailscale ip -4 | head -1
  else hostname -I | awk '{print $1}'; fi
}

case "${1:-}" in
start)
  FIRST="${2:-0}"
  mkdir -p "$HERE"
  for p in chain chores site; do
    if running "$p"; then echo "already running ($p) - stop first: bash deploy/play.sh stop"; exit 1; fi
  done
  for port in 8899 8900 5173; do
    if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then
      echo "port $port is already in use by something else - free it first (sudo lsof -i :$port shows what)"; exit 1
    fi
  done
  [ -f "$WALLET" ] || { echo "No wallet at $WALLET (solana-keygen new makes one)."; exit 1; }

  echo "== Building the $FEATURE build of the program"
  cargo-build-sbf --manifest-path programs/ziran/Cargo.toml --tools-version v1.56 --features "$FEATURE" --sbf-out-dir target/play >/dev/null
  mkdir -p target/idl target/types
  anchor idl build -p ziran -o target/idl/ziran.json -t target/types/ziran.ts >/dev/null 2>&1
  mkdir -p app/src/generated
  cp target/idl/ziran.json app/src/generated/ziran.json

  if [ ! -f "$CORE_SO" ]; then
    echo "== Building Metaplex Core from source, once (a few minutes)"
    rm -rf "$CORE_DIR"; mkdir -p "$CORE_DIR"
    git -C "$CORE_DIR" init -q
    git -C "$CORE_DIR" remote add origin https://github.com/metaplex-foundation/mpl-core
    git -C "$CORE_DIR" fetch -q --depth 1 origin "$CORE_COMMIT"
    git -C "$CORE_DIR" checkout -q FETCH_HEAD
    rm -f "$CORE_DIR/rust-toolchain.toml"
    cargo-build-sbf --manifest-path "$CORE_DIR/programs/mpl-core/Cargo.toml" --tools-version v1.56 >"$CORE_DIR/build.log" 2>&1
    cp "$CORE_DIR/target/deploy/mpl_core_program.so" "$CORE_SO"
  fi

  echo "== Starting the play chain"
  rm -rf "$HERE/ledger"
  setsid solana-test-validator --quiet --reset --ledger "$HERE/ledger" --bind-address 0.0.0.0 \
    --upgradeable-program "$PROGRAM_ID" target/play/ziran.so "$WALLET" \
    --bpf-program "$CORE_ID" "$CORE_SO" >"$HERE/chain.log" 2>&1 &
  echo $! >"$HERE/chain.pid"
  for _ in $(seq 1 60); do solana -u "$RPC" cluster-version >/dev/null 2>&1 && break; sleep 1; done
  solana -u "$RPC" cluster-version >/dev/null 2>&1 || { echo "The chain didn't start - see $HERE/chain.log"; exit 1; }
  sleep 3

  echo "== Setting up Genesis (character $((FIRST + 1)), in one minute)"
  npx ts-node -P client/tsconfig.json client/bin/init-play.ts "$RPC" "$WALLET" "$FIRST" 60

  echo "== Starting the chore runner"
  setsid npx ts-node -P client/tsconfig.json client/bin/chores.ts "$RPC" "$WALLET" >"$HERE/chores.log" 2>&1 &
  echo $! >"$HERE/chores.pid"

  echo "== Building and starting the site"
  ( cd app && npm ci --no-audit --no-fund >/dev/null && npx vite build >/dev/null )
  ( cd app && setsid npx vite preview --host 0.0.0.0 --port 5173 --strictPort >"$HERE/site.log" 2>&1 & echo $! >"$HERE/site.pid" )
  sleep 3
  echo
  echo "Ready. Open http://$(address):5173 on your laptop or phone."
  echo "Stop with: bash deploy/play.sh stop"
  ;;
stop)
  for p in site chores chain; do stop_one "$p"; done
  ;;
status)
  for p in chain chores site; do
    if running "$p"; then echo "$p: running"; else echo "$p: stopped"; fi
  done
  running site && echo "site: http://$(address):5173"
  ;;
logs)
  echo "--- chores"; tail -n 15 "$HERE/chores.log" 2>/dev/null || true
  echo "--- site"; tail -n 5 "$HERE/site.log" 2>/dev/null || true
  ;;
*)
  echo "usage: bash deploy/play.sh start [first-character] | stop | status | logs"
  exit 1
  ;;
esac
