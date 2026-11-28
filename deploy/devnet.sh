#!/usr/bin/env bash
# Ziran on devnet (119I, 121A-121I) and mainnet (154D, through deploy/mainnet.sh): the program
# key, the verifiable build, the deploy, Genesis, and the upgrade key to the Squads multisig.
# Run on the dev's laptop, in WSL, from the repository's top folder, one step at a time - for
# mainnet, the same steps as `bash deploy/mainnet.sh <step>`:
#
#   bash deploy/devnet.sh setup              the tools (as play.sh's) and solana-verify, once
#   bash deploy/devnet.sh key                the program key, its address written in; commit and push
#   bash deploy/devnet.sh key --fresh        a fresh deploy (126P, 144A): the deployed program's key
#                                            kept aside (devnet-program-runN.json), a new one made
#   bash deploy/devnet.sh build              the verifiable build from the pushed commit, and the
#                                            site's interface file; commit and push that
#   bash deploy/devnet.sh deploy             the program: uploaded to a kept buffer, checked, then deployed (156A)
#   bash deploy/devnet.sh init "<time zone>" the almanac, Genesis starting then (e.g. "2026-11-16 18:00 CST"),
#                                            ZIRAN's metadata
#   bash deploy/devnet.sh squads <multisig> <vault>  the upgrade key to the Squads multisig's vault - in
#                                            the same sitting (154B: the multisig checked, and its vault
#                                            worked out from it must match the one Squads shows)
#   bash deploy/devnet.sh verify             the deployed program's hash against the build's
#   bash deploy/devnet.sh status             what's done so far
#   bash deploy/devnet.sh close-old          close the laptop key's other programs and buffers, for their SOL (119J)
#
# Each step says what it will do, asks before it spends anything, and checks the chain after.
# Each can be run again: what's done is left as it is.
#
# Environment:
#   ZIRAN_CHAIN        devnet (the default) or mainnet - deploy/mainnet.sh sets it (154D)
#   ZIRAN_DEVNET_RPC   devnet's node (default devnet's public node; a Helius devnet address is
#                      steadier for the deploy's many writes)
#   ZIRAN_MAINNET_RPC  mainnet's node - required for mainnet (a Helius mainnet address)
#   ZIRAN_DEPLOYER     the laptop key (default ~/.config/solana/id.json)
#   ZIRAN_DEVNET_TEST  =1 only for this script's own test on a local chain: a plain build, no
#                      pushed-commit check, no token metadata; refused for any chain but a local one
set -euo pipefail
cd "$(dirname "$0")/.."

TOOLS="$HOME/tools"
export CARGO_HOME="${CARGO_HOME:-$TOOLS/cargo}" RUSTUP_HOME="${RUSTUP_HOME:-$TOOLS/rustup}"
export PATH="$TOOLS/node/bin:$TOOLS/bin:$TOOLS/solana-release/bin:$CARGO_HOME/bin:$HOME/.cargo/bin:$PATH"

# 154D: one chain at a time - devnet, or mainnet through deploy/mainnet.sh.
CHAIN="${ZIRAN_CHAIN:-devnet}"
case "$CHAIN" in
  devnet) RPC="${ZIRAN_DEVNET_RPC:-https://api.devnet.solana.com}"; ME_SH="bash deploy/devnet.sh" ;;
  mainnet) RPC="${ZIRAN_MAINNET_RPC:-}"; ME_SH="bash deploy/mainnet.sh" ;;
  *) printf 'ZIRAN_CHAIN is "%s": devnet or mainnet.\n' "$CHAIN" >&2; exit 1 ;;
esac
DEPLOYER="${ZIRAN_DEPLOYER:-$HOME/.config/solana/id.json}"
KEYS="$HOME/ziran-keys"
PROGRAM_KEY="$KEYS/$CHAIN-program.json"
TEST="${ZIRAN_DEVNET_TEST:-}"
HERE="deploy/$CHAIN"
IDL="$HERE/ziran.json"
BUILD_INFO="$HERE/build.txt"
SO="target/deploy/ziran.so"
LIB="programs/ziran/src/lib.rs"
CONSTANTS="client/src/constants.ts"
ADDRESSES="deploy/program-addresses.json"
LOCAL_ID="71jDE9gv7Z4rfGVBW7qEEeVuKNZUqM8VyquhRuJAVtFW"
TOOLS_VERSION=v1.56
# 146D: the tools a devnet build is made with - as play.sh's setup installs them (a test checks the two
# agree). The verifiable build runs in Docker; these make the interface and the local checks.
SOLANA_PIN=2.3.0
ANCHOR_PIN=0.32.1

