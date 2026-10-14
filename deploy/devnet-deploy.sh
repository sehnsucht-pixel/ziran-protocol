#!/usr/bin/env bash
# The devnet deploy (41E, 41F). Run on the dev's LAPTOP (WSL), from the repository, with
# his keys - never on the tower: the deploying wallet holds the seven upgrade keys (41D).
#
#   deploy/devnet-deploy.sh check    spends nothing: the node is devnet, the seven program
#                                    key files are the addresses in the code, the wallet's
#                                    balance, the tools, and Pyth's SOL/USD freshness
#   deploy/devnet-deploy.sh build    the verifiable devnet build (solana-verify, in Docker),
#                                    and each program's hash, from a clean commit
#   deploy/devnet-deploy.sh deploy   checks again, deploys (or upgrades) the seven programs,
#                                    confirms each deployed program's hash is the build's,
#                                    runs the one-time setup (no operators, Genesis not
#                                    started), checks the genesis record, and writes
#                                    deploy/devnet/deployment.json to commit
#
# Settings (the defaults are what the dev set up):
#   TAO_KEYS      the folder with the seven <program>-keypair.json files   (~/tao-keys/devnet)
#   TAO_DEPLOYER  the deploying wallet: pays, and holds the upgrade keys   ($TAO_KEYS/deployer.json)
#   TAO_RPC       the devnet node                                          (https://api.devnet.solana.com)
set -euo pipefail
cd "$(dirname "$0")/.."

KEYS="${TAO_KEYS:-$HOME/tao-keys/devnet}"
DEPLOYER="${TAO_DEPLOYER:-$KEYS/deployer.json}"
RPC="${TAO_RPC:-https://api.devnet.solana.com}"
PROGRAMS=(tao_mining tao_keeper tao_indexer tao_treasury tao_amm tao_governance tao_practice_exchange)
OUT=deploy/devnet
HASHES=$OUT/build-hashes.txt

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 isn't installed - $2"; }
node_check() { TAO_RPC="$RPC" TAO_KEYS="$KEYS" TAO_DEPLOYER="$DEPLOYER" TAO_HASHES="$HASHES" TAO_CODE="$(git rev-parse --short HEAD)" \
  node -r ts-node/register/transpile-only daemons/scripts/devnet-check.ts "$1"; }
address_of() { node -e "console.log(require('./daemons/idl/$1.json').address)"; }
local_hash() { solana-verify get-executable-hash "target/deploy/$1.so" | tail -n1 | awk '{print $NF}'; }
chain_hash() { solana-verify get-program-hash -u "$RPC" "$1" 2>/dev/null | tail -n1 | awk '{print $NF}' || true; }

tools() {
  need solana "see docs/WALKTHROUGHS.md (the Solana tools)"
  need node "Node.js"
  [ -d node_modules ] || die "the repository's packages aren't installed - run: npm ci"
}

check() {
  tools
  say "the node, the program keys, the wallet, Pyth"
  node_check pre || die "a check failed (above) - nothing was spent"
}

build() {
  tools
  need docker "install Docker Desktop and turn on its WSL integration (Settings > Resources > WSL integration)"
  docker info >/dev/null 2>&1 || die "Docker isn't running - start Docker Desktop"
  need solana-verify "install it with:  cargo install solana-verify"
  [ -z "$(git status --porcelain -- programs Cargo.toml Cargo.lock)" ] || die "the programs have uncommitted changes - a verifiable build is of a commit"
  mkdir -p "$OUT"
  : > "$HASHES.tmp"
  for p in "${PROGRAMS[@]}"; do
    say "building $p (devnet, in Docker)"
    solana-verify build --library-name "$p" -- --features devnet
    echo "$p $(local_hash "$p")" >> "$HASHES.tmp"
  done
  mv "$HASHES.tmp" "$HASHES"
  echo "commit $(git rev-parse HEAD)" >> "$HASHES"
  say "built - each program's hash:"
  cat "$HASHES"
}

deploy() {
  tools
  need solana-verify "install it with:  cargo install solana-verify"
  [ -f "$HASHES" ] || die "build first:  deploy/devnet-deploy.sh build"
  [ "$(awk '$1=="commit"{print $2}' "$HASHES")" = "$(git rev-parse HEAD)" ] || die "the build is of another commit - build again"
  for p in "${PROGRAMS[@]}"; do
    [ "$(local_hash "$p")" = "$(awk -v p="$p" '$1==p{print $2}' "$HASHES")" ] || die "target/deploy/$p.so isn't the verifiable build any more (rebuilt since?) - build again"
  done
  check

  say "what it costs (program rent, plus the largest upload's temporary rent, fees and the setup)"
  local need=0 biggest=0
  for p in "${PROGRAMS[@]}"; do
    size=$(stat -c %s "target/deploy/$p.so")
    rent=$(solana rent $((size + 45)) --lamports -u "$RPC" | awk '/Rent-exempt minimum/{print $3}')
    need=$((need + rent)); [ "$size" -gt "$biggest" ] && biggest=$size
  done
  need=$((need + $(solana rent $((biggest + 37)) --lamports -u "$RPC" | awk '/Rent-exempt minimum/{print $3}') + 3000000000))
  have=$(solana balance -k "$DEPLOYER" -u "$RPC" --lamports | awk '{print $1}')
  echo "  needs about $((need / 1000000000)).$(printf '%09d' $((need % 1000000000)) | cut -c1-2) SOL; the wallet holds $((have / 1000000000)).$(printf '%09d' $((have % 1000000000)) | cut -c1-2) SOL"
  [ "$have" -ge "$need" ] || die "not enough devnet SOL in $(solana-keygen pubkey "$DEPLOYER") - nothing was deployed"

  for p in "${PROGRAMS[@]}"; do
    id=$(address_of "$p"); want=$(awk -v p="$p" '$1==p{print $2}' "$HASHES")
    if [ "$(chain_hash "$id")" = "$want" ]; then
      say "$p: already deployed with this build - left alone"
      continue
    fi
    say "deploying $p to $id"
    solana program deploy "target/deploy/$p.so" --program-id "$KEYS/${p}-keypair.json" \
      --keypair "$DEPLOYER" --upgrade-authority "$DEPLOYER" -u "$RPC" \
      --with-compute-unit-price 50000 --max-sign-attempts 100 --use-rpc
    got=$(chain_hash "$id")
    [ "$got" = "$want" ] || die "$p: the deployed program's hash is $got, not the build's $want"
    echo "  deployed; its hash on devnet is the build's ($want)"
  done

  say "one-time setup (no operators; your founding keepers start Genesis)"
  mkdir -p "$HOME/tao-devnet-home"
  if ! out=$(TAO_RPC="$RPC" TAO_PAYER="$DEPLOYER" TAO_OPERATORS=none TAO_SETUP_MIN_SOL=2 TAO_HOME="$HOME/tao-devnet-home" \
      node -r ts-node/register/transpile-only daemons/scripts/localnet-setup.ts 2>&1); then
    echo "$out"
    echo "$out" | grep -q "already set up" || die "the setup failed (above)"
    echo "  (it was set up already)"
  else
    echo "$out"
  fi

  say "checking what's on devnet"
  node_check post || die "a check failed (above)"
  cat <<DONE

DEVNET DEPLOYED. Commit deploy/devnet/ (the hashes and deployment.json) so anyone can
rebuild the programs from this commit and compare.
DONE
}

case "${1:-}" in
  check) check ;;
  build) build ;;
  deploy) deploy ;;
  *) echo "usage: deploy/devnet-deploy.sh check | build | deploy"; exit 1 ;;
esac
