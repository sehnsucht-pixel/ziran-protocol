#!/usr/bin/env bash
# Starts a simulation run (decision VVVVVVV), in one command:
#   1. picks the program build for the speed (10x by default) and brings the code up to date
#   2. starts a FRESH practice chain (wipes the old one and its results) with no operators:
#      people's own keepers and indexers join it and start Genesis (13N, 13P)
#   3. starts the simulated users for the scenario
#
#   sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh grassroots            # 10x speed
#   sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh grassroots --seed 42  # replay a run's seed
#   sudo /opt/ziran/ziran-protocol/deploy/sim-start.sh quick --speed test    # 60-second windows
#
# Stop the users (the chain keeps running):  sudo /opt/ziran/ziran-protocol/deploy/sim-stop.sh
# It refuses on a tower that still runs the pre-rename practice chain (tao-*, 54E).
set -euo pipefail
CODE=/opt/ziran/ziran-protocol; DATA=/var/lib/ziran; ENV=/etc/ziran/ziran.env
[ "$(id -u)" = 0 ] || { echo "run it with sudo"; exit 1; }
# 54E (59K): a tower that still runs the pre-rename practice chain (tao-*) keeps it on the old
# code; here only the devnet site is updated (deploy/devnet-site.sh update). Checked before
# anything changes (the build setting below, the update, the fresh chain).
if systemctl is-active -q tao.target 2>/dev/null || systemctl is-active -q tao-localnet.service 2>/dev/null; then # the old practice chain
  echo "This machine still runs the pre-rename practice chain (tao-*), which stays on the old code."
  echo "Nothing changed. To update the devnet site only:  sudo $CODE/deploy/devnet-site.sh update"
  exit 1
fi
SCENARIO="${1:-}"; shift || true
SPEED=10x; SEED=""
while [ $# -gt 0 ]; do
  case "$1" in
    --speed) SPEED="$2"; shift 2 ;;
    --seed) SEED="$2"; shift 2 ;;
    *) echo "unknown option $1"; exit 1 ;;
  esac
done
[ -n "$SCENARIO" ] || { echo "which scenario? e.g.  sudo $0 grassroots   (choices: $(ls $CODE/sim/scenarios | sed 's/.json//' | tr '\n' ' '))"; exit 1; }
[ -f "$CODE/sim/scenarios/$SCENARIO.json" ] || { echo "no scenario '$SCENARIO' (choices: $(ls $CODE/sim/scenarios | sed 's/.json//' | tr '\n' ' '))"; exit 1; }
case "$SPEED" in
  10x) FEATURES=sim-timing ;;
  test) FEATURES=test-timing ;;
  *) echo "--speed is 10x or test"; exit 1 ;;
esac
[ -z "$SEED" ] || [[ "$SEED" =~ ^[0-9]+$ ]] || { echo "--seed must be a whole number"; exit 1; }

echo "== simulation '$SCENARIO' at $SPEED speed${SEED:+, seed $SEED}"
echo "This wipes the current practice chain; the previous simulation's records are kept."
# Keep the previous run's records (small: its database, status and any stress summary)
# before the fresh chain wipes them - 5f-ii-b.
if [ -f $DATA/sim/sim.sqlite ]; then
  prev=$(python3 -c "import json; print(json.load(open('$DATA/sim/status.json'))['scenario'])" 2>/dev/null || echo run)
  keep=/var/lib/ziran-runs/$(date +%Y-%m-%d-%H%M)-$prev
  mkdir -p $keep && cp -a $DATA/sim/. $keep/ && echo "previous run's records kept in $keep"
fi
sed -i "s/^ZIRAN_BUILD_FEATURES=.*/ZIRAN_BUILD_FEATURES=$FEATURES/" $ENV
bash $CODE/deploy/update.sh --no-restart
bash $CODE/deploy/setup-chain.sh --yes
mkdir -p $DATA/sim && chown ziran:ziran $DATA/sim
if [ -n "$SEED" ]; then echo "SIM_SEED=$SEED" > $DATA/sim/start.env; else : > $DATA/sim/start.env; fi
chown ziran:ziran $DATA/sim/start.env
systemctl daemon-reload
systemctl enable -q --now "ziran-sim@$SCENARIO.service"
sleep 8
if [ -f $DATA/sim/status.json ]; then
  seed=$(grep -o '"seed": [0-9]*' $DATA/sim/status.json | awk '{print $2}')
else seed="(see: journalctl -u ziran-sim@$SCENARIO -n 20)"; fi
cat <<DONE

SIMULATION RUNNING: '$SCENARIO', seed $seed, $SPEED speed.
The simulated users are here now, and wait. NOBODY RUNS THE PROTOCOL YET (13P):
join 3 keepers and an indexer from the site's Keepers page. The keepers then start
Genesis themselves, and the users bless when the first window opens$( [ "$SPEED" = 10x ] && echo " (2.4 hours after Genesis starts)").
Watch it: the results view (http://<this machine's address>:8780), or
          journalctl -fu ziran-sim@$SCENARIO
Stop the users:  sudo $CODE/deploy/sim-stop.sh
Replay this exact run later:  sudo $0 $SCENARIO --seed $seed$( [ "$SPEED" = test ] && echo " --speed test")
DONE
