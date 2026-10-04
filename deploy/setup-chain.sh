#!/usr/bin/env bash
# Starts a FRESH practice chain and puts the daemons on it (step 5e):
#   1. stops every TAO service and wipes the old chain and all daemon data
#   2. starts the practice chain (tao-localnet) and sets it up: all six programs
#      initialized, 7 keepers and 1 indexer registered, Genesis started
#   3. locks each daemon's signing key into an encrypted credential tied to this
#      machine's TPM (PPPPPP), checks it decrypts, then deletes the readable key file
#   4. starts the keeper and indexer services
#
#   sudo /opt/tao/tao-protocol/deploy/setup-chain.sh          # asks before wiping
#   sudo /opt/tao/tao-protocol/deploy/setup-chain.sh --yes    # doesn't ask
#
# Practice chain only: the setup also creates the operators' cold keys here, in
# /var/lib/tao/cold. They're worthless test keys; on devnet and mainnet cold keys
# are made on the laptop and never come to this machine (QQQQQQ).
set -euo pipefail
BASE=/opt/tao; TOOLS=$BASE/tools; CODE=$BASE/tao-protocol; DATA=/var/lib/tao; STORE=/etc/credstore.encrypted
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
as_tao() { runuser -u tao -- env HOME=$BASE PATH="$TOOLS/node/bin:$TOOLS/bin:$TOOLS/solana-release/bin:/usr/local/bin:/usr/bin:/bin" \
  TAO_HOME=$DATA NODE_OPTIONS=--no-deprecation bash -c "set -euo pipefail; cd $CODE; $1"; }
say() { printf '\n== %s\n' "$*"; }

if [ "${1:-}" != "--yes" ]; then
  echo "This stops all TAO services and WIPES the practice chain and all daemon data in $DATA."
  read -r -p "Type yes to continue: " answer
  [ "${answer,,}" = "yes" ] || { echo "nothing changed"; exit 0; }
fi

say "1/4 stopping services, wiping the old chain"
systemctl stop tao.target 'tao-keeper@*' 'tao-indexer@*' 'tao-sim@*' tao-localnet 2>/dev/null || true
for u in $(systemctl list-unit-files --plain --no-legend 'tao-keeper@*' 'tao-indexer@*' 'tao-sim@*' | awk '$2=="enabled"{print $1}'); do systemctl disable -q "$u"; done
# (a simulation belongs to its chain: a fresh chain stops it - sim-start.sh starts a new one)
for u in $(ls /etc/systemd/system/tao.target.wants/ 2>/dev/null | grep -E '^tao-(keeper|indexer|sim)@'); do systemctl disable -q "$u"; done
rm -rf "${DATA:?}"/* $STORE/tao-*.cred
# (operators that joined through operator.sh belong to the old chain too: their settings go with it)
rm -f /etc/tao/keeper-*.env /etc/tao/indexer-*.env
echo "wiped"

say "2/4 starting the practice chain and setting it up"
systemctl enable -q --now tao-localnet
for i in $(seq 1 120); do as_tao "solana slot -u http://127.0.0.1:8899 >/dev/null 2>&1" && break; sleep 1; done
as_tao "solana slot -u http://127.0.0.1:8899 >/dev/null" || { echo "the practice chain didn't start - see: journalctl -u tao-localnet -n 50"; exit 1; }
as_tao "node -r ts-node/register/transpile-only daemons/scripts/localnet-setup.ts"

say "3/4 locking the signing keys to this machine"
if systemd-creds has-tpm2 >/dev/null 2>&1; then
  WITH=(--with-key=tpm2 --tpm2-pcrs=)
  echo "TPM found: each key only opens on this machine's own TPM chip"
else
  WITH=(--with-key=host)
  echo "WARNING: no TPM - keys are encrypted with a key stored on this disk (stops casual copying only)"
fi
names=()
for f in "$DATA"/keys/*.json; do
  n=$(basename "$f" .json); names+=("$n")
  systemd-creds encrypt -q "${WITH[@]}" --name="$n" "$f" "$STORE/tao-$n.cred"
  chmod 600 "$STORE/tao-$n.cred"
  systemd-creds decrypt -q --name="$n" "$STORE/tao-$n.cred" - | cmp -s - "$f" || { echo "the encrypted key for $n doesn't decrypt correctly - stopping"; exit 1; }
  shred -u "$f"
  echo "$n: locked (readable key file deleted)"
done

say "4/4 starting the daemons"
for n in "${names[@]}"; do
  case "$n" in
    keeper-*) systemctl enable -q --now "tao-keeper@$n" ;;
    indexer-*) systemctl enable -q --now "tao-indexer@$n" ;;
  esac
done
systemctl enable -q tao-dashboard.service 2>/dev/null || true
systemctl start tao.target
sleep 5
systemctl list-units --plain --no-legend 'tao-*' | awk '{printf "  %-28s %s\n", $1, $4}'
cat <<DONE

PRACTICE CHAIN RUNNING. The results view: http://<this machine's address>:8780
Give it a minute, then check everything with:
    sudo $CODE/deploy/check-tower.sh
Watch a keeper live:  journalctl -fu tao-keeper@keeper-1
DONE
