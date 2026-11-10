#!/usr/bin/env bash
# Play Ziran on a local chain at a human pace (89D, 89E): the play build of the program,
# Metaplex Core, Genesis from 道, the chore runner and the site. Meant for the tower;
# open the site from the laptop or phone at the tower's Tailscale address, port 5173.
#
#   bash deploy/play.sh setup                     tools, the play wallet and packages, once (92J)
#   bash deploy/play.sh pull                      the latest code from GitHub (origin/main)
#   bash deploy/play.sh start [first-character]   start everything (a FRESH chain - a new game)
#   bash deploy/play.sh site                      rebuild and restart only the site; the chain,
#                                                 your NFTs and the chore runner keep going
#   bash deploy/play.sh stop                      stop everything (the chain's data is kept)
#   bash deploy/play.sh status                    what's running
#   bash deploy/play.sh logs                      the chore runner's and the site's last lines
#   bash deploy/play.sh chores-off                stop only the tower's chore runner, so the
#                                                 site's helpers alone keep the chain moving (107K)
#   bash deploy/play.sh chores-on                 start it again, as the backstop (107L)
#
# On the tower it runs as the ziran account only (92K), through the `z` shortcut:
#   z 'bash deploy/play.sh status'
# (ZIRAN_PLAY_ANY_USER=1 lifts that, for a machine without a ziran account.)
#
# The play build can never go to devnet or mainnet: its genesis record says so.
#
# The site and the chain's own network ports listen on the tower's Tailscale address only
# (120M, O-12), not every network it's on (ZIRAN_PLAY_BIND chooses another; without Tailscale,
# this computer only). The chain's RPC (8899, 8900) and faucet (9900) listen on every address
# whatever the validator is told - found testing 120M - so the firewall keeps the home network
# off those (deploy/README.md). The chore runner has a key of its own, not the play wallet
# that deployed the program ($HOME/.ziran-play/chores.json, 120M).
# ZIRAN_PLAY_BUILD=test-timing uses the test build instead (60-second windows, easy
# puzzles) - for a quick check that everything works, not for playing.
set -euo pipefail
cd "$(dirname "$0")/.."

# The tools' versions, as deploy/install.sh pins them.
SOLANA_VERSION=2.3.0
ANCHOR_VERSION=0.32.1
PLATFORM_TOOLS=v1.56
RUST_VERSION=1.95.0
TOOLS="$HOME/tools"
export CARGO_HOME="${CARGO_HOME:-$TOOLS/cargo}" RUSTUP_HOME="${RUSTUP_HOME:-$TOOLS/rustup}"
export PATH="$TOOLS/node/bin:$TOOLS/bin:$TOOLS/solana-release/bin:$CARGO_HOME/bin:$PATH"
DEPLOY_KEY="$HOME/.ssh/ziran_deploy"

PROGRAM_ID="71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW"
CORE_ID="CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d"
CORE_COMMIT="8c5cee35199a7d103e181de7b13f2e20b1e20103"
CORE_DIR="target/fixtures/mpl-core"
CORE_SO="target/fixtures/mpl_core_program-$CORE_COMMIT.so"
WALLET="${ANCHOR_WALLET:-$HOME/.config/solana/id.json}"
HERE="$HOME/.ziran-play"
FEATURE="${ZIRAN_PLAY_BUILD:-play-timing}"
RPC="http://127.0.0.1:8899"
CHORES_KEY="$HERE/chores.json"

running() { [ -f "$HERE/$1.pid" ] && kill -0 "$(cat "$HERE/$1.pid")" 2>/dev/null; }
stop_one() {
  if running "$1"; then
    kill -- "-$(cat "$HERE/$1.pid")" 2>/dev/null || kill "$(cat "$HERE/$1.pid")" 2>/dev/null || true
    echo "stopped $1"
  fi
  rm -f "$HERE/$1.pid"
}
# The address the site and the chain listen on (120M): the Tailscale one, else this computer.
address() {
  if [ -n "${ZIRAN_PLAY_BIND:-}" ]; then echo "$ZIRAN_PLAY_BIND"
  elif command -v tailscale >/dev/null && tailscale ip -4 >/dev/null 2>&1; then tailscale ip -4 | head -1
  else echo 127.0.0.1; fi
}

