#!/usr/bin/env bash
# The devnet deploy (41E, 41F). Run on the dev's LAPTOP (WSL), from the repository, with
# his keys - never on the tower: the deploying wallet holds the seven upgrade keys (41D).
#
#   deploy/devnet-deploy.sh check    spends nothing: the node is devnet, the seven program
#                                    key files are the addresses in the code, the wallet's
#                                    balance, the tools, and Pyth's SOL/USD freshness
#   deploy/devnet-deploy.sh build    the verifiable devnet build (solana-verify, in Docker),
#                                    and each program's hash, from a clean commit
#   deploy/devnet-deploy.sh deploy   checks again, deploys new programs and upgrades changed
#                                    ones (extending a program first when the upgrade needs
#                                    more room - 42C), confirms each deployed program's hash
#                                    is the build's, runs the one-time setup (no operators,
#                                    Genesis not started), checks the genesis record, and
#                                    writes deploy/devnet/deployment.json to commit
#   deploy/devnet-deploy.sh metadata writes ZIRAN's token metadata once (43A), after the
#                                    link is uploaded, committed, built and deployed
#   deploy/devnet-deploy.sh retire   closes the seven programs of the earlier deploy (49F, 50B)
#                                    and returns their rent to the deploying wallet - only once
#                                    this deploy is recorded and every new program is on devnet
#                                    with its recorded build. Can't be undone.
#
# Settings (the defaults are what the dev set up):
#   ZIRAN_KEYS      the folder with the seven <program>-keypair.json files   (~/ziran-keys/devnet-3 since 54I; devnet-2 for 50A's, devnet before)
#   ZIRAN_DEPLOYER  the deploying wallet: pays, and holds the upgrade keys   ($ZIRAN_KEYS/deployer.json)
#   ZIRAN_RPC       the devnet node                                          (https://api.devnet.solana.com)
set -euo pipefail
cd "$(dirname "$0")/.."

KEYS="${ZIRAN_KEYS:-$HOME/ziran-keys/devnet-3}"
DEPLOYER="${ZIRAN_DEPLOYER:-$KEYS/deployer.json}"
RPC="${ZIRAN_RPC:-https://api.devnet.solana.com}"
PROGRAMS=(ziran_mining ziran_keeper ziran_indexer ziran_treasury ziran_amm ziran_governance ziran_practice_exchange)
OUT=deploy/devnet
HASHES=$OUT/build-hashes.txt

say() { printf '\n== %s\n' "$*"; }
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "$1 isn't installed - $2"; }
node_check() { ZIRAN_RPC="$RPC" ZIRAN_KEYS="$KEYS" ZIRAN_DEPLOYER="$DEPLOYER" ZIRAN_HASHES="$HASHES" ZIRAN_CODE="$(git rev-parse --short HEAD)" \
  node -r ts-node/register/transpile-only daemons/scripts/devnet-check.ts "$1"; }