if [ "$TEST" = 1 ] && ! [[ "$RPC" =~ ^http://(127\.0\.0\.1|localhost): ]]; then
  echo "ZIRAN_DEVNET_TEST is for a local chain only (the node is $RPC)."; exit 1
fi
# 154D: mainnet names its node, and never a devnet or test one.
if [ "$CHAIN" = mainnet ] && [ "$TEST" != 1 ] && [ "${1:-}" != "" ] && [ "${1:-}" != setup ]; then
  [ -n "$RPC" ] || { echo "Set your mainnet node first: export ZIRAN_MAINNET_RPC=\"https://mainnet.helius-rpc.com/?api-key=<your key>\""; exit 1; }
  if [[ "$RPC" =~ devnet|testnet ]]; then echo "ZIRAN_MAINNET_RPC names a devnet or testnet node - mainnet needs a mainnet one."; exit 1; fi
fi

say() { printf '%s\n' "$*"; }
# The chain's address as shown: a node key in it (api-key=...) hidden (123B).
SHOWN_RPC=$(printf '%s' "$RPC" | sed -E 's/(api[-_]?key=)[^&]+/\1***/I')
fail() { printf '\n%s\n' "$*" >&2; exit 1; }
confirm() {
  local answer
  printf '\n%s\nType yes to go ahead: ' "$1"
  read -r answer
  [ "$answer" = yes ] || fail "Stopped - nothing was sent."
}
need() { command -v "$1" >/dev/null || fail "$1 isn't installed - run: $ME_SH setup"; }

# What's written where (121A, 154D): the chain's address in the program (one line, marked with
# the chain it's for), the client (devnet's) and the list.
written_address() {
  node -e 'const j=require("./'"$ADDRESSES"'");process.stdout.write(j["solana:'"$CHAIN"'"]||"")'
}
lib_address() {
  sed -n 's/^declare_id!("\([1-9A-HJ-NP-Za-km-z]*\)"); \/\/ \(devnet\|mainnet\)-address$/\1/p' "$LIB"
}
lib_chain() {
  sed -n 's/^declare_id!("[1-9A-HJ-NP-Za-km-z]*"); \/\/ \(devnet\|mainnet\)-address$/\1/p' "$LIB"
}
program_id() {
  local a
  a=$(written_address)
  [ -n "$a" ] || fail "No $CHAIN program address yet - run: $ME_SH key"
  printf '%s' "$a"
}
sol() { solana -u "$RPC" -k "$DEPLOYER" "$@"; }
# Bytes to spare when a grown program is given room before an upgrade (147): later fixes fit.
EXTEND_ROOM=20480
balance() { sol balance "$(solana-keygen pubkey "$DEPLOYER")" | awk '{print $1}'; }
rent() { solana -u "$RPC" rent "$1" | awk '/Rent-exempt minimum/ {print $3}'; }
shown() { sol program show "$1" 2>/dev/null || true; }
genesis_address() {
  node -e '
    const { PublicKey } = require("@solana/web3.js");
    process.stdout.write(PublicKey.findProgramAddressSync([Buffer.from("genesis")], new PublicKey(process.argv[1]))[0].toBase58());
  ' "$1"
}
exists() { solana -u "$RPC" account "$1" >/dev/null 2>&1; }
# The size of the account at $1 on the chain, in bytes (146C); empty if it can't be read.
account_size() { solana -u "$RPC" account "$1" --output json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{const j=JSON.parse(s);const a=j.account??j;process.stdout.write(String(a.space??Buffer.from(a.data[0],"base64").length))}catch{}})'; }
# The genesis record's size in a build's interface (146C): 8 bytes of name, then its fields.
genesis_size_in() {
  node -e '
    const idl = require("./" + process.argv[1]);
    const t = (idl.types || []).find((x) => x.name === "GenesisRecord");
    if (!t) process.exit(1);
    const prim = { pubkey: 32, i64: 8, u64: 8, i32: 4, u32: 4, i16: 2, u16: 2, u8: 1, i8: 1, bool: 1 };
    const size = (ty) => typeof ty === "string" ? prim[ty] : ty.array ? size(ty.array[0]) * ty.array[1] : NaN;
    process.stdout.write(String(8 + t.type.fields.reduce((a, f) => a + size(f.type), 0)));
  ' "$1"
}
# The deployed program's hash; solana-verify reads finalized blocks, so just after a deploy
# it waits a little.
# With a second argument, it waits (up to 2 minutes) for the hash to become that one: just after
# an upgrade, the finalized blocks still hold the program before it (144b).
onchain_hash() {
  local i h=""
  for i in $(seq 1 24); do
    # Only the hash: solana-verify prints its retries ("RPC call failed...") on the same output.
    h=$(solana-verify get-program-hash -u "$RPC" "$1" 2>/dev/null | grep -oE '^[0-9a-f]{64}$' | tail -1 || true)
    if [ -n "$h" ] && { [ -z "${2:-}" ] || [ "$h" = "$2" ]; }; then printf '%s\n' "$h"; return 0; fi
    sleep 5
  done
  [ -n "$h" ] && { printf '%s\n' "$h"; return 0; }
  return 1
}

# 156A: the upload goes to a buffer whose key is kept ($KEYS/<chain>-buffer.json), and the program
# is deployed from it only once the buffer holds this build byte for byte. On mainnet (2026-11-28)
# every write was dropped and the command line went on to deploy the empty buffer ("invalid
# account data"). Run again, the upload carries on in the same buffer.
BUFFER_KEY="$KEYS/$CHAIN-buffer.json"
upload_to_buffer() {
  mkdir -p "$KEYS"; chmod 700 "$KEYS"
  if [ -f "$BUFFER_KEY" ]; then
    say "Carrying on the upload in the buffer $(solana-keygen pubkey "$BUFFER_KEY") ($BUFFER_KEY)."
  else
    solana-keygen new -s --no-bip39-passphrase -o "$BUFFER_KEY" >/dev/null
    chmod 600 "$BUFFER_KEY"
    say "The upload's buffer: $(solana-keygen pubkey "$BUFFER_KEY") (its key kept in $BUFFER_KEY, so a run again carries on)."
  fi
  # 156B: a failed upload isn't the end of it - what reached the buffer is checked either way.
  solana program write-buffer "$SO" -u "$RPC" -k "$DEPLOYER" --buffer "$BUFFER_KEY" \
    --use-rpc --max-sign-attempts 50 --with-compute-unit-price "${ZIRAN_PRIORITY:-20000}" \
    || say "The upload reported a problem - checking what reached the buffer."
}
# Whether the buffer holds $SO byte for byte; says how far off it is if not.
buffer_holds_build() {
  local b tmp size differ
  b=$(solana-keygen pubkey "$BUFFER_KEY")
  tmp=$(mktemp)
  if ! solana -u "$RPC" program dump "$b" "$tmp" >/dev/null 2>&1; then
    rm -f "$tmp"; say "The buffer $b couldn't be read from the chain."; return 1
  fi
  size=$(stat -c %s "$SO")
  if [ "$(stat -c %s "$tmp")" -lt "$size" ]; then
    say "The buffer $b is $(stat -c %s "$tmp") bytes - too small for this $size-byte build."
    rm -f "$tmp"; return 1
  fi
  if [ "$(head -c "$size" "$tmp" | sha256sum | cut -d' ' -f1)" = "$(sha256sum "$SO" | cut -d' ' -f1)" ]; then
    rm -f "$tmp"; say "Checked: the buffer $b holds this build, byte for byte."; return 0
  fi
  differ=$( { head -c "$size" "$tmp" | cmp -l - "$SO" 2>/dev/null || true; } | wc -l)
  rm -f "$tmp"
  say "The buffer $b doesn't hold the whole build yet: $differ of its $size bytes still differ."
  return 1
}
upload_checked() {
  upload_to_buffer
  buffer_holds_build || fail "Nothing was deployed. Run it again: $ME_SH deploy carries on in the same buffer and sends only what's missing.
If it stops at the same place again, give it up for its SOL with: $ME_SH close-old (the next deploy starts a fresh buffer)."
}
# The checked buffer becomes the program ($1: the program's key file, or its address for an upgrade).
deploy_from_buffer() {
  solana program deploy --buffer "$(solana-keygen pubkey "$BUFFER_KEY")" -u "$RPC" -k "$DEPLOYER" \
    --program-id "$1" --upgrade-authority "$DEPLOYER" \
    --use-rpc --max-sign-attempts 50 --with-compute-unit-price "${ZIRAN_PRIORITY:-20000}"
}
# Once deployed, the buffer is used up: its key goes.
buffer_used() { rm -f "$BUFFER_KEY"; }

link_files_filled() {
  local f missing=""
  for f in deploy/token/metadata-uri.txt deploy/nft/collection-uri.txt deploy/nft/chapters-uri.txt \
           deploy/nft/transmuted-uri.txt deploy/nft/transmuted-art-uri.txt; do
    [ -n "$(tr -d '[:space:]' <"$f" 2>/dev/null)" ] || missing="$missing $f"
  done
  [ -z "$missing" ] || fail "These link files are empty:$missing
Upload first - the transmuted upload is: node deploy/nft/upload-nfts.mjs (119P) - then commit and push them."
}

case "${1:-}" in
setup)
  ZIRAN_PLAY_ANY_USER=1 bash deploy/play.sh setup
  if ! command -v solana-verify >/dev/null; then
    say "== Installing solana-verify (a few minutes)"
    cargo install solana-verify --locked
  fi
  say "solana-verify: $(solana-verify --version)"
  if docker info >/dev/null 2>&1; then say "docker: running"
  else say "docker: not reachable - start Docker Desktop and turn on its WSL integration for this distribution"; fi
  [ -f "$DEPLOYER" ] && say "laptop key: $(solana-keygen pubkey "$DEPLOYER")"
  ;;