# Every port the play chain and site use: the chain's RPC and websocket, its faucet, the
# gossip port and the site.
PORTS="8899 8900 9900 8000 5173"
port_taken() { (exec 3<>"/dev/tcp/$(address)/$1") 2>/dev/null || (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# The top-level packages, again whenever package-lock.json has changed (92J).
packages() {
  local stamp="$HERE/npm.stamp" now
  now=$(sha256sum package-lock.json | cut -c1-16)
  if [ ! -d node_modules ] || [ "$(cat "$stamp" 2>/dev/null)" != "$now" ]; then
    echo "== Installing the top-level packages (package-lock.json changed)"
    npm ci --no-audit --no-fund >/dev/null
    mkdir -p "$HERE"; echo "$now" >"$stamp"
  fi
}

# The chore runner's own key (120M): made once, and given play SOL on each chain it runs on.
chores_key() {
  [ -f "$CHORES_KEY" ] || solana-keygen new -s --no-bip39-passphrase -o "$CHORES_KEY" >/dev/null
  local have
  have=$(solana -u "$RPC" balance "$(solana-keygen pubkey "$CHORES_KEY")" 2>/dev/null | awk '{print int($1)}')
  if [ "${have:-0}" -lt 10 ]; then solana -u "$RPC" airdrop 100 "$(solana-keygen pubkey "$CHORES_KEY")" >/dev/null; fi
}

# The site: build it and start it on 5173.
start_site() {
  echo "== Building and starting the site"
  ( cd app && npm ci --no-audit --no-fund >/dev/null && VITE_ZIRAN_PLAY=1 npx vite build >/dev/null )
  # `cd` on its own line: with `cd app && setsid ... &` the pid saved was a subshell's, not
  # the site's, so `stop` missed the site and left it holding 5173 (found 2026-11-04).
  ( cd app
    setsid npx vite preview --host "$(address)" --port 5173 --strictPort >"$HERE/site.log" 2>&1 &
    echo $! >"$HERE/site.pid" )
  for _ in $(seq 1 20); do port_taken 5173 && break; sleep 1; done
  port_taken 5173 || { echo "The site didn't start - see $HERE/site.log"; exit 1; }
}

main() {
if [ "$(id -un)" != ziran ] && [ "${ZIRAN_PLAY_ANY_USER:-}" != 1 ] && id ziran >/dev/null 2>&1; then
  echo "Run this as the ziran account, with your z shortcut:  z 'bash deploy/play.sh ${1:-status}'"
  exit 1
fi
case "${1:-}" in
setup)
  mkdir -p "$TOOLS/bin" "$HERE"
  if [ ! -x "$TOOLS/node/bin/node" ] && ! command -v node >/dev/null; then
    echo "Node isn't installed for this account - put Node 20 or newer at $TOOLS/node (its bin/node)."; exit 1
  fi
  if ! solana --version 2>/dev/null | grep -q "$SOLANA_VERSION"; then
    echo "== Installing the Solana CLI $SOLANA_VERSION"
    ( cd "$TOOLS" && curl -fsSL -o solana.tar.bz2 "https://github.com/anza-xyz/agave/releases/download/v$SOLANA_VERSION/solana-release-x86_64-unknown-linux-gnu.tar.bz2" \
      && rm -rf solana-release && tar xjf solana.tar.bz2 && rm solana.tar.bz2 )
  fi
  echo "solana: $(solana --version)"
  if ! anchor --version 2>/dev/null | grep -q "$ANCHOR_VERSION"; then
    echo "== Installing Anchor $ANCHOR_VERSION"
    curl -fsSL -o "$TOOLS/bin/anchor" "https://github.com/solana-foundation/anchor/releases/download/v$ANCHOR_VERSION/anchor-$ANCHOR_VERSION-x86_64-unknown-linux-gnu"
    chmod +x "$TOOLS/bin/anchor"
  fi
  echo "anchor: $(anchor --version)"
  if [ ! -x "$HOME/.cache/solana/$PLATFORM_TOOLS/platform-tools/rust/bin/rustc" ]; then
    echo "== Installing Solana's platform tools $PLATFORM_TOOLS (a large download)"
    mkdir -p "$HOME/.cache/solana/$PLATFORM_TOOLS/platform-tools"
    curl -fsSL "https://github.com/anza-xyz/platform-tools/releases/download/$PLATFORM_TOOLS/platform-tools-linux-x86_64.tar.bz2" \
      | tar xj -C "$HOME/.cache/solana/$PLATFORM_TOOLS/platform-tools"
  fi
  echo "platform tools: $PLATFORM_TOOLS"
  if ! rustc --version 2>/dev/null | grep -q "$RUST_VERSION"; then
    echo "== Installing Rust $RUST_VERSION"
    curl -fsSL https://sh.rustup.rs | sh -s -- -y -q --no-modify-path --profile minimal --default-toolchain "$RUST_VERSION"
  fi
  echo "rust: $(rustc --version)"
  if [ ! -f "$WALLET" ]; then
    mkdir -p "$(dirname "$WALLET")"
    solana-keygen new -s --no-bip39-passphrase -o "$WALLET" >/dev/null
  fi
  echo "play wallet: $(solana-keygen pubkey "$WALLET")"
  packages
  ( cd app && npm ci --no-audit --no-fund >/dev/null )
  echo "packages: installed"
  echo
  echo "Set up. Start a game with: z 'bash deploy/play.sh start'"
  ;;
pull)
  if [ -f "$DEPLOY_KEY" ]; then
    export GIT_SSH_COMMAND="ssh -i $DEPLOY_KEY -o IdentitiesOnly=yes -o UserKnownHostsFile=$HOME/.ssh/known_hosts -o StrictHostKeyChecking=yes"
  fi
  git fetch -q origin
  git checkout -q --detach origin/main
  echo "code: $(git log --oneline -1)"
  echo "To use it: z 'bash deploy/play.sh site'  (site only, the game keeps going)"
  echo "       or: z 'bash deploy/play.sh stop', then start  (a fresh chain - a new game)"
  ;;
site)
  mkdir -p "$HERE"
  running chain || { echo "The play chain isn't running - start everything with: z 'bash deploy/play.sh start'"; exit 1; }
  # A site built from newer program code than the chain runs sends what the chain doesn't
  # expect (103): then a fresh chain is needed, not just the site. Checked before the
  # running site is stopped, so it stays up.
  if [ -f "$HERE/chain.commit" ] && ! git diff --quiet "$(cat "$HERE/chain.commit")" HEAD -- programs/ 2>/dev/null; then
    echo "The program has changed since this chain started ($(cut -c1-7 "$HERE/chain.commit") -> $(git rev-parse --short HEAD))."
    echo "Start a fresh chain instead:  z 'bash deploy/play.sh stop'  then  z 'bash deploy/play.sh start'"
    exit 1
  fi
  stop_one site
  for _ in $(seq 1 10); do port_taken 5173 || break; sleep 1; done
  if port_taken 5173; then echo "port 5173 is still in use by something else - free it first (sudo lsof -i :5173 shows what)"; exit 1; fi
  echo "== Copying the program's interface for the site"
  mkdir -p app/src/generated
  [ -f target/idl/ziran.json ] && cp target/idl/ziran.json app/src/generated/ziran.json
  start_site
  echo
  echo "The site is back at http://$(address):5173 - reload the page."
  ;;
