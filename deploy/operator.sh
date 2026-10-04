#!/usr/bin/env bash
# Joining and leaving as an operator - a keeper or an indexer - on this machine
# (operator kit, piece 3; decisions 10V-10Y, 11B-11J). The same steps on a practice chain
# as on devnet and mainnet.
#
#   sudo deploy/operator.sh join               # asks: keeper or indexer, a name, the node
#   sudo deploy/operator.sh join --role keeper --name keeper-8     # the same, not asking
#   sudo deploy/operator.sh status [name]
#   sudo deploy/operator.sh leave <name>       # needs the withdrawal key pasted in
#   sudo deploy/operator.sh withdraw <name>    # once the protocol's wait is over
#
# join:  makes the operator's signing key and its withdrawal key; shows the withdrawal key
#        ONCE, to be saved somewhere else (it is not kept here); says how much SOL to send
#        to the signing address and waits for it; registers; locks the signing key to this
#        machine; starts the service; watches for its first heartbeat and first duty.
# leave: takes the operator off duty, starts the wait before its stake can be withdrawn,
#        and stops its service.
# withdraw: takes the stake out to the withdrawal address; once nothing more is on its
#        way back to the signing key, sends what that key holds after it and removes
#        the key and the service from this machine (that may take a second run, later).
#
# On a machine that doesn't have the TAO code yet, `join` runs install.sh first (keep the
# two files side by side). That path has not been rehearsed yet.
set -euo pipefail
BASE=/opt/tao; TOOLS=$BASE/tools; CODE=$BASE/tao-protocol; DATA=/var/lib/tao; ETC=/etc/tao; STORE=/etc/credstore.encrypted
die() { printf '\nSTOPPED: %s\n' "$*" >&2; exit 1; }
say() { printf '\n== %s\n' "$*"; }
[ "$(id -u)" = 0 ] || die "run it with sudo:  sudo $0 $*"

cmd=${1:-}; shift || true
case "$cmd" in join|status|leave|withdraw) ;; *) sed -n '2,12p' "$0"; exit 2 ;; esac

if [ ! -d $CODE/.git ]; then
  [ "$cmd" = join ] || die "the TAO code isn't on this machine ($CODE)"
  here=$(cd "$(dirname "$0")" && pwd)
  [ -f "$here/install.sh" ] || die "the TAO code isn't on this machine, and install.sh isn't beside this script to install it"
  say "this machine doesn't have the TAO code yet: installing it first"
  bash "$here/install.sh"
fi

as_tao() { runuser -u tao -- env HOME=$BASE PATH="$TOOLS/node/bin:$TOOLS/bin:$TOOLS/solana-release/bin:/usr/local/bin:/usr/bin:/bin" \
  TAO_HOME=$DATA TAO_RPC="${TAO_RPC:-$(grep '^TAO_RPC=' $ETC/tao.env 2>/dev/null | cut -d= -f2- || true)}" NODE_OPTIONS=--no-deprecation "$@"; }
kit() { (cd $CODE && as_tao node -r ts-node/register/transpile-only daemons/scripts/operator.ts "$@"); }
unit_of() { case "$1" in keeper-*) echo "tao-keeper@$1" ;; indexer-*) echo "tao-indexer@$1" ;; *) die "a name starts with keeper- or indexer-" ;; esac; }

# Locks a signing key file to this machine (as setup-chain.sh does): encrypted so that only
# this machine can open it, checked, and the readable file destroyed.
lock_key() {
  local n=$1 f=$DATA/keys/$1.json
  if systemd-creds has-tpm2 >/dev/null 2>&1; then WITH=(--with-key=tpm2 --tpm2-pcrs=); echo "TPM found: the key only opens on this machine's own TPM chip"
  else WITH=(--with-key=host); echo "WARNING: no TPM - the key is encrypted with a key stored on this disk (stops casual copying only)"; fi
  mkdir -p $STORE && chmod 700 $STORE
  systemd-creds encrypt -q "${WITH[@]}" --name="$n" "$f" "$STORE/tao-$n.cred"
  chmod 600 "$STORE/tao-$n.cred"
  systemd-creds decrypt -q --name="$n" "$STORE/tao-$n.cred" - | cmp -s - "$f" || die "the encrypted key for $n doesn't decrypt correctly - the readable key file is still at $f"
  shred -u "$f"
  echo "$n: signing key locked to this machine (readable key file deleted)"
}