key)
  need solana-keygen
  mkdir -p "$KEYS"; chmod 700 "$KEYS"
  FRESH=""
  [ "${2:-}" = "--fresh" ] && FRESH=1
  [ "$CHAIN" = mainnet ] && [ "$FRESH" = 1 ] && fail "There is one mainnet program: no fresh deploy there."
  if [ "$FRESH" = 1 ] && [ -f "$PROGRAM_KEY" ]; then
    # A fresh deploy (126P, 144A): a new program at a new address - Genesis can't be set up
    # twice at one, and its accounts' shapes changed. The key of the program already deployed is
    # kept aside, never deleted; a key not yet deployed (this step run twice) is kept as it is.
    OLD=$(solana-keygen pubkey "$PROGRAM_KEY")
    if shown "$OLD" | grep -q "^Program Id: $OLD"; then
      n=1
      while [ -f "$KEYS/$CHAIN-program-run$n.json" ]; do n=$((n + 1)); done
      mv "$PROGRAM_KEY" "$KEYS/$CHAIN-program-run$n.json"
      say "The deployed program's key ($OLD) kept as $KEYS/$CHAIN-program-run$n.json."
    else
      say "The program key in $PROGRAM_KEY ($OLD) isn't deployed yet - keeping it for the fresh deploy."
    fi
  fi
  if [ -f "$PROGRAM_KEY" ]; then
    say "The program key is already made: $PROGRAM_KEY"
  else
    solana-keygen new -s --no-bip39-passphrase -o "$PROGRAM_KEY" >/dev/null
    chmod 600 "$PROGRAM_KEY"
    say "Made the program key: $PROGRAM_KEY (back it up with the upload key; after the deploy it has no power)"
  fi
  ADDRESS=$(solana-keygen pubkey "$PROGRAM_KEY")
  WRITTEN=$(written_address)
  if [ -n "$WRITTEN" ] && [ "$WRITTEN" != "$ADDRESS" ]; then
    [ "$FRESH" = 1 ] || fail "$ADDRESSES already names $WRITTEN for $CHAIN, not this key's $ADDRESS. Nothing changed.$([ "$CHAIN" = devnet ] && echo " (For a fresh deploy at a new address: $ME_SH key --fresh)")"
    say "The fresh deploy's address replaces $WRITTEN (run 1's program - close it for its SOL with: $ME_SH close-old)."
  fi
  # 154D: the program's one address line takes this chain's address and says which chain;
  # a build for the other chain runs its own `key` first to put its address back.
  sed -i "s#^declare_id!(\"[1-9A-HJ-NP-Za-km-z]*\"); // \(devnet\|mainnet\)-address\$#declare_id!(\"$ADDRESS\"); // $CHAIN-address#" "$LIB"
  if [ "$CHAIN" = devnet ]; then
    sed -i "s#^export const DEVNET_PROGRAM_ID: PublicKey | null = .*; // devnet-address\$#export const DEVNET_PROGRAM_ID: PublicKey | null = new PublicKey(\"$ADDRESS\"); // devnet-address#" "$CONSTANTS"
    grep -q "new PublicKey(\"$ADDRESS\"); // devnet-address" "$CONSTANTS" || fail "Couldn't write the address into $CONSTANTS."
  fi
  node -e '
    const fs = require("fs"); const p = process.argv[1]; const j = JSON.parse(fs.readFileSync(p, "utf8"));
    j["solana:" + process.argv[3]] = process.argv[2]; fs.writeFileSync(p, JSON.stringify(j, null, 2) + "\n");
  ' "$ADDRESSES" "$ADDRESS" "$CHAIN"
  [ "$(lib_address)" = "$ADDRESS" ] && [ "$(lib_chain)" = "$CHAIN" ] || fail "Couldn't write the address into $LIB."
  say "$CHAIN's program address: $ADDRESS"
  say "Written in $LIB$([ "$CHAIN" = devnet ] && echo ", $CONSTANTS") and $ADDRESSES. Commit and push them, then: $ME_SH build"
  ;;

