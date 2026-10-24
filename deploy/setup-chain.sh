#!/usr/bin/env bash
# Starts a FRESH practice chain with nobody running it (decisions 13N, 13P):
#   1. stops every Ziran Protocol service and wipes the old chain and its data
#   2. starts the practice chain (ziran-localnet) and sets it up: all seven programs
#      initialized - and that is all. No keeper, no indexer, Genesis not started.
#   3. starts the site (the results view)
# The operators are people's own, joined from the site's Keepers page with the operator
# download - on this machine or any other. Once 3 keepers are active and an indexer
# answers them, the keepers start Genesis themselves (19B).
#
#   sudo /opt/ziran/ziran-protocol/deploy/setup-chain.sh          # asks before wiping
#   sudo /opt/ziran/ziran-protocol/deploy/setup-chain.sh --yes    # doesn't ask
#
# Operators already installed with the download (ziran-operator-* services, here or on
# another machine) are left as they are: their keys stay theirs. On the new chain they
# hold nothing and are registered nowhere, so each waits for its owner's SOL again and
# registers itself; its records of the old chain are set aside by itself.
set -euo pipefail
BASE=/opt/ziran; TOOLS=$BASE/tools; CODE=$BASE/ziran-protocol; DATA=/var/lib/ziran; STORE=/etc/credstore.encrypted
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
as_ziran() { runuser -u ziran -- env HOME=$BASE PATH="$TOOLS/node/bin:$TOOLS/bin:$TOOLS/solana-release/bin:/usr/local/bin:/usr/bin:/bin" \
  ZIRAN_HOME=$DATA NODE_OPTIONS=--no-deprecation bash -c "set -euo pipefail; cd $CODE; $1"; }
say() { printf '\n== %s\n' "$*"; }

if [ "${1:-}" != "--yes" ]; then
  echo "This stops all Ziran Protocol services and WIPES the practice chain and all daemon data in $DATA."
  read -r -p "Type yes to continue: " answer
  [ "${answer,,}" = "yes" ] || { echo "nothing changed"; exit 0; }
fi

say "1/3 stopping services, wiping the old chain"
systemctl stop ziran.target 'ziran-keeper@*' 'ziran-indexer@*' 'ziran-sim@*' ziran-localnet 2>/dev/null || true
for u in $(systemctl list-unit-files --plain --no-legend 'ziran-keeper@*' 'ziran-indexer@*' 'ziran-sim@*' | awk '$2=="enabled"{print $1}'); do systemctl disable -q "$u"; done
# (a simulation belongs to its chain: a fresh chain stops it - sim-start.sh starts a new one;
#  the chain's own keepers and indexer of earlier setups are gone for good - 13P)
for u in $(ls /etc/systemd/system/ziran.target.wants/ 2>/dev/null | grep -E '^ziran-(keeper|indexer|sim)@'); do systemctl disable -q "$u"; done
rm -rf "${DATA:?}"/* $STORE/ziran-keeper-*.cred $STORE/ziran-indexer-*.cred
echo "wiped"

say "2/3 starting the practice chain and setting it up (no operators, Genesis not started)"
systemctl enable -q --now ziran-localnet
for i in $(seq 1 120); do as_ziran "solana slot -u http://127.0.0.1:8899 >/dev/null 2>&1" && break; sleep 1; done
as_ziran "solana slot -u http://127.0.0.1:8899 >/dev/null" || { echo "the practice chain didn't start - see: journalctl -u ziran-localnet -n 50"; exit 1; }
as_ziran "ZIRAN_OPERATORS=none node -r ts-node/register/transpile-only daemons/scripts/localnet-setup.ts"

say "3/3 starting the site"
systemctl enable -q ziran-dashboard.service 2>/dev/null || true
systemctl start ziran.target
sleep 5
systemctl list-units --plain --no-legend 'ziran-*' | awk '{printf "  %-34s %s\n", $1, $4}'
# Operators installed here from the download: the newest download first (23K), then a
# restart onto the new chain. (Only their services - never their alert units, 23L.)
ops=$(systemctl list-units --all --plain --no-legend 'ziran-operator-keeper@*' 'ziran-operator-indexer@*' 2>/dev/null | awk '{print $1}' | tr '\n' ' ')
if [ -n "$ops" ]; then
  command -v ziran-operator >/dev/null && { ziran-operator update >/dev/null 2>&1 && echo "Operators on this machine: $(ziran-operator version)" || echo "Operators on this machine weren't updated - run:  sudo ziran-operator update"; }
  systemctl restart $ops 2>/dev/null || true
  echo; echo "Operators installed on this machine from the download were restarted: $ops"; echo "On this new chain each one waits for its owner's SOL and registers itself again (sudo ziran-operator status)."
fi
# The address is worked out before the message: a quote inside ${...} in the message
# below stops the script there (it did, 2026-10-08: sim-start.sh then never started the users).
ip=$(hostname -I 2>/dev/null | awk '{print $1}')
site="http://${ip:-<this machine>}:8780"
cat <<DONE

PRACTICE CHAIN RUNNING, WITH NOBODY RUNNING THE PROTOCOL YET.
The site: $site

Genesis starts by itself once 3 keepers are active and an indexer answers them:
  1. open the site, create or restore your practice wallet, press the faucet
  2. Keepers page -> Become a keeper (three times) and Become an indexer:
     it gives the one command to run on the machine each operator will live on
  (for operators on ANOTHER machine, first:  sudo $CODE/deploy/open-chain.sh
   - it lets the home network, and only it, reach the node, or says how things stand)
  3. watch a keeper say what it is waiting for, then "GENESIS STARTED":
       sudo ziran-operator logs keeper-1
Check the machine any time with:  sudo $CODE/deploy/check-tower.sh
DONE