case "$cmd" in
join)
  rm -f $DATA/operators/.last
  kit join "$@"
  [ -f $DATA/operators/.last ] || die "joining didn't finish"
  read -r name role port rpc < $DATA/operators/.last
  unit=$(unit_of "$name")

  say "locking $name's signing key to this machine"
  if [ -f "$DATA/keys/$name.json" ]; then lock_key "$name"
  elif [ -f "$STORE/tao-$name.cred" ]; then echo "$name: already locked"
  else die "$name's signing key is neither at $DATA/keys/$name.json nor locked in $STORE"; fi

  # This operator's own settings: an indexer's port; the node, if not the machine's usual one.
  : > "$ETC/$name.env"
  [ "$port" = "-" ] || echo "TAO_INDEXER_PORT=$port" >> "$ETC/$name.env"
  [ "$rpc" = "-" ] || echo "TAO_RPC=$rpc" >> "$ETC/$name.env"
  chown root:tao "$ETC/$name.env" && chmod 640 "$ETC/$name.env"

  say "starting the service ($unit)"
  install -m 644 $CODE/deploy/systemd/tao.target $CODE/deploy/systemd/*.service /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable -q --now "$unit"
  sleep 3
  systemctl is-active -q "$unit" || die "the service didn't stay up - see:  journalctl -u $unit -n 50"
  echo "$unit is running"

  say "watching for its first heartbeat and first duty"
  TAO_RPC=$([ "$rpc" = "-" ] && echo "${TAO_RPC:-}" || echo "$rpc") kit watch --name "$name" || true
  cat <<DONE

JOINED. $name runs as the service $unit and starts with this machine.
  How it stands:        sudo $CODE/deploy/operator.sh status $name
  Its log, live:        journalctl -fu $unit
  To leave, later:      sudo $CODE/deploy/operator.sh leave $name     (needs the withdrawal key you saved)
DONE
  ;;

status)
  if [ -n "${1:-}" ]; then kit status --name "$1"; else kit status; fi
  for f in $DATA/operators/*.json; do
    [ -f "$f" ] || continue
    n=$(basename "$f" .json); [ -z "${1:-}" ] || [ "$n" = "$1" ] || continue
    printf '%s: the service is %s\n' "$n" "$(systemctl is-active "$(unit_of "$n")" 2>/dev/null || true)"
  done
  ;;

leave)
  name=${1:-}; [ -n "$name" ] || die "say which operator:  sudo $0 leave <name>"
  unit=$(unit_of "$name")
  kit leave --name "$name"
  say "stopping the service ($unit)"
  systemctl disable -q --now "$unit" 2>/dev/null || true
  echo "$unit stopped; it won't start with this machine any more"
  ;;

withdraw)
  name=${1:-}; [ -n "$name" ] || die "say which operator:  sudo $0 withdraw <name>"
  unit=$(unit_of "$name")
  # The signing key, opened for this one step into memory-only storage, so what it still
  # holds can follow the stake; destroyed straight after.
  tmp=""
  if [ -f "$STORE/tao-$name.cred" ]; then
    tmp=$(mktemp -p /dev/shm "tao-$name.XXXXXX")
    trap '[ -n "$tmp" ] && [ -f "$tmp" ] && shred -u "$tmp"' EXIT
    systemd-creds decrypt -q --name="$name" "$STORE/tao-$name.cred" - > "$tmp"
    chown tao "$tmp" && chmod 600 "$tmp"
  fi
  code=0; kit withdraw --name "$name" ${tmp:+--signing-key "$tmp"} "${@:2}" || code=$?
  systemctl disable -q --now "$unit" 2>/dev/null || true
  # 4: the stake is out, but deposits are still on their way back to the signing key, so
  # the key stays locked here until a later run collects them.
  if [ $code = 4 ]; then
    echo; echo "$name's signing key stays locked on this machine for now. Finish later with:  sudo $CODE/deploy/operator.sh withdraw $name"
    exit 0
  fi
  [ $code = 0 ] || exit $code
  say "removing $name from this machine"
  rm -f "$STORE/tao-$name.cred" "$ETC/$name.env"
  echo "$name: its service, its locked signing key and its settings are removed. Its record stays in $DATA/operators/$name.json."
  ;;
esac