build)
  need solana-keygen; need anchor; need solana-verify
  ADDRESS=$(program_id)
  [ "$(lib_address)" = "$ADDRESS" ] && [ "$(lib_chain)" = "$CHAIN" ] || fail "$LIB names $(lib_address) ($(lib_chain)), not $CHAIN's $ADDRESS - run: $ME_SH key"
  [ "$CHAIN" = mainnet ] && [ "$TEST" = 1 ] && fail "No test build for mainnet."
  if [ -f "$PROGRAM_KEY" ] && [ "$(solana-keygen pubkey "$PROGRAM_KEY")" != "$ADDRESS" ]; then
    fail "The program key in $PROGRAM_KEY isn't $ADDRESS's."
  fi
  link_files_filled
  if [ "$TEST" != 1 ]; then
    git fetch -q origin
    [ -z "$(git status --porcelain --untracked-files=no)" ] || fail "There are uncommitted changes - commit and push first, so the build is the pushed code."
    [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] || fail "This copy isn't at origin/main - push (or pull) first."
  fi
  COMMIT=$(git rev-parse HEAD)
  # 146D: the pinned tools, so anyone rebuilding gets the same program.
  if [ "$TEST" != 1 ]; then
    solana --version 2>/dev/null | grep -q "solana-cli $SOLANA_PIN " || fail "The Solana command line here is $(solana --version 2>/dev/null | awk '{print $2}'), not $SOLANA_PIN - run: $ME_SH setup"
    anchor --version 2>/dev/null | grep -q "anchor-cli $ANCHOR_PIN" || fail "Anchor here is $(anchor --version 2>/dev/null | awk '{print $2}'), not $ANCHOR_PIN - run: $ME_SH setup"
  fi
  if [ "$TEST" = 1 ]; then
    say "== A plain build (ZIRAN_DEVNET_TEST)"
    cargo-build-sbf --manifest-path programs/ziran/Cargo.toml --tools-version "$TOOLS_VERSION" >/dev/null 2>&1
  else
    docker info >/dev/null 2>&1 || fail "Docker isn't running - start Docker Desktop (with its WSL integration on)."
    say "== The verifiable build, in Docker, of $COMMIT (several minutes the first time)"
    solana-verify build --library-name ziran --cargo-build-sbf-args="--tools-version $TOOLS_VERSION"
  fi
  HASH=$(solana-verify get-executable-hash "$SO")
  say "== The site's interface file"
  mkdir -p "$HERE"
  anchor idl build -p ziran -o "$IDL" >/dev/null 2>&1 || fail "The interface didn't build (anchor idl build -p ziran)."
  [ "$(node -e 'process.stdout.write(require("./'"$IDL"'").address)')" = "$ADDRESS" ] || fail "$IDL doesn't carry $ADDRESS."
  {
    echo "program: $ADDRESS"
    echo "commit: $COMMIT"
    echo "hash: $HASH"
    echo "size: $(stat -c %s "$SO")"
    echo "built: $(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "how: $([ "$TEST" = 1 ] && echo "plain build (test)" || echo "solana-verify build, $(solana-verify --version)")"
    echo "tools: solana $SOLANA_PIN, anchor $ANCHOR_PIN, platform tools $TOOLS_VERSION"
  } >"$BUILD_INFO"
  say "Built: $SO, hash $HASH."
  say "Written: $IDL and $BUILD_INFO. Commit and push them (the site on Vercel builds from $IDL), then: $ME_SH deploy"
  ;;