start)
  FIRST="${2:-0}"
  mkdir -p "$HERE"
  for p in chain chores site; do
    if running "$p"; then echo "already running ($p) - stop first: bash deploy/play.sh stop"; exit 1; fi
  done
  for port in $PORTS; do
    if port_taken "$port"; then
      echo "port $port is already in use by something else - free it first (sudo lsof -i :$port shows what)"; exit 1
    fi
  done
  [ -f "$WALLET" ] || { echo "No wallet at $WALLET - run: z 'bash deploy/play.sh setup'"; exit 1; }
  packages

  echo "== Building the $FEATURE build of the program"
  cargo-build-sbf --manifest-path programs/ziran/Cargo.toml --tools-version v1.56 --features "$FEATURE localnet" --sbf-out-dir target/play >/dev/null
  mkdir -p target/idl target/types
  # The program's interface, which the site and the chores send with. A failure here used to
  # be hidden and leave the old one in place - a site out of step with the program (103).
  rm -f target/idl/ziran.json
  if ! anchor idl build -p ziran -o target/idl/ziran.json -t target/types/ziran.ts -- --features localnet >"$HERE/idl.log" 2>&1 || [ ! -s target/idl/ziran.json ]; then
    echo "The program's interface didn't build - see $HERE/idl.log"; tail -20 "$HERE/idl.log"; exit 1
  fi
  mkdir -p app/src/generated
  cp target/idl/ziran.json app/src/generated/ziran.json
  # Which program this chain runs, so `site` can tell when the code has moved on (103).
  git rev-parse HEAD >"$HERE/chain.commit"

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
  # --limit-ledger-size: the default keeps only 10,000 shreds, so after a day of play a wallet's
  # early transactions were gone and the You page couldn't count them (103). 5,000,000 is at
  # most about 6 GB of disk, reached only by a long game.
  setsid solana-test-validator --quiet --reset --ledger "$HERE/ledger" --bind-address "$(address)" --gossip-host "$(address)" --limit-ledger-size 5000000 \
    --upgradeable-program "$PROGRAM_ID" target/play/ziran.so "$WALLET" \
    --bpf-program "$CORE_ID" "$CORE_SO" >"$HERE/chain.log" 2>&1 &
  echo $! >"$HERE/chain.pid"
  for _ in $(seq 1 60); do solana -u "$RPC" cluster-version >/dev/null 2>&1 && break; sleep 1; done
  solana -u "$RPC" cluster-version >/dev/null 2>&1 || { echo "The chain didn't start - see $HERE/chain.log"; exit 1; }
  sleep 3

  echo "== Setting up Genesis (character $((FIRST + 1)), in one minute)"
  npx ts-node -P client/tsconfig.json client/bin/init-play.ts "$RPC" "$WALLET" "$FIRST" 60

  echo "== Starting the chore runner, with its own key"
  chores_key
  setsid npx ts-node -P client/tsconfig.json client/bin/chores.ts "$RPC" "$CHORES_KEY" "$PROGRAM_ID" >"$HERE/chores.log" 2>&1 &
  echo $! >"$HERE/chores.pid"

  start_site
  echo
  echo "Ready. Open http://$(address):5173 on your laptop or phone."
  echo "Stop with: z 'bash deploy/play.sh stop'"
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
chores-off)
  stop_one chores
  echo "The tower's chore runner is off. Windows and draws now move only if a site helper is on."
  ;;
chores-on)
  if running chores; then echo "chores: already running"; exit 0; fi
  running chain || { echo "The chain isn't running - start everything with: bash deploy/play.sh start"; exit 1; }
  chores_key
  setsid npx ts-node -P client/tsconfig.json client/bin/chores.ts "$RPC" "$CHORES_KEY" "$PROGRAM_ID" >>"$HERE/chores.log" 2>&1 &
  echo $! >"$HERE/chores.pid"
  echo "The tower's chore runner is on again, taking turns with any site helpers."
  ;;
logs)
  echo "--- chores"; tail -n 15 "$HERE/chores.log" 2>/dev/null || true
  echo "--- site"; tail -n 5 "$HERE/site.log" 2>/dev/null || true
  ;;
*)
  echo "usage: z 'bash deploy/play.sh setup | pull | start [first-character] | site | stop | status | logs | chores-off | chores-on'"
  exit 1
  ;;
esac
}

# All of it is read before any of it runs, so `pull` can replace this file safely.
main "$@"
exit