address_of() { node -e "console.log(require('./daemons/idl/$1.json').address)"; }
rent_of() { solana rent "$1" --lamports -u "$RPC" | awk '/Rent-exempt minimum/{print $3}'; }
# A deployed program's room (its ProgramData's program bytes), or nothing if it isn't deployed.
# (A program that isn't there makes `solana program show` fail: that's the answer, not an error.)
program_len() { { solana program show "$1" -u "$RPC" --output json 2>/dev/null || true; } | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const j=JSON.parse(s);if(j.dataLen!==undefined)console.log(j.dataLen)}catch{}})"; }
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

  say "what's to do, and what it costs"
  # Per program: already this build (nothing), new (its rent), or an upgrade (the upload's
  # temporary rent, plus more rent if it needs more room). Plus fees and the setup.
  local need=0 biggest=0 todo=0
  declare -gA ACTION=() GROW=()
  for p in "${PROGRAMS[@]}"; do
    id=$(address_of "$p"); size=$(stat -c %s "target/deploy/$p.so")
    if [ "$(chain_hash "$id")" = "$(awk -v p="$p" '$1==p{print $2}' "$HASHES")" ]; then ACTION[$p]=same; continue; fi
    todo=$((todo + 1)); [ "$size" -gt "$biggest" ] && biggest=$size
    have_len=$(program_len "$id")
    if [ -z "$have_len" ]; then
      ACTION[$p]=new
      need=$((need + $(rent_of $((size + 45)))))
      echo "  $p: new ($size bytes)"
    else
      ACTION[$p]=upgrade
      if [ "$size" -gt "$have_len" ]; then
        GROW[$p]=$((size - have_len))
        need=$((need + $(rent_of $((size + 45))) - $(rent_of $((have_len + 45)))))
        echo "  $p: upgrade, needs $((size - have_len)) more bytes of room ($have_len -> $size)"
      else
        echo "  $p: upgrade (fits its room: $size of $have_len bytes)"
      fi
    fi
  done
  [ "$todo" -gt 0 ] && need=$((need + $(rent_of $((biggest + 37)))))
  need=$((need + 3000000000))
  have=$(solana balance -k "$DEPLOYER" -u "$RPC" --lamports | awk '{print $1}')
  echo "  needs about $((need / 1000000000)).$(printf '%09d' $((need % 1000000000)) | cut -c1-2) SOL; the wallet holds $((have / 1000000000)).$(printf '%09d' $((have % 1000000000)) | cut -c1-2) SOL"
  [ "$have" -ge "$need" ] || die "not enough devnet SOL in $(solana-keygen pubkey "$DEPLOYER") - nothing was deployed"

  for p in "${PROGRAMS[@]}"; do
    id=$(address_of "$p"); want=$(awk -v p="$p" '$1==p{print $2}' "$HASHES")
    if [ "${ACTION[$p]}" = same ]; then
      say "$p: already deployed with this build - left alone"
      continue
    fi
    if [ -n "${GROW[$p]:-}" ]; then
      say "making room for $p's upgrade (${GROW[$p]} more bytes)"
      solana program extend "$id" "${GROW[$p]}" -k "$DEPLOYER" -u "$RPC"
    fi
    say "$([ "${ACTION[$p]}" = new ] && echo deploying || echo upgrading) $p at $id"
    solana program deploy "target/deploy/$p.so" --program-id "$KEYS/${p}-keypair.json" \
      --keypair "$DEPLOYER" --upgrade-authority "$DEPLOYER" -u "$RPC" \
      --with-compute-unit-price 50000 --max-sign-attempts 100 --use-rpc
    got=$(chain_hash "$id")
    [ "$got" = "$want" ] || die "$p: the deployed program's hash is $got, not the build's $want"
    echo "  deployed; its hash on devnet is the build's ($want)"
  done

  say "one-time setup (no operators; your founding keepers start Genesis)"
  mkdir -p "$HOME/ziran-devnet-home"
  if ! out=$(ZIRAN_RPC="$RPC" ZIRAN_PAYER="$DEPLOYER" ZIRAN_OPERATORS=none ZIRAN_SETUP_MIN_SOL=2 ZIRAN_HOME="$HOME/ziran-devnet-home" \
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

metadata() {
  tools
  [ -n "$(tr -d '[:space:]' < deploy/token/metadata-uri.txt)" ] || die "no metadata link yet - run deploy/token/upload-metadata.mjs, commit, build and deploy first"
  say "ZIRAN's token metadata (once, locked)"
  node_check metadata || die "the metadata step failed (above)"
}

# 50B: the earlier deploy's record is kept in deploy/devnet/retired-<date>/deployment.json.
# 54I: the earlier deploy is 2026-10-17's, recorded under the programs' old names
# (tao_mining ...), so each is looked up there by its old name.
retire() {
  tools
  local old=deploy/devnet/retired-2026-10-17/deployment.json new=$OUT/deployment.json
  [ -f "$old" ] || die "no earlier deploy recorded at $old"
  [ -f "$new" ] || die "deploy first - $new isn't there, so the new programs aren't recorded"
  field() { node -e "const j=require('./$1');const v=$2;if(v===undefined)process.exit(1);console.log(v)"; }
  local me; me=$(solana-keygen pubkey "$DEPLOYER")
  say "checking the new deploy first"
  for p in "${PROGRAMS[@]}"; do
    nid=$(field "$new" "j.programs.$p.address") || die "$new has no $p"
    oid=$(field "$old" "j.programs.${p/ziran_/tao_}.address") || die "$old has no ${p/ziran_/tao_}"
    [ "$nid" = "$(address_of "$p")" ] || die "$p: $new says $nid, the code says $(address_of "$p")"
    [ "$nid" != "$oid" ] || die "$p: the new and old addresses are the same ($nid) - nothing to retire"
    want=$(field "$new" "j.programs.$p.hash")
    [ "$(chain_hash "$nid")" = "$want" ] || die "$p: the new program at $nid isn't on devnet with its recorded build - nothing was closed"
    echo "  $p: new program at $nid is live"
  done
  for p in "${PROGRAMS[@]}"; do
    oid=$(field "$old" "j.programs.${p/ziran_/tao_}.address")
    if [ -z "$(program_len "$oid")" ]; then
      say "$p: old program $oid is already closed"
      continue
    fi
    say "closing the old $p at $oid (rent back to $me)"
    solana program close "$oid" --keypair "$DEPLOYER" --authority "$DEPLOYER" --recipient "$me" \
      -u "$RPC" --bypass-warning
  done
  say "the earlier deploy's seven programs are closed"
  solana balance -k "$DEPLOYER" -u "$RPC"
}

case "${1:-}" in
  check) check ;;
  build) build ;;
  deploy) deploy ;;
  metadata) metadata ;;
  retire) retire ;;
  *) echo "usage: deploy/devnet-deploy.sh check | build | deploy | metadata | retire"; exit 1 ;;
esac