deploy)
  need solana; need solana-verify
  ADDRESS=$(program_id)
  [ -f "$BUILD_INFO" ] && [ -f "$SO" ] || fail "No build yet - run: $ME_SH build"
  WANT=$(sed -n 's/^hash: //p' "$BUILD_INFO")
  HAVE=$(solana-verify get-executable-hash "$SO")
  [ "$WANT" = "$HAVE" ] || fail "$SO isn't the build in $BUILD_INFO (hash $HAVE, not $WANT) - run: $ME_SH build"
  # 144b: the build must be this address's. A fresh address with the last deploy's build still
  # here deployed run 1's program at the new address (found 2026-11-14).
  BUILT_FOR=$(sed -n 's/^program: //p' "$BUILD_INFO")
  [ "$BUILT_FOR" = "$ADDRESS" ] || fail "$BUILD_INFO is the build for $BUILT_FOR, not $ADDRESS - run: $ME_SH build (Docker running), commit and push it, then deploy."
  if shown "$ADDRESS" | grep -q "^Program Id: $ADDRESS"; then
    ONCHAIN=$(onchain_hash "$ADDRESS") || fail "The program at $ADDRESS couldn't be read - try again in a minute."
    if [ "$ONCHAIN" = "$WANT" ]; then
      say "The program is already deployed at $ADDRESS, and it's this build ($WANT):"; shown "$ADDRESS"
      say "Next: $ME_SH init \"<start time>\""; exit 0
    fi
    # 144b: deployed, but not this build - an upgrade, with the laptop key as upgrade authority.
    ME=$(solana-keygen pubkey "$DEPLOYER")
    shown "$ADDRESS" | grep -q "^Authority: $ME" || fail "The program at $ADDRESS isn't this build, and its upgrade authority isn't the laptop key ($ME) - it can't be upgraded from here."
    say "The program at $ADDRESS isn't this build: on the chain $ONCHAIN, built $WANT."
    if exists "$(genesis_address "$ADDRESS")"; then
      say "Genesis is set up there: an upgrade keeps its accounts, so it must read them as they are."
      # 146C: a build whose genesis record has another shape can't read the one there - Genesis
      # would stop. That needs a fresh deploy at a new address, not an upgrade.
      ON_CHAIN=$(account_size "$(genesis_address "$ADDRESS")")
      IN_BUILD=$(genesis_size_in "$IDL" 2>/dev/null || true)
      [ -n "$ON_CHAIN" ] && [ -n "$IN_BUILD" ] || fail "Couldn't compare the genesis record on the chain with this build's ($IDL) - nothing was sent. Try again in a minute."
      [ "$ON_CHAIN" = "$IN_BUILD" ] || fail "This build's genesis record is $IN_BUILD bytes; the one on the chain is $ON_CHAIN. Upgraded, the program couldn't read it and Genesis would stop - nothing was sent.
A change of the record's shape needs a fresh deploy at a new address: $ME_SH key --fresh (deploy/README.md, 'A fresh deploy')."
    else
      say "Genesis isn't set up there yet, so nothing on the chain depends on what's there now."
    fi
    say "The laptop key has $(balance) SOL; an upgrade holds about $(rent $(( $(stat -c %s "$SO") + 45 ))) SOL for a moment while it's written (back at once), and more if the program grew."
    # 147: a program that has grown is given room first, in its own transaction - an upgrade
    # in the same block as the room is refused ("invalid program argument", devnet 2026-11-15).
    HAVE=$(shown "$ADDRESS" | awk '/^Data Length:/ {print $3}')
    NEED=$(stat -c %s "$SO")
    MORE=0
    if [ -n "$HAVE" ] && [ "$NEED" -gt "$HAVE" ]; then
      MORE=$(( NEED - HAVE + EXTEND_ROOM ))
      say "The program has grown: $NEED bytes against the $HAVE it has room for. It's given $MORE more first ($EXTEND_ROOM to spare for later fixes) - about $(rent "$MORE") SOL of rent, kept by the program."
    fi
    confirm "Upgrade the program at $ADDRESS to this build (commit $(sed -n 's/^commit: //p' "$BUILD_INFO" | cut -c1-7)), through $SHOWN_RPC?"
    if [ "$MORE" -gt 0 ]; then
      sol program extend "$ADDRESS" "$MORE" || fail "Giving the program room didn't go through - nothing else was sent. Run it again."
      # A few blocks between the room and the upgrade.
      sleep "${EXTEND_WAIT:-5}"
    fi
    upload_checked
    deploy_from_buffer "$ADDRESS" \
      || fail "The upgrade stopped after the upload was checked. Run it again: the buffer is kept, so only the last step is sent."
    buffer_used
    ONCHAIN=$(onchain_hash "$ADDRESS" "$WANT") || fail "Upgraded, but its hash couldn't be read yet - check later with: $ME_SH verify"
    [ "$ONCHAIN" = "$WANT" ] && say "The deployed program's hash matches the build: $ONCHAIN" || fail "The deployed program's hash is $ONCHAIN, not the build's $WANT."
    # 147: after an upgrade Genesis and its accounts stand - init is for a program not set up yet.
    if exists "$(genesis_address "$ADDRESS")"; then
      say "Upgraded in place: Genesis and every account kept. No init - it's already set up."
    else
      say "Next: $ME_SH init \"<start time>\""
    fi
    exit 0
  fi
  [ -f "$PROGRAM_KEY" ] || fail "The program key isn't here ($PROGRAM_KEY) - the first deploy needs it."
  SIZE=$(stat -c %s "$SO")
  KEEP=$(rent $((SIZE + 45)))
  ALMANAC=$(rent $((8 + 5288 * 88)))
  NEED=$(node -e 'const [k,a]=process.argv.slice(1).map(Number); console.log((2*k + a + 0.5).toFixed(2))' "$KEEP" "$ALMANAC")
  HAVE_SOL=$(balance)
  say "Program $ADDRESS, $SIZE bytes, built from $(sed -n 's/^commit: //p' "$BUILD_INFO")."
  say "Rent: the program about $KEEP SOL, kept; as much again for a moment while it's written (back at once); the almanac at init about $ALMANAC SOL."
  say "The laptop key ($(solana-keygen pubkey "$DEPLOYER")) has $HAVE_SOL SOL; about $NEED SOL is needed in all."
  node -e 'process.exit(Number(process.argv[1]) >= Number(process.argv[2]) ? 0 : 1)' "$HAVE_SOL" "$NEED" \
    || fail "Not enough SOL - put at least $NEED SOL on the laptop key first."
  [ "$CHAIN" = mainnet ] && say "MAINNET: this spends real SOL, and the program's address is final."
  confirm "Deploy to $SHOWN_RPC with the laptop key as its upgrade authority?"
  upload_checked
  deploy_from_buffer "$PROGRAM_KEY" \
    || fail "The deploy stopped after the upload was checked. Run it again: the buffer is kept, so only the last step is sent."
  buffer_used
  shown "$ADDRESS"
  ONCHAIN=$(onchain_hash "$ADDRESS" "$WANT") || fail "Deployed, but its hash couldn't be read yet - check later with: $ME_SH verify"
  [ "$ONCHAIN" = "$WANT" ] && say "The deployed program's hash matches the build: $ONCHAIN" || fail "The deployed program's hash is $ONCHAIN, not the build's $WANT."
  say "Next: $ME_SH init \"<start time>\""
  ;;

init)
  need solana; need node
  ADDRESS=$(program_id)
  [ -f "$IDL" ] || fail "No interface file ($IDL) - run: $ME_SH build"
  # 144b: the interface must be this address's - with the last deploy's, init read run 1's
  # Genesis and said it was set up (found 2026-11-14).
  IDL_FOR=$(node -e 'process.stdout.write(require("./'"$IDL"'").address)')
  [ "$IDL_FOR" = "$ADDRESS" ] || fail "$IDL is the interface for $IDL_FOR, not $ADDRESS - run: $ME_SH build, commit and push it, then deploy."
  shown "$ADDRESS" | grep -q "^Program Id: $ADDRESS" || fail "The program isn't deployed yet - run: $ME_SH deploy"
  if [ -f "$BUILD_INFO" ]; then
    WANT=$(sed -n 's/^hash: //p' "$BUILD_INFO")
    ONCHAIN=$(onchain_hash "$ADDRESS") || fail "The program at $ADDRESS couldn't be read - try again in a minute."
    [ "$ONCHAIN" = "$WANT" ] || fail "The program at $ADDRESS isn't the build in $BUILD_INFO (on the chain $ONCHAIN, built $WANT) - run: $ME_SH deploy"
  fi
  ME=$(solana-keygen pubkey "$DEPLOYER")
  if exists "$(genesis_address "$ADDRESS")"; then
    # Done before: what's left (the token metadata, if it failed) and the read-back.
    say "Genesis is already set up on $ADDRESS - finishing what's left, and checking it."
    npx ts-node -P client/tsconfig.json client/bin/init-devnet.ts "$RPC" "$DEPLOYER" "$IDL" 0
    exit 0
  fi
  shown "$ADDRESS" | grep -q "^Authority: $ME" || fail "Initialize needs the upgrade authority, and it isn't the laptop key ($ME) any more."
  [ -n "${2:-}" ] || fail "Give Genesis's start time with its time zone, e.g.: $ME_SH init \"2026-11-16 18:00 CST\""
  [[ "$2" =~ ([A-Za-z]{2,}|[+-][0-9]{2}:?[0-9]{2})$ ]] || fail "Add the time zone to \"$2\" (e.g. \"$2 CST\") - a laptop's own clock in WSL is often set to UTC."
  START=$(date -d "$2" +%s 2>/dev/null) || fail "Couldn't read \"$2\" as a time - try \"2026-11-16 18:00 CST\"."
  NOW=$(date +%s)
  [ "$START" -ge $((NOW + 24 * 3600 + 600)) ] || fail "Genesis must start at least 24 hours from now (and 10 minutes to spare): $(date -d "@$START")."
  say "Genesis starts:"
  say "  as given   $2"
  say "  US Central $(TZ=America/Chicago date -d "@$START" '+%A %Y-%m-%d %H:%M %Z')"
  say "  UTC        $(date -u -d "@$START" '+%A %Y-%m-%d %H:%M UTC')"
  say "  in about   $(( (START - NOW) / 3600 )) hours"
  say "Character 1, 3-hour windows, production timing. This can't be changed once sent."
  confirm "Set up Genesis on $ADDRESS at $SHOWN_RPC (the almanac's rent, about $(rent $((8 + 5288 * 88))) SOL, from the laptop key)?"
  npx ts-node -P client/tsconfig.json client/bin/init-devnet.ts "$RPC" "$DEPLOYER" "$IDL" "$START"
  if [ "$CHAIN" = mainnet ]; then
    say "Done. Now, in this same sitting, hand the upgrade key to your Squads multisig (154B): bash deploy/mainnet.sh squads <the multisig's address> <its vault's address>"
  else
    say "Done. On devnet the upgrade key stays the laptop key (123A): no squads step."
  fi
  ;;

squads)
  need solana; need node
  ADDRESS=$(program_id)
  MULTISIG="${2:-}"
  SHOWN_VAULT="${3:-}"
  [ -n "$MULTISIG" ] && [ -n "$SHOWN_VAULT" ] || fail "Give the Squads multisig's address and the vault's, both as Squads shows them (Settings: the multisig; Home: the vault):
  $ME_SH squads <multisig> <vault>"
  ME=$(solana-keygen pubkey "$DEPLOYER")
  [ "$MULTISIG" != "$ME" ] || fail "That's the laptop key itself."
  exists "$(genesis_address "$ADDRESS")" || fail "Set up Genesis first ($ME_SH init ...): initialize needs the laptop key as upgrade authority."
  # 154B: the multisig is read from the chain and checked - Squads' program owns it, at least
  # 2 to approve, a time lock of at least 7 days, and no config authority that could change
  # those without a vote - and its vault (index 0) is worked out from it, not typed in.
  CHECK=$(node deploy/squads-check.mjs "$RPC" "$MULTISIG") || fail "$CHECK
Nothing was sent."
  say "$CHECK"
  VAULT=$(printf '%s\n' "$CHECK" | sed -n 's/^vault: //p')
  [ -n "$VAULT" ] || fail "The vault's address didn't come back - nothing was sent."
  # Two ways to the same address: worked out from the multisig here, and as Squads shows it.
  [ "$VAULT" = "$SHOWN_VAULT" ] || fail "The multisig's vault works out to $VAULT, but you gave $SHOWN_VAULT. They must match - check both on Squads' pages. Nothing was sent."
  if shown "$ADDRESS" | grep -q "^Authority: $VAULT"; then say "The upgrade authority is already $VAULT."; exit 0; fi
  shown "$ADDRESS" | grep -q "^Authority: $ME" || fail "The upgrade authority isn't the laptop key - nothing to hand over from here."
  say "The program's upgrade authority goes from the laptop key ($ME) to the multisig's vault $VAULT."
  say "After this, an upgrade needs the multisig's approval and then waits out its time lock. Check the vault against Squads' own page first."
  confirm "Hand the upgrade authority of $ADDRESS to $VAULT?"
  solana program set-upgrade-authority "$ADDRESS" -u "$RPC" -k "$DEPLOYER" --upgrade-authority "$DEPLOYER" \
    --new-upgrade-authority "$VAULT" --skip-new-upgrade-authority-signer-check
  shown "$ADDRESS" | grep -q "^Authority: $VAULT" || fail "The chain doesn't show $VAULT as the upgrade authority - check: solana program show $ADDRESS -u $RPC"
  say "Done: the upgrade authority is the Squads vault."
  ;;

verify)
  ADDRESS=$(program_id)
  [ -f "$BUILD_INFO" ] || fail "No build record ($BUILD_INFO)."
  WANT=$(sed -n 's/^hash: //p' "$BUILD_INFO")
  need solana-verify
  ONCHAIN=$(onchain_hash "$ADDRESS") || fail "Couldn't read the deployed program."
  say "built (commit $(sed -n 's/^commit: //p' "$BUILD_INFO")): $WANT"
  say "deployed at $ADDRESS:   $ONCHAIN"
  [ "$ONCHAIN" = "$WANT" ] && say "They match." || fail "They don't match."
  ;;

status)
  ADDRESS=$(written_address)
  say "chain:          $CHAIN, $SHOWN_RPC"
  [ -f "$DEPLOYER" ] && say "laptop key:     $(solana-keygen pubkey "$DEPLOYER") ($(balance) SOL)"
  say "program key:    $([ -f "$PROGRAM_KEY" ] && solana-keygen pubkey "$PROGRAM_KEY" || echo "not made")"
  say "address:        ${ADDRESS:-not written}"
  if [ -f "$BUFFER_KEY" ] && exists "$(solana-keygen pubkey "$BUFFER_KEY")"; then
    say "upload buffer:  $(solana-keygen pubkey "$BUFFER_KEY") - an upload in progress ($ME_SH deploy carries on; $ME_SH close-old gives it up)"
  fi
  [ -n "$ADDRESS" ] || exit 0
  if [ -f "$BUILD_INFO" ]; then
    BUILT_FOR=$(sed -n 's/^program: //p' "$BUILD_INFO")
    say "build:          $(sed -n 's/^hash: //p' "$BUILD_INFO") (commit $(sed -n 's/^commit: //p' "$BUILD_INFO" | cut -c1-7))$([ "$BUILT_FOR" = "$ADDRESS" ] || echo " - for $BUILT_FOR, NOT this address: run build")"
  else
    say "build:          not yet"
  fi
  if shown "$ADDRESS" | grep -q "^Program Id"; then
    say "deployed:       yes, authority $(shown "$ADDRESS" | sed -n 's/^Authority: //p')"
    exists "$(genesis_address "$ADDRESS")" && say "genesis:        set up" || say "genesis:        not yet"
  else
    say "deployed:       not yet"
  fi
  ;;

close-old)
  need solana
  ADDRESS=$(written_address)
  ME=$(solana-keygen pubkey "$DEPLOYER")
  say "Programs and buffers the laptop key ($ME) can close, other than Ziran's ($ADDRESS):"
  # 126O (133D): a lookup that fails says so - "none" only when it worked and found none.
  # (Some paid nodes refuse the program scan these lookups make; devnet's public node takes it.)
  # A node limiting requests (429) is waited out: 15 s, up to three more tries (134A).
  lookup() {
    local out tries=0
    until out=$(sol program show "$1" 2>&1); do
      if printf '%s' "$out" | grep -q "429" && [ $tries -lt 3 ]; then
        tries=$((tries + 1))
        say "  the node is limiting requests (429) - trying again in 15 s ($tries of 3)" >&2
        sleep "${CLOSE_OLD_WAIT:-15}"
        continue
      fi
      local hint="Try devnet's public node:
  ZIRAN_DEVNET_RPC=https://api.devnet.solana.com bash deploy/devnet.sh close-old"
      if [ "$RPC" = "https://api.devnet.solana.com" ]; then
        hint="Devnet's public node limits how often this heavy lookup may run. Try again in a few minutes."
      fi
      fail "Couldn't look up the laptop key's ${1#--} on $SHOWN_RPC:
  $(printf '%s' "$out" | tail -n 3)
$hint"
    done
    printf '%s\n' "$out" | awk 'length($1) >= 32 && $1 ~ /^[1-9A-HJ-NP-Za-km-z]+$/ {print $1}'
  }
  PROGRAMS_FOUND=$(lookup --programs) || exit 1
  BUFFERS_FOUND=$(lookup --buffers) || exit 1
  mapfile -t OLD < <(printf '%s\n' "$PROGRAMS_FOUND" | grep -v -e "^${ADDRESS:-none}$" -e '^$' || true)
  mapfile -t BUFFERS < <(printf '%s\n' "$BUFFERS_FOUND" | grep -v '^$' || true)
  [ ${#OLD[@]} -gt 0 ] || [ ${#BUFFERS[@]} -gt 0 ] || { say "  none (the lookup on $SHOWN_RPC worked and found nothing to close)"; exit 0; }
  for p in "${OLD[@]}"; do say "  program $p"; done
  for b in "${BUFFERS[@]}"; do say "  buffer  $b"; done
  say "Closing a program can't be undone: its address can never hold a program again."
  for p in "${OLD[@]}"; do
    [ "$p" != "$ADDRESS" ] || continue
    confirm "Close program $p and send its SOL to the laptop key?"
    sol program close "$p" --bypass-warning --recipient "$ME"
  done
  if [ ${#BUFFERS[@]} -gt 0 ]; then
    confirm "Close the ${#BUFFERS[@]} leftover buffer(s)?"
    sol program close --buffers --recipient "$ME"
    # 156E: the kept upload buffer was one of them - its key goes, so the next deploy starts fresh.
    if [ -f "$BUFFER_KEY" ] && ! exists "$(solana-keygen pubkey "$BUFFER_KEY")"; then
      rm -f "$BUFFER_KEY"
      say "Removed the closed upload buffer's key ($BUFFER_KEY): the next deploy starts a fresh buffer."
    fi
  fi
  say "SOL now: $(balance)"
  ;;

*)
  sed -n '2,28p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
  ;;
esac
